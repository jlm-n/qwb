import type { QBittorrentTorrentFile } from '@/types/QBittorrentTorrentFile'
import { normalizeFileName } from './normalizeTorrentName.ts'

const TV_EPISODE = /[.\s]+S\d+[.\s]*E\d+[.\s]+/i
const TV_SEASON = /[.\s]+S\d+[.\s]+/i
const TV_SHOW_NAME = /(.+)[.\s]+S\d+/i
const SEASON_NUMBER = /[.\s]+S(\d+)/i
const EPISODE_NUMBER = /[.\s\d]+E(\d+)[.\s]+/i
const FILE_EXTENSION = /\.[^/.]+$/

export function normalizeMovieTorrentFolder(torrentName: string, firstFileName?: string): string | undefined {
	if (firstFileName?.includes('/')) {
		return
	}
	return normalizeFileName(torrentName).replace(FILE_EXTENSION, '')
}

export function normalizeTorrentFolder(torrentName: string, firstFileName?: string): { root: 'movies' | 'tvshows'; path: string } {
	const normalizedName = normalizeFileName(torrentName)
	const isEpisode = TV_EPISODE.test(normalizedName)

	if (isEpisode || TV_SEASON.test(normalizedName)) {
		const tvShowName = normalizedName.match(TV_SHOW_NAME)?.[1]
		if (!tvShowName) {
			throw new Error(`Could not get tv show name for torrent ${torrentName}`)
		}

		if (!isEpisode) {
			return { root: 'tvshows', path: tvShowName }
		}

		const seasonNumber = normalizedName.match(SEASON_NUMBER)?.[1]
		if (seasonNumber === undefined) {
			throw new Error(`Could not get season number for torrent ${torrentName}`)
		}

		const episodeNumber = normalizedName.match(EPISODE_NUMBER)?.[1]
		if (episodeNumber === undefined) {
			throw new Error(`Could not get episode number for torrent ${torrentName}`)
		}

		const season = Number.parseInt(seasonNumber)
		const seasonFolder = season === 0 ? 'Specials' : `Season.${season.toString().padStart(2, '0')}`
		return { root: 'tvshows', path: `${tvShowName}/${seasonFolder}` }
	}

	return { root: 'movies', path: normalizeMovieTorrentFolder(torrentName, firstFileName) ?? '' }
}

export function normalizeTorrentPath(torrentName: string, files: QBittorrentTorrentFile[] | undefined): string {
	const { root, path } = normalizeTorrentFolder(torrentName, files?.[0]?.name)
	return path ? `/${root}/${path}` : `/${root}`
}
