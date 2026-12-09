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

function proposedRenames(files: readonly RenameFileEntry[], selected: ReadonlySet<number>, expression: RegExp, replacement: string) {
	const changes: FileRename[] = []
	let error: string | undefined
	for (const { index, name: oldPath } of files) {
		if (!selected.has(index)) {
			continue
		}
		const separator = oldPath.lastIndexOf('/') + 1
		const oldName = oldPath.slice(separator)
		expression.lastIndex = 0
		const newName = oldName.replace(expression, replacement)
		if (oldName !== newName) {
			changes.push({ index, oldPath, newPath: oldPath.slice(0, separator) + newName })
			if (!validName(newName)) {
				error ??= `The replacement produces an invalid filename for ${oldPath}.`
			}
		}
	}
	return { changes, error }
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
	const { changes, error } = proposedRenames(files, new Set(indexes), expression, replacement)
	if (error || changes.length === 0) {
		return { changes, steps: [], error }
	}
	return orderRenames(files, changes)
}
