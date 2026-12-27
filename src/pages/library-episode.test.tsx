import type { MediaEpisode, MediaTitleDetail } from '@/types/library-media'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import { LibraryEpisodePage } from './library-episode.tsx'

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
})

const first: MediaEpisode = {
	id: 42,
	season: 2,
	number: 3,
	title: 'Signal Fire',
	airDate: '2025-01-14',
	localStatus: 'absent',
	torrentStatus: 'downloading',
	torrentEvidenceStale: true,
	files: [],
	torrents: [{ hash: 'd'.repeat(40), name: 'Harbor Lights S02E03', index: 0, progress: 0.68, priority: 1, evidence: 'path' }],
}
const second: MediaEpisode = { ...first, id: 43, number: 4, title: 'After the Storm', torrentStatus: 'none', torrents: [] }
const detail: MediaTitleDetail = {
	title: {
		key: 'harbor-lights',
		kind: 'show',
		title: 'Harbor Lights',
		year: 2024,
		folder: 'Harbor Lights',
		matchStatus: 'matched',
		metadata: { id: 8, title: 'Harbor Lights', year: 2024, slug: null, aliases: [] },
		localStatus: 'partial',
		torrentStatus: 'none',
		fileCount: 0,
	},
	files: [],
	episodes: [first, second],
}

function renderEpisode(id: string) {
	const read = vi.fn<typeof fetch>().mockImplementation(() => Promise.resolve(Response.json(detail)))
	vi.stubGlobal('fetch', read)
	render(
		<MemoryRouter initialEntries={[`/library/tv/harbor-lights/episodes/${id}`]}>
			<Routes>
				<Route element={<LibraryEpisodePage />} path="/library/tv/:key/episodes/:episodeId" />
			</Routes>
		</MemoryRouter>
	)
	return read
}

test('opens the exact indexed episode and preserves the season spotlight link', async () => {
	const read = renderEpisode('42')
	const heading = await screen.findByRole('heading', { name: 'Signal Fire' })
	const hero = within(heading.closest('header') as HTMLElement)
	expect(read.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(['/api/library/v1/media/titles/harbor-lights'])
	expect(hero.getByRole('link', { name: 'Harbor Lights' }).getAttribute('href')).toBe('/library/tv/harbor-lights?episode=42')
	expect(hero.getByRole('button', { name: 'Find torrents for Harbor Lights S02E03' })).toBeTruthy()
	expect(screen.getByText('No local files for this episode.')).toBeTruthy()
	const progress = screen.getByRole('progressbar', { name: 'Last known file completion for Harbor Lights S02E03' })
	expect(progress.getAttribute('aria-valuenow')).toBe('68')
	fireEvent.click(screen.getByRole('link', { name: 'S02E04 After the Storm' }))
	await screen.findByRole('heading', { name: 'After the Storm' })
	expect(screen.getByRole('button', { name: 'Find torrents for Harbor Lights S02E04' })).toBeTruthy()
})

test('does not request the show for a malformed episode identifier', () => {
	const read = renderEpisode('invalid')
	expect(screen.getByRole('heading', { name: 'Episode unavailable' })).toBeTruthy()
	expect(read).not.toHaveBeenCalled()
})
