// @vitest-environment node

import { describe, expect, it } from 'vitest'
import type { LibraryFile, LibraryTorrentLink } from '../src/types/library-inventory.ts'
import type { MediaCandidate, ProviderEpisode } from '../src/types/library-media.ts'
import {
	buildEpisodes,
	chooseMatch,
	collectMediaGroups,
	getLocalStatus,
	getTorrentStatus,
	indexMediaTorrentFiles,
	movieFolderObservationKey,
	parseEpisode,
	parseMovieRelease,
} from './media-matching.ts'

const URL_SAFE_KEY = /^[\w-]+$/
const therapyRelease = 'En.Therapie.2021.S01.E01.VOF.1080p.Bluray.Remux.AVC.DTS-HD.MA.5.1-FtLi.mkv'
const animeRelease = '[Kametsu]_Your_Lie_in_April_01_[Blu-Ray][1080p][Hi10][850046A1].mkv'

function file(path: string, overrides: Partial<LibraryFile> = {}): LibraryFile {
	return {
		root: 'tvshows',
		path,
		size: 20,
		modifiedAt: '2026-01-01',
		stale: false,
		association: 'unassociated',
		torrents: [],
		...overrides,
	}
}

function candidate(overrides: Partial<MediaCandidate> = {}): MediaCandidate {
	return { id: 1, title: 'Harbor Lights', year: 2024, slug: null, aliases: [], ...overrides }
}

function episode(season: number, number: number): ProviderEpisode {
	return { id: season * 100 + number, season, number, title: `Episode ${number}`, airDate: null }
}

function torrent(overrides: Partial<LibraryTorrentLink> = {}): LibraryTorrentLink {
	return { hash: 'fixture', name: 'Harbor.Lights.2024', index: 0, priority: 1, progress: 0, evidence: 'path', ...overrides }
}

