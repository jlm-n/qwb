export interface RenameFileEntry {
	index: number
	name: string
}

export interface FileRename {
	index: number
	oldPath: string
	newPath: string
}

export interface FileRenamePlan {
	changes: FileRename[]
	steps: FileRename[]
	error?: string
}

const INVALID_NAME_CHARACTER = /[/\\\p{Cc}]/u

function regex(pattern: string) {
	if (!pattern.startsWith('/')) {
		return new RegExp(pattern)
	}
	const end = pattern.lastIndexOf('/')
	let escapeStart = end
	while (pattern[escapeStart - 1] === '\\') {
		escapeStart -= 1
	}
	if (end === 0 || (end - escapeStart) % 2 !== 0) {
		throw new SyntaxError('Enter a closing slash for the regular expression.')
	}
	return new RegExp(pattern.slice(1, end), pattern.slice(end + 1))
}

function validName(name: string) {
	return name.trim() !== '' && name !== '.' && name !== '..' && !INVALID_NAME_CHARACTER.test(name)
}

function pathKey(path: string) {
	return path.normalize('NFC').toLowerCase()
}

function planFilenameChanges(
	files: readonly RenameFileEntry[],
	newNameFor: (index: number, oldName: string) => string | undefined,
	invalidNameMessage: string
): FileRenamePlan {
	const changes: FileRename[] = []
	let error: string | undefined
	for (const { index, name: oldPath } of files) {
		const separator = oldPath.lastIndexOf('/') + 1
		const oldName = oldPath.slice(separator)
		const newName = newNameFor(index, oldName)
		if (newName !== undefined && oldName !== newName) {
			changes.push({ index, oldPath, newPath: oldPath.slice(0, separator) + newName })
			if (!validName(newName)) {
				error ??= `${invalidNameMessage} ${oldPath}.`
			}
		}
	}
	return error || changes.length === 0 ? { changes, steps: [], error } : orderRenames(files, changes)
}

function occupiedPaths(files: readonly RenameFileEntry[]) {
	const occupants = new Map<string, number | null>()
	const directories = new Set<string>()
	for (const { index, name } of files) {
		const key = pathKey(name)
		occupants.set(key, occupants.has(key) ? null : index)
		for (let end = key.indexOf('/'); end !== -1; end = key.indexOf('/', end + 1)) {
			directories.add(key.slice(0, end))
		}
	}
	return { occupants, directories }
}

function orderRenames(files: readonly RenameFileEntry[], changes: FileRename[]): FileRenamePlan {
	const { occupants, directories } = occupiedPaths(files)
	const moving = new Set(changes.map(({ index }) => index))
	const destinations = new Set<string>()
	const waitingFor = new Map<number, FileRename>()
	const steps: FileRename[] = []
	for (const change of changes) {
		const destination = pathKey(change.newPath)
		if (destinations.has(destination)) {
			return { changes, steps: [], error: `Multiple files would be renamed to ${change.newPath}.` }
		}
		destinations.add(destination)
		const occupant = occupants.get(destination)
		if (directories.has(destination) || occupant === null || (occupant !== undefined && !moving.has(occupant))) {
			return { changes, steps: [], error: `The destination ${change.newPath} already exists in this torrent.` }
		}
		if (occupant === undefined || occupant === change.index) {
			steps.push(change)
		} else {
			waitingFor.set(occupant, change)
		}
	}
	// Each destination is unique, so freeing a source adds at most one rename to the queue.
	for (const { index } of steps) {
		const next = waitingFor.get(index)
		if (next) {
			steps.push(next)
		}
	}
	if (steps.length !== changes.length) {
		return { changes, steps: [], error: 'Some renames would swap filenames or form a cycle.' }
	}
	return { changes, steps }
}

export function planFileRenames(
	files: readonly RenameFileEntry[],
	indexes: readonly number[],
	pattern: string,
	replacement: string
): FileRenamePlan {
	if (!pattern) {
		return { changes: [], steps: [] }
	}
	let expression: RegExp
	try {
		expression = regex(pattern)
	} catch {
		return { changes: [], steps: [], error: 'Enter a valid regular expression and flags.' }
	}
	const selected = new Set(indexes)
	return planFilenameChanges(
		files,
		(index, oldName) => {
			if (selected.has(index)) {
				expression.lastIndex = 0
				return oldName.replace(expression, replacement)
			}
		},
		'The replacement produces an invalid filename for'
	)
}

export function planCopiedFileNames(
	files: readonly RenameFileEntry[],
	sources: readonly RenameFileEntry[],
	mapping: ReadonlyMap<number, number>
): FileRenamePlan {
	if (mapping.size === 0) {
		return { changes: [], steps: [] }
	}
	const sourceNames = new Map(sources.map(({ index, name }) => [index, name.slice(name.lastIndexOf('/') + 1)]))
	return planFilenameChanges(
		files,
		(index) => {
			const source = mapping.get(index)
			return source === undefined ? undefined : sourceNames.get(source)
		},
		'The source torrent provides an invalid filename for'
	)
}
