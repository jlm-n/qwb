import type { TrackerReleasePriority } from '@/lib/trackerReleasePriority'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { TrackerPriorityScore } from './TrackerPriorityScore.tsx'

afterEach(cleanup)

test('explains signed TRaSH adjustments and closes the score popover with Escape', async () => {
	const priority: TrackerReleasePriority = {
		total: 0,
		rawTotal: -63,
		group: { name: 'Group', format: 'WEB Scene', profile: 'shows', points: 12 },
		source: { label: 'WEB-DL', points: 14 },
		video: { codecs: ['h265'], formats: [], points: 6 },
		crossSeed: { count: 2, points: 8 },
		subtitles: { french: true, english: true, known: true, points: 12 },
		customFormats: [
			{ name: 'Upscaled', category: 'unwanted', score: -10_000, points: -100 },
			{ name: 'x265 (no HDR/DV)', category: 'golden-rule', score: -10_000, points: -20 },
			{ name: 'Repack3', category: 'repack', score: 7, points: 5 },
		],
	}
	render(<TrackerPriorityScore priority={priority} releaseName="Fixture release" />)
	const trigger = screen.getByRole('button', { name: 'Priority score 0 out of 100 for Fixture release' })
	fireEvent.click(trigger)
	const popover = await screen.findByLabelText('Priority score breakdown')
	const breakdown = within(popover)
	expect(breakdown.getByText('Group · WEB Scene · Sonarr')).toBeTruthy()
	expect(breakdown.getByText('TRaSH custom formats')).toBeTruthy()
	expect(breakdown.getByText('Upscaled')).toBeTruthy()
	expect(breakdown.getByText((text) => text.startsWith('Unwanted · TRaSH score'))).toBeTruthy()
	expect(breakdown.getByText('-100')).toBeTruthy()
	expect(breakdown.getByText('x265 (no HDR/DV)')).toBeTruthy()
	expect(breakdown.getByText((text) => text.startsWith('Golden Rule · TRaSH score'))).toBeTruthy()
	expect(breakdown.getByText('-20')).toBeTruthy()
	expect(breakdown.getByText('Repack3')).toBeTruthy()
	expect(breakdown.getByText('+5')).toBeTruthy()
	expect(breakdown.getByText('-63 before limiting to 0–100')).toBeTruthy()

	fireEvent.keyDown(popover, { key: 'Escape' })
	await waitFor(() => expect(screen.queryByLabelText('Priority score breakdown')).toBeNull())
	expect(trigger.getAttribute('aria-expanded')).toBe('false')
})
