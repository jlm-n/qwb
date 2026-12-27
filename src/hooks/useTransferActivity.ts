import { qwbFetch } from '@/api/qwbFetch'
import { useEffect, useState } from 'react'

export interface ActiveTransfer {
	hash: string
	name: string
	progress: number
	downloadSpeed: number
	posterUrl?: string
	size?: number
	completed?: number
	eta?: number
}

interface TransferEvent {
	hash: string
	name: string
	kind: 'added' | 'completed'
	at: number
}

export interface TransferActivity {
	connected: boolean
	sampledAt: string | null
	downloadSpeed: number
	uploadSpeed: number
	downloadCount: number
	downloads: ActiveTransfer[]
	recent: TransferEvent[]
}

export interface TransferActivityState {
	data?: TransferActivity
	unavailable?: string
}

const activityPollMs = 10_000
const isVisible = () => document.visibilityState !== 'hidden'

const unsupportedActivity = { unavailable: 'Transfer activity is unavailable on this server.' }
const failedActivity = { unavailable: 'Could not load transfer activity.' }

async function loadActivity(signal: AbortSignal): Promise<TransferActivityState> {
	const response = await qwbFetch('/api/activity/v1', { cache: 'no-store', signal })
	if (response.status === 404) {
		return unsupportedActivity
	}
	if (!response.ok) {
		throw new Error('Could not load transfer activity.')
	}
	const data: TransferActivity = await response.json()
	if (!(Array.isArray(data?.downloads) && Array.isArray(data.recent))) {
		throw new Error('The transfer activity response is invalid.')
	}
	return { data }
}

export function useTransferActivity(enabled: boolean) {
	const [state, setState] = useState<TransferActivityState>({})

	useEffect(() => {
		if (!enabled) {
			return
		}
		const controller = new AbortController()
		let timer: ReturnType<typeof setTimeout> | undefined
		let inFlight = false
		let unsupported = false
		const canPoll = () => !(unsupported || controller.signal.aborted) && isVisible()
		async function refresh() {
			if (inFlight || !canPoll()) {
				return
			}
			inFlight = true
			const next = await loadActivity(controller.signal).catch(() => failedActivity)
			inFlight = false
			unsupported = next === unsupportedActivity
			if (controller.signal.aborted) {
				return
			}
			setState(next)
			if (canPoll()) {
				timer = setTimeout(refresh, activityPollMs)
			}
		}
		function visibilityChanged() {
			clearTimeout(timer)
			refresh()
		}
		refresh()
		document.addEventListener('visibilitychange', visibilityChanged)
		return () => {
			controller.abort()
			clearTimeout(timer)
			document.removeEventListener('visibilitychange', visibilityChanged)
		}
	}, [enabled])

	return enabled ? state : {}
}
