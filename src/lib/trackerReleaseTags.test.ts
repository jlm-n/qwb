import { describe, expect, it } from 'vitest'
import type { TrackerRelease } from '../types/library-acquisition.ts'
import {
	crossSeedOpportunityIds,
	trackerReleaseCodecs,
	trackerReleaseExactResolution,
	trackerReleaseGroup,
	trackerReleaseMedium,
	trackerReleaseResolution,
	trackerReleaseType,
	trackerReleaseVideoFormats,
} from './trackerReleaseTags.ts'

function release(id: string, tracker: string, name: string, size: number | null): TrackerRelease {
	return { id, tracker, name, size, seeders: null, completed: null, detailsUrl: null }
}

describe('tracker release tags', () => {
	it.each([
		['Film.2024.2160p.REMUX-FraMeSToR', '2160p'],
		['Film [1080P] WEB-DL - Group.mkv', '1080p'],
		['Film_720P_BluRay-3L', '720p'],
		['Film.2024.4K.UHD-GROUP', '2160p'],
		['Film.2024.4K.Restoration.1080p-GROUP', '1080p'],
		['Film.576p-GROUP', 'other'],
		['Film.1080i-GROUP', 'other'],
		['Film.2160p.1080p-GROUP', 'other'],
		['Film.HD-GROUP', 'other'],
		['Film.N1080p.GROUP', 'other'],
	])('tags the resolution in %s', (name, expected) => {
		expect(trackerReleaseResolution(name)).toBe(expected)
	})

	it.each([
		['qqnch-RELEASE', 'RELEASE'],
		['Film.2024.2160p.DTS-HD-MA-FraMeSToR.torrent', 'FraMeSToR'],
		['Film [1080p] - [Group_2].mkv', 'Group_2'],
		['Film.2024.720p-(Équipe)', 'Équipe'],
		['Film (1080p WEB-DL - HONE)', 'HONE'],
		['Film (1080p WEB-DL - HONE ).mkv', 'HONE'],
		['Film (1080p WEB-DL - [HONE]).torrent', 'HONE'],
		['Film.1080p.BluRay.x264-D-Z0N3.torrent', 'D-Z0N3'],
		['Film [1080p] WEB-DL [HONE].mkv', 'HONE'],
		['[D-Z0N3] Film [1080p] Blu-ray x264 [851FAC01].mkv', 'D-Z0N3'],
		['Film (2160p WEB-DL [HONE]).torrent', 'HONE'],
		['[SHiNiGAMiUHD] Film 2160p BluRay HEVC.mkv', 'SHiNiGAMiUHD'],
		['Film 1080p WEB-DL [USUNSKiLLED].mkv', 'USUNSKiLLED'],
		['Film [1080p] WEB-DL [851FAC01].mkv', undefined],
		['Film [1080p] WEB-DL [Unknown].mkv', undefined],
		['Film [1080p].mkv', undefined],
		['[HONE] Film.mkv', undefined],
		['Film [HONE].mkv', undefined],
		['Film.1080p.WEB-DL', undefined],
		['Film (1080p WEB-DL).mkv', undefined],
		['Film.1080p.WEB- [DL].torrent', undefined],
		['Film.1080p-WEB_RIP', undefined],
		['Film.1080p-WebDLRip', undefined],
		['Film.1080p.WEB-DLMux', undefined],
		['Film.1080p-WEB', undefined],
		['Film.1080p-NetflixUHD', undefined],
		['Film.1080p-3D-BD', undefined],
		['Film.1080p-[REMUX].mkv', undefined],
		['Film.1080p-[Encode].mkv', undefined],
		['Film.1080p.WEB-DL-Team_Remux', 'Team_Remux'],
		['Film.1080p.Blu-Ray', undefined],
		['Film (1080p Blu-Ray).mkv', undefined],
		['Film.1080p-DTS-HD-MA', undefined],
		['Film.1080p-h-264', undefined],
		['Film.1080p-x265', undefined],
		['Film.1080p-DVD9', undefined],
		['Film.1080p-HDTv', undefined],
		['Film.1080p-[AvC].mkv', undefined],
		['Film (2160p WEB-DL - HEVC)', undefined],
		['Film.2160p-H264_HEVC', undefined],
		['Film.1080p-Team_HEVC', 'Team_HEVC'],
		['Film.1080p-AV01', undefined],
		['Film (2160p WEB-DL - [AV1]).mkv', undefined],
		['Film.1080p-Team_AV1', 'Team_AV1'],
		['Film.2160p-HDR10P', undefined],
		['Film.2160p-HDR10PLUS', undefined],
		['Film.2160p-Dolby_Vision', undefined],
		['Film.2160p-[DoVi].mkv', undefined],
		['Film.2160p-[DVP8].mkv', undefined],
		['Film.2024-1080p', undefined],
		['Film-2024', undefined],
		['Film.1080p', undefined],
	])('tags a final release group from %s', (name, expected) => {
		expect(trackerReleaseGroup(name)).toBe(expected)
	})

	it.each([
		['Film.2160p.DV.HEVC-Group', ['dolby-vision']],
		['Film 2160p [dVi]-Group', ['dolby-vision']],
		['Film.2160p.DoVi-GROUP', ['dolby-vision']],
		['Film.2160p.Dolby.Vision-Group', ['dolby-vision']],
		['Film.2160p-Dolby_Vision', ['dolby-vision']],
		['Aladdin 1992 2160p UHD BluRay REMUX DVP8 HDR HEVC TrueHD 7.1 Atmos-FraMeSToR', ['dolby-vision', 'hdr']],
		['Film.2160p.[dVp8]-Group', ['dolby-vision']],
		['Film.2160p.DVP80-DVP8Group', []],
		['Film.2160p.HDR-Group', ['hdr']],
		['Film.2160p.hdr10-Group', ['hdr']],
		['Film.2160p.HDR10+-Group', ['hdr']],
		['Film.2160p-HDR10P', ['hdr']],
		['Film.2160p-HDR10PLUS', ['hdr']],
		['Film.2160p.HLG-Group', ['hdr']],
		['Film.2160p.PQ-Group', ['hdr']],
		['Film.2160p.HDR10P.DV.DoVi-Group', ['dolby-vision', 'hdr']],
		['Film.1080p.DVDRip.DVDr.HDRip.DViX-HDR10PGroup', []],
	])('tags the video formats in %s', (name, expected) => {
		expect(trackerReleaseVideoFormats(name)).toEqual(expected)
	})

	it.each([
		['Film.1080p.H264-Group', ['h264']],
		['Film.1080p.h.264-Group.torrent', ['h264']],
		['Film.1080p.x264-Group', ['h264']],
		['Film.1080p-[AvC].mkv', ['h264']],
		['Film.2160p.H265-Group', ['h265']],
		['Film.2160p.h.265-Group.mkv', ['h265']],
		['Film.2160p.x265-Group', ['h265']],
		['Film (2160p WEB-DL - hEvC)', ['h265']],
		['Film.2160p.H.265.HEVC.x265.AVC.x264.H264-Group', ['h264', 'h265']],
		['Film.2160p-H264_HEVC', ['h264', 'h265']],
		['Film.2160p.H265-Team_X264', ['h265']],
		['Film.1080p-[Team_HEVC]', []],
		['Film.1080p.AVC1X.H.2640.X2650.H2650.HEVCC.éAVC-Team', []],
		['Film.1080p-AVC1', ['h264']],
		['Film.2160p-HEVC10', ['h265']],
		['Film [1080p] [aV01]-Group', ['av1']],
		['Film.2160p.av1.AV01-Group', ['av1']],
		['Film.2160p-AV01', ['av1']],
		['Film.2160p.AV1-HEVC_X264', ['h264', 'h265', 'av1']],
		['Film.1080p.HEVC-Team_AV1', ['h265']],
		['Film.1080p.AV10.AV01X.éAV1-Team', []],
	])('tags the video codecs in %s', (name, expected) => {
		expect(trackerReleaseCodecs(name)).toEqual(expected)
	})

	it.each([
		['Movie.2160p.BluRay.REMUX.HEVC-Group', 'remux'],
		['Movie.2160p.WEB-DL.x264.Remux-Group', 'remux'],
		['Movie.2160p-BDRemux', 'remux'],
		['Movie.1080p.WEB-DL.x264-Group', 'web-dl'],
		['[HONE] Movie [1080p] WEB-DL x264 [851FAC01].mkv', 'web-dl'],
		['Movie.1080p.WEB-DL-AV01', 'web-dl'],
		['Movie.1080p.WEB_DL.x264-Team_Remux', 'web-dl'],
		['Movie (1080p WEB-DL - Team_Remux).mkv', 'web-dl'],
		['Movie.1080p.WEBDL-Group', 'web-dl'],
		['Movie.1080p.WEB-DLMux.x264-Group', 'web-dl'],
		['Movie.1080p.NF.WEB.x265-Group', 'web-dl'],
		['Movie.1080p-WEB', 'web-dl'],
		['Movie.1080p-NetflixUHD', 'web-dl'],
		['Movie.1080p.WEB [DL]-Group', 'web-dl'],
		['Movie.1080p.Web.DL.WEBRip-Group', 'web-dl'],
		['Movie.1080p.WEBRip.HEVC-Group', 'webrip'],
		['Movie.1080p.Web-Rip.x265-Group', 'webrip'],
		['Movie.1080p.Web-DLRip-Group', 'webrip'],
		['Movie.1080p.Web-DL.Rip-Group', 'webrip'],
		['Movie.1080p.WEBMux.x264-Group', 'webrip'],
		['Movie.1080p-[Encode].mkv', 'encode'],
		['Movie.1080p.BluRay.x264-Group', 'encode'],
		['Movie.2160p.BluRay-x_265.torrent', 'encode'],
		['Movie.1080p.AVC.HEVC.H.264.H265-Group', undefined],
		['Movie.1080p.AV1-Group', undefined],
		['Movie.1080p.Complete.BluRay.x264-Group', 'full-disc'],
		['Movie.2160p.Full.UHD.Blu-Ray.x265-Group', 'full-disc'],
		['Movie.1080p.BluRay.x264-BDMV', 'full-disc'],
		['Movie.1080p.BluRay.x264-BD50', 'full-disc'],
		['Movie.1080p.x264-Group.iso', 'full-disc'],
		['Movie.1080p.x264-Group.ISO.torrent', 'full-disc'],
		['Movie.1080p.BluRay.AVC-Group', 'full-disc'],
		['Movie.1080p.BluRay.AVC-Group.mkv', undefined],
		['Movie.1080p.BluRay.HEVC-Group', undefined],
		['Movie.1080p-3D-BD', 'full-disc'],
		['Movie.1080p.BR-DISK-Group', 'full-disc'],
		['Movie.NTSC.4xDVD9.DD.5.1-Group', 'full-disc'],
		['Movie.PAL.VIDEO_TS-Group', 'full-disc'],
		['Movie.480p.DVDRip-Group', 'encode'],
		['Movie.1080i.HDTV.x264-Group', 'hdtv'],
		['Show.S01.Complete.1080p.BluRay.x264-Group', 'encode'],
		['Movie.1080p.SomeWebripness.éRemux.Decoderx264-Group', undefined],
		['Movie.1080p.HEVC-Team_web_dl', undefined],
	])('tags the primary release type in %s', (name, expected) => {
		expect(trackerReleaseType(name)).toBe(expected)
	})

	it('uses UNIT3D display metadata even when the name suggests a different classification', () => {
		const result = { ...release('disc', 'Blutopia', 'Movie.2160p.WEB-DL-Group', 50), releaseType: 'Full Disc', resolution: '1080p' }
		expect(trackerReleaseType(result)).toBe('full-disc')
		expect(trackerReleaseResolution(result)).toBe('1080p')
		expect(trackerReleaseType({ ...result, releaseType: 'Custom tracker type' })).toBe('web-dl')
		expect(trackerReleaseResolution({ ...result, resolution: 'Unspecified' })).toBe('2160p')
		expect(trackerReleaseExactResolution({ ...result, resolution: '1080i' })).toBe('1080i')
	})

	it.each([
		['Film.1080p.AMZN.WEB-DL.x264-Group', 'web-dl'],
		['Film.1080p.ATVP.WEB.x265-Group', 'web-dl'],
		['Film.1080p.WEBRip.x265-Group', 'webrip'],
		['Film.1080p.BluRay.x264-Team_WEB_DL', 'encode'],
		['Film.1080p.BluRay.x264-Group', 'encode'],
	])('lets a specific web source in %s override a generic tracker Encode label', (name, expected) => {
		const result = { ...release('encoded', 'Blutopia', name, 50), releaseType: 'Encode' }
		expect(trackerReleaseType(result)).toBe(expected)
		expect(trackerReleaseMedium(result)).toBe(expected === 'encode' ? 'Blu-ray' : 'Web')
	})

	it('distinguishes the medium from the release type', () => {
		expect(trackerReleaseMedium({ name: 'Movie.1080p.Blu-Ray.x264-Group', releaseType: 'Encode' })).toBe('Blu-ray')
		expect(trackerReleaseMedium('Movie.1080p-BluRay')).toBe('Blu-ray')
		expect(trackerReleaseMedium({ name: 'Movie', releaseType: 'DVD Disc' })).toBe('DVD')
		expect(trackerReleaseMedium({ name: 'Movie', releaseType: 'Web-DL' })).toBe('Web')
		expect(trackerReleaseMedium('Movie.1080i.HDTV-Group')).toBe('HDTV')
		expect(trackerReleaseMedium({ name: 'Movie.1080i.HDTV-Group', releaseType: 'Encode' })).toBe('HDTV')
		expect(trackerReleaseMedium('Movie.1080p.BluRay.DVD-Group')).toBeUndefined()
		expect(trackerReleaseMedium('Movie.2160p.UHD-Group')).toBeUndefined()
	})
})

