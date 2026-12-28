import { qwbFetch } from '@/api/qwbFetch'
import type { MediaInfoTags } from '@/types/media-info'
import { useEffect, useRef, useState } from 'react'

export interface YouTubeStatus {
	available: boolean
	verificationAvailable: boolean
	tvdbAvailable: boolean
	storageAvailable: boolean
	downloadAvailable: boolean
	automaticDownloadAvailable: boolean
	mediaInfoAvailable?: boolean
}

export interface YouTubeTVDBMatch {
	id: number
	title: string
	year?: number | null
	slug?: string | null
	posterUrl?: string | null
}

export type YouTubeSyncMode = 'all' | 'playlists'

export interface YouTubePlaylist {
	url: string
	title: string
}

export interface YouTubeSourceInput {
	url: string
	label: string
	paused: boolean
	limit: number
	intervalSeconds?: number
	syncMode?: YouTubeSyncMode
	playlistUrls?: string[]
}

export interface YouTubeSource extends YouTubeSourceInput {
	id: number
	kind: 'channel' | 'playlist'
	title?: string
	thumbnailUrl?: string
	tvdbMatch?: YouTubeTVDBMatch
	intervalSeconds: number
	lastCheckedAt?: string | null
	lastSuccessfulAt?: string | null
	lastError?: string | null
	videoCount: number
	localFolder?: string
	localFileCount?: number
	lastScanAt?: string
	scanError?: string
	lastAutomaticCheckAt?: string | null
	nextAutomaticCheckAt?: string | null
	automaticError?: string | null
}

export interface YouTubeJob {
	id: number
	sourceId: number
	status: 'queued' | 'running' | 'succeeded' | 'failed'
	error?: string
}

export interface YouTubeVideo {
	id: string
	url: string
	title: string
	thumbnailUrl?: string
	archived: boolean
	airDate?: string
	dateApproximate?: boolean
	seasonYear?: number
	duration?: number
	localFiles?: Array<{ path: string; size: number; mediaInfo?: MediaInfoTags }>
}

export interface YouTubeRefreshJob {
	id: number
	sourceId?: number
	status: YouTubeJob['status']
	total: number
	completed: number
	failed: number
	skipped?: number
	current?: string
	error?: string
	finishedAt?: string
}

export interface YouTubeMediaInfoScanJob extends YouTubeRefreshJob {
	sourceId: number
	season?: number
	analyzed: number
	skipped: number
}

export interface YouTubeDownloadJob {
	id: number
	sourceId: number
	videoId: string
	status: YouTubeJob['status'] | 'retrying' | 'cancelled'
	phase?: 'download' | 'postprocess' | 'publish'
	progress?: number
	error?: string
	automatic?: boolean
	skipped?: boolean
	attempt?: number
	maxAttempts?: number
	retryAt?: string
}

export interface YouTubeDownloadSettings {
	maxHeight: number
	container: 'auto' | 'mp4' | 'mkv'
	subtitles: 'off' | 'manual' | 'auto'
	subtitleLanguages: string[]
	embedMetadata: boolean
	embedThumbnail: boolean
}

export interface YouTubeDownloadSettingsResponse {
	settings: YouTubeDownloadSettings
	inherited: boolean
}

export const youTubeIntervalUnits = [
	{ name: 'Days', unit: 'day', seconds: 86_400 },
	{ name: 'Hours', unit: 'hour', seconds: 3_600 },
	{ name: 'Minutes', unit: 'minute', seconds: 60 },
	{ name: 'Seconds', unit: 'second', seconds: 1 },
] as const

export function formatYouTubeInterval(seconds: number) {
	if (seconds <= 0) {
		return 'Off'
	}
	const unit = youTubeIntervalUnits.find((option) => seconds % option.seconds === 0) ?? youTubeIntervalUnits[3]
	return new Intl.NumberFormat(undefined, { style: 'unit', unit: unit.unit, unitDisplay: 'short' }).format(seconds / unit.seconds)
}

export interface YouTubeImportInput {
	script: string
	archive: string
}

