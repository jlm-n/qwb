import type { DownloadQueueJob, DownloadQueueSnapshot } from '@/api/downloadQueue'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import { DownloadsPage } from './downloads.tsx'

const { useSession } = vi.hoisted(() => ({ useSession: vi.fn() }))
vi.mock('@/lib/authClient', () => ({ authClient: { useSession } }))

const date = '2026-03-01T10:00:00Z'
const queued: DownloadQueueJob = {
	id: 1,
	provider: 'youtube',
	sourceKey: '42',
	itemId: 'QueuedClip1',
	title: 'Queued episode',
	sourceTitle: 'Field Notes',
	status: 'queued',
	attempt: 0,
	maxAttempts: 3,
	createdAt: date,
	updatedAt: date,
}
const running: DownloadQueueJob = { ...queued, id: 2, title: 'Current episode', status: 'running', progress: 40, attempt: 1 }
const retry: DownloadQueueJob = {
	...queued,
	id: 3,
	title: 'Waiting episode',
	status: 'retrying',
	attempt: 2,
	automatic: true,
	retryAt: '2026-03-01T10:05:00Z',
	error: 'Temporary connection error',
}
const failed: DownloadQueueJob = { ...queued, id: 4, title: 'Failed episode', status: 'failed', attempt: 3, error: 'Network error' }

function renderQueue(fakeFetch: ReturnType<typeof vi.fn<typeof fetch>>, role = 'admin') {
	useSession.mockReturnValue({ data: { user: { role } } })
	vi.stubGlobal('fetch', fakeFetch)
	render(
		<MemoryRouter>
			<DownloadsPage />
		</MemoryRouter>
	)
}

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
	localStorage.clear()
})

test('shows queue progress, retry evidence and the linked source', async () => {
	renderQueue(
		vi
			.fn<typeof fetch>()
			.mockImplementation(async () =>
				Response.json({ available: true, paused: false, jobs: [queued, running, retry, failed] } satisfies DownloadQueueSnapshot)
			)
	)
	expect(await screen.findByText('Waiting episode')).toBeTruthy()
	expect(screen.getByText('Retry scheduled')).toBeTruthy()
	expect(screen.getByText('Temporary connection error')).toBeTruthy()
	expect(screen.getByText('2 of 3')).toBeTruthy()
	const progress = screen.getByRole('progressbar', { name: 'Downloading Current episode' })
	expect(progress.getAttribute('aria-valuenow')).toBe('40')
	expect(screen.getAllByRole('link', { name: 'Field Notes' })[0].getAttribute('href')).toBe('/library/youtube/42')
	expect(screen.queryByText('Failed episode')).toBeNull()
	fireEvent.click(screen.getByRole('button', { name: 'History 1' }))
	expect(screen.getByRole('button', { name: 'Retry Failed episode' })).toBeTruthy()
	expect(screen.queryByText('Waiting episode')).toBeNull()
})

test('persists pause and sends cancel and retry actions to the queue API', async () => {
	let paused = false
	let job = queued
	const fakeFetch = vi.fn<typeof fetch>().mockImplementation((input, options) => {
		const path = new URL(String(input)).pathname
		if (path.endsWith('/cancel')) {
			job = { ...job, status: 'cancelled' }
			return Promise.resolve(Response.json(job))
		}
		if (path.endsWith('/retry')) {
			job = { ...job, id: 5, status: 'queued' }
			return Promise.resolve(Response.json(job))
		}
		if (options?.method === 'PATCH') {
			paused = JSON.parse(String(options.body)).paused
		}
		return Promise.resolve(Response.json({ available: true, paused, jobs: [job] } satisfies DownloadQueueSnapshot))
	})
	renderQueue(fakeFetch)
	fireEvent.click(await screen.findByRole('button', { name: 'Pause queue' }))
	expect(await screen.findByRole('button', { name: 'Resume queue' })).toBeTruthy()
	expect(screen.getByText('Queue paused. Downloads already running can finish.')).toBeTruthy()
	fireEvent.click(screen.getByRole('button', { name: 'Cancel Queued episode' }))
	fireEvent.click(await screen.findByRole('button', { name: 'History 1' }))
	fireEvent.click(screen.getByRole('button', { name: 'Retry Queued episode' }))
	fireEvent.click(await screen.findByRole('button', { name: 'Active 1' }))
	expect(screen.getByRole('button', { name: 'Cancel Queued episode' })).toBeTruthy()
	expect(
		fakeFetch.mock.calls
			.filter(([, options]) => options?.method !== 'GET')
			.map(([input, options]) => [String(input), options?.method, options?.body])
	).toEqual([
		[expect.stringContaining('/api/downloads/v1/queue'), 'PATCH', '{"paused":true}'],
		[expect.stringContaining('/api/downloads/v1/jobs/1/cancel'), 'POST', undefined],
		[expect.stringContaining('/api/downloads/v1/jobs/1/retry'), 'POST', undefined],
	])
})

test('gives members a read-only queue', async () => {
	renderQueue(
		vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ available: true, paused: false, jobs: [queued] })),
		'member'
	)
	expect(await screen.findByText('Queued episode')).toBeTruthy()
	expect(screen.queryByRole('button', { name: 'Pause queue' })).toBeNull()
	expect(screen.queryByRole('button', { name: 'Cancel Queued episode' })).toBeNull()
})
