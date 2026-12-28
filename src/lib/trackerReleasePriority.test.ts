import { describe, expect, it } from 'vitest'
import type { TrackerRelease } from '../types/library-acquisition.ts'
import { TRACKER_PRIORITY_MAX, calculateTrackerReleasePriorities } from './trackerReleasePriority.ts'

function release(id: string, name: string, attributes?: Partial<TrackerRelease>): TrackerRelease {
	return { id, name, tracker: 'Aither', size: null, completed: null, seeders: null, detailsUrl: null, ...attributes }
}

describe('tracker release priorities', () => {
	it('adds bounded tier, source, video, cross-seed and subtitle points', () => {
		const original = release('original', 'Film.2160p.BluRay.REMUX.HEVC.DoVi.HDR10-FraMeSToR', {
			size: 100,
			subtitleLanguages: ['fr-CA', 'fre', 'eng', 'en-GB'],
		})
		const releases = [
			original,
			release('same-tracker', 'Film.2160p-OtherGroup', { size: 100, tracker: ' aither ' }),
			release('blu', 'Film.2160p-FraMeSToR', { size: 100, tracker: 'Blutopia' }),
			release('blu-copy', 'Film.2160p-OtherGroup', { size: 100, tracker: 'blutopia' }),
			release('uno', 'Film.2160p-FraMeSToR', { size: 100, tracker: 'Hawke-UNO' }),
			release('c411', 'Film.2160p-FraMeSToR', { size: 100, tracker: 'C411' }),
			release('additional', 'Film.2160p-FraMeSToR', { size: 100, tracker: 'Another tracker' }),
			release('different-size', 'Film.2160p-FraMeSToR', { size: 101, tracker: 'Another tracker' }),
			release('different-resolution', 'Film.1080p-FraMeSToR', { size: 100, tracker: 'Another tracker' }),
		]
		const priority = calculateTrackerReleasePriorities(releases, { kind: 'movie' }).get(original.id)
		expect(priority).toEqual({
			total: TRACKER_PRIORITY_MAX,
			group: { name: 'FraMeSToR', tier: 1, category: 'Remux', points: 36, profile: 'movies' },
			source: { label: 'Remux', points: 20 },
			video: { codecs: ['h265'], formats: ['dolby-vision', 'hdr'], points: 20 },
			crossSeed: { count: 4, points: 12 },
			subtitles: { french: true, english: true, known: true, points: 12 },
		})
	})

	it('uses exact release group aliases in the appropriate tier category and scope', () => {
		const web = release('web', 'Show.S01E02.1080p.WEB-DL.AVC-pexa')
		const dvd = release('dvd', 'Show.S01E02.480p.DVDRip.AVC-pexa')
		const matched = calculateTrackerReleasePriorities([web, dvd], { kind: 'episode' })
		expect(matched.get(web.id)?.group).toMatchObject({ name: 'pexa', category: 'WEB', tier: 1, profile: 'shows' })
		expect(matched.get(dvd.id)?.group).toEqual({ name: 'pexa', points: 0 })

		const uhd = release('uhd', 'Film.2160p.BluRay.x265-MainFrame')
		const remux = release('remux', 'Film.2160p.BluRay.REMUX-FraMeSToR')
		const unknown = calculateTrackerReleasePriorities([uhd, remux], { kind: 'file' })
		expect(unknown.get(uhd.id)?.group.points).toBe(0)
		expect(unknown.get(remux.id)?.group).toMatchObject({ tier: 1, profile: 'common' })
		expect(calculateTrackerReleasePriorities([uhd], { kind: 'movie' }).get(uhd.id)?.group).toMatchObject({
			tier: 1,
			category: 'UHD Blu-ray',
		})
	})

	it('honors reported source/resolution and scores only explicit video and subtitle evidence', () => {
		const reported = release('reported', 'Film.1080p.BluRay.WEB-DL.HEVC.DoVi.VOSTFR-MainFrame', {
			releaseType: 'Encode',
			resolution: '2160p',
		})
		const known = release('known', 'Film.2160p.AV1-Group_HDR', { subtitleLanguages: [] })
		const priorities = calculateTrackerReleasePriorities([reported, known], { kind: 'movie' })
		expect(priorities.get(reported.id)?.group.points).toBe(0)
		expect(priorities.get(reported.id)?.video).toEqual({ codecs: ['h265'], formats: ['dolby-vision'], points: 16 })
		expect(priorities.get(reported.id)?.subtitles).toEqual({ french: false, english: false, known: false, points: 0 })
		expect(priorities.get(known.id)?.video).toEqual({ codecs: ['av1'], formats: [], points: 6 })
		expect(priorities.get(known.id)?.subtitles).toEqual({ french: false, english: false, known: true, points: 0 })
		const enriched = calculateTrackerReleasePriorities([reported], {
			kind: 'movie',
			subtitleLanguages: () => ['FRA', 'EN_us'],
		})
		expect(enriched.get(reported.id)?.subtitles).toEqual({ french: true, english: true, known: true, points: 12 })
	})

	it('uses French source tiers as a fallback and excludes explicitly SDR releases from the French UHD tier', () => {
		const hdr = release('hdr', 'Film.1080p.BluRay.HEVC.HDR10-FOX', { releaseType: 'Encode', resolution: '2160p' })
		const sdr = release('sdr', 'Film.2160p.BluRay.HEVC.SDR-FOX', { releaseType: 'Encode' })
		const priorities = calculateTrackerReleasePriorities([hdr, sdr], { kind: 'movie' })
		expect(priorities.get(hdr.id)?.group).toMatchObject({ name: 'FOX', tier: 1, category: 'FR UHD Blu-ray' })
		expect(priorities.get(sdr.id)?.group).toEqual({ points: 0, name: 'FOX' })
	})
})