export interface YouTubeImportPreview {
	sources: {
		url: string
		label: string
		limit: number
		paused: boolean
		kind?: YouTubeSource['kind']
		line: number
		status: 'ready' | 'existing' | 'duplicate' | 'unsupported' | 'invalid'
	}[]
	archive: { valid: number; existing: number; duplicates: number; ignored: number }
}

export interface YouTubeImportSummary {
	sourcesAdded: number
	archiveAdded: number
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export async function requestYouTube<Result>(path: string, method: Method, signal: AbortSignal, body?: object): Promise<Result> {
	const response = await qwbFetch(new URL(`api/youtube/v1/${path}`, document.baseURI), {
		method,
		signal,
		credentials: 'same-origin',
		cache: 'no-store',
		headers: body ? { 'Content-Type': 'application/json' } : undefined,
		body: body ? JSON.stringify(body) : undefined,
	})
	if (path === 'status' && response.status === 404) {
		return {
			available: false,
			verificationAvailable: false,
			tvdbAvailable: false,
			storageAvailable: false,
			downloadAvailable: false,
			automaticDownloadAvailable: false,
		} as Result
	}
	if (response.status === 204) {
		return undefined as Result
	}
	const json = response.headers.get('content-type')?.includes('application/json') ? await response.json() : null
	if (!response.ok || json === null) {
		throw new Error(typeof json?.error === 'string' ? json.error : 'The YouTube library service is unavailable.')
	}
	return json as Result
}

export function youTubeSourceName(source: Pick<YouTubeSource, 'label' | 'title' | 'url' | 'tvdbMatch'>) {
	return source.label || source.tvdbMatch?.title || source.title || source.url
}

export function youTubeSyncScopeLabel(source: Pick<YouTubeSource, 'kind' | 'syncMode' | 'playlistUrls'>) {
	if (source.kind === 'playlist') {
		return 'Standalone playlist'
	}
	if (source.syncMode !== 'playlists') {
		return 'All channel videos'
	}
	const count = source.playlistUrls?.length ?? 0
	return `${count} ${count === 1 ? 'playlist' : 'playlists'}`
}

export function youTubeSourcePath(id: number) {
	return `/library/youtube/${id}`
}

export function youTubeTVDBUrl({ id, slug }: Pick<YouTubeTVDBMatch, 'id' | 'slug'>) {
	return slug ? `https://www.thetvdb.com/series/${encodeURIComponent(slug)}` : `https://www.thetvdb.com/dereferrer/series/${id}`
}

export function useYouTubeStatus() {
	const [status, setStatus] = useState<YouTubeStatus>()
	const [statusError, setStatusError] = useState<string>()
	const [statusAttempt, setStatusAttempt] = useState(0)
	// biome-ignore lint/correctness/useExhaustiveDependencies: A retry reloads the same status endpoint.
	useEffect(() => {
		const controller = new AbortController()
		setStatusError(undefined)
		requestYouTube<YouTubeStatus>('status', 'GET', controller.signal).then(
			(result) => {
				if (!controller.signal.aborted) {
					setStatus(result)
				}
			},
			(error: Error) => {
				if (!controller.signal.aborted) {
					setStatusError(error.message)
				}
			}
		)
		return () => controller.abort()
	}, [statusAttempt])
	return { status, statusError, retryStatus: () => setStatusAttempt((value) => value + 1) }
}

export function useYouTubeAction() {
	const [state, setState] = useState<{ pending: boolean; error?: string }>({ pending: false })
	const active = useRef<AbortController>()
	useEffect(() => () => active.current?.abort(), [])

	async function run<Result>(request: (signal: AbortSignal) => Promise<Result>) {
		if (active.current) {
			return undefined
		}
		const controller = new AbortController()
		active.current = controller
		setState({ pending: true })
		try {
			const data = await request(controller.signal)
			if (!controller.signal.aborted) {
				setState({ pending: false })
				return data
			}
		} catch (error) {
			if (!controller.signal.aborted) {
				setState({ pending: false, error: error instanceof Error ? error.message : 'Could not complete the request.' })
			}
		} finally {
			active.current = undefined
		}
	}
	return { ...state, run }
}
