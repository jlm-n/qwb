import type { MediaHdrPlotFormat, MediaHdrPlotResult, MediaInfoResult, MediaInfoTarget } from '@/types/media-info'
import { qwbFetch } from './qwbFetch.ts'

async function requestMediaInfo(path: string, value: object, signal: AbortSignal, fallback: string) {
	const url = new URL(`api/library/v1/mediainfo${path}`, document.baseURI)
	const response = await qwbFetch(url, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(value),
		signal,
		credentials: 'same-origin',
		cache: 'no-store',
	})
	const result = response.headers.get('content-type')?.includes('application/json') ? await response.json() : null
	if (!response.ok || typeof result?.name !== 'string') {
		throw new Error(typeof result?.error === 'string' ? result.error : fallback)
	}
	return result
}

export async function readMediaInfo(target: MediaInfoTarget, signal: AbortSignal, preferSaved = true): Promise<MediaInfoResult> {
	const fallback = 'Could not read MediaInfo for this file.'
	const result = await requestMediaInfo('', { ...target, preferSaved }, signal, fallback)
	if (typeof result.text !== 'string') {
		throw new Error(fallback)
	}
	return { name: result.name, text: result.text, saved: result.saved === true ? true : undefined }
}

export async function readMediaHdrPlot(
	target: MediaInfoTarget,
	format: MediaHdrPlotFormat,
	signal: AbortSignal
): Promise<MediaHdrPlotResult> {
	const fallback = 'Could not generate an HDR plot for this file.'
	const result = await requestMediaInfo('/plot', { ...target, format }, signal, fallback)
	if (result.format !== format || typeof result.png !== 'string' || !result.png) {
		throw new Error(fallback)
	}
	return { name: result.name, format, png: result.png }
}
