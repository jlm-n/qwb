import { describe, expect, it } from 'vitest'
import { planCopiedFileNames, planFileRenames } from './torrentFileRename.ts'

const files = (...names: string[]) => names.map((name, index) => ({ index, name }))

describe('batch file rename planning', () => {
	it('uses numbered captures on selected basenames and keeps each directory unchanged', () => {
		const inputs = files('S01E11/Show.S01E02.mkv', 'Season 1/Show.S01E03.mkv')
		const change = { index: 0, oldPath: inputs[0].name, newPath: 'S01E11/Show - 01x02.mkv' }
		expect(planFileRenames(inputs, [0], '^Show\\.S(\\d+)E(\\d+)', 'Show - $1x$2')).toEqual({
			changes: [change],
			steps: [change],
		})
	})
	it('supports named captures and honors explicit flags', () => {
		const inputs = files('Season/SHOW.show.mkv', 'Season/SHOW.avi')
		expect(planFileRenames(inputs, [0, 1], '/(?<show>show)/gi', '$<show>!').changes.map(({ newPath }) => newPath)).toEqual([
			'Season/SHOW!.show!.mkv',
			'Season/SHOW!.avi',
		])
		expect(planFileRenames(inputs, [0, 1], 'SHOW', 'Show').changes.map(({ newPath }) => newPath)).toEqual([
			'Season/Show.show.mkv',
			'Season/Show.avi',
		])
	})

	it('resets stateful patterns independently for every file', () => {
		const plan = planFileRenames(files('AB1.mkv', 'AB2.mkv'), [0, 1], '/AB/y', 'abc')
		expect(plan.changes.map(({ newPath }) => newPath)).toEqual(['abc1.mkv', 'abc2.mkv'])
	})

	it('ignores empty patterns, unselected files and unchanged names', () => {
		const inputs = files('one.mkv', 'two.mkv')
		for (const [indexes, pattern, replacement] of [
			[[0], '', 'insert'],
			[[], 'one', 'new'],
			[[1], 'one', 'new'],
			[[0], 'one', '$&'],
		] as const) {
			expect(planFileRenames(inputs, indexes, pattern, replacement)).toMatchObject({ changes: [], steps: [] })
		}
	})

	it.each(['(', '/unfinished', '/a/ii', '/a/z', String.raw`/a\/`])('reports invalid regex %s', (pattern) => {
		expect(planFileRenames(files('a.mkv'), [0], pattern, 'b')).toMatchObject({ changes: [], steps: [], error: expect.any(String) })
	})

	it.each(['', '.', '..', ' ', 'sub/new.mkv', 'sub\\new.mkv', 'invalid\u0000.mkv'])('blocks invalid filename %j', (replacement) => {
		expect(planFileRenames(files('Season/old.mkv'), [0], '.+', replacement)).toMatchObject({ steps: [], error: expect.any(String) })
	})

	it('blocks collisions with untouched files or inferred directories', () => {
		expect(planFileRenames(files('Season/old.mkv', 'Season/New.mkv'), [0], 'old', 'new')).toMatchObject({
			steps: [],
			error: expect.stringContaining('already exists'),
		})
		expect(planFileRenames(files('top.mkv', 'Nested/Deep/existing.mkv'), [0], '.*', 'nested')).toMatchObject({
			steps: [],
			error: expect.stringContaining('already exists'),
		})
	})

	it('rejects duplicate new paths and allows equal filenames in separate directories', () => {
		expect(planFileRenames(files('Season/old-a', 'Season/old-A'), [0, 1], 'old-', '')).toMatchObject({
			steps: [],
			error: expect.stringContaining('Multiple files'),
		})
		const plan = planFileRenames(files('one/old', 'two/old'), [0, 1], 'old', 'new')
		expect(plan.steps.map(({ newPath }) => newPath)).toEqual(['one/new', 'two/new'])
	})

	it('considers Unicode-normalized names occupied while allowing a file to change its own case', () => {
		const occupied = planFileRenames(files('old.mkv', 'Cafe\u0301.mkv'), [0], 'old', 'Café')
		expect(occupied.error).toContain('already exists')
		expect(planFileRenames(files('MY.mkv'), [0], '^MY', 'My').steps).toEqual([{ index: 0, oldPath: 'MY.mkv', newPath: 'My.mkv' }])
	})

	it('renames a chain in the order that frees each destination', () => {
		const plan = planFileRenames(files('x.mkv', 'xx.mkv', 'xxx.mkv'), [0, 1, 2], '^x', 'xx')
		expect(plan.changes.map(({ index }) => index)).toEqual([0, 1, 2])
		expect(plan.steps.map(({ index }) => index)).toEqual([2, 1, 0])
	})

	it('rejects filename swaps rather than introducing a temporary filename', () => {
		const plan = planFileRenames(files('a.b', 'b.a'), [0, 1], '^(.)(\\.)(.)$', '$3$2$1')
		expect(plan).toMatchObject({ steps: [], error: expect.stringContaining('cycle') })
	})
})

describe('copying filenames from another torrent', () => {
	it('copies the literal basename and extension into the target directory', () => {
		const targets = files('Season 1/current.mkv', 'Season 2/unmapped.mkv')
		const sources = [{ index: 8, name: 'Source/Subfolder/Episode $1 & Extras.mp4' }]
		const change = { index: 0, oldPath: targets[0].name, newPath: 'Season 1/Episode $1 & Extras.mp4' }
		expect(planCopiedFileNames(targets, sources, new Map([[0, 8]]))).toEqual({ changes: [change], steps: [change] })
	})

	it('blocks copying a name already occupied by an unmapped file', () => {
		const plan = planCopiedFileNames(files('Season/old.mkv', 'Season/Keep.mkv'), files('Elsewhere/keep.mkv'), new Map([[0, 0]]))
		expect(plan).toMatchObject({ steps: [], error: expect.stringContaining('already exists') })
	})
})
