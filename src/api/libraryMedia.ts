import { useCallback, useEffect, useRef, useState } from 'react'
import { qwbFetch } from './qwbFetch.ts'

const ACTIVE_POLL_MS = 2_000
const IDLE_POLL_MS = 15_000
type MediaMethod = 'GET' | 'POST' | 'PUT' | 'DELETE'

export function fetchLibraryMedia(path: string, signal: AbortSignal, method: MediaMethod = 'GET', body?: object, accept?: string) {
	const url = new URL(`api/library/v1/media/${path}`, document.baseURI)
	const binary = body instanceof Blob
	const headers: Record<string, string> = {}
	if (body) {
		headers['Content-Type'] = binary ? 'application/x-bittorrent' : 'application/json'
	}
	if (accept) {
		headers.Accept = accept
	}
	return qwbFetch(url, {
		method,
		signal,
		credentials: 'same-origin',
		cache: 'no-store',
		headers: body || accept ? headers : undefined,
		body: binary ? body : body ? JSON.stringify(body) : undefined,
	})
}

export async function readLibraryMediaResponse<Result>(response: Response) {
	const json = response.headers.get('content-type')?.includes('application/json') ? await response.json() : null
	if (!(response.ok && json)) {
		throw new Error(typeof json?.error === 'string' ? json.error : 'The media library service is unavailable.')
	}
	return json as Result
}

export async function requestLibraryMedia<Result>(path: string, signal: AbortSignal, method: MediaMethod = 'GET', body?: object) {
	return readLibraryMediaResponse<Result>(await fetchLibraryMedia(path, signal, method, body))
}

function isRefreshing(value: unknown): boolean {
	return typeof value === 'object' && value !== null && 'refreshing' in value && value.refreshing === true
}

export function mediaErrorMessage(error: unknown, fallback: string): string {
	return error instanceof Error ? error.message : fallback
}

export function useLibraryMediaAction<Result>() {
	const [state, setState] = useState<{ pending: boolean; data?: Result; error?: string }>({ pending: false })
	const running = useRef<AbortController>()

	const cancel = useCallback(() => {
		running.current?.abort()
		running.current = undefined
	}, [])
	useEffect(() => cancel, [cancel])

	const reset = useCallback(() => {
		cancel()
		setState({ pending: false })
	}, [cancel])

	const run = useCallback(async (path: string, method: MediaMethod = 'GET', body?: object): Promise<Result | undefined> => {
		if (running.current) {
			return undefined
		}
		const controller = new AbortController()
		running.current = controller
		setState({ pending: true })
		try {
			const data = await requestLibraryMedia<Result>(path, controller.signal, method, body)
			if (controller.signal.aborted) {
				return undefined
			}
			setState({ pending: false, data })
			return data
		} catch (error) {
			if (!controller.signal.aborted) {
				setState({ pending: false, error: mediaErrorMessage(error, 'Could not complete the request.') })
			}
			return undefined
		} finally {
			if (running.current === controller) {
				running.current = undefined
			}
		}
	}, [])

	return { ...state, reset, run }
}

export function useLibraryMedia<Result>(path: string | null, revision = 0, idlePollMs = IDLE_POLL_MS) {
	const [snapshot, setSnapshot] = useState<{ path: string; revision: number; data?: Result; error?: string }>()

	useEffect(() => {
		if (path === null) {
			return
		}
		const controller = new AbortController()
		let timer: ReturnType<typeof setTimeout> | undefined
		const requestPath = path
		let refreshing = false
		function scheduleRefresh(delay: number) {
			clearTimeout(timer)
			if (document.visibilityState !== 'hidden') {
				timer = setTimeout(() => refresh(requestPath), delay)
			}
		}
		function visibilityChanged() {
			scheduleRefresh(0)
		}
		async function refresh(requestPath: string) {
			if (refreshing) {
				return
			}
			refreshing = true
			const result = await requestLibraryMedia<Result>(requestPath, controller.signal).then(
				(data) => ({ data, error: undefined }),
				(error: unknown) => ({ data: undefined, error: mediaErrorMessage(error, 'Could not load the media library.') })
			)
			refreshing = false
			if (controller.signal.aborted) {
				return
			}
			setSnapshot((previous) => ({
				path: requestPath,
				revision,
				data: result.data ?? (previous?.path === requestPath ? previous.data : undefined),
				error: result.error,
			}))
			scheduleRefresh(isRefreshing(result.data) ? ACTIVE_POLL_MS : idlePollMs)
		}
		refresh(path)
		document.addEventListener('visibilitychange', visibilityChanged)
		return () => {
			document.removeEventListener('visibilitychange', visibilityChanged)
			controller.abort()
			clearTimeout(timer)
		}
	}, [path, revision, idlePollMs])

	const current = snapshot?.path === path ? snapshot : undefined
	return {
		data: current?.data,
		error: current?.revision === revision ? current.error : undefined,
		loading: path !== null && current === undefined,
	}
}
