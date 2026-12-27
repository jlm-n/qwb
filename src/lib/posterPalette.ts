const sampleSize = 40
const hueStep = 15
const hueCount = 360 / hueStep
const cacheLimit = 64
const imageTimeout = 8_000
const cachedHues = new Map<string, Promise<number | null>>()

function hueSector(red: number, green: number, blue: number, max: number, chroma: number) {
	if (max === red) {
		return (green - blue) / chroma
	}
	if (max === green) {
		return 2 + (blue - red) / chroma
	}
	return 4 + (red - green) / chroma
}

function posterSceneWeight(pixel: number, width: number | undefined, height: number) {
	if (width === undefined || width < 2 || height < 2) {
		return 1
	}
	// The upper and outer areas contribute more to the backdrop than a saturated foreground subject.
	const top = 1 - Math.floor(pixel / width) / (height - 1)
	const edge = Math.abs((pixel % width) / (width - 1) - 0.5)
	return 1 + 9 * top ** 3 + 4 * edge ** 2
}

export function dominantPosterHue(pixels: Uint8ClampedArray, width?: number): number | null {
	const weights = new Float32Array(hueCount)
	const count = pixels.length / 4
	const height = width ? Math.ceil(count / width) : 1
	let coloredPixels = 0

	for (let offset = 0; offset + 3 < pixels.length; offset += 4) {
		if (pixels[offset + 3] < 192) {
			continue
		}
		const red = pixels[offset] / 255
		const green = pixels[offset + 1] / 255
		const blue = pixels[offset + 2] / 255
		const max = Math.max(red, green, blue)
		const min = Math.min(red, green, blue)
		const chroma = max - min
		const lightness = (max + min) / 2
		if (chroma < 0.1 || lightness < 0.13 || lightness > 0.85) {
			continue
		}
		if (chroma / (1 - Math.abs(2 * lightness - 1)) < 0.24) {
			continue
		}

		const hue = (hueSector(red, green, blue, max, chroma) * 60 + 360) % 360
		const sceneWeight = posterSceneWeight(offset / 4, width, height)
		weights[Math.round(hue / hueStep) % hueCount] += chroma * (0.25 + Math.min(lightness, 1 - lightness)) * sceneWeight
		coloredPixels++
	}

	if (coloredPixels === 0 || coloredPixels < count * 0.04) {
		return null
	}

	let dominant = 0
	let highestWeight = 0
	for (let index = 0; index < hueCount; index++) {
		const neighbors = weights[(index + hueCount - 1) % hueCount] + weights[(index + 1) % hueCount]
		const weight = weights[index] + neighbors * 0.4
		if (weight > highestWeight) {
			highestWeight = weight
			dominant = index
		}
	}
	return dominant * hueStep
}

function readPosterHue(url: string): Promise<number | null | undefined> {
	return new Promise((resolve) => {
		const image = new Image()
		image.crossOrigin = 'anonymous'
		image.referrerPolicy = 'no-referrer'
		image.decoding = 'async'

		function finish(hue?: number | null) {
			window.clearTimeout(timeout)
			image.onload = null
			image.onerror = null
			resolve(hue)
		}

		const timeout = window.setTimeout(() => {
			finish()
			image.removeAttribute('src')
		}, imageTimeout)
		image.onerror = () => finish()
		image.onload = () => {
			try {
				const canvas = document.createElement('canvas')
				canvas.width = sampleSize
				canvas.height = sampleSize
				const context = canvas.getContext('2d')
				if (!context) {
					return finish()
				}
				context.drawImage(image, 0, 0, sampleSize, sampleSize)
				finish(dominantPosterHue(context.getImageData(0, 0, sampleSize, sampleSize).data, sampleSize))
			} catch {
				finish()
			}
		}
		image.src = url
	})
}

export function getPosterHue(posterURL: string | null | undefined): Promise<number | null> {
	if (!posterURL?.trim() || typeof document === 'undefined') {
		return Promise.resolve(null)
	}
	let url: URL
	try {
		url = new URL(posterURL, document.baseURI)
	} catch {
		return Promise.resolve(null)
	}
	if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) {
		return Promise.resolve(null)
	}

	const key = url.href
	const cached = cachedHues.get(key)
	if (cached) {
		cachedHues.delete(key)
		cachedHues.set(key, cached)
		return cached
	}

	const request = readPosterHue(key)
		.catch(() => undefined)
		.then((hue) => {
			if (hue === undefined && cachedHues.get(key) === request) {
				cachedHues.delete(key)
			}
			return hue ?? null
		})
	cachedHues.set(key, request)
	if (cachedHues.size > cacheLimit) {
		const oldest = cachedHues.keys().next()
		if (!oldest.done) {
			cachedHues.delete(oldest.value)
		}
	}
	return request
}
