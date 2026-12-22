import { afterEach, expect, test, vi } from 'vitest'
import { renameAndConfirmTorrentFile } from './useRenameFile.tsx'

const change = { index: 1, oldPath: 'Season/example.mkv', newPath: 'Season/new.mkv' }
const torrentName = 'Target torrent'

afterEach(() => {
	vi.useRealTimers()
	vi.unstubAllGlobals()
})

test('includes qBittorrent’s conflict message', async () => {
	vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('File name has invalid characters', { status: 409 })))
	await expect(renameAndConfirmTorrentFile('fixture', change, new AbortController().signal, torrentName)).rejects.toThrow(
		'File name has invalid characters'
	)
})

test('reports an asynchronous on-disk conflict for the file being renamed', async () => {
	vi.useFakeTimers()
	const accepted = new Date('2026-12-18T08:00:00Z')
	vi.setSystemTime(accepted)
	const timestamp = accepted.getTime() / 1000
	const message = (torrent: string, reason: string) =>
		`File rename failed. Torrent: "${torrent}", file: "${change.oldPath}", reason: "${reason}"`
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>((url) => {
			const path = String(url)
			if (path.endsWith('/torrents/renameFile')) {
				return Promise.resolve(new Response(null, { headers: { Date: accepted.toUTCString() } }))
			}
			if (path.startsWith('/api/v2/log/main?')) {
				return Promise.resolve(
					Response.json([
						{ message: message(torrentName, 'Permission denied'), timestamp: timestamp - 1 },
						{ message: message(torrentName, 'File exists'), timestamp },
						{ message: message('Another torrent', 'Permission denied'), timestamp: timestamp + 1 },
					])
				)
			}
			return Promise.resolve(Response.json([{ index: change.index, name: change.oldPath }]))
		})
	)

	const result = expect(renameAndConfirmTorrentFile('fixture', change, new AbortController().signal, torrentName)).rejects.toThrow(
		'The destination Season/new.mkv already exists on disk.'
	)
	await vi.advanceTimersByTimeAsync(15_000)
	await result
})