describe('media matching', () => {
	it('groups video editions, ignores extras, and keeps meaningful numeric titles', () => {
		const files = [
			file('1917 (2019)/1917.2019.1080p.BluRay.mkv', { root: 'movies' }),
			file('1917 (2019)/1917.2019.2160p.BluRay.mkv', { root: 'movies' }),
			file('1917 (2019)/Extras/Trailer.mkv', { root: 'movies' }),
			file('1917.2019.srt', { root: 'movies' }),
			file('Harbor Lights (2024)/Season.01/01 - Arrival.mkv'),
			file('Harbor.Lights.2024.S01E02.1080p.mkv'),
			file('Harbor.Lights.2024.S01E03.sample.mkv'),
		]
		const [movie, show] = collectMediaGroups(files)
		expect(movie).toMatchObject({ kind: 'movie', title: '1917', year: 2019, folder: '1917 (2019)', files: files.slice(0, 2) })
		expect(show).toMatchObject({ kind: 'show', title: 'Harbor Lights', year: 2024, files: files.slice(4, 6) })
		expect(show.key).toMatch(URL_SAFE_KEY)
	})

	it('keeps dated movie features and omits marked extras when the folder contains its main feature', () => {
		const folder = 'Star.Wars.Episode.IX.The.Rise.of.Skywalker.2019.Hybrid.2160p.UHD.BluRay.REMUX.HEVC'
		const markedExtra = 'Aliens.in.the.Desert.BRRip.x264-other.mp4'
		const mainFeature = file(`${folder}/${folder}.mkv`, { root: 'movies', size: 60_000 })
		const secondFeature = file(`${folder}/Harbor.Lights.2024.1080p.BluRay.mkv`, { root: 'movies', size: 18_000 })
		const standalone = file(`Unsorted/${markedExtra}`, { root: 'movies' })
		const groups = collectMediaGroups([
			mainFeature,
			file(`${folder}/${markedExtra}`, { root: 'movies' }),
			file(`${folder}/Digital.Extras.1080p.BluRay-other.mkv`, { root: 'movies' }),
			secondFeature,
			standalone,
		])

		expect(groups).toMatchObject([
			{ title: 'Star Wars Episode IX The Rise of Skywalker', year: 2019, folder, files: [mainFeature, secondFeature] },
			{ title: 'Unsorted', files: [standalone] },
		])
	})

	it('uses the root movie folder for its year and aliases and keeps nested videos under that folder', () => {
		const folder = 'Aku.wa.sonzai.shinai.2023.AKA.Evil.Does.Not.Exist.1080p.BluRay'
		const nestedFolder = 'Wrong.Movie.2003.1080p'
		const nested = file(`${folder}/${nestedFolder}/${nestedFolder}.mkv`, { root: 'movies' })
		const anotherCopy = file(`${folder}/Alternate cut/01.mkv`, { root: 'movies' })
		const flat = file('Unfiled.Movie.2025.1080p.mkv', { root: 'movies' })
		const renamed = file(`${folder}/Different.Label.1999.mkv`, { root: 'movies' })

		const groups = collectMediaGroups([nested, anotherCopy, flat])
		expect(groups).toHaveLength(1)
		expect(groups[0]).toMatchObject({
			key: movieFolderObservationKey(folder),
			folder,
			folders: [folder],
			title: 'Aku wa sonzai shinai',
			year: 2023,
			knownTitles: expect.arrayContaining(['Evil Does Not Exist']),
			files: [nested, anotherCopy],
		})
		expect(groups[0].legacyMovieKeys?.map((key) => JSON.parse(Buffer.from(key, 'base64url').toString('utf8')))).toContainEqual([
			'movie',
			`${folder}/${nestedFolder}`,
			'wrong movie',
			2003,
		])
		expect(collectMediaGroups([renamed])[0].key).toBe(groups[0].key)
	})

	it('leaves the year unknown when only a movie filename has a year', () => {
		const movie = file('Harbor Lights/Harbor.Lights.2024.1080p.mkv', { root: 'movies' })
		expect(collectMediaGroups([movie])).toMatchObject([{ title: 'Harbor Lights', year: null, folder: 'Harbor Lights' }])
	})

	it.each([
		['1917.2019.UHD.BluRay.mkv', '1917', 2019],
		['Blade.Runner.2049.2017.REPACK2.2160p.mkv', 'Blade Runner 2049', 2017],
		['Blade Runner (1982) [The Final Cut] [UHD] [PROPER] [2160p].mkv', 'Blade Runner', 1982],
		['Almost.Famous.2000.The.Bootleg.Cut.1080p.mkv', 'Almost Famous', 2000],
		['Oppenheimer.2023.IMAX.LIMITED.2160p.mkv', 'Oppenheimer', 2023],
		['Blade.Runner.1982.UHD.DV.2160p.mkv', 'Blade Runner', 1982],
		['Example.Film.2025.IMAX.Enhanced.2160p.mkv', 'Example Film', 2025],
		['Example.Film.2025.The.Ultimate.Cut.2160p.mkv', 'Example Film', 2025],
		['Example.Film.2025.The.Extended.Cut.UHD.2160p.mkv', 'Example Film', 2025],
		['Example.Film.2025.The.Extended.Edition.2160p.mkv', 'Example Film', 2025],
		['Les.Miserables.2019.UHD.FRENCH.2160p.mkv', 'Les Miserables', 2019],
		['Big.Fish.And.Begonia.2016.CHINESE.1080p.BluRay.x264.DTS-WiKi.mkv', 'Big Fish And Begonia', 2016],
		['Example.Film.2024.Mandarin.UHD.2160p.mkv', 'Example Film', 2024],
		['Example.Film.2024.Cantonese.1080p.mkv', 'Example Film', 2024],
		['Emergency.Declaration.2021.KOREAN.1080p.mkv', 'Emergency Declaration', 2021],
		['Can.You.Ever.Forgive.Me.2018.INTERNAL.1080p', 'Can You Ever Forgive Me', 2018],
		['Dances.with.Wolves.1990.DC.1080p', 'Dances with Wolves', 1990],
		['Sputnik.2020.RUSSIAN.1080p', 'Sputnik', 2020],
		['The.Innocents.2021.NORWEGIAN.1080p', 'The Innocents', 2021],
		['Vitalina.Varela.2019.PORTUGUESE.1080p', 'Vitalina Varela', 2019],
		['You.Wont.Be.Alone.2022.MACEDONIAN.1080p.mkv', 'You Wont Be Alone', 2022],
		['Monster.2023.Dual.Audio.1080p.mkv', 'Monster', 2023],
		['Blade.Runner.2049.UHD.DV.Story.2160p.mkv', 'Blade Runner 2049 UHD DV Story', null],
		['2001.A.Space.Odyssey.1968.Extended.Edition.1080p.mkv', '2001 A Space Odyssey', 1968],
		['1984.UHD.2160p.mkv', '1984 UHD', null],
		['2001.A.Space.Odyssey.1080p.mkv', '2001 A Space Odyssey', null],
	])('parses the title and year from %s', (release, title, year) => {
		expect(parseMovieRelease(release)).toEqual({ title, year })
	})

	it('extracts a year with release qualifiers before an AKA separator and preserves both movie titles', () => {
		expect(parseMovieRelease('Aku.wa.sonzai.shinai.2023.UHD.REPACK.A.K.A.Evil.Does.Not.Exist.1080p.mkv')).toEqual({
			title: 'Aku wa sonzai shinai',
			year: 2023,
			knownTitles: ['Evil Does Not Exist'],
		})
	})

	it('uses exact movie aliases on the release year and retains the unique same-year fallback', () => {
		const [movie] = collectMediaGroups([file('Bodies.Bodies.Bodies.2022.ENGLISH.REPACK.1080p/main.mkv', { root: 'movies' })])
		const exact = candidate({ title: 'Translated Title', aliases: ['Bodies, Bodies, Bodies'], year: 2022 })
		const loose = candidate({ id: 2, title: 'Bodies', year: 2022 })
		const remake = candidate({ id: 3, title: 'Bodies Bodies Bodies', year: 2024 })
		const duplicate = { ...exact, id: 4 }

		expect(movie).toMatchObject({ title: 'Bodies Bodies Bodies', year: 2022 })
		expect(chooseMatch(movie, [loose, remake, exact, exact])).toBe(exact)
		expect(chooseMatch(movie, [exact, loose, duplicate])).toBeUndefined()
		expect(chooseMatch(movie, [remake, loose])).toBe(loose)
		expect(chooseMatch(movie, [remake])).toBeUndefined()
	})

	it('requires an exact normalized title or alias and avoids choosing a remake without the year', () => {
		const [dated] = collectMediaGroups([file('Harbor Lights (2024)/S01E01.mkv')])
		const [undated] = collectMediaGroups([file('Harbor Lights/S01E01.mkv')])
		const options = [candidate({ id: 2, year: 1994 }), candidate({ title: 'Port Lights', aliases: ['Harbor-Lights'] })]
		expect(chooseMatch(dated, options)?.id).toBe(1)
		expect(chooseMatch(undated, options)).toBeUndefined()
		expect(chooseMatch(dated, [candidate({ title: 'Harbor Lights II' })])).toBeUndefined()
	})

	it('matches flat and nested dotted episode releases to the dated TVDB country edition', () => {
		const folder = 'TV/En thérapie (2021) [tvdb-67]'
		const flat = file(therapyRelease)
		const nested = file(`${folder}/Season 1/${therapyRelease}`)
		const [group] = collectMediaGroups([flat, nested])
		const french = candidate({ title: 'En thérapie (FR)', year: 2021 })
		const other = candidate({ id: 2, title: 'En thérapie', year: 2012 })
		expect(group).toMatchObject({ title: 'En Therapie', year: 2021, files: [flat, nested], folders: [folder] })
		expect(chooseMatch(group, [other, french])).toBe(french)
		expect(chooseMatch(group, [french, { ...french, id: 3, title: 'En thérapie (CA)' }])).toBeUndefined()
		expect(chooseMatch({ ...group, year: null }, [french])).toBeUndefined()
		const member = { root: 'tvshows' as const, path: `${folder}/Season 1/02 - Adel.mkv`, torrent: torrent() }
		const wrongMember = { ...member, path: 'TV/Another series/Season 1/03.mkv' }
		const members = indexMediaTorrentFiles([member, wrongMember], () => undefined).show(group, french)
		expect(members).toEqual([member])
		expect(
			buildEpisodes(group, french, [episode(1, 1), episode(1, 2)], members, { filesystemHealthy: true, torrentHealthy: true })
		).toMatchObject([
			{ localStatus: 'present', files: [flat, nested] },
			{ localStatus: 'absent', torrentStatus: 'queued' },
		])
		const translatedFolder = file(`In.Therapy.FR.2021/Season.01/${therapyRelease}`)
		const [translatedGroup] = collectMediaGroups([translatedFolder])
		const matched = { ...translatedGroup, title: french.title, knownTitles: [translatedGroup.title] }
		expect(buildEpisodes(matched, french, [episode(1, 1)], [], { filesystemHealthy: true, torrentHealthy: true })).toMatchObject([
			{ localStatus: 'present', files: [translatedFolder] },
		])
		expect(parseEpisode('En.Therapie.2021.S.01.E.02.E.03.mkv').coordinates).toEqual([
			{ season: 1, number: 2 },
			{ season: 1, number: 3 },
		])
	})

	it('uses episode years in undated folders without replacing saved observation keys', () => {
		const folder = 'En.Therapie.S01.1080p'
		const [indexed] = collectMediaGroups([file(`${folder}/01.mkv`)])
		const [dated] = collectMediaGroups([file(`${folder}/${therapyRelease}`)])
		const [conflict] = collectMediaGroups([file(`${folder}/${therapyRelease}`), file(`${folder}/En.Therapie.2012.S01.E02.mkv`)])
		expect(dated).toMatchObject({ key: indexed.key, title: 'En Therapie', year: 2021 })
		expect(conflict).toMatchObject({ key: indexed.key, year: null })
	})

	it('parses release revisions and names with a trailing year separator', () => {
		expect(parseEpisode('Animated Series (1992) - S01E05v2 - The Episode.mkv')).toEqual({
			coordinates: [{ season: 1, number: 5 }],
			taggedTitle: { title: 'Animated Series', year: 1992 },
		})
		expect(parseEpisode('[Release Group] Series (2003) Season.04.E01.1440x1080.x264.mkv')).toEqual({
			coordinates: [{ season: 4, number: 1 }],
			taggedTitle: { title: 'Series', year: 2003 },
		})
		expect(parseEpisode('[Show Name] - S01E05.mkv').taggedTitle?.title).toBe('[Show Name]')
		expect(parseEpisode('Series.S03E240.x264.1920x1080.mkv').coordinates).toEqual([{ season: 3, number: 240 }])
		expect(parseEpisode('Series.1x02.x03.2160p.mkv').coordinates).toEqual([
			{ season: 1, number: 2 },
			{ season: 1, number: 3 },
		])
		expect(parseEpisode('Series (Creditless ED ep13) [BDRip 1920x1080 x264 FLAC].mkv').coordinates).toEqual([])
	})

	it('uses folder season evidence for episode-only, dash and compact filenames', () => {
		expect(parseEpisode('Series/Season.03/[Release Group] Series - 01v2 (1080p).mkv')).toEqual({
			coordinates: [{ season: 3, number: 1 }],
			taggedTitle: { title: 'Series', year: null },
		})
		expect(parseEpisode('Series/Season.04/Series.EP01.1080p.mkv').coordinates).toEqual([{ season: 4, number: 1 }])
		expect(parseEpisode('Series/Season.04/Series.S0401.1080p.mkv').coordinates).toEqual([{ season: 4, number: 1 }])
		expect(parseEpisode('Series/Season.03/Series.S0401.1080p.mkv').coordinates).toEqual([])
		expect(parseEpisode('Series/Series.S0401.1080p.mkv').coordinates).toEqual([])
		expect(parseEpisode('Series/[Release Group] Series - 01v2 (1080p).mkv')).toEqual({
			coordinates: [],
			taggedTitle: { title: 'Series', year: null },
			seasonlessEpisode: 1,
		})
		expect(parseEpisode('Series/Series S3 - 01v2 (1080p).mkv').coordinates).toEqual([{ season: 3, number: 1 }])
		expect(parseEpisode('Series/Series EP01 (1080p).mkv').coordinates).toEqual([])
		expect(parseEpisode('Series/Season.03/Series - Creditless ED ep13.mkv').coordinates).toEqual([])
	})

	it.each([
		['Series E07 Complete.mkv', 1, 7],
		['Series(E07).mkv', 1, 7],
		['Series[E07].mkv', 1, 7],
		['Series.E07.mkv', 1, 7],
		['Series_E07_1080p.mkv', 1, 7],
		['Series—E07！.mkv', 1, 7],
		['Series「e07」.mkv', 1, 7],
		['Series/E07.mkv', 1, 7],
		['Series/S02/Season 05/Volume/Series.[E07].mkv', 5, 7],
		['Series/Archive(S06)/Series.E07.mkv', 6, 7],
		['Series/Season (06)/Series.E07.mkv', 6, 7],
		['Series/Series.S06E07.1080p/E07.mkv', 6, 7],
		['Series/Specials/Series.[E00].mkv', 0, 0],
		['Series/Season.05/Series[S02]—E07.mkv', 2, 7],
		['Series/Season.05/Series[E07]「S02」.mkv', 2, 7],
		['Series/Season.05/Series.S00E00.mkv', 0, 0],
		['Series.S000012.E000034.mkv', 12, 34],
	] as const)('reads episode and season from %s', (path, season, number) => {
		expect(parseEpisode(path).coordinates).toEqual([{ season, number }])
	})

	it('requires token boundaries next to standalone episode and season numbers', () => {
		for (const path of [
			'Series.NameE07.mkv',
			'Series.猫E07.mkv',
			'Series.E07猫.mkv',
			'Series.E07extra.mkv',
			'Series.E07٩.mkv',
			'Series/Season.03/Series.猫E07.mkv',
			'Series/Season.03/E07猫.mkv',
			'Series/Season.03/Series.XS02E07.mkv',
		]) {
			expect(parseEpisode(path).coordinates).toEqual([])
		}
		expect(parseEpisode('Series/Season.03/Series.XS02.E07.mkv').coordinates).toEqual([{ season: 3, number: 7 }])
		expect(parseEpisode('Series/Season.03/Series.猫S02.E07.mkv').coordinates).toEqual([{ season: 3, number: 7 }])
	})

	it('preserves multiple episodes and legacy season and episode syntax', () => {
		expect(parseEpisode('Series[E02]—E03[S04].mkv').coordinates).toEqual([
			{ season: 4, number: 2 },
			{ season: 4, number: 3 },
		])
		expect(parseEpisode('Series.S04E02E03.mkv').coordinates).toEqual([
			{ season: 4, number: 2 },
			{ season: 4, number: 3 },
		])
		expect(parseEpisode('Series.4x02.mkv').coordinates).toEqual([{ season: 4, number: 2 }])
		expect(parseEpisode('Series.4x02.[E03].mkv').coordinates).toEqual([
			{ season: 4, number: 2 },
			{ season: 4, number: 3 },
		])
	})

	it('keeps E-prefixed checksums out of releases that already name their episodes', () => {
		expect(parseEpisode('Spy.x.Family.S01E17.1080p.WEBDL.x264.E6581239-SubsPlease.mkv').coordinates).toEqual([
			{ season: 1, number: 17 },
		])
		expect(parseEpisode('Spy.x.Family.E17.1080p.WEBDL.x264.E6581239-SubsPlease.mkv').coordinates).toEqual([{ season: 1, number: 17 }])
		expect(parseEpisode('Series.1080p.[E17].mkv').coordinates).toEqual([{ season: 1, number: 17 }])
	})

	it('assigns a local file whose episode token uses brackets and defaults to season one', () => {
		const local = file('Harbor Lights (2024)/Harbor Lights (2024) [E07].mkv')
		const flat = file('Harbor Lights (2024) [E07].mkv')
		const [group] = collectMediaGroups([local, flat])
		expect(
			buildEpisodes(group, candidate(), [episode(1, 7), episode(2, 7)], [], { filesystemHealthy: true, torrentHealthy: true })
		).toMatchObject([
			{ localStatus: 'present', files: [local, flat] },
			{ localStatus: 'absent', files: [] },
		])
	})

	it('keeps parenthesized letters in show titles when reading a folder season', () => {
		const local = file('Ovni(s).2021/Season (01)/Ovni(s).[E01].mkv')
		const [group] = collectMediaGroups([local])
		expect(group).toMatchObject({ title: 'Ovni(s)', year: 2021 })
		expect(parseEpisode(local.path).coordinates).toEqual([{ season: 1, number: 1 }])
	})

	it('matches flat and nested release-group filenames with a bare episode before the technical tags', () => {
		const flat = file(animeRelease)
		const seasonFolder = file(`Your Lie in April/Season 2/${animeRelease}`)
		const anime = candidate({ title: 'Your Lie in April', year: 2014 })
		const groups = collectMediaGroups([flat, seasonFolder])
		expect(groups).toHaveLength(1)
		const [group] = groups
		expect(group).toMatchObject({ title: 'Your Lie in April', files: [flat, seasonFolder] })
		expect(chooseMatch(group, [anime])).toBe(anime)
		expect(parseEpisode(flat.path)).toEqual({
			coordinates: [{ season: 1, number: 1 }],
			taggedTitle: { title: anime.title, year: null },
		})
		expect(
			buildEpisodes(group, anime, [episode(1, 1), episode(1, 2), episode(2, 1)], [], {
				filesystemHealthy: true,
				torrentHealthy: true,
			})
		).toMatchObject([
			{ localStatus: 'present', files: [flat] },
			{ localStatus: 'absent', files: [] },
			{ localStatus: 'present', files: [seasonFolder] },
		])
	})

	it('honors a filename season and keeps technical numbers out of the episode list', () => {
		const labeled = animeRelease.replace('_01_', '_S03_01v2_').replace('850046A1', 'E8500461')
		expect(parseEpisode(`Your Lie in April/Season 2/${labeled}`)).toEqual({
			coordinates: [{ season: 3, number: 1 }],
			taggedTitle: { title: 'Your Lie in April', year: null },
		})
		for (const name of [
			'[Kametsu]_Your_Lie_in_April_2014_[Blu-Ray][1080p][Hi10][850046A1].mkv',
			'[Kametsu]_Your_Lie_in_April_[Blu-Ray][1080p][Hi10][850046A1].mkv',
			'[Kametsu]_86_[Blu-Ray][1080p][Hi10][850046A1].mkv',
		]) {
			expect(parseEpisode(name).coordinates).toEqual([])
		}
	})

	it('requires matching pack evidence for unmarked numbers without release-group tags', () => {
		const pack = 'Series (1990)/Series 01-39 [1080p BluRay]'
		expect(parseEpisode(`${pack}/Series 01 [1080p BluRay].mkv`)).toEqual({
			coordinates: [],
			taggedTitle: { title: 'Series', year: null },
			seasonlessEpisode: 1,
		})
		expect(parseEpisode(`${pack}/Series 40 [1080p BluRay].mkv`)).toEqual({ coordinates: [] })
		expect(parseEpisode(`${pack}/Other Series 01 [1080p BluRay].mkv`)).toEqual({ coordinates: [] })
		expect(parseEpisode('Series/Series 01 [1080p BluRay].mkv')).toEqual({ coordinates: [] })
	})

	it('combines multiple episodes, specials, partial files, and torrents without a local copy', () => {
		const [group] = collectMediaGroups([
			file('Harbor Lights (2024)/Season.01/Harbor.Lights.S01E01E02.mkv'),
			file('Harbor Lights (2024)/Season.01/03 - Storm.mkv.!qB', {
				association: 'linked',
				torrents: [torrent({ progress: 0.3 })],
			}),
			file('Harbor Lights (2024)/Specials/01 - Behind the scenes.mkv'),
		])
		const rows = buildEpisodes(
			group,
			candidate(),
			[episode(1, 1), episode(1, 2), episode(1, 3), episode(1, 4), episode(1, 5), episode(0, 1)],
			[
				{ root: null, path: '/downloads/Harbor.Lights.2024.S01E04.mkv', torrent: torrent({ hash: 'queued' }) },
				{ root: null, path: '/downloads/Other.Show.S01E05.mkv', torrent: torrent({ hash: 'unrelated', progress: 1 }) },
				{
					root: 'tvshows',
					path: 'Harbor Lights (1994)/Harbor.Lights.S01E05.mkv',
					torrent: torrent({ hash: 'wrong-remake', progress: 1 }),
				},
			],
			{ filesystemHealthy: true, torrentHealthy: true }
		)
		expect(rows.map(({ localStatus, torrentStatus }) => [localStatus, torrentStatus])).toEqual([
			['present', 'none'],
			['present', 'none'],
			['partial', 'downloading'],
			['absent', 'queued'],
			['absent', 'none'],
			['present', 'none'],
		])
	})

	it('accepts a TVDB alias that explicitly includes the year carried by the release', () => {
		const local = file('Harbor.Lights.2023/Season.01/Harbor.Lights.2023.S01E01.First.Journey.mkv')
		const editions = candidate({ title: 'Harbor Lights (2023)', year: 2024, aliases: ['Harbor Lights 2023'] })
		const [group] = collectMediaGroups([local])
		const matched = { ...group, title: editions.title, year: editions.year, knownTitles: [group.title] }
		expect(buildEpisodes(matched, editions, [episode(1, 1)], [], { filesystemHealthy: true, torrentHealthy: true })).toMatchObject([
			{ localStatus: 'present', files: [local] },
		])
	})

	it.each([{ title: 'The Last Voyage' }, { title: 'Le Dernier Voyage', aliases: ['The Last Voyage'] }])(
		'checks a mistyped local title against $title or the confirmed folder edition',
		(label) => {
			const root = 'Harbor.Lights.2024/Season.01'
			const titleBased = file(`${root}/Harbr.Lights.S01E01.The.Last.Voyage.1080p.mkv`)
			const yearBased = file(`${root}/Harbr.Lights.2024.S01E02.1080p.mkv`)
			const wrongLabel = file(`${root}/Harbr.Lights.S01E03.Different.Voyage.1080p.mkv`)
			const [group] = collectMediaGroups([titleBased, yearBased, wrongLabel])
			const listings = [{ ...episode(1, 1), ...label }, episode(1, 2), { ...episode(1, 3), title: 'An Unexpected Arrival' }]
			expect(buildEpisodes(group, candidate(), listings, [], { filesystemHealthy: true, torrentHealthy: true })).toMatchObject([
				{ title: label.title, localStatus: 'present', files: [titleBased] },
				{ localStatus: 'present', files: [yearBased] },
				{ localStatus: 'unknown', files: [] },
			])
		}
	)

	it('uses a lone regular season only for a named episode inside its observed show folder', () => {
		const local = file('Harbor.Lights.2024/[Group] Harbor Lights - 01v2 [1080p].mkv')
		const unrelated = file('Harbor.Lights.2024/[Group] Other Show - 02 [1080p].mkv')
		const [group] = collectMediaGroups([local, unrelated])
		const health = { filesystemHealthy: true, torrentHealthy: true }
		expect(buildEpisodes(group, candidate(), [episode(2, 1), episode(2, 2)], [], health)).toMatchObject([
			{ localStatus: 'present', files: [local] },
			{ localStatus: 'unknown', files: [] },
		])
		expect(buildEpisodes(group, candidate(), [episode(1, 1), episode(2, 1)], [], health)).toMatchObject([
			{ localStatus: 'unknown', files: [] },
			{ localStatus: 'unknown', files: [] },
		])
	})

	it('maps episode ranges without attributing source outages to missing episodes', () => {
		const [group] = collectMediaGroups([
			file('Harbor Lights/Season.01/Harbor.Lights.S01E01-E03.mkv'),
			file('Harbor Lights/Other.Title.S01E04.mkv'),
		])
		const rows = buildEpisodes(group, candidate(), [episode(1, 1), episode(1, 2), episode(1, 3), episode(1, 4)], [], {
			filesystemHealthy: true,
			torrentHealthy: false,
		})
		expect(rows.map(({ localStatus, torrentStatus }) => [localStatus, torrentStatus])).toEqual([
			['present', 'unknown'],
			['present', 'unknown'],
			['present', 'unknown'],
			['unknown', 'unknown'],
		])
		expect(getLocalStatus([file('Stale.mkv', { stale: true })], false)).toBe('unknown')
		expect(getTorrentStatus([torrent({ priority: 0 })], true)).toBe('skipped')
	})
})
