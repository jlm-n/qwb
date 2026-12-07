import { afterEach, expect, it, vi } from 'vitest'
import { authClient } from './authClient.ts'
import { sessionErrorMessage } from './sessionDiagnostics.ts'

const request = vi.hoisted(() => {
	const fetch = vi.fn<typeof globalThis.fetch>()
	vi.stubGlobal('fetch', fetch)
	return fetch
})

afterEach(() => request.mockReset())

it.each([200, 404])('diagnoses a missing session API returning HTML with HTTP %s', async (status) => {
	request.mockResolvedValueOnce(new Response('<!DOCTYPE html>', { status, headers: { 'Content-Type': 'text/html' } }))
	const { data, error } = await authClient.getSession()
	expect(data).toBeNull()
	expect(sessionErrorMessage(error)).toContain('start it with pnpm dev')
})

it('preserves the server guidance for an incorrect QWB origin', async () => {
	const message = 'Open QWB at http://127.0.0.1:5173.'
	request.mockResolvedValueOnce(Response.json({ code: 'WRONG_ORIGIN', message }, { status: 403 }))
	const { data, error } = await authClient.getSession()
	expect(data).toBeNull()
	expect(sessionErrorMessage(error)).toBe(message)
})

it('passes through a valid response for a browser without a session', async () => {
	request.mockResolvedValueOnce(Response.json(null))
	await expect(authClient.getSession()).resolves.toEqual({ data: null, error: null })
})
