// @vitest-environment node

import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { createQwbAuthentication } from './auth.ts'

const secret = 'fixture-auth-secret-aa20f427cbe232cf86cff6f'
const adminCredentials = { username: 'qwb-admin', password: 'a-fixture-password-830' }
const cleanup: Array<() => Promise<void> | void> = []

afterEach(async () => {
	for (const finalize of cleanup.splice(0).reverse()) {
		await finalize()
	}
})

function tempDatabase() {
	const dir = mkdtempSync(join(tmpdir(), 'qwb-auth-'))
	cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
	return join(dir, 'auth.sqlite')
}

async function authFixture(filename = tempDatabase(), credentials: { username?: string; password?: string } = adminCredentials) {
	const listener = createServer()
	const listening = once(listener, 'listening')
	listener.listen(0, 'localhost')
	await listening
	cleanup.push(async () => {
		await new Promise<void>((done) => {
			listener.close(() => done())
			listener.closeAllConnections()
		})
	})
	const address = listener.address()
	if (!address || typeof address === 'string') {
		throw new Error('Expected the auth fixture to bind to localhost.')
	}
	const origin = `http://localhost:${address.port}`
	const auth = await createQwbAuthentication({
		origin,
		env: {
			QWB_AUTH_DATABASE: filename,
			BETTER_AUTH_SECRET: secret,
			QWB_ADMIN_USERNAME: credentials.username,
			QWB_ADMIN_PASSWORD: credentials.password,
		},
	})
	listener.on('request', (request, response) => {
		auth.handler(request, response).catch(() => response.destroy())
	})
	listener.once('close', auth.close)
	return {
		auth,
		filename,
		origin,
		get: (path: string, cookie = '') => fetch(`${origin}/api/auth${path}`, { headers: { cookie } }),
		post: (path: string, data: object, cookie = '', requestOrigin = origin) =>
			fetch(`${origin}/api/auth${path}`, {
				method: 'POST',
				headers: { Origin: requestOrigin, 'Content-Type': 'application/json', cookie },
				body: JSON.stringify(data),
			}),
	}
}

function cookies(response: Response) {
	return response.headers
		.getSetCookie()
		.map((value) => value.split(';')[0])
		.join('; ')
}

function sha256(bytes: Buffer | string) {
	return createHash('sha256').update(bytes).digest()
}

function webauthnFixture(origin: string) {
	const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
	const credential = randomBytes(32)
	const id = credential.toString('base64url')
	const rp = sha256('localhost')
	const { x, y } = publicKey.export({ format: 'jwk' })
	const key = Buffer.concat([
		Buffer.from('a5010203262001215820', 'hex'),
		Buffer.from(x ?? '', 'base64url'),
		Buffer.from('225820', 'hex'),
		Buffer.from(y ?? '', 'base64url'),
	])
	const clientData = (type: 'webauthn.create' | 'webauthn.get', challenge: string) =>
		Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }))
	return {
		registration(challenge: string) {
			const authData = Buffer.concat([rp, Buffer.from([0x45, 0, 0, 0, 0]), Buffer.alloc(16), Buffer.from([0, 32]), credential, key])
			// CBOR attestation object for a fixture authenticator with format "none".
			const attestation = Buffer.concat([
				Buffer.from('a363666d74646e6f6e656761747453746d74a068617574684461746158', 'hex'),
				Buffer.from([authData.length]),
				authData,
			])
			return {
				id,
				rawId: id,
				type: 'public-key',
				clientExtensionResults: {},
				response: {
					clientDataJSON: clientData('webauthn.create', challenge).toString('base64url'),
					attestationObject: attestation.toString('base64url'),
					transports: ['internal'],
				},
			}
		},
		authentication(challenge: string) {
			const data = clientData('webauthn.get', challenge)
			const authData = Buffer.concat([rp, Buffer.from([0x05, 0, 0, 0, 1])])
			return {
				id,
				rawId: id,
				type: 'public-key',
				clientExtensionResults: {},
				response: {
					clientDataJSON: data.toString('base64url'),
					authenticatorData: authData.toString('base64url'),
					signature: sign('sha256', Buffer.concat([authData, sha256(data)]), privateKey).toString('base64url'),
				},
			}
		},
	}
}

