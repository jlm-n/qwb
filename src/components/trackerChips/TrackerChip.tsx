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

function trackerLabel(tracker?: string) {
	const value = tracker?.trim() ?? ''
	if (value.includes('://')) {
		try {
			return new URL(value).hostname || value
		} catch {
			return value
		}
	}
	return value
}

export function TrackerChip({ tracker }: { tracker?: string }) {
	const label = trackerLabel(tracker)
	const key = label.toLowerCase()
	const known = trackers.find(({ domain, names }) => key === domain || key.endsWith(`.${domain}`) || names.includes(key))
	return <span title={label || undefined}>{known?.chip ?? <DefaultTrackerChip trackerHostname={label || '—'} />}</span>
}