describe('cross-seed opportunities', () => {
	it('keeps every result sharing an exact resolution and size across different trackers', () => {
		const releases = [
			release('first', 'Aither', 'Film.2160p-ORIGINAL', 100),
			release('same-tracker', ' aither ', 'Film [2160P] - RELEASE', 100),
			release('cross-seed', 'Blutopia', 'Film.2160p-RELEASE', 100),
			release('one-byte-difference', 'Blutopia', 'Film.2160p-ORIGINAL', 101),
			release('different-resolution', 'Blutopia', 'Film.1080p-ORIGINAL', 100),
			release('unique', 'Blutopia', 'Film.720p-ORIGINAL', 99),
		]
		expect(crossSeedOpportunityIds(releases)).toEqual(new Set(['first', 'same-tracker', 'cross-seed']))
		expect(crossSeedOpportunityIds(releases.slice(0, 2))).toEqual(new Set())
	})

	it('compares exact resolutions within Other and omits uncertain or unavailable evidence', () => {
		const releases = [
			release('480-a', 'Aither', 'Film.480p-GROUP', 50),
			release('480-b', 'Blutopia', 'Film.480P-GROUP', 50),
			release('576', 'Blutopia', 'Film.576p-GROUP', 50),
			release('mixed', 'Blutopia', 'Film.480p.576p-GROUP', 50),
			release('unknown-a', 'Aither', 'Film.HD-GROUP', 50),
			release('unknown-b', 'Blutopia', 'Film.HD-GROUP', 50),
			release('null-a', 'Aither', 'Film.480p-GROUP', null),
			release('null-b', 'Blutopia', 'Film.480p-GROUP', null),
			release('zero-a', 'Aither', 'Film.480p-GROUP', 0),
			release('zero-b', 'Blutopia', 'Film.480p-GROUP', 0),
		]
		expect(crossSeedOpportunityIds(releases)).toEqual(new Set(['480-a', '480-b']))
	})

	it('checks the source resolution and exact size difference for dedicated cross-seed searches', () => {
		const releases = [
			{ ...release('match', 'Aither', 'Film.720p-GROUP', 50), sizeDifference: 0 },
			{ ...release('different-resolution', 'Aither', 'Film.1080p-GROUP', 50), sizeDifference: 0 },
			{ ...release('different-size', 'Blutopia', 'Film.720p-GROUP', 51), sizeDifference: 1 },
			{ ...release('unknown', 'Blutopia', 'Film.720p-GROUP', null), sizeDifference: 0 },
			release('missing-source-size', 'Blutopia', 'Film.720p-GROUP', 50),
		]
		expect(crossSeedOpportunityIds(releases, 'Film [720P]-GROUP')).toEqual(new Set(['match']))
		expect(crossSeedOpportunityIds(releases, 'Film.HD-GROUP')).toEqual(new Set())
	})

	it('compares exact resolutions declared by trackers in addition to those inferred from a name', () => {
		const releases = [
			{ ...release('reported', 'Aither', 'Film.2160p-Group', 50), resolution: '1080i', sizeDifference: 0 },
			release('inferred', 'Blutopia', 'Film.1080i-Group', 50),
			release('different', 'Blutopia', 'Film.1080p-Group', 50),
			release('different-size', 'Blutopia', 'Film.1080i-Group', 51),
		]
		expect(crossSeedOpportunityIds(releases)).toEqual(new Set(['reported', 'inferred']))
		expect(crossSeedOpportunityIds(releases, 'Film.1080i-Group')).toEqual(new Set(['reported']))
	})
})
