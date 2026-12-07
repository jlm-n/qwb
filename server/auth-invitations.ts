import { createHash, randomBytes } from 'node:crypto'
import type { PasskeyOptions } from '@better-auth/passkey'
import { type BetterAuthPlugin, getCurrentAdapter } from 'better-auth'
import {
	APIError,
	createAuthEndpoint,
	getAuthoritativeSessionFromCtx,
	getSessionFromCtx,
	sensitiveSessionMiddleware,
} from 'better-auth/api'
import { z } from 'zod'

const usernamePattern = /^[a-z0-9][a-z0-9_.-]{2,29}$/
const tokenPattern = /^[A-Za-z0-9_-]{43}$/
const model = 'qwbInvitation'
const invitationLifetimeMs = 24 * 60 * 60 * 1000
const enrollmentLifetimeSeconds = 5 * 60

export const authUsername = z
	.string()
	.trim()
	.toLowerCase()
	.regex(usernamePattern, 'Use 3–30 letters, numbers, dots, hyphens, or underscores, starting with a letter or number.')

interface Invitation {
	id: string
	username: string
	expiresAt: Date
}

function digest(token: string) {
	return createHash('sha256').update(token).digest('hex')
}

function invitationFilter(tokenDigest: string) {
	return [
		{ field: 'tokenDigest', value: tokenDigest },
		{ field: 'expiresAt', operator: 'gt' as const, value: new Date() },
	]
}

function invalidInvitation() {
	return new APIError('UNAUTHORIZED', { message: 'This invitation is invalid, expired, or already used.' })
}

export function invitationPlugin() {
	return {
		id: 'qwb-invitations',
		schema: {
			[model]: {
				fields: {
					tokenDigest: { type: 'string', required: true, unique: true },
					username: { type: 'string', required: true, unique: true },
					expiresAt: { type: 'date', required: true, index: true },
				},
			},
		},
		endpoints: {
			qwbCreateInvitation: createAuthEndpoint(
				'/qwb/invitations',
				{ method: 'POST', use: [sensitiveSessionMiddleware], body: z.object({ username: authUsername }) },
				async (ctx) => {
					const adapter = ctx.context.adapter
					const owner = await adapter.findOne<{ role: string }>({
						model: 'user',
						where: [{ field: 'id', value: ctx.context.session.user.id }],
						select: ['role'],
					})
					if (owner?.role !== 'admin') {
						throw new APIError('FORBIDDEN', { message: 'Only a QWB administrator can create invitations.' })
					}
					const { username } = ctx.body
					const token = randomBytes(32).toString('base64url')
					const expiresAt = new Date(Date.now() + invitationLifetimeMs)
					await adapter.transaction(async (trx) => {
						const existing = await trx.findOne({ model: 'user', where: [{ field: 'username', value: username }] })
						if (existing) {
							throw new APIError('CONFLICT', { message: 'This username already has a QWB account.' })
						}
						await trx.deleteMany({ model, where: [{ field: 'expiresAt', operator: 'lte', value: new Date() }] })
						await trx.deleteMany({ model, where: [{ field: 'username', value: username }] })
						await trx.create({ model, data: { tokenDigest: digest(token), username, expiresAt } })
					})
					return ctx.json({ token, expiresAt: expiresAt.toISOString() })
				}
			),
			qwbBeginEnrollment: createAuthEndpoint(
				'/qwb/enrollment',
				{ method: 'POST', body: z.object({ token: z.string().regex(tokenPattern) }) },
				async (ctx) => {
					if (await getSessionFromCtx(ctx)) {
						throw new APIError('CONFLICT', { message: 'Sign out before accepting an invitation.' })
					}
					const tokenDigest = digest(ctx.body.token)
					const invitation = await ctx.context.adapter.findOne<Invitation>({ model, where: invitationFilter(tokenDigest) })
					if (!invitation) {
						throw invalidInvitation()
					}
					const cookie = ctx.context.createAuthCookie('invitation')
					await ctx.setSignedCookie(cookie.name, tokenDigest, ctx.context.secret, {
						...cookie.attributes,
						path: '/api/auth/passkey',
						maxAge: enrollmentLifetimeSeconds,
					})
					return ctx.json({ ok: true })
				}
			),
		},
	} satisfies BetterAuthPlugin
}

export const passkeyRegistration = {
	requireSession: false,
	async resolveUser({ ctx }) {
		const cookie = ctx.context.createAuthCookie('invitation')
		const tokenDigest = await ctx.getSignedCookie(cookie.name, ctx.context.secret)
		const invitation = tokenDigest
			? await ctx.context.adapter.findOne<Invitation>({ model, where: invitationFilter(tokenDigest) })
			: null
		if (!invitation) {
			throw invalidInvitation()
		}
		return { id: invitation.id, name: invitation.username }
	},
	async afterVerification({ ctx, user }) {
		if (await getAuthoritativeSessionFromCtx(ctx)) {
			return
		}
		// Better Auth wraps passkey and session creation in the same transaction when createSession is true.
		if (ctx.body.createSession !== true) {
			throw new APIError('BAD_REQUEST', { message: 'Accept the invitation through the QWB enrollment page.' })
		}
		const cookie = ctx.context.createAuthCookie('invitation')
		const tokenDigest = await ctx.getSignedCookie(cookie.name, ctx.context.secret)
		const adapter = await getCurrentAdapter(ctx.context.adapter)
		const invitation = tokenDigest
			? await adapter.consumeOne<Invitation>({ model, where: [...invitationFilter(tokenDigest), { field: 'id', value: user.id }] })
			: null
		if (!invitation) {
			throw invalidInvitation()
		}
		const now = new Date()
		await adapter.create({
			model: 'user',
			forceAllowId: true,
			data: {
				id: invitation.id,
				name: invitation.username,
				email: `${invitation.id}@qwb.invalid`,
				emailVerified: false,
				username: invitation.username,
				displayUsername: invitation.username,
				createdAt: now,
				updatedAt: now,
			},
		})
	},
} satisfies NonNullable<PasskeyOptions['registration']>