describe('QWB self-hosted authentication', () => {
	it('fails closed without a random server secret', async () => {
		await expect(createQwbAuthentication({ origin: 'http://localhost:5173', env: {} })).rejects.toThrow('BETTER_AUTH_SECRET')
	})

	const invalidOrigins = ['http://qwb.invalid/library', 'http://username@qwb.invalid', 'ftp://qwb.invalid']
	it.each(invalidOrigins)('rejects invalid origin %s', async (origin) => {
		await expect(createQwbAuthentication({ origin, env: {} })).rejects.toThrow('QWB_ORIGIN')
	})

	it('creates the initial administrator once and keeps credentials and sessions across restarts', async () => {
		const filename = tempDatabase()
		const initial = await authFixture(filename)
		const login = await initial.post('/sign-in/username', adminCredentials)
		expect(login.status).toBe(200)
		const restarted = await authFixture(filename, { username: 'other_admin', password: 'other-fixture-password' })
		const session = await restarted.auth.getSession(new Headers({ cookie: cookies(login) }))
		expect(session?.user).toMatchObject({ role: 'admin', username: adminCredentials.username })
		expect((await restarted.post('/sign-in/username', adminCredentials)).status).toBe(200)
		expect((await restarted.post('/sign-in/username', { username: 'other_admin', password: 'other-fixture-password' })).status).toBe(
			401
		)
	})

	it('blocks public registration, cross-origin writes, and passkey registration without an invitation', async () => {
		const instance = await authFixture()
		expect((await instance.post('/sign-up/email', {})).status).toBe(404)
		expect((await instance.post('/qwb/invitations', { username: 'guest' })).status).toBe(401)
		expect((await instance.post('/sign-in/username', adminCredentials, '', 'https://other.invalid')).status).toBe(403)
		expect((await instance.get('/passkey/generate-register-options')).status).toBe(401)
	})

	it('enrolls exactly one verified passkey per invitation and signs in without a password', async () => {
		const instance = await authFixture()
		const admin = await instance.post('/sign-in/username', adminCredentials)
		expect(admin.status).toBe(200)
		const invitation = await instance.post('/qwb/invitations', { username: 'guest' }, cookies(admin))
		expect(invitation.status).toBe(200)
		const { token } = await invitation.json()
		const openRegistration = async () => {
			const enrollment = await instance.post('/qwb/enrollment', { token })
			expect(enrollment.status).toBe(200)
			const enrollmentCookie = cookies(enrollment)
			expect(enrollmentCookie).not.toContain(token)
			const options = await instance.get('/passkey/generate-register-options', enrollmentCookie)
			expect(options.status).toBe(200)
			const { challenge, authenticatorSelection } = await options.json()
			expect(authenticatorSelection).toMatchObject({ residentKey: 'required', userVerification: 'required' })
			return { challenge, cookie: [enrollmentCookie, cookies(options)].join('; '), device: webauthnFixture(instance.origin) }
		}
		const registrations = await Promise.all([openRegistration(), openRegistration()])
		const results = await Promise.all(
			registrations.map(({ challenge, cookie, device }) =>
				instance.post('/passkey/verify-registration', { response: device.registration(challenge), createSession: true }, cookie)
			)
		)
		expect(results.map((result) => result.status).sort()).toEqual([200, 401])
		const winner = results.findIndex((result) => result.ok)
		const session = await instance.auth.getSession(new Headers({ cookie: cookies(results[winner]) }))
		expect(session?.user).toMatchObject({ username: 'guest', role: 'member' })
		expect((await instance.post('/qwb/invitations', { username: 'another' }, cookies(results[winner]))).status).toBe(403)
		expect((await instance.post('/qwb/enrollment', { token })).status).toBe(401)
		const authentication = await instance.get('/passkey/generate-authenticate-options')
		expect(authentication.status).toBe(200)
		const { challenge, userVerification } = await authentication.json()
		expect(userVerification).toBe('required')
		const login = await instance.post(
			'/passkey/verify-authentication',
			{
				response: registrations[winner].device.authentication(challenge),
			},
			cookies(authentication)
		)
		expect(login.status).toBe(200)
		expect((await instance.auth.getSession(new Headers({ cookie: cookies(login) })))?.user.id).toBe(session?.user.id)
	})

	it('rejects expired invitations without creating an account', async () => {
		const instance = await authFixture()
		const admin = await instance.post('/sign-in/username', adminCredentials)
		const invitation = await instance.post('/qwb/invitations', { username: 'guest' }, cookies(admin))
		const { token } = await invitation.json()
		const db = new DatabaseSync(instance.filename)
		try {
			db.prepare('UPDATE qwbInvitation SET expiresAt = ?').run(new Date(0).toISOString())
		} finally {
			db.close()
		}
		expect((await instance.post('/qwb/enrollment', { token })).status).toBe(401)
	})
})
