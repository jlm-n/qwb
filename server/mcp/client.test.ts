// @vitest-environment node

import { expect, it, vi } from 'vitest'
import { createQwbClient } from './client.ts'

it('preserves the configured URL prefix and uses QWB’s two API namespaces', async () => {
	const request = vi
		.fn<typeof fetch>()
		.mockResolvedValueOnce(Response.json({ titles: [] }))
		.mockResolvedValueOnce(new Response(''))
	const client = createQwbClient({ baseUrl: 'https://qwb.example.test/qwb', bearerToken: 'proxy-fixture', fetch: request })

	await expect(client.library('/media/titles', { query: { kind: 'movie', unused: undefined } })).resolves.toEqual({ titles: [] })
	await expect(client.torrent('/torrents/start', { method: 'POST', form: { hashes: 'a'.repeat(40) } })).resolves.toBeNull()
	const [[libraryUrl, libraryInit], [torrentUrl, torrentInit]] = request.mock.calls
	expect(String(libraryUrl)).toBe('https://qwb.example.test/qwb/api/library/v1/media/titles?kind=movie')
	expect(String(torrentUrl)).toBe('https://qwb.example.test/qwb/api/v2/torrents/start')
	expect(new Headers(libraryInit?.headers).get('Authorization')).toBe('Bearer proxy-fixture')
	expect(libraryInit?.redirect).toBe('error')
	expect(torrentInit?.body?.toString()).toBe(`hashes=${'a'.repeat(40)}`)
})

it('sends JSON writes and translates library and proxy errors for the caller', async () => {
	const request = vi
		.fn<typeof fetch>()
		.mockResolvedValueOnce(Response.json({ error: 'The result expired.' }, { status: 410 }))
		.mockResolvedValueOnce(new Response('<!doctype html><title>Login</title>', { headers: { 'Content-Type': 'text/html' } }))
	const client = createQwbClient({ baseUrl: 'http://127.0.0.1:5173', fetch: request })

	await expect(client.library('/media/adds', { method: 'POST', body: { resultId: 'fixture' } })).rejects.toThrow('The result expired.')
	expect(request.mock.calls[0][1]?.body).toBe('{"resultId":"fixture"}')
	expect(new Headers(request.mock.calls[0][1]?.headers).get('Content-Type')).toBe('application/json')
	await expect(client.torrent('/torrents/info')).rejects.toThrow('Check that QWB_MCP_URL points to the QWB proxy.')
})

it('rejects request paths outside of the configured API namespace', async () => {
	const request = vi.fn<typeof fetch>()
	const client = createQwbClient({ baseUrl: 'http://127.0.0.1:5173', fetch: request })

	await expect(client.library('/%2e%2e/%2e%2e/auth')).rejects.toThrow('Invalid QWB API path.')
	await expect(client.torrent('//external.example')).rejects.toThrow('Invalid QWB API path.')
	expect(request).not.toHaveBeenCalled()
})
