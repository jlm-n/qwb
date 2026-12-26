import type { MonitoringReport } from '@/types/monitoring'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import { MonitoringPage } from './monitoring.tsx'

const start = Date.UTC(2026, 11, 3, 10)
const dataSelect = /\bData$/
const torrentStatusSelect = /\bTorrent status$/
const mountSelect = /\bMount$/
const downloadingChart = /^Torrent counts for downloading\b/
const primary = { label: 'Media', path: '/media', sampledAt: start, totalBytes: 100, usedBytes: 25, availableBytes: 75 }
const secondary = { label: 'Cache', path: '/cache', sampledAt: start, totalBytes: 100, usedBytes: 80, availableBytes: 20 }
const report: MonitoringReport = {
	period: 'hour',
	connection: { connected: true, lastSampleAt: start, error: null },
	current: null,
	mounts: [primary, secondary],
	unassociated: null,
	buckets: [
		{
			start,
			samples: 1,
			totalTorrents: 2,
			errorTorrents: 0,
			states: { downloading: 1 },
			downloadBytes: 300,
			uploadBytes: 50,
			downloadSpeed: { minimum: 10, average: 20, maximum: 30 },
			uploadSpeed: { minimum: 10, average: 20, maximum: 30 },
			mounts: [primary, secondary],
		},
	],
}

function renderMonitoring() {
	vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(report)))
	render(
		<MemoryRouter>
			<MonitoringPage />
		</MemoryRouter>
	)
}

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
})

it('loads the history table on disclosure and reuses the chosen data view after closing it', async () => {
	renderMonitoring()
	const disclosure = await screen.findByRole('button', { name: 'View history data' })
	expect(disclosure.getAttribute('aria-expanded')).toBe('false')
	expect(screen.queryByText('Window start (UTC)')).toBeNull()
	fireEvent.click(disclosure)
	const historyTable = screen.getByRole('table', { name: 'Monitoring history data' })
	expect(historyTable.tabIndex).toBe(-1)
	expect(historyTable.querySelector('[tabindex="0"]')).toBeNull()
	let table = within(historyTable)
	expect(table.getByRole('rowheader', { name: '2026-12-03 10:00' })).toBeTruthy()
	expect(table.getByRole('cell', { name: '300 B' })).toBeTruthy()
	fireEvent.click(screen.getByRole('button', { name: dataSelect }))
	fireEvent.click(await screen.findByRole('option', { name: 'Transfer speeds' }))
	expect(await table.findByRole('columnheader', { name: 'Download speed' })).toBeTruthy()
	fireEvent.click(disclosure)
	expect(screen.queryByText('Window start (UTC)')).toBeNull()
	fireEvent.click(disclosure)
	table = within(screen.getByRole('table', { name: 'Monitoring history data' }))
	expect(table.getByRole('columnheader', { name: 'Download speed' })).toBeTruthy()
})

it('changes the torrent status and mount used in the history chart and table', async () => {
	renderMonitoring()
	const status = await screen.findByRole('button', { name: torrentStatusSelect })
	fireEvent.click(status)
	fireEvent.click(await screen.findByRole('option', { name: 'Downloading' }))
	expect(await screen.findByRole('img', { name: downloadingChart })).toBeTruthy()

	fireEvent.click(screen.getByRole('button', { name: mountSelect }))
	fireEvent.click(await screen.findByRole('option', { name: 'Cache (/cache)' }))
	fireEvent.click(screen.getByRole('button', { name: 'View history data' }))
	const table = within(screen.getByRole('table', { name: 'Monitoring history data' }))
	expect(table.getByRole('columnheader', { name: 'Downloading' })).toBeTruthy()
	expect(table.getByRole('cell', { name: '80 B' })).toBeTruthy()
})
