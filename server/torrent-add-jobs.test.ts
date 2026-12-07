// @vitest-environment node

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TrackerRelease, TrackerSearchTarget } from '../src/types/library-acquisition.ts'
import type { LibraryRoot } from './library-files.ts'
import type { QbittorrentAddedTorrent, TorrentManifest, createQbittorrentAcquisition } from './qbittorrent-acquisition.ts'
import { createTorrentAddService } from './torrent-add-service.ts'

const hash = 'a'.repeat(40)
const movieFile = 'Fixture.Feature.2024.mkv'
const movieSavePath = '/remote/movies/Fixture.Feature.2024'
const mappedPath = '/remote/movies/Fixture Feature (2024)'
const defaultPath = '/remote/downloads'
const bytes = new TextEncoder().encode('d4:infodee')
const release: TrackerRelease = {
	id: 'release-id',
	tracker: 'Fixture',
	name: 'Fixture Feature',
	size: null,
	seeders: null,
	completed: null,
	detailsUrl: null,
}
const target: TrackerSearchTarget = {
	kind: 'movie',
	tmdbId: 7,
	title: 'Fixture Feature',
	year: 2024,
	folder: '',
	metadata: { kind: 'movie', tmdbId: 7 },
}

function qBittorrentFixture() {
	const controller = {
		parse: vi.fn().mockResolvedValue({ hash, files: [movieFile] } satisfies TorrentManifest),
		find: vi.fn().mockResolvedValue(undefined),
		listTorrentEntries: vi.fn().mockResolvedValue([]),
		removeTorrents: vi.fn().mockResolvedValue(undefined),
		defaultDirectories: vi.fn().mockResolvedValue({ savePath: defaultPath }),
		addStopped: vi.fn().mockResolvedValue(undefined),
		setLocation: vi.fn().mockResolvedValue(undefined),
		start: vi.fn().mockResolvedValue(undefined),
		recheck: vi.fn().mockResolvedValue(undefined),
		checkCrossSeedPreferences: vi.fn().mockResolvedValue(undefined),
	}
	return controller satisfies ReturnType<typeof createQbittorrentAcquisition>
}

function installed(state: string, savePath = mappedPath): QbittorrentAddedTorrent {
	return { hash, state, files: [movieFile], autoTmm: false, savePath, downloadPath: '' }
}

