import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { useTablePageSize } from './useTablePageSize.ts'

afterEach(() => {
	cleanup()
	localStorage.clear()
	vi.unstubAllGlobals()
})

test('defaults to Auto, restores each table independently, and discards invalid saved choices', () => {
	localStorage.setItem('library.rowsPerPage.shows', JSON.stringify('999'))
	const view = renderHook(({ id }) => useTablePageSize(id), { initialProps: { id: 'files' } })
	expect(view.result.current.rowsPerPage).toBe('auto')
	act(() => view.result.current.setRowsPerPage(new Set(['10'])))

	view.rerender({ id: 'shows' })
	expect(view.result.current.rowsPerPage).toBe('auto')
	act(() => view.result.current.setRowsPerPage(new Set(['30'])))
	view.rerender({ id: 'files' })
	expect(view.result.current.rowsPerPage).toBe('10')
	view.unmount()

	const remounted = renderHook(() => useTablePageSize('shows'))
	expect(remounted.result.current.pageSize).toBe(30)
})

test('fits Auto within the measured scroll cap and retains the row height while loading', () => {
	let available = 600
	const rect = (height: number, top = 0) => new DOMRect(0, top, 400, height)

	function Table({ loading = false, hidden = false }: { loading?: boolean; hidden?: boolean }) {
		const { tableRef, pageSize, viewportHeight } = useTablePageSize('files')
		return (
			<main
				ref={(main) => {
					if (main) {
						Object.defineProperty(main, 'clientHeight', { configurable: true, get: () => available })
					}
				}}
			>
				<div data-library-table="" hidden={hidden} style={{ rowGap: '10px' }}>
					<div
						style={{ padding: '4px 0' }}
						ref={(wrapper) => {
							if (wrapper) {
								wrapper.getBoundingClientRect = () => rect(0, 100)
							}
						}}
					>
						<table ref={tableRef}>
							<thead
								ref={(head) => {
									if (head) {
										head.getBoundingClientRect = () => rect(30)
									}
								}}
							>
								<tr>
									<th>Title</th>
								</tr>
							</thead>
							<tbody>
								{!loading && (
									<tr
										data-list-table-row=""
										ref={(row) => {
											if (row) {
												row.getBoundingClientRect = () => rect(50)
											}
										}}
									>
										<td>Example</td>
									</tr>
								)}
							</tbody>
						</table>
					</div>
					<div
						data-table-pagination=""
						ref={(pager) => {
							if (pager) {
								pager.getBoundingClientRect = () => rect(40)
							}
						}}
					/>
				</div>
				<output>
					{viewportHeight}:{pageSize}
				</output>
			</main>
		)
	}

	const view = render(<Table />)
	expect(view.getByRole('status').textContent).toBe('450:8')
	view.rerender(<Table loading={true} />)
	available = 500
	fireEvent.resize(window)
	expect(view.getByRole('status').textContent).toBe('350:6')
	view.rerender(<Table hidden={true} />)
	available = 450
	fireEvent.resize(window)
	expect(view.getByRole('status').textContent).toBe('350:6')
})

test('sizes Auto to the filled table wrapper as it resizes and rows disappear', () => {
	let available = 388
	let measure: () => void = () => undefined
	const observe = vi.fn()
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe = observe
			disconnect = vi.fn()

			constructor(callback: () => void) {
				measure = callback
			}
		}
	)

	function Table({ empty = false }: { empty?: boolean }) {
		const { tableRef, pageSize, viewportHeight } = useTablePageSize('filled')
		return (
			<main>
				<div data-library-table="" data-library-table-fill="">
					<div
						style={{ padding: '4px 0' }}
						ref={(wrapper) => {
							if (wrapper) {
								wrapper.getBoundingClientRect = () => new DOMRect(0, 100, 400, available)
							}
						}}
					>
						<table ref={tableRef}>
							<thead
								ref={(head) => {
									if (head) {
										head.getBoundingClientRect = () => new DOMRect(0, 0, 400, 30)
									}
								}}
							>
								<tr>
									<th>Title</th>
								</tr>
							</thead>
							<tbody>
								{!empty && (
									<tr
										data-list-table-row=""
										ref={(row) => {
											if (row) {
												row.getBoundingClientRect = () => new DOMRect(0, 0, 400, 50)
											}
										}}
									>
										<td>Example</td>
									</tr>
								)}
							</tbody>
						</table>
					</div>
				</div>
				<output>
					{viewportHeight}:{pageSize}
				</output>
			</main>
		)
	}

	const view = render(<Table />)
	expect(observe).toHaveBeenCalledWith(view.getByRole('table').parentElement)
	expect(view.getByRole('status').textContent).toBe('388:7')
	view.rerender(<Table empty={true} />)
	act(measure)
	expect(view.getByRole('status').textContent).toBe('388:7')
	available = 288
	act(measure)
	expect(view.getByRole('status').textContent).toBe('288:5')
})
