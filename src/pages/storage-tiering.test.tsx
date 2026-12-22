import type { StoragePreview } from '@/types/storage-preview'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import { StorageTieringPage } from './storage-tiering.tsx'

const inventory = { torrentsAt: '2026-07-14T12:00:00.000Z', filesystemAt: null }

const preview: StoragePreview = {
	status: 'ready',
	inventory,
	volumes: [
		{ id: 'ssd', label: 'Ingest SSD', role: 'source', torrentPath: '/incoming', availableBytes: 15_000, reserveBytes: 200 },
		{ id: 'hdd', label: 'Archive HDD', role: 'target', torrentPath: '/archive', availableBytes: 50_000, reserveBytes: 1_000 },
		{ id: 'offline', label: 'Offline HDD', role: 'target', torrentPath: '/offline', availableBytes: null, reserveBytes: 1_000 },
	],
	totals: { reclaimableBytes: 12_000, blockedBytes: 4_000, unknownBytes: 1_000 },
	items: [
		{
			id: 'item1',
			name: 'Proposed release',
			torrentCount: 1,
			sourceId: 'ssd',
			targetId: 'hdd',
			bytes: 12_000,
			unknownBytes: 0,
			reasons: [],
		},
		{
			id: 'item2',
			name: 'Shared release',
			torrentCount: 2,
			sourceId: 'ssd',
			targetId: null,
			bytes: 5_000,
			unknownBytes: 1_000,
			reasons: ['shared-payload'],
		},
	],
}

function showPage() {
	return render(
		<MemoryRouter>
			<StorageTieringPage />
		</MemoryRouter>
	)
}

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
	localStorage.clear()
})

test('filters placement estimates, shows volume availability, and retains the preview if its read-only reload fails', async () => {
	const fetch = vi
		.fn<typeof globalThis.fetch>()
		.mockResolvedValueOnce(Response.json(preview))
		.mockResolvedValueOnce(new Response(null, { status: 503 }))
	vi.stubGlobal('fetch', fetch)

	showPage()
	const table = within(await screen.findByRole('grid', { name: 'Placement preview' }))
	expect(table.getByText('Proposed release')).toBeTruthy()
	expect(table.getByText('The payload has multiple torrent or file dependencies.')).toBeTruthy()
	expect(table.getByText('1 kB unverified')).toBeTruthy()
	fireEvent.change(screen.getByRole('combobox', { name: 'Status' }), { target: { value: 'Blocked' } })
	expect(table.queryByText('Proposed release')).toBeNull()

	fireEvent.click(screen.getByRole('tab', { name: 'Volumes' }))
	const volumes = within(await screen.findByRole('grid', { name: 'Storage volumes' }))
	expect(volumes.getByText('Archive HDD')).toBeTruthy()
	expect(volumes.getByText('Unknown')).toBeTruthy()

	fireEvent.click(screen.getByRole('button', { name: 'Reload preview' }))
	expect((await screen.findByRole('alert')).textContent).toContain('Showing the last loaded preview.')
	expect(volumes.getByText('Archive HDD')).toBeTruthy()
	expect(fetch.mock.calls.map(([url, request]) => [url, request?.method])).toEqual([
		['/api/library/v1/storage/preview', 'GET'],
		['/api/library/v1/storage/preview', 'GET'],
	])
})

test('shows configuration guidance and unknown estimates before storage volumes are configured', async () => {
	vi.stubGlobal(
		'fetch',
		vi.fn().mockResolvedValue(
			Response.json({
				status: 'unconfigured',
				inventory: { torrentsAt: null, filesystemAt: null },
				volumes: [],
				totals: { reclaimableBytes: 0, blockedBytes: 0, unknownBytes: 0 },
				items: [],
			} satisfies StoragePreview)
		)
	)
	showPage()
	expect((await screen.findByRole('alert')).textContent).toContain('Configure source and target volumes')
	expect(screen.queryByText('0 B')).toBeNull()
	expect(screen.getAllByText('Unknown')).toHaveLength(5)
	expect(screen.queryByRole('grid', { name: 'Placement preview' })).toBeNull()
})

test('shows ambiguous cache location and partial physical probe coverage', async () => {
	const report = {
		...preview,
		unraid: { checkedPaths: 1, totalPaths: 2, complete: false },
		volumes: [{ ...preview.volumes[0], torrentPath: null }, ...preview.volumes.slice(1)],
		items: [{ ...preview.items[1], targetId: null, reasons: ['unraid-location-unverified'] }],
	} satisfies StoragePreview
	vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(report)))
	showPage()
	const table = within(await screen.findByRole('grid', { name: 'Placement preview' }))
	expect(table.getByText('The physical cache location could not be verified for some files.')).toBeTruthy()
	expect(table.getByText('Ingest SSD')).toBeTruthy()
	expect(screen.getByText('Physical cache checks covered 1 of 2 inventoried paths. The preview may omit payloads.')).toBeTruthy()
})