describe('Durable torrent add jobs', () => {
	let scratch: string
	let root: LibraryRoot
	let db: DatabaseSync
	let qb: ReturnType<typeof qBittorrentFixture>
	let service: ReturnType<typeof createTorrentAddService>
	const onMediaAdded = vi.fn()

	function startService() {
		db = new DatabaseSync(join(scratch, 'jobs.sqlite'))
		service = createTorrentAddService(
			db,
			qb,
			[root],
			vi.fn(),
			() => false,
			() => Promise.resolve(),
			{ onMediaAdded }
		)
	}

	beforeEach(async () => {
		scratch = await mkdtemp(join(tmpdir(), 'qwb-add-jobs-'))
		root = { id: 'movies', localPath: join(scratch, 'movies'), torrentPath: '/remote/movies' }
		await mkdir(root.localPath)
		qb = qBittorrentFixture()
		onMediaAdded.mockReset()
		startService()
	})

	afterEach(async () => {
		await service.close()
		db.close()
		vi.useRealTimers()
		vi.restoreAllMocks()
		await rm(scratch, { recursive: true, force: true })
	})

	it('resumes acknowledged media adds after restarting without uploading the torrent again', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
		qb.addStopped.mockImplementationOnce(() => {
			qb.find.mockResolvedValue(installed('checkingResumeData', movieSavePath))
			return Promise.resolve()
		})
		const preview = await service.prepare(release, target, bytes)
		expect(preview.savePath).toBe(movieSavePath)
		expect((await service.add(preview.id)).status).toBe('pending')
		expect(service.job(preview.id)).toMatchObject({ state: 'pending', kind: 'media', actions: ['check', 'cancel'] })
		expect(qb.start).not.toHaveBeenCalled()

		await service.close()
		db.close()
		startService()
		qb.find.mockResolvedValue(installed('stoppedDL', movieSavePath))
		const lookups = qb.find.mock.calls.length
		service.resumeJobs()
		await vi.advanceTimersByTimeAsync(3_000)
		expect(qb.find.mock.calls.length).toBeGreaterThan(lookups)
		await service.add(preview.id)
		expect(service.listJobs().jobs).toMatchObject([{ id: preview.id, state: 'added', savePath: movieSavePath, actions: [] }])
		expect(qb.addStopped).toHaveBeenCalledTimes(1)
		expect(qb.start).not.toHaveBeenCalled()
		expect(onMediaAdded).toHaveBeenCalledWith(hash, target.metadata)
	})

	it('resumes a linked download while qBittorrent is confirming its location', async () => {
		const id = '3846a142-b950-4061-919b-243ed573c384'
		const folder = { root: root.id, path: 'Fixture Feature (2024)' }
		qb.addStopped.mockImplementationOnce(() => {
			qb.find.mockResolvedValue(installed('stoppedDL'))
			return Promise.resolve()
		})
		qb.setLocation.mockImplementationOnce(() => {
			qb.find.mockResolvedValue(installed('moving'))
			return Promise.resolve()
		})
		const prepare = vi.fn(() => service.prepareDefault(release, bytes, 'fixture-search', id, target.metadata, folder))
		expect(await service.addRelease(id, prepare)).toMatchObject({ status: 'pending', id, savePath: mappedPath })
		expect(qb.addStopped).toHaveBeenCalledExactlyOnceWith(
			bytes,
			expect.objectContaining({ savePath: mappedPath, contentLayout: 'Original' }),
			undefined
		)
		expect(qb.setLocation).toHaveBeenCalledExactlyOnceWith(hash, mappedPath)
		expect(onMediaAdded).not.toHaveBeenCalled()

		await service.close()
		db.close()
		startService()
		qb.find.mockResolvedValue(installed('stoppedDL'))
		expect(await service.addRelease(id, prepare)).toMatchObject({ status: 'added', id, savePath: mappedPath })
		expect(qb.addStopped).toHaveBeenCalledTimes(1)
		expect(qb.setLocation).toHaveBeenCalledTimes(1)
		expect(qb.start).not.toHaveBeenCalled()
		expect(onMediaAdded).toHaveBeenCalledExactlyOnceWith(hash, target.metadata)
	})

	it('retries a rejected location call without reuploading or starting the torrent', async () => {
		const id = '3846a142-b950-4061-919b-243ed573c385'
		const folder = { root: root.id, path: 'Fixture Feature (2024)' }
		qb.addStopped.mockImplementationOnce(() => {
			qb.find.mockResolvedValue(installed('stoppedDL'))
			return Promise.resolve()
		})
		qb.setLocation.mockRejectedValueOnce(new Error('fixture location failure'))
		expect(
			await service.addRelease(id, () => service.prepareDefault(release, bytes, 'fixture-search', id, target.metadata, folder))
		).toMatchObject({ status: 'needs-review', id, savePath: mappedPath })
		expect((await service.recover(id, 'retry')).state).toBe('added')
		expect(qb.addStopped).toHaveBeenCalledTimes(1)
		expect(qb.setLocation).toHaveBeenCalledTimes(2)
		expect(qb.start).not.toHaveBeenCalled()
	})

	it('resumes a client-default download as a media job and confirms it stopped', async () => {
		const id = '3846a142-b950-4061-919b-243ed573c383'
		const atDefaultPath = { ...installed('checkingResumeData', defaultPath), autoTmm: true, downloadPath: '/incoming' }
		qb.defaultDirectories.mockResolvedValue({ savePath: defaultPath, downloadPath: atDefaultPath.downloadPath })
		qb.addStopped.mockImplementationOnce(() => {
			qb.find.mockResolvedValue(atDefaultPath)
			return Promise.resolve()
		})
		const prepare = vi.fn(() => service.prepareDefault(release, bytes, 'fixture-search', id))
		expect(await service.addRelease(id, prepare)).toMatchObject({ status: 'pending', id, savePath: defaultPath })

		await service.close()
		db.close()
		startService()
		qb.find.mockResolvedValue({ ...atDefaultPath, state: 'stoppedDL' })
		expect(await service.addRelease(id, prepare)).toMatchObject({ status: 'added', id, savePath: defaultPath })
		expect(service.job(id)).toMatchObject({ kind: 'media', state: 'added', actions: [] })
		expect(prepare).toHaveBeenCalledTimes(1)
		expect(qb.addStopped).toHaveBeenCalledTimes(1)
		expect(qb.recheck).not.toHaveBeenCalled()
		expect(qb.start).not.toHaveBeenCalled()
	})

	it('lets distinct stopped downloads share existing and reserved files while deduplicating the same hash', async () => {
		const otherHash = 'b'.repeat(40)
		const hashes = new Set<string>()
		const existingDirectory = join(root.localPath, 'Fixture Feature (2024)')
		const existingFile = join(existingDirectory, movieFile)
		await mkdir(existingDirectory)
		await writeFile(existingFile, 'existing payload')
		qb.defaultDirectories.mockResolvedValue({ savePath: mappedPath })
		qb.parse.mockResolvedValueOnce({ hash, files: [movieFile] }).mockResolvedValue({ hash: otherHash, files: [movieFile] })
		qb.find.mockImplementation((id: string) =>
			Promise.resolve(hashes.has(id) ? { ...installed('stoppedDL', mappedPath), hash: id } : undefined)
		)
		qb.addStopped.mockImplementation((_bytes, plan: { hash: string }) => {
			hashes.add(plan.hash)
			return Promise.resolve()
		})
		const addSelection = (id: string) => service.addRelease(id, () => service.prepareDefault(release, bytes, 'fixture-search', id))

		expect(await addSelection('selection-1')).toMatchObject({ status: 'added', hash, savePath: mappedPath })
		expect(await addSelection('selection-2')).toMatchObject({ status: 'added', hash: otherHash, savePath: mappedPath })
		expect(await addSelection('selection-3')).toMatchObject({ status: 'existing', hash: otherHash, savePath: mappedPath })
		expect(qb.addStopped).toHaveBeenCalledTimes(2)
		expect(qb.addStopped).toHaveBeenLastCalledWith(bytes, { hash: otherHash, contentLayout: 'Original' }, undefined)
		expect(qb.recheck).not.toHaveBeenCalled()
		expect(qb.start).not.toHaveBeenCalled()
		expect(await readFile(existingFile, 'utf8')).toBe('existing payload')
	})

	it('lets an unacknowledged, absent add be cancelled and freshly confirmed without blindly retrying', async () => {
		const clock = vi.spyOn(Date, 'now').mockReturnValue(100_000)
		qb.addStopped.mockRejectedValueOnce(new Error('fixture connection lost'))
		const preview = await service.prepare(release, target, bytes)
		expect((await service.add(preview.id)).status).toBe('pending')
		await expect(service.recover(preview.id, 'cancel')).rejects.toMatchObject({ status: 409 })

		clock.mockReturnValue(220_001)
		expect((await service.recover(preview.id, 'check')).state).toBe('needs-review')
		await expect(service.recover(preview.id, 'retry')).rejects.toMatchObject({ status: 409 })
		expect(qb.addStopped).toHaveBeenCalledTimes(1)
		expect((await service.recover(preview.id, 'cancel')).state).toBe('cancelled')
		expect(qb.start).not.toHaveBeenCalled()

		const again = await service.prepare(release, target, bytes)
		expect(again.id).not.toBe(preview.id)
		qb.addStopped.mockImplementationOnce(() => {
			qb.find.mockResolvedValue(installed('stoppedDL', movieSavePath))
			return Promise.resolve()
		})
		expect((await service.add(again.id)).status).toBe('added')
		expect(qb.addStopped).toHaveBeenCalledTimes(2)
	})

	it('confirms an unacknowledged media upload on explicit retry and leaves it stopped', async () => {
		qb.addStopped.mockImplementationOnce(() => {
			qb.find.mockResolvedValue(installed('stoppedDL', movieSavePath))
			return Promise.reject(new Error('fixture connection lost'))
		})
		const preview = await service.prepare(release, target, bytes)
		expect((await service.add(preview.id)).status).toBe('needs-review')
		expect((await service.recover(preview.id, 'check')).state).toBe('needs-review')
		expect(qb.start).not.toHaveBeenCalled()

		qb.find.mockResolvedValueOnce(installed('stoppedDL', '/unexpected'))
		await expect(service.recover(preview.id, 'retry')).rejects.toMatchObject({ status: 409 })
		expect(qb.start).not.toHaveBeenCalled()
		expect((await service.recover(preview.id, 'retry')).state).toBe('added')
		expect(qb.addStopped).toHaveBeenCalledTimes(1)
		expect(qb.start).not.toHaveBeenCalled()
	})

	it('reconciles an unacknowledged start with a read and leaves the mutation alone', async () => {
		qb.addStopped.mockImplementationOnce(() => {
			qb.find.mockResolvedValue(installed('stoppedDL'))
			return Promise.resolve()
		})
		qb.start.mockRejectedValueOnce(new Error('fixture connection lost'))
		const preview = await service.prepareManual(bytes, {
			name: 'upload.torrent',
			savePath: mappedPath,
			layout: 'Original',
			start: true,
		})
		expect((await service.add(preview.id)).status).toBe('needs-review')
		qb.find.mockResolvedValue(installed('downloading'))
		expect((await service.recover(preview.id, 'check')).state).toBe('added')
		expect(qb.start).toHaveBeenCalledTimes(1)
	})

	it('uses the same journal for a manually uploaded file and honors the stopped option', async () => {
		qb.addStopped.mockImplementationOnce(() => {
			qb.find.mockResolvedValue(installed('stoppedDL', '/remote/movies'))
			return Promise.resolve()
		})
		const preview = await service.prepareManual(bytes, {
			name: 'upload.torrent',
			savePath: '/remote/movies',
			layout: 'Original',
			start: false,
		})
		expect(preview.paths).toEqual([`/remote/movies/${movieFile}`])
		expect((await service.add(preview.id)).status).toBe('added')
		expect(service.job(preview.id)).toMatchObject({ kind: 'manual', state: 'added', savePath: '/remote/movies' })
		expect(qb.start).not.toHaveBeenCalled()
	})
})
