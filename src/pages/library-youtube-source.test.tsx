import type { YouTubeMediaInfoScanJob, YouTubeSource, YouTubeVideo } from '@/components/youtube/api'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import { LibraryYouTubeSourcePage } from './library-youtube-source.tsx'

const source: YouTubeSource = {
	id: 42,
	url: 'https://www.youtube.com/@demo/videos',
	kind: 'channel',
	label: '',
	title: 'Demo Channel',
	paused: true,
	limit: 3,
	intervalSeconds: 0,
	videoCount: 0,
}

const episode: YouTubeVideo = {
	id: 'episode0001',
	url: 'https://www.youtube.com/watch?v=episode0001',
	title: 'An archived episode',
	thumbnailUrl: 'https://i.ytimg.com/vi/episode0001/mqdefault.jpg',
	archived: true,
	airDate: '2026-03-04',
	duration: 200,
}
const paginationLabel = /pagination/i
const automaticDownloadFrequencyLabel = /Automatic download frequency/
const frequencyUnitLabel = /Frequency unit/

function renderSourcePage(
	handle: (path: string, method: string, init?: RequestInit) => Response | Promise<Response>,
	storageAvailable = false,
	mediaInfoAvailable = false
) {
	const fetch = vi.fn<typeof globalThis.fetch>((input, init) => {
		const { pathname, search } = new URL(String(input))
		const path = pathname.replace('/api/youtube/v1/', '') + search
		return Promise.resolve(
			path === 'status'
				? Response.json({
						available: true,
						verificationAvailable: true,
						tvdbAvailable: true,
						storageAvailable,
						downloadAvailable: storageAvailable,
						automaticDownloadAvailable: storageAvailable,
						mediaInfoAvailable,
					})
				: handle(path, init?.method ?? 'GET', init)
		)
	})
	vi.stubGlobal('fetch', fetch)
	render(
		<MemoryRouter initialEntries={['/library/youtube/42']}>
			<Routes>
				<Route path="/library/youtube/:id" element={<LibraryYouTubeSourcePage />} />
			</Routes>
		</MemoryRouter>
	)
	return fetch
}

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
	localStorage.clear()
})

test('opens the source download settings from the source actions', async () => {
	renderSourcePage((path, method) => {
		switch (`${method} ${path}`) {
			case 'GET sources/42':
				return Response.json(source)
			case 'GET sources/42/videos':
				return Response.json({ videos: [] })
			case 'GET sources/42/download-settings':
				return Response.json({
					inherited: true,
					settings: {
						maxHeight: 0,
						container: 'auto',
						subtitles: 'off',
						subtitleLanguages: [],
						embedMetadata: false,
						embedThumbnail: false,
					},
				})
			default:
				throw new Error(`Unexpected request ${method} ${path}`)
		}
	})
	fireEvent.click(await screen.findByRole('button', { name: 'Actions' }))
	fireEvent.click(await screen.findByRole('menuitem', { name: 'Download settings' }))
	const dialog = within(await screen.findByRole('dialog', { name: 'YouTube source download settings' }))
	expect((await dialog.findByRole<HTMLInputElement>('switch', { name: 'Use global settings' })).checked).toBe(true)
})

test('edits the automatic download frequency without enabling a paused source', async () => {
	let current = { ...source, intervalSeconds: 14_400 }
	let saved: Partial<YouTubeSource> = {}
	renderSourcePage((path, method, init) => {
		switch (`${method} ${path}`) {
			case 'GET sources/42':
				return Response.json(current)
			case 'GET sources/42/videos':
				return Response.json({ videos: [] })
			case 'PATCH sources/42': {
				saved = JSON.parse(String(init?.body))
				current = { ...current, ...saved }
				return Response.json(current)
			}
			default:
				throw new Error(`Unexpected request ${method} ${path}`)
		}
	})
	expect(await screen.findByText('Paused · Every 4 hr')).toBeTruthy()
	fireEvent.click(screen.getByRole('button', { name: 'Actions' }))
	fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit source' }))
	const edit = within(await screen.findByRole('dialog', { name: 'Edit YouTube source' }))
	const frequency = edit.getByRole<HTMLInputElement>('spinbutton', { name: automaticDownloadFrequencyLabel })
	expect(frequency.value).toBe('4')
	expect(edit.getByRole<HTMLInputElement>('switch', { name: 'Paused' }).checked).toBe(true)
	fireEvent.click(edit.getByRole('button', { name: frequencyUnitLabel }))
	fireEvent.click(await screen.findByRole('option', { name: 'Minutes' }))
	const save = await edit.findByRole('button', { name: 'Save changes' })
	fireEvent.change(frequency, { target: { value: '45' } })
	fireEvent.click(save)
	expect(await screen.findByText('Paused · Every 45 min')).toBeTruthy()
	expect(saved).toMatchObject({ intervalSeconds: 2_700, paused: true })

	fireEvent.click(screen.getByRole('button', { name: 'Actions' }))
	fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit source' }))
	const reopened = within(await screen.findByRole('dialog', { name: 'Edit YouTube source' }))
	fireEvent.change(reopened.getByRole('spinbutton', { name: automaticDownloadFrequencyLabel }), { target: { value: '0' } })
	fireEvent.click(reopened.getByRole('button', { name: 'Save changes' }))
	expect(await screen.findByText('Off')).toBeTruthy()
	expect(saved).toMatchObject({ intervalSeconds: 0, paused: true })
})

