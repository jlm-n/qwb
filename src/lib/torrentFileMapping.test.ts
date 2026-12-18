import { QBittorrentFilePriority, type QBittorrentTorrentFile } from '@/types/QBittorrentTorrentFile'
import { describe, expect, it } from 'vitest'
import { matchTorrentFiles } from './torrentFileMapping.ts'

function file(index: number, name: string, size = 100): QBittorrentTorrentFile {
	return {
		index,
		name,
		size,
		availability: 1,
		is_seed: false,
		piece_range: [0, 0],
		priority: QBittorrentFilePriority.NORMAL,
		progress: 1,
	}
}

describe('mapping torrent files for filename copying', () => {
	it('matches by qBittorrent index independently of file order and leaves missing indexes unmapped', () => {
		const targets = [file(12, 'Episode A.mkv'), file(3, 'Episode B.mkv'), file(99, 'Episode C.mkv')]
		const sources = [file(3, 'Original B.mkv'), file(12, 'Original A.mkv')]
		expect(matchTorrentFiles(targets, sources, 'index')).toEqual(
			new Map([
				[12, 12],
				[3, 3],
			])
		)
		expect(matchTorrentFiles(targets, sources, 'manual')).toEqual(new Map())
	})

	it('matches unique exact byte sizes and leaves duplicates on either side unresolved', () => {
		const targets = [
			file(0, 'Unique.mkv', 500),
			file(1, 'Target duplicate A.mkv', 700),
			file(2, 'Target duplicate B.mkv', 700),
			file(3, 'Source duplicate.mkv', 800),
			file(4, 'Zero bytes.mkv', 0),
			file(5, 'Close size.mkv', 901),
		]
		const sources = [
			file(8, 'Source duplicate B.mkv', 800),
			file(9, 'Original unique.mkv', 500),
			file(10, 'Source duplicate A.mkv', 800),
			file(11, 'Target duplicate.mkv', 700),
			file(12, 'Empty.mkv', 0),
			file(13, 'Nearly identical size.mkv', 900),
		]
		expect(matchTorrentFiles(targets, sources, 'size')).toEqual(new Map([[0, 9]]))
	})

	it('compares normalized basenames and recognizes common video release tags', () => {
		const targets = [
			file(0, 'Current folder/Cafe\u0301_notes.txt'),
			file(1, 'Movies/The.Movie.2025.1080p.WEB-DL.AVC-GROUP.mkv'),
			file(2, 'A trailer.mkv'),
		]
		const sources = [
			file(8, 'Extras/Other trailer.mkv'),
			file(9, 'The Movie (2025) UHD BluRay X265 - OTHER.MKV'),
			file(10, 'Orig/Café Notes.TXT'),
		]
		expect(matchTorrentFiles(targets, sources, 'name')).toEqual(
			new Map([
				[0, 10],
				[1, 9],
			])
		)
	})

	it('recognizes alternative episode formats when the series and episode agree', () => {
		const targets = [
			file(0, 'Current/Series.S01E02.mkv'),
			file(1, 'Current/Series.S01E03.mkv'),
			file(2, 'Current/Series.S02E02.mkv'),
			file(3, 'Current/Other.Series.S01E02.mkv'),
		]
		const sources = [file(9, 'Season 1/Series - 1x02 - Episode title.mkv')]
		expect(matchTorrentFiles(targets, sources, 'name')).toEqual(new Map([[0, 9]]))
	})

	it('leaves repeated names, episode ranges, extras, and different extensions for manual mapping', () => {
		const targets = [
			file(0, 'Series.S01E01.mkv'),
			file(1, 'Series.S01E02.mkv'),
			file(2, 'Series.S01E03.mkv'),
			file(3, 'Series.S01E04.mkv'),
			file(4, 'Subs/Series.S01E05.1080p.eng.srt'),
			file(5, 'Duplicate A/note.txt'),
			file(6, 'Duplicate B/note.txt'),
		]
		const sources = [
			file(8, 'Series - 1x01 - First version.mkv'),
			file(9, 'Series - 1x01 - Second version.mkv'),
			file(10, 'Series.S01E02-E03.mkv'),
			file(11, 'Series.S01E03.mp4'),
			file(12, 'Samples/Series.S01E04.mkv'),
			file(13, 'Series.S01E05.1080p.fre.srt'),
			file(14, 'Readme/note.txt'),
		]
		expect(matchTorrentFiles(targets, sources, 'name')).toEqual(new Map())
	})
})
