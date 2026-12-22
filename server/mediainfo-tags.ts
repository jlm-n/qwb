import type { MediaInfoTags } from '../src/types/media-info.ts'
import { MediaCatalogError } from './media-catalog.ts'

const CODEC_LABELS = new Map([
	['AVC', 'H264'],
	['HEVC', 'H265'],
	['VVC', 'H266'],
	['AV1', 'AV1'],
	['MPEG VIDEO', 'MPEG-2'],
	['MPEG-4 VISUAL', 'MPEG-4'],
])
const DISPLAY_CODEC = /^[\p{L}\p{N}][\p{L}\p{N}.+ -]{0,24}$/u
const DOLBY_VISION = /dolby vision|\b(?:dvhe|dvh1|dvav|dva1|dav1)\./i
const DOLBY_PROFILE = /\b(?:dvhe|dvh1|dvav|dva1|dav1)\.0?(\d{1,2})\b|\bprofile\s*0?(\d{1,2})\b/i
const HDR10_PLUS = /hdr10\+|hdr10p(?:lus)?\b|smpte st 2094(?:[- ]40| app 4)/i
const HDR10 = /\bhdr10(?![\w+])|smpte st 2086/i
const HLG = /\bhlg\b|hybrid log.gamma|arib std.b67/i
const HDR_VIVID = /hdr vivid|cuva/i
const PQ = /\bpq\b|smpte st 2084/i
const LANGUAGE_TAG = /^[a-z]{2,3}(?:[-_][\da-z]{2,8}){0,3}$/i
const LANGUAGE_SEPARATOR = /\s*\/\s*/

function record(value: unknown): Record<string, unknown> {
	return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function text(value: unknown) {
	return typeof value === 'string' ? value.trim() : ''
}

function codec(track: Record<string, unknown>) {
	const format = text(track.Format)
	if (format.toUpperCase() === 'MPEG VIDEO' && track.Format_Version === 'Version 1') {
		return 'MPEG-1'
	}
	return CODEC_LABELS.get(format.toUpperCase()) ?? (DISPLAY_CODEC.test(format) ? format : '')
}

function hdrTags(track: Record<string, unknown>) {
	const evidence = [
		track.HDR_Format,
		track.HDR_Format_String,
		track.HDR_Format_Profile,
		track.HDR_Format_Commercial,
		track.HDR_Format_Compatibility,
		track.transfer_characteristics,
	]
		.map(text)
		.join(' ')
	const tags: string[] = []
	if (DOLBY_VISION.test(evidence)) {
		const match = DOLBY_PROFILE.exec(evidence)
		const profile = Number(match?.[1] ?? match?.[2])
		tags.push(profile ? (profile === 8 ? 'DVP8' : `DV${profile}`) : 'DV')
	}
	if (HDR10_PLUS.test(evidence)) {
		tags.push('HDR10+')
	}
	if (HDR10.test(evidence)) {
		tags.push('HDR10')
	}
	if (HLG.test(evidence)) {
		tags.push('HLG')
	}
	if (HDR_VIVID.test(evidence)) {
		tags.push('HDR Vivid')
	}
	if (tags.length === 0 && PQ.test(evidence)) {
		tags.push('HDR')
	}
	return tags
}

function language(code: string) {
	if (!LANGUAGE_TAG.test(code)) {
		return 'und'
	}
	try {
		return Intl.getCanonicalLocales(code.replace('_', '-'))[0] ?? 'und'
	} catch {
		return 'und'
	}
}

function languages(tracks: Record<string, unknown>[]) {
	return [...new Set(tracks.flatMap(({ Language }) => text(Language).split(LANGUAGE_SEPARATOR).map(language)))]
}

export function readMediaInfoTags(output: string): MediaInfoTags {
	try {
		const tracks = record(record(JSON.parse(output)).media).track
		const values = Array.isArray(tracks) ? tracks.map(record) : []
		const video = values.filter((track) => track['@type'] === 'Video')
		if (video.length > 0) {
			return {
				videoCodecs: [...new Set(video.map(codec).filter(Boolean))],
				hdr: [...new Set(video.flatMap(hdrTags))],
				audio: languages(values.filter((track) => track['@type'] === 'Audio')),
				subtitles: languages(values.filter((track) => track['@type'] === 'Text')),
			}
		}
	} catch {
		// Treat malformed or incomplete output as an unsuccessful analysis.
	}
	throw new MediaCatalogError(422, 'MediaInfo could not identify a video stream in this file.')
}
