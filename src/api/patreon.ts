import { useCallback, useEffect, useRef, useState } from 'react'
import { qwbFetch } from './qwbFetch.ts'

export interface PatreonStatus {
	available: boolean
	verificationAvailable: boolean
	downloadAvailable: boolean
}

export interface PatreonSourceInput {
	url: string
	label: string
	folder: string
	paused: boolean
	limit: number
	intervalSeconds: number
}

export interface PatreonSource extends PatreonSourceInput {
	id: number
	title?: string
	lastCheckedAt?: string
	lastError?: string
	refreshStatus?: 'queued' | 'running' | 'succeeded' | 'failed'
	refreshing?: boolean
}

export interface PatreonPost {
	id: string
	title: string
	url: string
	airDate?: string
	downloaded: boolean
	files?: string[]
}

const unavailable = 'The Patreon service is unavailable.'

export function patreonError(error: unknown) {
	return error instanceof Error ? error.message : unavailable
}

export async function requestPatreon<Result>(path: string, method: 'GET' | 'POST' | 'PATCH', signal: AbortSignal, body?: object) {
	const response = await qwbFetch(new URL(`api/patreon/v1/${path}`, document.baseURI), {
		method,
		signal,
		credentials: 'same-origin',
		cache: 'no-store',
		headers: body ? { 'Content-Type': 'application/json' } : undefined,
		body: body ? JSON.stringify(body) : undefined,
	})
	if (path === 'status' && response.status === 404) {
		return { available: false, verificationAvailable: false, downloadAvailable: false } as Result
	}
	const data = response.headers.get('content-type')?.includes('application/json') ? await response.json() : null
	if (!response.ok || data === null) {
		throw new Error(typeof data?.error === 'string' ? data.error : unavailable)
	}
	return data as Result
}

export function usePatreonResource<Result>(path: string | undefined, shouldPoll?: (result: Result) => boolean) {
	const [snapshot, setSnapshot] = useState<{ path: string; data?: Result; error?: string }>()
	const [revision, setRevision] = useState(0)
	const reload = useCallback(() => setRevision((value) => value + 1), [])
	function update(data: Result) {
		if (path) {
			setSnapshot({ path, data })
		}
	}

	// biome-ignore lint/correctness/useExhaustiveDependencies: Refreshing invalidates an in-flight read of the same resource.
	useEffect(() => {
		if (!path) {
			return
		}
		const controller = new AbortController()
		let timer: ReturnType<typeof setTimeout> | undefined
		const resource = path
		let polling = false
		async function read() {
			try {
				const data = await requestPatreon<Result>(resource, 'GET', controller.signal)
				if (!controller.signal.aborted) {
					setSnapshot({ path: resource, data })
					polling = shouldPoll?.(data) ?? false
				}
			} catch (error) {
				if (!controller.signal.aborted) {
					setSnapshot((current) => ({
						path: resource,
						data: current?.path === resource ? current.data : undefined,
						error: patreonError(error),
					}))
				}
			}
			if (!controller.signal.aborted && polling) {
				timer = setTimeout(read, 2_000)
			}
		}
		read()
		return () => {
			controller.abort()
			clearTimeout(timer)
		}
	}, [path, revision, shouldPoll])
	return { ...(snapshot?.path === path ? snapshot : undefined), reload, update }
}

export function usePatreonAction() {
	const active = useRef<AbortController>()
	const [working, setWorking] = useState<string>()
	const [error, setError] = useState<string>()
	useEffect(() => () => active.current?.abort(), [])

	async function run<Result>(action: string, request: (signal: AbortSignal) => Promise<Result>) {
		if (active.current) {
			return
		}
		const controller = new AbortController()
		active.current = controller
		setWorking(action)
		setError(undefined)
		try {
			const result = await request(controller.signal)
			if (!controller.signal.aborted) {
				return result
			}
		} catch (error) {
			if (!controller.signal.aborted) {
				setError(patreonError(error))
			}
		} finally {
			active.current = undefined
			if (!controller.signal.aborted) {
				setWorking(undefined)
			}
		}
	}

	return { working, error, run }
}

export function patreonSourceName(source: PatreonSource) {
	return source.label || source.title || source.url
}

export function patreonSourcePath(id: string | number) {
	return `/library/patreon/${id}`
}
