import { qwbFetch } from './qwbFetch.ts'
import type {
	LibraryFolderBatchDeletePreview,
	LibraryFolderDeletePreview,
	LibraryFolderDeleteResult,
	LibraryFolderRef,
} from '@/types/library-folder-actions'

async function requestFolder<Result>(action: string, signal: AbortSignal, init?: RequestInit): Promise<Result> {
	const url = new URL(`api/library/v1/folders/${action}`, document.baseURI)
	const response = await qwbFetch(url, { ...init, signal, credentials: 'same-origin', cache: 'no-store' })
	const result = response.headers.get('content-type')?.includes('application/json') ? await response.json() : null
	if (!(response.ok && result)) {
		throw new Error(typeof result?.error === 'string' ? result.error : 'Could not complete the folder action.')
	}
	return result as Result
}

function submitFolderAction<Result>(
	action: string,
	value: LibraryFolderRef | { id: string } | { targets: LibraryFolderRef[] },
	signal: AbortSignal
) {
	return requestFolder<Result>(action, signal, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(value),
	})
}

export function previewLibraryFolderDelete(folder: LibraryFolderRef, signal: AbortSignal) {
	return submitFolderAction<LibraryFolderDeletePreview>('delete-preview', folder, signal)
}

export function deleteLibraryFolder(id: string, signal: AbortSignal) {
	return submitFolderAction<LibraryFolderDeleteResult>('delete', { id }, signal)
}

export function previewLibraryFolderBatchDelete(targets: LibraryFolderRef[], signal: AbortSignal) {
	return submitFolderAction<LibraryFolderBatchDeletePreview>('batch-delete-preview', { targets }, signal)
}

export function deleteLibraryFolderBatch(id: string, signal: AbortSignal) {
	return submitFolderAction<LibraryFolderDeleteResult>('batch-delete', { id }, signal)
}
