import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { TablePagination, getSelectedTablePageSize } from './TablePagination.tsx'

afterEach(cleanup)

test('shares the Torrents page and size controls with other tables', async () => {
	const goToPage = vi.fn()
	const changeSize = vi.fn()
	render(
		<TablePagination
			page={1}
			pages={5}
			rowsPerPage="20"
			onPageChange={goToPage}
			onRowsPerPageChange={(selection) => changeSize(getSelectedTablePageSize(selection))}
			summary={<span>100 files</span>}
			ariaLabel="File pages"
		/>
	)

	expect(screen.getByText('100 files')).toBeTruthy()
	fireEvent.click(within(screen.getByRole('navigation', { name: 'File pages' })).getByRole('button', { name: 'next page button' }))
	expect(goToPage).toHaveBeenCalledWith(2)

	fireEvent.click(screen.getByLabelText('Rows per page', { selector: 'button' }))
	const menu = await screen.findByRole('listbox')
	expect(
		within(menu)
			.getAllByRole('option')
			.map((option) => option.textContent)
	).toEqual(['auto', '5', '10', '20', '30', '40', '50', '70', '100'])
	fireEvent.click(within(menu).getByRole('option', { name: '70' }))
	expect(changeSize).toHaveBeenCalledWith('70')
})
