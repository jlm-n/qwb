import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { MediaTable, type MediaColumn } from './MediaTable.tsx'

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
