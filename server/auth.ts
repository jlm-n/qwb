import { closeSync, mkdirSync, openSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { dirname, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { passkey } from '@better-auth/passkey'
import { type BetterAuthOptions, betterAuth } from 'better-auth'
import { getMigrations } from 'better-auth/db/migration'
import { toNodeHandler } from 'better-auth/node'
import { username } from 'better-auth/plugins'
import { authUsername, invitationPlugin, passkeyRegistration } from './auth-invitations.ts'

const bootstrapId = 'qwb-administrator'
const peerAddressHeader = 'x-qwb-auth-peer'
const allowedRoutes = new Set([
	'/api/auth/get-session',
	'/api/auth/sign-in/username',
	'/api/auth/sign-out',
	'/api/auth/passkey/generate-authenticate-options',
	'/api/auth/passkey/generate-register-options',
	'/api/auth/passkey/verify-authentication',
	'/api/auth/passkey/verify-registration',
	'/api/auth/qwb/invitations',
	'/api/auth/qwb/enrollment',
])

function authOrigin(origin: string) {
	const url = URL.parse(origin)
	if (url?.origin !== origin || (url.protocol !== 'https:' && origin !== `http://localhost${url.port ? `:${url.port}` : ''}`)) {
		throw new Error('QWB_ORIGIN must be an HTTPS origin or an HTTP localhost origin for development.')
	}
	return url
}

function authOptions(database: DatabaseSync, url: URL, secret: string) {
	return {
		appName: 'QWB',
		baseURL: url.origin,
		trustedOrigins: [url.origin],
		secret,
		database,
		telemetry: { enabled: false },
		advanced: {
			cookiePrefix: 'qwb',
			useSecureCookies: url.protocol === 'https:',
			ipAddress: { ipAddressHeaders: [peerAddressHeader] },
		},
		emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 12, maxPasswordLength: 128 },
		user: { additionalFields: { role: { type: 'string', input: false, defaultValue: 'member' } } },
		session: { expiresIn: 60 * 60 * 24 * 7, cookieCache: { enabled: false } },
		rateLimit: {
			enabled: true,
			customRules: {
				'/sign-in/username': { window: 60, max: 10 },
				'/qwb/enrollment': { window: 60, max: 15 },
			},
		},
		plugins: [
			username({ usernameValidator: (value) => authUsername.safeParse(value).success }),
			invitationPlugin(),
			passkey({
				rpName: 'QWB',
				rpID: url.hostname,
				origin: url.origin,
				authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
				registration: passkeyRegistration,
			}),
		],
	} as const satisfies BetterAuthOptions
}

type QwbAuth = ReturnType<typeof betterAuth<ReturnType<typeof authOptions>>>

async function seedAdministrator(auth: QwbAuth, env: NodeJS.ProcessEnv) {
	const { adapter, password } = await auth.$context
	const where = [{ field: 'id', value: bootstrapId }]
	if (await adapter.findOne({ model: 'user', where })) {
		return
	}
	const adminUsername = authUsername.safeParse(env.QWB_ADMIN_USERNAME)
	const adminPassword = env.QWB_ADMIN_PASSWORD
	if (!(adminUsername.success && adminPassword?.trim()) || adminPassword.length < 12 || adminPassword.length > 128) {
		throw new Error('A fresh auth database requires QWB_ADMIN_USERNAME and QWB_ADMIN_PASSWORD (12–128 characters).')
	}
	const hashedPassword = await password.hash(adminPassword)
	await adapter.transaction(async (trx) => {
		if (await trx.findOne({ model: 'user', where })) {
			return
		}
		const now = new Date()
		await trx.create({
			model: 'user',
			forceAllowId: true,
			data: {
				id: bootstrapId,
				name: adminUsername.data,
				email: `${bootstrapId}@qwb.invalid`,
				emailVerified: false,
				username: adminUsername.data,
				displayUsername: adminUsername.data,
				role: 'admin',
				createdAt: now,
				updatedAt: now,
			},
		})
		await trx.create({
			model: 'account',
			data: {
				userId: bootstrapId,
				accountId: bootstrapId,
				providerId: 'credential',
				password: hashedPassword,
				createdAt: now,
				updatedAt: now,
			},
		})
	})
}

function authHandler(auth: QwbAuth, origin: string) {
	const handler = toNodeHandler(auth)
	return async (request: IncomingMessage, response: ServerResponse) => {
		const url = URL.parse(request.url ?? '', origin)
		response.setHeader('Cache-Control', 'no-store')
		if (!(url && url.origin === origin && allowedRoutes.has(url.pathname))) {
			response.writeHead(404).end()
			return
		}
		if (request.method === 'POST' && request.headers.origin !== origin) {
			response.writeHead(403).end()
			return
		}
		// Use the actual peer for rate limiting, even if a browser supplies a forwarded address.
		request.headers[peerAddressHeader] = request.socket.remoteAddress
		await handler(request, response)
	}
}

export async function createQwbAuthentication({ origin, env = process.env }: { origin: string; env?: NodeJS.ProcessEnv }) {
	const url = authOrigin(origin)
	const secret = env.BETTER_AUTH_SECRET?.trim()
	if (!secret || secret.length < 32) {
		throw new Error('Set BETTER_AUTH_SECRET to a random secret of at least 32 characters.')
	}
	const filename = resolve(env.QWB_AUTH_DATABASE || '.qwb-library/auth.sqlite')
	mkdirSync(dirname(filename), { recursive: true, mode: 0o700 })
	closeSync(openSync(filename, 'a', 0o600))
	const database = new DatabaseSync(filename)
	try {
		database.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;')
		const auth = betterAuth(authOptions(database, url, secret))
		const { runMigrations } = await getMigrations(auth.options)
		await runMigrations()
		await seedAdministrator(auth, env)
		return {
			handler: authHandler(auth, origin),
			getSession: (headers: Headers) => auth.api.getSession({ headers, query: { disableRefresh: true } }),
			close: () => database.close(),
		}
	} catch (error) {
		database.close()
		throw error
	}
}
