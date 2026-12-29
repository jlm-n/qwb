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
			rawTotal: TRACKER_PRIORITY_MAX,
			customFormats: [],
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
		expect(unknown.get(uhd.id)?.group).toMatchObject({ tier: 1, profile: 'movies' })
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
	it('retains the lower available tier for ambiguous releases and uses Sonarr for a TV season', () => {
		const ambiguous = release('ambiguous', 'Title.1080p.BluRay.x264-NTb')
		const season = release('season', 'Title.S01.1080p.BluRay.x264-NTb')
		const priorities = calculateTrackerReleasePriorities([ambiguous, season], { kind: 'torrent' })
		expect(priorities.get(ambiguous.id)?.group).toMatchObject({ tier: 2, profile: 'movies', points: 28 })
		expect(priorities.get(season.id)?.group).toMatchObject({ tier: 1, profile: 'shows', points: 36 })
	})

	it('uses the official named Scene groups and keeps unwanted matches visible alongside a group bonus', () => {
		const webScene = release('web', 'Title.S01.1080p.WEB-DEFLATE')
		const frenchScene = release('french', 'Title.S01.1080p.WEB-DL.AVC-USUNSKiLLED')
		const frenchLowQuality = release('low', 'Title.2024.1080p.WEB-DL.AVC-AKLHD')
		const series = calculateTrackerReleasePriorities([webScene, frenchScene], { kind: 'show' })
		expect(series.get(webScene.id)?.group).toMatchObject({ format: 'WEB Scene', points: 20, profile: 'shows' })
		expect(series.get(webScene.id)?.customFormats).toEqual([])
		expect(series.get(frenchScene.id)?.group).toMatchObject({ format: 'FR Scene Groups', points: 19, profile: 'shows' })
		const film = calculateTrackerReleasePriorities([frenchLowQuality], { kind: 'movie' }).get(frenchLowQuality.id)
		expect(film?.group).toMatchObject({ format: 'FR Scene Groups', points: 19, profile: 'movies' })
		expect(film?.customFormats).toContainEqual({ name: 'FR LQ', category: 'unwanted', score: -10_000, points: -100 })
		expect(film?.total).toBe(0)
	})

	it.each([
		['Title.2024.1080p.WEB-DL.H264-ONLYMOVIE', 'Bad Dual Groups'],
		['Title.2024.2160p.Complete.BluRay.BDMV-Example', 'BR-DISK'],
		['Title.2024.2160p.AI.Upscaled.HEVC-Example', 'Upscaled'],
		['Title.2024.1080p.WEB-DL.AV1-Example', 'AV1'],
		['Title.2024.1080p.WEB-DL.H264', 'No-RlsGroup'],
	])('applies the upstream exclusion for %s', (title, format) => {
		const item = release('release', title)
		const priority = calculateTrackerReleasePriorities([item], { kind: 'movie' }).get(item.id)
		expect(priority?.customFormats).toContainEqual({ name: format, category: 'unwanted', score: -10_000, points: -100 })
		expect(priority?.total).toBe(0)
	})

	it('requires the group and the dynamic HDR marker for Generated Dynamic HDR', () => {
		const items = [
			release('with-hdr', 'Title.2024.2160p.BluRay.x265.HDR10+-FLIGHTS'),
			release('sdr', 'Title.2024.2160p.BluRay.x265-FLIGHTS'),
			release('different-group', 'Title.2024.2160p.BluRay.x265.HDR10+-Example'),
		]
		const priorities = calculateTrackerReleasePriorities(items, { kind: 'movie' })
		expect(priorities.get('with-hdr')?.customFormats.map(({ name }) => name)).toContain('Generated Dynamic HDR')
		expect(priorities.get('sdr')?.customFormats.map(({ name }) => name)).not.toContain('Generated Dynamic HDR')
		expect(priorities.get('different-group')?.customFormats.map(({ name }) => name)).not.toContain('Generated Dynamic HDR')
	})

	it.each([
		['RERIP', 'Repack/Proper', 5],
		['REAL.PROPER', 'Repack2', 6],
		['REPACK2', 'Repack2', 6],
		['REAL.REAL.REPACK', 'Repack3', 7],
		['PROPER3', 'Repack3', 7],
		['REPACK.PROPER2.REPACK3', 'Repack3', 7],
	])('awards only the highest repack bonus for %s', (tag, name, points) => {
		const item = release('release', `Title.2024.${tag}.1080p.WEB-DL.H264-Example`)
		const priority = calculateTrackerReleasePriorities([item], { kind: 'movie' }).get(item.id)
		expect(priority?.customFormats).toEqual([{ name, category: 'repack', score: points, points }])
		expect(priority?.total).toBe(17 + points)
	})

	it.each([
		['720p.BluRay.x265', true],
		['1080p.WEB-DL.HEVC', true],
		['1080p.BluRay.x265.HDR10', false],
		['1080p.WEB-DL.HEVC.DVP8', false],
		['1080p.BluRay.Remux.HEVC', false],
		['2160p.BluRay.x265', false],
		['BluRay.x265', false],
		['1080p.WEB-DL.H264', false],
	])('applies only the HDR/DV exception variant of the Golden Rule to %s', (tags, penalized) => {
		const item = release('release', `Title.S01.${tags}-Example`)
		const priority = calculateTrackerReleasePriorities([item], { kind: 'show' }).get(item.id)
		expect(priority?.customFormats.filter(({ category }) => category === 'golden-rule')).toEqual(
			penalized ? [{ name: 'x265 (no HDR/DV)', category: 'golden-rule', score: -10_000, points: -100 }] : []
		)
	})
})
