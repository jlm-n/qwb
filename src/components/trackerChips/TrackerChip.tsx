import { Link } from '@heroui/react'
import type { KeyboardEvent, SyntheticEvent } from 'react'
import { AitherTrackerChip } from './AitherTrackerChip.tsx'
import { AnimeTorrentsTrackerChip } from './AnimeTorrentsTrackerChip.tsx'
import { BlutopiaTrackerChip } from './BlutopiaTrackerChip.tsx'
import { C411TrackerChip } from './C411TrackerChip.tsx'
import { DefaultTrackerChip } from './DefaultTrackerChip.tsx'
import { FeerNoPeerTrackerChip } from './FeerNoPeerTrackerChip.tsx'
import { HunoTrackerChip } from './HunoTrackerChip.tsx'
import { YoinkedTrackerChip } from './YoinkedTrackerChip.tsx'

const trackers = [
	{ domain: 'blutopia.cc', names: ['blutopia'], chip: <BlutopiaTrackerChip /> },
	{ domain: 'aither.cc', names: ['aither'], chip: <AitherTrackerChip /> },
	{ domain: 'fearnopeer.com', names: ['fearnopeer', 'fear no peer'], chip: <FeerNoPeerTrackerChip /> },
	{ domain: 'yoinked.org', names: ['yoinked'], chip: <YoinkedTrackerChip /> },
	{ domain: 'hawke.uno', names: ['hawke uno', 'hawk-uno', 'huno'], chip: <HunoTrackerChip /> },
	{ domain: 'animez.to', names: ['animez'], chip: <AnimeTorrentsTrackerChip /> },
	{ domain: 'animetorrents.me', names: ['animetorrents', 'anime torrents'], chip: <AnimeTorrentsTrackerChip /> },
	{ domain: 'animetorrents.com', names: [], chip: <AnimeTorrentsTrackerChip /> },
	{ domain: 'c411.tw', names: ['c411'], chip: <C411TrackerChip /> },
	{ domain: 'c411.org', names: ['c411'], chip: <C411TrackerChip /> },
]

const commentUrls = /https:\/\/[^\s<>"']+/gi
const torrentPage = /^(?:\/[\w.~-]+)*\/torrents?\/[1-9]\d*\/?$/
const trailingPunctuation = /[.,;:!?)}\]]+$/
const announcePrefix = /^(?:tracker|announce)\d*\./
const hostDecoration = /^www\.|\.$/g

function parseUrl(value: string) {
	try {
		return new URL(value)
	} catch {
		return undefined
	}
}

function websiteHost(host: string) {
	return host.toLowerCase().replace(hostDecoration, '')
}

function originalTorrentUrl(announce: URL, comment: string) {
	const trackerHost = websiteHost(announce.hostname)
	for (const match of comment.match(commentUrls) ?? []) {
		const url = parseUrl(match.replace(trailingPunctuation, ''))
		if (!url || url.protocol !== 'https:' || url.username || url.password || url.port || !torrentPage.test(url.pathname)) {
			continue
		}
		const pageHost = websiteHost(url.hostname)
		if (pageHost === trackerHost || pageHost === trackerHost.replace(announcePrefix, '')) {
			url.search = ''
			url.hash = ''
			return url
		}
	}
}

function ignoreRowSelection(event: SyntheticEvent) {
	event.stopPropagation()
}

function ignoreRowActivation(event: KeyboardEvent) {
	if (event.key === 'Enter' || event.key === ' ') {
		event.stopPropagation()
	}
}

export function TrackerChip({ tracker, torrentComment }: { tracker?: string; torrentComment?: string }) {
	const value = tracker?.trim() ?? ''
	const announce = value.includes('://') ? parseUrl(value) : undefined
	const label = announce?.hostname || value
	const key = label.toLowerCase()
	const known = trackers.find(({ domain, names }) => key === domain || key.endsWith(`.${domain}`) || names.includes(key))
	const chip = <span title={label || undefined}>{known?.chip ?? <DefaultTrackerChip trackerHostname={label || '—'} />}</span>
	const origin = announce && torrentComment ? originalTorrentUrl(announce, torrentComment) : undefined
	return origin ? (
		<Link
			href={origin.href}
			isExternal={true}
			aria-label={`Open original torrent on ${origin.hostname}`}
			className="inline-flex rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
			onClick={ignoreRowSelection}
			onPointerDown={ignoreRowSelection}
			onPointerUp={ignoreRowSelection}
			onKeyDown={ignoreRowActivation}
			onKeyUp={ignoreRowActivation}
			onContextMenu={ignoreRowSelection}
		>
			{chip}
		</Link>
	) : (
		chip
	)
}
