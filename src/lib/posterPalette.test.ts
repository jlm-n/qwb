import { afterEach, expect, test, vi } from 'vitest'
import { dominantPosterHue, getPosterHue } from './posterPalette.ts'

function pixels(...patches: [number, [number, number, number, number]][]) {
	return new Uint8ClampedArray(patches.flatMap(([count, color]) => Array.from({ length: count }, () => color).flat()))
}

afterEach(() => {
	vi.unstubAllGlobals()
})

test('picks the dominant poster color over neutrals, transparency and accent details', () => {
	expect(
		dominantPosterHue(pixels([30, [124, 125, 126, 255]], [25, [242, 10, 40, 0]], [20, [64, 127, 190, 255]], [5, [182, 38, 48, 255]]))
	).toBe(210)
})

test('uses the neutral theme when the poster only has a tiny color detail', () => {
	expect(dominantPosterHue(pixels([49, [24, 24, 24, 255]], [50, [249, 249, 249, 255]], [1, [255, 0, 0, 255]]))).toBeNull()
})

test('coalesces anonymous image requests and allows retry after a load failure', async () => {
	const images: FailedImage[] = []
	class FailedImage {
		crossOrigin = ''
		onerror: (() => void) | null = null

		constructor() {
			images.push(this)
		}
	}
	vi.stubGlobal('Image', FailedImage)
	const url = 'https://artwork.example/retry-poster.jpg'
	const first = getPosterHue(url)
	expect(getPosterHue(url)).toBe(first)
	expect(images).toHaveLength(1)
	expect(images[0].crossOrigin).toBe('anonymous')
	images[0].onerror?.()
	await expect(first).resolves.toBeNull()

	const retry = getPosterHue(url)
	expect(images).toHaveLength(2)
	images[1].onerror?.()
	await expect(retry).resolves.toBeNull()
})
