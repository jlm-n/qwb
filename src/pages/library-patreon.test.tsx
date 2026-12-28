import type { DownloadQueueJob } from '@/api/downloadQueue'
import type { PatreonPost, PatreonSource } from '@/api/patreon'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import { LibraryPatreonPage, LibraryPatreonSourcePage } from './library-patreon.tsx'

const { useSession } = vi.hoisted(() => ({ useSession: vi.fn() }))
vi.mock('@/lib/authClient', () => ({ authClient: { useSession } }))

const capabilities = { available: true, verificationAvailable: true, downloadAvailable: true }
const creator: PatreonSource = {
	id: 42,
	url: 'https://www.patreon.com/c/fictional/posts',
	label: 'Field recordings',
	folder: 'Field recordings',
	paused: true,
	limit: 10,
	intervalSeconds: 0,
}
const post: PatreonPost = {
	id: '123450',
	title: 'The archive',
	url: 'https://www.patreon.com/posts/123450',
	airDate: '2026-03-12',
	downloaded: false,
}
const queued: DownloadQueueJob = {
	id: 9,
	provider: 'patreon',
	sourceKey: '42',
	itemId: post.id,
	title: post.title,
	sourceTitle: creator.label,
	status: 'queued',
	attempt: 0,
	maxAttempts: 3,
	createdAt: '2026-03-12T10:00:00Z',
	updatedAt: '2026-03-12T10:00:00Z',
}

function renderPatreon(start: string, handler: (path: string, method: string, body?: RequestInit['body']) => Response, role = 'admin') {
	useSession.mockReturnValue({ data: { user: { role } } })
	const fetch = vi.fn<typeof window.fetch>().mockImplementation((input, options) => {
		const path = new URL(String(input)).pathname
		return Promise.resolve(handler(path, options?.method ?? 'GET', options?.body))
	})
	vi.stubGlobal('fetch', fetch)
	render(
		<MemoryRouter initialEntries={[start]}>
			<Routes>
				<Route path="/library/patreon" element={<LibraryPatreonPage />} />
				<Route path="/library/patreon/:id" element={<LibraryPatreonSourcePage />} />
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

test('shows an unavailable state when Patreon is disabled', async () => {
	const fetch = renderPatreon('/library/patreon', () => new Response(null, { status: 404 }))
	expect(await screen.findByText('Patreon is unavailable.', { exact: false })).toBeTruthy()
	expect(screen.queryByRole('button', { name: 'Add source' })).toBeNull()
	expect(fetch).toHaveBeenCalledTimes(1)
})

test('creates a paused Patreon source and opens its catalog', async () => {
	let submitted: unknown
	renderPatreon('/library/patreon', (path, method, body) => {
		switch (`${method} ${path}`) {
			case 'GET /api/patreon/v1/status':
				return Response.json(capabilities)
			case 'GET /api/patreon/v1/sources':
				return Response.json({ sources: [] })
			case 'POST /api/patreon/v1/sources': {
				submitted = JSON.parse(String(body))
				return Response.json(creator, { status: 201 })
			}
			case 'GET /api/patreon/v1/sources/42':
				return Response.json(creator)
			case 'GET /api/patreon/v1/sources/42/posts':
				return Response.json({ posts: [] })
			case 'GET /api/downloads/v1/queue':
				return Response.json({ available: true, paused: false, jobs: [] })
			default:
				throw new Error(`Unexpected request ${method} ${path}`)
		}
	})
	fireEvent.click(await screen.findByRole('button', { name: 'Add source' }))
	fireEvent.change(await screen.findByLabelText('Patreon URL'), { target: { value: creator.url } })
	fireEvent.change(screen.getByLabelText('Label'), { target: { value: creator.label } })
	fireEvent.change(screen.getByLabelText('Download folder'), { target: { value: creator.folder } })
	fireEvent.click(screen.getByRole('dialog').querySelector('button[type="submit"]') as HTMLButtonElement)
	expect(await screen.findByRole('heading', { name: creator.label })).toBeTruthy()
	expect(submitted).toEqual({
		url: creator.url,
		folder: creator.folder,
		label: creator.label,
		paused: true,
		limit: 10,
		intervalSeconds: 0,
	})
})

test('refreshes the catalog and hands the post to the shared download queue', async () => {
	let refreshed = false
	let submitted = false
	renderPatreon('/library/patreon/42', (path, method) => {
		switch (`${method} ${path}`) {
			case 'GET /api/patreon/v1/status':
				return Response.json(capabilities)
			case 'GET /api/patreon/v1/sources/42':
				return Response.json(refreshed ? { ...creator, lastCheckedAt: queued.createdAt, refreshStatus: 'succeeded' } : creator)
			case 'POST /api/patreon/v1/sources/42/refresh': {
				refreshed = true
				return Response.json({ ...creator, refreshing: true, refreshStatus: 'queued' }, { status: 202 })
			}
			case 'GET /api/patreon/v1/sources/42/posts':
				return Response.json({ posts: refreshed ? [post] : [] })
			case 'POST /api/patreon/v1/sources/42/posts/123450/download': {
				submitted = true
				return Response.json(queued, { status: 202 })
			}
			case 'GET /api/downloads/v1/queue':
				return Response.json({
					available: true,
					paused: false,
					jobs: submitted ? [{ ...queued, status: 'running', progress: 35 }] : [],
				})
			default:
				throw new Error(`Unexpected request ${method} ${path}`)
		}
	})
	expect(await screen.findByText('Refresh the source to discover posts.')).toBeTruthy()
	fireEvent.click(screen.getByRole('button', { name: 'Refresh posts' }))
	fireEvent.click(await screen.findByRole('button', { name: `Download ${post.title}` }))
	const progress = await screen.findByRole('progressbar', { name: `Downloading ${post.title}` })
	expect(progress.getAttribute('aria-valuenow')).toBe('35')
	expect(screen.getByRole('link', { name: 'Downloads' }).getAttribute('href')).toBe('/downloads')
})
