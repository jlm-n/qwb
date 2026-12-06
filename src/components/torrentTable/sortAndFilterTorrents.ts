import { compileSearchPattern } from '@/lib/search'
import type { QBittorrentTorrent } from '@/types/QBittorrentTorrent'
import type { Selection, SortDescriptor } from '@heroui/table'
import type { Key } from 'react'
import { type TorrentTableGroup, groupCrossSeeds } from './groupCrossSeeds.ts'
import { normalizeForSearch } from './normalizeTorrentName.ts'
import { type TrackerAlertFilter, hasTrackerError } from './trackerAlerts.ts'

function torrentNameSearch(query: string) {
	const regex = compileSearchPattern(query)
	if (regex) {
		return (torrent: QBittorrentTorrent) => regex.matches(torrent.name) || regex.matches(torrent.hash)
	}
	const terms = normalizeForSearch(query).split('+').filter(Boolean)
	return (torrent: QBittorrentTorrent) =>
		terms.every((term) => torrent.normalized_name.includes(term) || torrent.hash.toLowerCase() === term)
}

function torrentMatchesTags(torrent: QBittorrentTorrent, tagFilter: Key[] | null) {
	if (!tagFilter || tagFilter.includes('all')) {
		return true
	}
	return tagFilter.some((tag) => torrent.normalized_tags.includes(tag as string))
}

function torrentMatchesCategory(torrent: QBittorrentTorrent, categoryFilter: Key[] | null) {
	if (!categoryFilter || categoryFilter.includes('all')) {
		return true
	}
	return categoryFilter.includes(torrent.category)
}

function torrentMatchesStatus(torrent: QBittorrentTorrent, statusFilter: Key[] | null) {
	if (!statusFilter || statusFilter.includes('all')) {
		return true
	}

	if (statusFilter.includes('active')) {
		return [
			'downloading',
			'forcedDL',
			'forcedUP',
			'metaDL',
			'uploading',
			'allocating',
			'checkingDL',
			'checkingUP',
			'checkingResumeData',
			'metaDL',
			'moving',
		].includes(torrent.state)
	}
	return statusFilter.includes(torrent.state)
}

function torrentMatchesTracker(torrent: QBittorrentTorrent, trackerFilter: Key[] | null) {
	return !trackerFilter || trackerFilter.some((tracker) => torrent.tracker.includes(tracker as string))
}

function torrentMatchesTrackerAlert(torrent: QBittorrentTorrent, filter: TrackerAlertFilter): boolean {
	switch (filter) {
		case 'any':
			return hasTrackerError(torrent) || Boolean(torrent.has_tracker_warning)
		case 'error':
			return hasTrackerError(torrent)
		case 'warning':
			return Boolean(torrent.has_tracker_warning)
		default:
			return true
	}
}

function compareTorrents(sortDescriptor: SortDescriptor, a: QBittorrentTorrent, b: QBittorrentTorrent): number {
	let cmp = 0

	if (sortDescriptor.column === 'name') {
		// when sorting by name, we sort secondary by tracker
		if (a.normalized_name && b.normalized_name) {
			cmp = a.normalized_name.localeCompare(b.normalized_name)
		}

		if (cmp === 0 && a.tracker && b.tracker) {
			cmp = a.tracker.localeCompare(b.tracker)
		}
	} else {
		const first = a[sortDescriptor.column as keyof QBittorrentTorrent] as number
		const second = b[sortDescriptor.column as keyof QBittorrentTorrent] as number
		cmp = first < second ? -1 : first > second ? 1 : 0
	}

	return sortDescriptor.direction === 'ascending' ? cmp : -cmp
}

interface FilteredTorrentsResult {
	pagedTorrents: QBittorrentTorrent[]
	pagedGroups: TorrentTableGroup[]
	totalTorrentsCount: number
	pagesCount: number
}
export function sortAndFilterTorrents(
	torrents: QBittorrentTorrent[],
	searchFilterValue: string,
	statusFilterValue: Selection,
	trackerFilterValue: Selection,
	tagFilterValue: Selection,
	categoryFilterValue: Selection,
	sortDescriptor: SortDescriptor,
	rowsPerPage: number,
	page: number,
	trackerAlertFilter: TrackerAlertFilter = 'all',
	groupCopies = false
): FilteredTorrentsResult {
	const matchesSearch = torrentNameSearch(searchFilterValue)
	const statusFilter = statusFilterValue === 'all' ? null : Array.from(statusFilterValue)
	const trackerFilter = trackerFilterValue === 'all' ? null : Array.from(trackerFilterValue)
	const tagFilter = tagFilterValue === 'all' ? null : Array.from(tagFilterValue)
	const categoryFilter = categoryFilterValue === 'all' ? null : Array.from(categoryFilterValue)

	const output = torrents.filter(
		(torrent) =>
			matchesSearch(torrent) &&
			torrentMatchesTags(torrent, tagFilter) &&
			torrentMatchesCategory(torrent, categoryFilter) &&
			torrentMatchesStatus(torrent, statusFilter) &&
			torrentMatchesTracker(torrent, trackerFilter) &&
			torrentMatchesTrackerAlert(torrent, trackerAlertFilter)
	)
	const filteredTorrentLength = output.length

	// then we sort
	output.sort((a, b) => compareTorrents(sortDescriptor, a, b))
	const groups = groupCopies ? groupCrossSeeds(output) : output.map((torrent) => ({ key: torrent.hash, torrents: [torrent] }))
	const pagedGroups = groups.slice((page - 1) * rowsPerPage, page * rowsPerPage)

	return {
		pagedTorrents: pagedGroups.flatMap(({ torrents }) => torrents),
		pagedGroups,
		totalTorrentsCount: filteredTorrentLength,
		pagesCount: Math.ceil(groups.length / rowsPerPage),
	}
}
