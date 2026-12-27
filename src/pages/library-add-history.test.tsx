import type { TorrentAddJob, TorrentAddJobsResponse } from '@/types/library-acquisition'
import { cleanup, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import { LibraryAddHistoryPage } from './library-add-history.tsx'

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
	localStorage.clear()
})

test('displays a compact failure icon while retaining the details and action', async () => {
	const job: TorrentAddJob = {
		id: 'movie-add',
		hash: 'a'.repeat(40),
		name: 'Movie release',
		kind: 'media',
		state: 'failed',
		savePath: '/downloads/movie',
		message: 'Could not verify the torrent.',
		createdAt: null,
		updatedAt: null,
		actions: ['retry'],
	}
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>().mockResolvedValue(Response.json({ jobs: [job], refreshing: false } satisfies TorrentAddJobsResponse))
	)
	render(
		<MemoryRouter>
			<LibraryAddHistoryPage />
		</MemoryRouter>
	)
	const table = within(await screen.findByRole('grid', { name: 'Torrent add history' }))
	const label = await table.findByText('Failed')
	expect(label.classList.contains('sr-only')).toBe(true)
	expect(label.closest('.text-danger-700')).toBeTruthy()
	expect(table.getByText(job.message).getAttribute('title')).toBe(job.message)
	expect(table.getByRole('button', { name: `Retry verification for ${job.name}` })).toBeTruthy()
})
