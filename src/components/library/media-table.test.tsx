import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { type MediaColumn, MediaTable } from './MediaTable.tsx'

const rows = ['Harbor One', 'Harbor Two', 'Other']
const columns: MediaColumn<string>[] = [{ key: 'name', label: 'Name', rowHeader: true, sort: (name) => name, cell: (name) => name }]

function openTable(tableId: string, searchEnabled = true) {
	render(
		<MediaTable
			tableId={tableId}
			label="Library entries"
			rows={rows}
			columns={columns}
			rowKey={(row) => row}
			searchLabel={searchEnabled ? 'Search entries' : undefined}
			searchFields={searchEnabled ? (row) => [row] : undefined}
			initialSort={{ column: 'name', direction: 'ascending' }}
			emptyContent="No entries"
		/>
	)
}

function displayedEntries() {
	return within(screen.getByRole('grid', { name: 'Library entries' }))
		.getAllByRole('rowheader')
		.filter((entry) => !entry.closest('[data-list-table-group]'))
		.map((entry) => entry.textContent)
}

afterEach(() => {
	cleanup()
	localStorage.clear()
})

test('restores a table’s sort and regex filter independently of other tables', () => {
	openTable('first-list')
	fireEvent.change(screen.getByRole('textbox', { name: 'Search entries' }), { target: { value: '/^harbor' } })
	fireEvent.click(screen.getByRole('columnheader', { name: 'Name' }))
	expect(displayedEntries()).toEqual(['Harbor Two', 'Harbor One'])
	cleanup()

	openTable('second-list')
	expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Search entries' }).value).toBe('')
	expect(displayedEntries()).toEqual(rows)
	cleanup()

	openTable('first-list')
	expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Search entries' }).value).toBe('/^harbor')
	expect(displayedEntries()).toEqual(['Harbor Two', 'Harbor One'])
})

test('keeps the saved filter available after viewing a table with search disabled', () => {
	localStorage.setItem('library.search.first-list', JSON.stringify('/['))
	localStorage.setItem('library.sort.first-list', JSON.stringify({ column: 'removed', direction: 'descending' }))

	openTable('first-list', false)
	expect(displayedEntries()).toEqual(rows)
	cleanup()

	openTable('first-list')
	expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Search entries' }).value).toBe('/[')
	expect(screen.getByRole('columnheader', { name: 'Name' }).getAttribute('aria-sort')).toBe('ascending')
})

test('paginates grouped results, preserves group order across sorting, and counts only filtered rows', () => {
	localStorage.setItem('library.rowsPerPage.grouped-list', JSON.stringify('5'))
	render(
		<MediaTable
			tableId="grouped-list"
			label="Library entries"
			rows={['WEB B', 'Disc F', 'Disc B', 'Disc A', 'WEB A', 'Disc C', 'Disc E', 'Disc D']}
			columns={columns}
			rowKey={(row) => row}
			groupBy={(row) =>
				row.startsWith('Disc') ? { key: 'disc', label: 'Full Disc', order: 0 } : { key: 'web', label: 'WEB-DL', order: 1 }
			}
			searchLabel="Search entries"
			searchFields={(row) => [row]}
			initialSort={{ column: 'name', direction: 'ascending' }}
			emptyContent="No entries"
		/>
	)
	const group = (name: string) => screen.getByRole('heading', { name }).closest('tr')
	expect(displayedEntries()).toEqual(['Disc A', 'Disc B', 'Disc C', 'Disc D', 'Disc E'])
	expect(group('Full Disc')?.textContent).toContain('6 results')
	const pagination = within(screen.getByRole('navigation', { name: 'Library entries pages' }))
	fireEvent.click(pagination.getByRole('button', { name: 'pagination item 2' }))
	expect(displayedEntries()).toEqual(['Disc F', 'WEB A', 'WEB B'])
	expect(group('Full Disc')?.textContent).toContain('6 results')
	expect(group('WEB-DL')?.textContent).toContain('2 results')
	fireEvent.click(screen.getByRole('columnheader', { name: 'Name' }))
	expect(displayedEntries()).toEqual(['Disc F', 'Disc E', 'Disc D', 'Disc C', 'Disc B'])
	fireEvent.change(screen.getByRole('textbox', { name: 'Search entries' }), { target: { value: '/ B$/' } })
	expect(displayedEntries()).toEqual(['Disc B', 'WEB B'])
	expect(group('Full Disc')?.textContent).toContain('1 result')
	expect(group('WEB-DL')?.textContent).toContain('1 result')
})