test('shows a scheduled automatic retry on load and discovers its next attempt', { timeout: 10_000 }, async () => {
	const current = {
		...source,
		paused: false,
		localFolder: 'Demo Channel',
		intervalSeconds: 3_600,
		nextAutomaticCheckAt: '2099-03-04T15:00:00Z',
		videoCount: 1,
	}
	let discoveries = 0
	const retryAt = '2099-03-04T14:00:00Z'
	const job = { sourceId: 42, videoId: episode.id, automatic: true, maxAttempts: 3 }
	const fetch = renderSourcePage((path, method) => {
		switch (`${method} ${path}`) {
			case 'GET sources/42':
				return Response.json(current)
			case 'GET sources/42/scan':
				return new Response(null, { status: 204 })
			case 'GET sources/42/videos':
				return Response.json({ videos: [episode] })
			case 'GET sources/42/downloads': {
				discoveries += 1
				const retry = { ...job, id: 21, status: 'failed', attempt: 1, retryAt, error: 'HTTP Error 429: Too Many Requests' }
				const running = { ...job, id: 22, status: 'running', attempt: 2, progress: 20 }
				return Response.json({ jobs: [discoveries === 1 ? retry : running] })
			}
			case 'GET download-jobs/22':
				return Response.json({ ...job, id: 22, status: 'succeeded', skipped: true })
			default:
				throw new Error(`Unexpected request ${method} ${path}`)
		}
	}, true)
	expect(await screen.findByText('Every 1 hr')).toBeTruthy()
	expect(screen.getByText('Next check', { exact: false }).querySelector('time')?.dateTime).toBe(current.nextAutomaticCheckAt)
	const retry = await screen.findByText('Automatic · Retry scheduled')
	expect(retry.parentElement?.querySelector('time')?.dateTime).toBe(retryAt)
	expect(screen.getByText('Attempt 1 of 3 failed')).toBeTruthy()
	expect(screen.getByText('HTTP Error 429: Too Many Requests')).toBeTruthy()
	expect(screen.queryByRole('progressbar', { name: `Downloading ${episode.title}` })).toBeNull()
	expect(await screen.findByText('Automatic · Downloading', {}, { timeout: 7_000 })).toBeTruthy()
	expect(screen.getByText('Attempt 2 of 3')).toBeTruthy()
	expect(await screen.findByRole('button', { name: `Download ${episode.title}` })).toBeTruthy()
	expect(screen.queryByText('Downloaded')).toBeNull()
	expect(fetch.mock.calls.some(([input]) => String(input).includes('download-jobs/21'))).toBe(false)
	expect(fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
})

test('clears the scheduled state when the latest automatic failure no longer has a retry', { timeout: 10_000 }, async () => {
	const current = { ...source, paused: false, localFolder: 'Demo Channel', intervalSeconds: 3_600, videoCount: 1 }
	const failed = { id: 21, sourceId: 42, videoId: episode.id, automatic: true, status: 'failed', error: 'Connection timed out' }
	let checks = 0
	const fetch = renderSourcePage((path, method) => {
		switch (`${method} ${path}`) {
			case 'GET sources/42':
				return Response.json(current)
			case 'GET sources/42/scan':
				return new Response(null, { status: 204 })
			case 'GET sources/42/videos':
				return Response.json({ videos: [episode] })
			case 'GET sources/42/downloads': {
				checks += 1
				const retryAt = checks === 1 ? '2099-03-04T14:00:00Z' : undefined
				return Response.json({ jobs: [{ ...failed, retryAt }] })
			}
			default:
				throw new Error(`Unexpected request ${method} ${path}`)
		}
	}, true)
	expect(await screen.findByText('Automatic · Retry scheduled')).toBeTruthy()
	const retry = await screen.findByRole('button', { name: `Download ${episode.title}` }, { timeout: 7_000 })
	expect(retry.textContent).toBe('Retry download')
	expect(screen.queryByText('Automatic · Retry scheduled')).toBeNull()
	expect(fetch.mock.calls.some(([input]) => String(input).includes('download-jobs/21'))).toBe(false)
})

test('refreshes the schedule and episodes while visible even without a download job', async () => {
	const originalNext = '2099-03-04T15:00:00Z'
	const updatedNext = '2099-03-04T16:00:00Z'
	let current = { ...source, paused: false, localFolder: 'Demo Channel', intervalSeconds: 3_600, nextAutomaticCheckAt: originalNext }
	let videos: YouTubeVideo[] = []
	const fetch = renderSourcePage((path) => {
		switch (path) {
			case 'sources/42':
				return Response.json(current)
			case 'sources/42/scan':
				return new Response(null, { status: 204 })
			case 'sources/42/downloads':
				return Response.json({ jobs: [] })
			case 'sources/42/videos':
				return Response.json({ videos })
			default:
				throw new Error(`Unexpected request ${path}`)
		}
	}, true)
	await screen.findByText('Every 1 hr')
	expect(screen.getByText('Next check', { exact: false }).querySelector('time')?.dateTime).toBe(originalNext)
	current = { ...current, nextAutomaticCheckAt: updatedNext, videoCount: 1 }
	videos = [episode]
	fireEvent(document, new Event('visibilitychange'))
	expect(await screen.findByRole('link', { name: episode.title })).toBeTruthy()
	expect(screen.getByText('Next check', { exact: false }).querySelector('time')?.dateTime).toBe(updatedNext)
	expect(fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
})

test('opens a matched source through its own route with a searchable episode table', async () => {
	const match = {
		id: 502,
		title: 'Demo show',
		year: 2023,
		slug: 'demo-show',
		posterUrl: 'https://artworks.thetvdb.com/banners/demo-poster.jpg',
	}
	let current: YouTubeSource = {
		...source,
		videoCount: 2,
		tvdbMatch: match,
		lastSuccessfulAt: '2026-03-04T15:00:00Z',
	}
	const newer = { ...episode, id: 'episode0002', title: 'The newest episode', airDate: '2026-07-07' }
	const fetch = renderSourcePage((path, method, init) => {
		if (path === 'sources/42' && method === 'GET') {
			return Response.json(current)
		}
		if (path === 'sources/42/videos' && method === 'GET') {
			return Response.json({ videos: [episode, newer] })
		}
		if (path === 'sources/42/tvdb-match' && method === 'PUT') {
			expect(JSON.parse(String(init?.body))).toEqual({ id: null })
			current = { ...current, tvdbMatch: undefined }
			return Response.json(current)
		}
		throw new Error(`Unexpected request ${method} ${path}`)
	})
	const heading = await screen.findByRole('heading', { name: 'Demo show' })
	const header = within(heading.closest('header') as HTMLElement)
	expect(header.getByRole('img', { name: 'Demo show poster' }).getAttribute('src')).toBe(match.posterUrl)
	expect(header.getByRole('link', { name: 'View Demo show on TVDB' }).getAttribute('href')).toBe(
		'https://www.thetvdb.com/series/demo-show'
	)
	expect(header.getByRole('link', { name: 'Back to YouTube' }).getAttribute('href')).toBe('/library/youtube')
	const table = within(await screen.findByRole('grid', { name: 'Season 2026' }))
	expect(table.getAllByRole('link').map((link) => link.textContent)).toEqual([newer.title, episode.title])
	expect(table.getByRole('link', { name: episode.title }).closest('tr')?.querySelector('img')?.getAttribute('src')).toBe(
		episode.thumbnailUrl
	)
	const filter = screen.getByRole('textbox', { name: 'Search YouTube episodes' })
	fireEvent.change(filter, { target: { value: 'archived' } })
	expect(table.getByRole('link', { name: episode.title })).toBeTruthy()
	expect(table.queryByRole('link', { name: newer.title })).toBeNull()
	fireEvent.click(header.getByRole('button', { name: 'Actions' }))
	fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove TVDB match' }))
	expect(await screen.findByRole('heading', { name: source.title })).toBeTruthy()
	expect(screen.queryByRole('link', { name: 'View Demo show on TVDB' })).toBeNull()
	expect(fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
})

test('groups dated and imported episodes into years and keeps undated episodes separate', async () => {
	const imported = { ...episode, id: 'episode0003', title: 'Imported episode', airDate: undefined, seasonYear: 2023 }
	const approximate = { ...episode, id: 'episode0004', title: 'A prior episode', airDate: '2024-01-03', dateApproximate: true }
	const undated = { ...episode, id: 'episode0005', title: 'Undated episode', airDate: undefined }
	renderSourcePage((path) => {
		if (path === 'sources/42') {
			return Response.json({ ...source, videoCount: 4 })
		}
		if (path === 'sources/42/videos') {
			return Response.json({ videos: [imported, approximate, undated, episode] })
		}
		throw new Error(`Unexpected request ${path}`)
	})
	await screen.findByRole('grid', { name: 'Season 2026' })
	expect(screen.getAllByRole('grid').map((table) => table.getAttribute('aria-label'))).toEqual([
		'Season 2026',
		'Season 2024',
		'Season 2023',
		'Undated',
	])
	const date = screen.getByTitle('Approximate publication date')
	expect(date.getAttribute('datetime')).toBe('2024-01-03')
	expect(date.textContent?.startsWith('≈ ')).toBe(true)
	fireEvent.change(screen.getByRole('textbox', { name: 'Search YouTube episodes' }), { target: { value: '2023' } })
	expect(screen.getAllByRole('grid').map((table) => table.getAttribute('aria-label'))).toEqual(['Season 2023'])
	expect(screen.queryByRole('navigation', { name: paginationLabel })).toBeNull()
})

test('assigns a new source folder then scans it and displays indexed local files', async () => {
	const local = 'Demo Channel/Season.2026/An episode-[episode0001].mp4'
	let current = { ...source, localFileCount: 0, videoCount: 1 }
	let scanJob: 'running' | 'succeeded' | undefined
	let videos = [episode]
	const fetch = renderSourcePage((path, method, init) => {
		switch (`${method} ${path}`) {
			case 'GET sources/42':
				return Response.json(current)
			case 'GET sources/42/videos':
				return Response.json({ videos })
			case 'GET folders':
				return Response.json({ folders: ['Existing Channel'] })
			case 'PUT sources/42/folder': {
				const { folder } = JSON.parse(String(init?.body))
				expect(folder).toBe('Demo Channel')
				current = { ...current, localFolder: folder }
				return Response.json(current)
			}
			case 'GET sources/42/scan':
				return new Response(null, { status: 204 })
			case 'GET sources/42/downloads':
				return Response.json({ jobs: [] })
			case 'POST sources/42/scan': {
				scanJob = 'running'
				return Response.json({ id: 11, status: scanJob, completed: 0, total: 1, failed: 0 }, { status: 202 })
			}
			case 'GET refresh-jobs/11': {
				scanJob = 'succeeded'
				current = { ...current, localFileCount: 1, lastScanAt: '2026-03-04T15:00:00Z' }
				videos = [{ ...episode, localFiles: [{ path: local, size: 2_000 }] }]
				return Response.json({ id: 11, status: scanJob, completed: 1, total: 1, failed: 0 })
			}
			default:
				throw new Error(`Unexpected request ${method} ${path}`)
		}
	}, true)
	const download = (await screen.findByRole('button', { name: `Download ${episode.title}` })) as HTMLButtonElement
	expect(download.disabled).toBe(true)
	fireEvent.click(screen.getByRole('button', { name: 'Actions' }))
	fireEvent.click(await screen.findByRole('menuitem', { name: 'Choose local folder' }))
	const folderModal = within(await screen.findByRole('dialog', { name: 'YouTube folder' }))
	fireEvent.change(folderModal.getByLabelText('Local folder'), { target: { value: 'Demo Channel' } })
	fireEvent.click(folderModal.getByRole('button', { name: 'Save folder' }))
	const scan = await screen.findByRole('button', { name: 'Scan folder' })
	expect(fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
	fireEvent.click(scan)
	expect(await screen.findByRole('progressbar')).toBeTruthy()
	const fileButton = await screen.findByRole('button', { name: `Local files for ${episode.title}` }, { timeout: 3_000 })
	expect(screen.getByText('On disk')).toBeTruthy()
	fireEvent.click(fileButton)
	expect(within(screen.getByRole('list', { name: 'Episode files' })).getByText(local)).toBeTruthy()
	expect(scanJob).toBe('succeeded')
})

test('analyzes an indexed YouTube file and reloads its MediaInfo tags', async () => {
	const fileName = 'An episode-[episode0001].mp4'
	const filePath = `Demo Channel/Season.2026/${fileName}`
	const tags = { videoCodecs: ['H265'], hdr: ['HDR10'], audio: ['fr'], subtitles: ['en'] }
	let saved = false
	let finish: (() => void) | undefined
	const report = new Promise<Response>((resolve) => {
		finish = () => {
			saved = true
			resolve(Response.json({ name: fileName, text: 'YouTube MediaInfo report', saved: true }))
		}
	})
	const fetch = renderSourcePage(
		(path, method, init) => {
			switch (`${method} ${path}`) {
				case 'GET sources/42':
					return Response.json({ ...source, localFolder: 'Demo Channel', localFileCount: 1, videoCount: 1 })
				case 'GET sources/42/videos':
					return Response.json({
						videos: [{ ...episode, localFiles: [{ path: filePath, size: 2_000, mediaInfo: saved ? tags : undefined }] }],
					})
				case 'GET sources/42/scan':
				case 'GET sources/42/media-info/scan':
					return new Response(null, { status: 204 })
				case 'GET sources/42/downloads':
					return Response.json({ jobs: [] })
				case 'POST sources/42/media-info': {
					expect(JSON.parse(String(init?.body))).toEqual({ path: filePath, preferSaved: true })
					return report
				}
				default:
					throw new Error(`Unexpected request ${method} ${path}`)
			}
		},
		true,
		true
	)
	fireEvent.click(await screen.findByRole('button', { name: `Local files for ${episode.title}` }))
	const files = within(screen.getByRole('list', { name: 'Episode files' }))
	fireEvent.click(files.getByRole('button', { name: `MediaInfo for ${fileName}` }))
	const dialog = within(await screen.findByRole('dialog'))
	expect(await dialog.findByText('Analyzing file')).toBeTruthy()
	await act(async () => finish?.())
	expect(await dialog.findByText('YouTube MediaInfo report')).toBeTruthy()
	expect(dialog.queryByRole('button', { name: 'Dolby Vision plot' })).toBeNull()
	fireEvent.click(dialog.getByText('Close', { exact: true }))
	expect(await files.findByText('H265')).toBeTruthy()
	expect(files.getByText('HDR10')).toBeTruthy()
	expect(within(files.getByRole('list', { name: 'Audio languages' })).getByText('FR')).toBeTruthy()
	expect(within(files.getByRole('list', { name: 'Subtitle languages' })).getByText('EN')).toBeTruthy()
	expect(fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
})

test('scans all indexed files or a single YouTube season and shows counted progress', async () => {
	const filePath = 'Demo Channel/Season.2026/An episode-[episode0001].mp4'
	const otherPath = 'Demo Channel/Undated episode-[episode0002].mp4'
	const tags = { videoCodecs: ['H265'], hdr: [], audio: [], subtitles: [] }
	const postedScopes: Array<{ season?: number }> = []
	let job: YouTubeMediaInfoScanJob | undefined
	let saved = false
	renderSourcePage(
		(path, method, init) => {
			switch (`${method} ${path}`) {
				case 'GET sources/42':
					return Response.json({ ...source, localFolder: 'Demo Channel', localFileCount: 2, videoCount: 2 })
				case 'GET sources/42/videos':
					return Response.json({
						videos: [
							{ ...episode, localFiles: [{ path: filePath, size: 2_000, mediaInfo: saved ? tags : undefined }] },
							{
								...episode,
								id: 'episode0002',
								title: 'Undated episode',
								airDate: undefined,
								localFiles: [{ path: otherPath, size: 3_000 }],
							},
						],
					})
				case 'GET sources/42/scan':
				case 'GET sources/42/downloads':
					return new Response(null, { status: 204 })
				case 'POST sources/42/media-info/scan': {
					const scope = JSON.parse(String(init?.body))
					postedScopes.push(scope)
					job = {
						id: postedScopes.length,
						sourceId: 42,
						...scope,
						status: 'running',
						total: 2,
						completed: 1,
						analyzed: 0,
						skipped: 1,
						failed: 0,
					}
					return Response.json(job, { status: 202 })
				}
				case 'GET sources/42/media-info/scan': {
					if (job) {
						saved = true
						return Response.json({ ...job, status: 'succeeded', completed: 2, analyzed: 1 })
					}
					return new Response(null, { status: 204 })
				}
				default:
					throw new Error(`Unexpected request ${method} ${path}`)
			}
		},
		true,
		true
	)
	const channel = await screen.findByRole<HTMLButtonElement>('button', { name: 'Scan MediaInfo for Demo Channel' })
	const season = screen.getByRole<HTMLButtonElement>('button', { name: 'Scan MediaInfo for Season 2026' })
	const undated = screen.getByRole<HTMLButtonElement>('button', { name: 'Scan MediaInfo for Undated' })
	fireEvent.click(season)
	const progress = await screen.findByRole('progressbar', { name: 'YouTube MediaInfo · Season 2026' })
	expect(progress.getAttribute('aria-valuenow')).toBe('1')
	expect(progress.getAttribute('aria-valuemax')).toBe('2')
	expect(channel.disabled).toBe(true)
	expect(undated.disabled).toBe(true)
	expect(await screen.findByText('YouTube MediaInfo · Season 2026 · 1 analyzed · 1 already up to date')).toBeTruthy()
	fireEvent.click(screen.getByRole('button', { name: `Local files for ${episode.title}` }))
	expect(await within(screen.getByRole('list', { name: 'Episode files' })).findByText('H265')).toBeTruthy()
	fireEvent.click(channel)
	expect(await screen.findByText('YouTube MediaInfo · Entire source · 1 analyzed · 1 already up to date')).toBeTruthy()
	fireEvent.click(undated)
	expect(await screen.findByRole('progressbar', { name: 'YouTube MediaInfo · Undated' })).toBeTruthy()
	expect(postedScopes).toEqual([{ season: 2026 }, {}, { season: 0 }])
})

test('recovers active YouTube MediaInfo progress when opening the source', async () => {
	const filePath = 'Demo Channel/Season.2026/An episode-[episode0001].mp4'
	const current = { ...source, localFolder: 'Demo Channel', localFileCount: 1, videoCount: 1 }
	const job = { id: 5, sourceId: 42, season: 2026, total: 1, completed: 0, analyzed: 0, skipped: 0, failed: 0 }
	let polls = 0
	const fetch = renderSourcePage(
		(path) => {
			switch (path) {
				case 'sources/42':
					return Response.json(current)
				case 'sources/42/videos':
					return Response.json({ videos: [{ ...episode, localFiles: [{ path: filePath, size: 2_000 }] }] })
				case 'sources/42/scan':
				case 'sources/42/downloads':
					return new Response(null, { status: 204 })
				case 'sources/42/media-info/scan':
					return Response.json(
						++polls === 1 ? { ...job, status: 'running' } : { ...job, status: 'succeeded', completed: 1, skipped: 1 }
					)
				default:
					throw new Error(`Unexpected request ${path}`)
			}
		},
		true,
		true
	)
	expect(await screen.findByRole('progressbar', { name: 'YouTube MediaInfo · Season 2026' })).toBeTruthy()
	expect(await screen.findByText('YouTube MediaInfo · Season 2026 · 0 analyzed · 1 already up to date')).toBeTruthy()
	expect(fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
})

test('can recreate the assigned folder by saving the same path', async () => {
	const folder = 'Demo Channel/Uploads'
	const current = { ...source, localFolder: folder }
	const fetch = renderSourcePage((path, method, init) => {
		switch (`${method} ${path}`) {
			case 'GET sources/42':
				return Response.json(current)
			case 'GET sources/42/videos':
				return Response.json({ videos: [] })
			case 'GET sources/42/scan':
			case 'GET sources/42/downloads':
				return new Response(null, { status: 204 })
			case 'GET folders':
				return Response.json({ folders: ['Existing Channel'] })
			case 'PUT sources/42/folder': {
				expect(JSON.parse(String(init?.body))).toEqual({ folder })
				return Response.json(current)
			}
			default:
				throw new Error(`Unexpected request ${method} ${path}`)
		}
	}, true)
	fireEvent.click(await screen.findByRole('button', { name: 'Actions' }))
	fireEvent.click(await screen.findByRole('menuitem', { name: 'Change local folder' }))
	const dialog = within(await screen.findByRole('dialog', { name: 'YouTube folder' }))
	expect(dialog.getByLabelText<HTMLInputElement>('Local folder').value).toBe(folder)
	await act(async () => fireEvent.click(dialog.getByRole('button', { name: 'Save folder' })))
	expect(fetch.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(1)
	expect(fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
})

test('queues an individual archived episode without a local file and displays download progress', async () => {
	const current = { ...source, localFolder: 'Demo Channel', localFileCount: 0, videoCount: 1 }
	let downloadPolls = 0
	const fetch = renderSourcePage((path, method) => {
		switch (`${method} ${path}`) {
			case 'GET sources/42':
				return Response.json(current)
			case 'GET sources/42/scan':
				return new Response(null, { status: 204 })
			case 'GET sources/42/downloads':
				return new Response(null, { status: 204 })
			case 'GET sources/42/videos':
				return Response.json({ videos: [episode] })
			case 'POST sources/42/videos/episode0001/download':
				return Response.json({ id: 5, sourceId: 42, videoId: episode.id, status: 'queued' }, { status: 202 })
			case 'GET download-jobs/5': {
				downloadPolls += 1
				return Response.json({
					id: 5,
					sourceId: 42,
					videoId: episode.id,
					status: downloadPolls === 1 ? 'running' : 'failed',
					progress: 35,
					error: downloadPolls > 1 ? 'Could not download the episode.' : undefined,
				})
			}
			default:
				throw new Error(`Unexpected request ${method} ${path}`)
		}
	}, true)
	expect(await screen.findByText('Archived')).toBeTruthy()
	const button = screen.getByRole('button', { name: `Download ${episode.title}` })
	expect(fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
	fireEvent.click(button)
	expect(await screen.findByRole('progressbar', { name: `Downloading ${episode.title}` })).toBeTruthy()
	expect(await screen.findByText('35%', {}, { timeout: 3_000 })).toBeTruthy()
	expect(await screen.findByText('Could not download the episode.', {}, { timeout: 3_000 })).toBeTruthy()
	expect(screen.getByRole('button', { name: `Download ${episode.title}` }).textContent).toContain('Retry download')
})

test('continues polling the same manual download after a scheduled retry', { timeout: 8_000 }, async () => {
	const current = { ...source, localFolder: 'Demo Channel', videoCount: 1 }
	const job = { id: 5, sourceId: 42, videoId: episode.id, maxAttempts: 3 }
	let polls = 0
	let retryAt: string | undefined
	const fetch = renderSourcePage((path, method) => {
		switch (`${method} ${path}`) {
			case 'GET sources/42':
				return Response.json(current)
			case 'GET sources/42/scan':
			case 'GET sources/42/downloads':
				return new Response(null, { status: 204 })
			case 'GET sources/42/videos':
				return Response.json({ videos: [episode] })
			case 'POST sources/42/videos/episode0001/download':
				return Response.json({ ...job, status: 'queued' }, { status: 202 })
			case 'GET download-jobs/5': {
				polls += 1
				if (polls === 1) {
					retryAt = new Date(Date.now() + 1_000).toISOString()
					return Response.json({ ...job, status: 'retrying', attempt: 1, retryAt, error: 'Connection timed out' })
				}
				if (polls === 2) {
					return Response.json({ ...job, status: 'running', attempt: 2, progress: 30 })
				}
				return Response.json({ ...job, status: 'succeeded', attempt: 2 })
			}
			default:
				throw new Error(`Unexpected request ${method} ${path}`)
		}
	}, true)
	fireEvent.click(await screen.findByRole('button', { name: `Download ${episode.title}` }))
	const retry = await screen.findByText('Retry scheduled', {}, { timeout: 3_000 })
	expect(retry.parentElement?.querySelector('time')?.dateTime).toBe(retryAt)
	expect(screen.getByText('Attempt 1 of 3 failed')).toBeTruthy()
	expect(screen.getByText('Connection timed out')).toBeTruthy()
	expect(screen.queryByRole('progressbar', { name: `Downloading ${episode.title}` })).toBeNull()
	expect(screen.queryByRole('button', { name: `Download ${episode.title}` })).toBeNull()
	expect(await screen.findByText('Attempt 2 of 3', {}, { timeout: 3_000 })).toBeTruthy()
	expect(screen.getByRole('progressbar', { name: `Downloading ${episode.title}` })).toBeTruthy()
	expect(await screen.findByText('Downloaded', {}, { timeout: 3_000 })).toBeTruthy()
	expect(polls).toBe(3)
	expect(fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
})

test('redownloads an episode with local files and shows progress and failures beside them', async () => {
	const filePath = 'Demo Channel/Season.2026/Existing.mkv'
	const job = { id: 22, sourceId: 42, videoId: episode.id }
	const fetch = renderSourcePage((path, method) => {
		switch (`${method} ${path}`) {
			case 'GET sources/42':
				return Response.json({ ...source, localFolder: 'Demo Channel', videoCount: 1, localFileCount: 1 })
			case 'GET sources/42/scan':
			case 'GET sources/42/downloads':
				return new Response(null, { status: 204 })
			case 'GET sources/42/videos':
				return Response.json({ videos: [{ ...episode, localFiles: [{ path: filePath, size: 2_000 }] }] })
			case 'POST sources/42/videos/episode0001/download?redownload=1':
				return Response.json({ ...job, status: 'running', progress: 35 }, { status: 202 })
			case 'GET download-jobs/22':
				return Response.json({ ...job, status: 'failed', error: 'Could not download another copy.' })
			default:
				throw new Error(`Unexpected request ${method} ${path}`)
		}
	}, true)
	fireEvent.click(await screen.findByRole('button', { name: `Local files for ${episode.title}` }))
	fireEvent.click(screen.getByRole('button', { name: `Re-download ${episode.title}` }))
	expect(await screen.findByText('35%')).toBeTruthy()
	expect(within(screen.getByRole('list', { name: 'Episode files' })).getByText(filePath)).toBeTruthy()
	expect(await screen.findByText('Could not download another copy.')).toBeTruthy()
	expect(screen.getByRole('button', { name: `Re-download ${episode.title}` }).textContent).toBe('Retry download')
	expect(fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
	const [request] = fetch.mock.calls.find(([, init]) => init?.method === 'POST') ?? []
	expect(new URL(String(request)).searchParams.get('redownload')).toBe('1')
})

test('confirms and deletes only the selected indexed file and lets the episode be downloaded again', async () => {
	const first = 'Demo Channel/Season.2026/Épisode #1 & copie+.mkv'
	const second = 'Demo Channel/Season.2026/Other copy.mkv'
	const deleted: string[] = []
	let localFiles: NonNullable<YouTubeVideo['localFiles']> = []
	renderSourcePage((path, method) => {
		if (method === 'DELETE' && path.startsWith('sources/42/files?')) {
			const selected = new URLSearchParams(path.split('?')[1]).get('path') ?? ''
			deleted.push(selected)
			localFiles = localFiles.filter(({ path }) => path !== selected)
			return new Response(null, { status: 204 })
		}
		switch (`${method} ${path}`) {
			case 'GET sources/42':
				return Response.json({ ...source, localFolder: 'Demo Channel', videoCount: 1, localFileCount: localFiles.length })
			case 'GET sources/42/scan':
			case 'GET sources/42/downloads':
				return new Response(null, { status: 204 })
			case 'GET sources/42/videos':
				return Response.json({ videos: [{ ...episode, localFiles }] })
			case 'POST sources/42/videos/episode0001/download': {
				localFiles = [first, second].map((path) => ({ path, size: 2_000 }))
				return Response.json({ id: 23, sourceId: 42, videoId: episode.id, status: 'succeeded' }, { status: 202 })
			}
			default:
				throw new Error(`Unexpected request ${method} ${path}`)
		}
	}, true)
	fireEvent.click(await screen.findByRole('button', { name: `Download ${episode.title}` }))
	fireEvent.click(await screen.findByRole('button', { name: `Local files for ${episode.title}` }))
	fireEvent.click(screen.getByRole('button', { name: `Delete ${first}` }))
	let confirmation = within(await screen.findByRole('dialog', { name: 'Delete YouTube file' }))
	expect(confirmation.getByText(first)).toBeTruthy()
	fireEvent.click(confirmation.getByRole('button', { name: 'Cancel' }))
	expect(deleted).toEqual([])
	fireEvent.click(await screen.findByRole('button', { name: `Delete ${first}` }))
	confirmation = within(await screen.findByRole('dialog', { name: 'Delete YouTube file' }))
	fireEvent.click(confirmation.getByRole('button', { name: 'Delete file' }))
	expect(await screen.findByText('1 file')).toBeTruthy()
	expect(screen.queryByText(first)).toBeNull()
	expect(screen.getByText(second)).toBeTruthy()
	expect(deleted).toEqual([first])
	fireEvent.click(screen.getByRole('button', { name: `Delete ${second}` }))
	confirmation = within(await screen.findByRole('dialog', { name: 'Delete YouTube file' }))
	fireEvent.click(confirmation.getByRole('button', { name: 'Delete file' }))
	expect(await screen.findByRole('button', { name: `Download ${episode.title}` })).toBeTruthy()
	expect(screen.queryByText('Downloaded')).toBeNull()
	expect(screen.queryByRole('list', { name: 'Episode files' })).toBeNull()
	expect(deleted).toEqual([first, second])
})

test('resumes an active download on the episode page and reloads the file inventory on completion', async () => {
	const current = { ...source, localFolder: 'Demo Channel', localFileCount: 0, videoCount: 1 }
	const job = { id: 8, sourceId: 42, videoId: episode.id }
	let downloaded = false
	const fetch = renderSourcePage((path, method) => {
		switch (`${method} ${path}`) {
			case 'GET sources/42':
				return Response.json(current)
			case 'GET sources/42/scan':
				return new Response(null, { status: 204 })
			case 'GET sources/42/videos':
				return Response.json({
					videos: downloaded
						? [
								{
									...episode,
									localFiles: [{ path: 'Demo Channel/episode-[episode0001].mp4', size: 2_000 }],
								},
							]
						: [episode],
				})
			case 'GET sources/42/downloads':
				return Response.json({ jobs: [{ ...job, status: 'running', phase: 'postprocess' }] })
			case 'GET download-jobs/8': {
				downloaded = true
				return Response.json({ ...job, status: 'succeeded', progress: 100 })
			}
			default:
				throw new Error(`Unexpected request ${method} ${path}`)
		}
	}, true)
	expect(await screen.findByText('Processing')).toBeTruthy()
	expect(screen.getByRole('progressbar', { name: `Downloading ${episode.title}` })).toBeTruthy()
	expect(await screen.findByText('On disk', {}, { timeout: 3_000 })).toBeTruthy()
	expect(fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
})

test('ignores a stale resume result after a newer manual download finishes', async () => {
	const current = { ...source, localFolder: 'Demo Channel', localFileCount: 0, videoCount: 1 }
	let resume: ((response: Response) => void) | undefined
	const fetch = renderSourcePage((path, method) => {
		switch (`${method} ${path}`) {
			case 'GET sources/42':
				return Response.json(current)
			case 'GET sources/42/scan':
				return new Response(null, { status: 204 })
			case 'GET sources/42/videos':
				return Response.json({ videos: [episode] })
			case 'GET sources/42/downloads':
				return new Promise((resolve) => {
					resume = resolve
				})
			case 'POST sources/42/videos/episode0001/download':
				return Response.json({ id: 9, sourceId: 42, videoId: episode.id, status: 'succeeded', progress: 100 }, { status: 202 })
			default:
				throw new Error(`Unexpected request ${method} ${path}`)
		}
	}, true)
	fireEvent.click(await screen.findByRole('button', { name: `Download ${episode.title}` }))
	expect(await screen.findByText('Downloaded')).toBeTruthy()
	expect(resume).toBeTypeOf('function')
	await act(() => {
		resume?.(Response.json({ jobs: [{ id: 8, sourceId: 42, videoId: episode.id, status: 'running', progress: 31 }] }))
		return Promise.resolve()
	})
	expect(screen.getByText('Downloaded')).toBeTruthy()
	expect(screen.queryByRole('progressbar')).toBeNull()
	expect(fetch.mock.calls.some(([input]) => String(input).includes('download-jobs/8'))).toBe(false)
})

test('verifies a paused source on demand and reloads the episode table when it finishes', async () => {
	let checked = false
	const fetch = renderSourcePage((path, method) => {
		switch (`${method} ${path}`) {
			case 'GET sources/42':
				return Response.json(checked ? { ...source, lastSuccessfulAt: '2026-03-04T15:00:00Z', videoCount: 1 } : source)
			case 'GET sources/42/videos':
				return Response.json({ videos: checked ? [episode] : [] })
			case 'POST sources/42/verify':
				return Response.json({ id: 8, sourceId: 42, status: 'queued' }, { status: 202 })
			case 'GET jobs/8': {
				checked = true
				return Response.json({ id: 8, sourceId: 42, status: 'succeeded' })
			}
			default:
				throw new Error(`Unexpected request ${method} ${path}`)
		}
	})
	expect(await screen.findByText('Verify this source to discover episodes.')).toBeTruthy()
	expect(fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
	fireEvent.click(screen.getByRole('button', { name: 'Verify' }))
	expect(await screen.findByRole('progressbar', { name: 'Verification queued' })).toBeTruthy()
	expect(await screen.findByRole('link', { name: episode.title }, { timeout: 3_000 })).toBeTruthy()
	expect(screen.queryByRole('progressbar')).toBeNull()
	expect(screen.getByText('Paused')).toBeTruthy()
	expect(screen.getByText('Archived')).toBeTruthy()
})
