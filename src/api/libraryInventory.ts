import { libraryRefreshPath } from '@/lib/libraryRefresh'
import type { LibraryFolderRef } from '@/types/library-folder-actions'
import type {
	LibraryFileFilters,
	LibraryFilePage,
	LibraryFolderChildrenPage,
	LibraryFolderFilters,
	LibraryFolderPage,
	LibraryRefreshSource,
	LibraryStatus,
} from '@/types/library-inventory'
import type { MediaInfoFilesScope, MediaInfoShowScope } from '@/types/media-info'
import { qwbFetch } from './qwbFetch.ts'

export type LibraryFileFilter = LibraryFileFilters['association']
type MediaInfoScope = MediaInfoShowScope | MediaInfoFilesScope

async function request(path: string, method: 'GET' | 'POST', signal: AbortSignal, body?: MediaInfoScope): Promise<unknown> {
	const url = new URL(`api/library/v1/${path}`, document.baseURI)
	const response = await qwbFetch(url, {
		method,
		signal,
		credentials: 'same-origin',
		cache: 'no-store',
		headers: body ? { 'Content-Type': 'application/json' } : undefined,
		body: body ? JSON.stringify(body) : undefined,
	})
	const data = response.headers.get('content-type')?.includes('application/json') ? await response.json() : null
	if (!(response.ok && data)) {
		throw new Error(typeof data?.error === 'string' ? data.error : 'The library service is unavailable.')
	}
	return data
}

async function readStatus(path: string, method: 'GET' | 'POST', signal: AbortSignal, body?: MediaInfoScope): Promise<LibraryStatus> {
	const status = (await request(path, method, signal, body)) as Partial<LibraryStatus> | null
	if (
		typeof status?.scanning !== 'boolean' ||
		!Array.isArray(status.roots) ||
		!['ready', 'incomplete', 'unavailable'].includes(status.torrentInventory ?? '')
	) {
		throw new Error('The library service returned an unexpected status.')
	}
	return status as LibraryStatus
}

export function getLibraryStatus(signal: AbortSignal): Promise<LibraryStatus> {
	return readStatus('status', 'GET', signal)
}

export function startLibraryRefresh(source: LibraryRefreshSource, signal: AbortSignal, scope?: MediaInfoScope): Promise<LibraryStatus> {
	return readStatus(libraryRefreshPath(source), 'POST', signal, scope)
}

export async function getLibraryFiles(
	filters: LibraryFileFilters,
	offset: number,
	limit: number,
	signal: AbortSignal
): Promise<LibraryFilePage> {
	const query = new URLSearchParams({ ...filters, offset: String(offset), limit: String(limit) })
	const result = (await request(`files?${query}`, 'GET', signal)) as LibraryFilePage | null
	if (!(Array.isArray(result?.files) && Number.isSafeInteger(result.total) && result.total >= 0)) {
		throw new Error('The library service returned an unexpected file list.')
	}
	return result
}

export async function getLibraryFolders(
	filters: LibraryFolderFilters,
	offset: number,
	limit: number | 'all',
	signal: AbortSignal
): Promise<LibraryFolderPage> {
	const query = new URLSearchParams({ ...filters, offset: String(offset), limit: String(limit) })
	const result = (await request(`folders?${query}`, 'GET', signal)) as LibraryFolderPage | null
	if (!(Array.isArray(result?.folders) && Number.isSafeInteger(result.total) && result.total >= 0)) {
		throw new Error('The library service returned an unexpected folder list.')
	}
	return result
}

export async function getLibraryFolderChildren(
	{ root, path }: LibraryFolderRef,
	offset: number,
	limit: number,
	signal: AbortSignal
): Promise<LibraryFolderChildrenPage> {
	const query = new URLSearchParams({ root, path, offset: String(offset), limit: String(limit) })
	const result = (await request(`folders/children?${query}`, 'GET', signal)) as LibraryFolderChildrenPage | null
	if (!(Array.isArray(result?.entries) && Number.isSafeInteger(result.total) && result.total >= 0)) {
		throw new Error('The library service returned an unexpected folder contents list.')
	}
	return result
}
