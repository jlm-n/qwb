import { getPosterHue } from '@/lib/posterPalette'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { MediaArtworkHeader } from './MediaArtworkHeader.tsx'

vi.mock('@/lib/posterPalette', () => ({ getPosterHue: vi.fn() }))
afterEach(() => {
	cleanup()
	vi.resetAllMocks()
})

test('uses the current poster and clears the tint for unavailable artwork', async () => {
	let completeOldPoster: (hue: number | null) => void = () => undefined
	const oldPoster = new Promise<number | null>((resolve) => {
		completeOldPoster = resolve
	})
	vi.mocked(getPosterHue).mockReturnValueOnce(oldPoster).mockResolvedValueOnce(0).mockResolvedValueOnce(null)
	const view = (poster: string) => (
		<MediaArtworkHeader poster={poster} className="">
			<h1>Media details</h1>
		</MediaArtworkHeader>
	)
	const { rerender } = render(view('/old.jpg'))
	const header = screen.getByRole('banner')
	expect(header.hasAttribute('data-media-artwork')).toBe(false)

	await act(async () => rerender(view('/red.jpg')))
	expect(header.style.getPropertyValue('--qwb-media-hue')).toBe('0')
	expect(header.querySelector('img')?.getAttribute('src')).toBe('/red.jpg')

	await act(async () => completeOldPoster(195))
	expect(header.style.getPropertyValue('--qwb-media-hue')).toBe('0')

	await act(async () => rerender(view('/unavailable.jpg')))
	expect(header.hasAttribute('data-media-artwork')).toBe(false)
	expect(header.querySelector('img')).toBeNull()
})
