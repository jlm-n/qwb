import { type TablePageSize, getSelectedTablePageSize, parseTablePageSize } from '@/components/layout/TablePagination'
import type { Selection } from '@heroui/react'
import { useEffect, useRef, useState } from 'react'
import { useLibraryTablePreference } from './useLibraryTablePreference.ts'

const DEFAULT_PAGE_SIZE = 'auto'
const MAX_PAGE_SIZE = 100
const FOOTER_SPACE = 64
const DEFAULT_ROW_HEIGHT = 40
const MIN_TABLE_HEIGHT = 120
const VIEWPORT_LENGTH = /^\d+(?:\.\d+)?d?vh$/

function isPageSize(value: unknown): value is TablePageSize {
	return parseTablePageSize(value) !== undefined
}

function screenHeight() {
	return window.visualViewport?.height || window.innerHeight
}

function viewportLimit(viewport: HTMLElement, dialog: HTMLElement | null) {
	const height = screenHeight()
	if (!dialog) {
		return Math.min(viewport.clientHeight || height, height)
	}
	const maxHeight = getComputedStyle(dialog).maxHeight
	if (VIEWPORT_LENGTH.test(maxHeight)) {
		return Math.min((Number.parseFloat(maxHeight) / 100) * height, height)
	}
	if (maxHeight.endsWith('px')) {
		return Math.min(Number.parseFloat(maxHeight), height)
	}
	return height
}

function heightOf(element: Element | null | undefined) {
	return element?.getBoundingClientRect().height ?? 0
}

function pixels(value: string) {
	return Number.parseFloat(value) || 0
}

function tableOffset(wrapper: HTMLElement, viewport: HTMLElement) {
	let offset = wrapper.getBoundingClientRect().top - viewport.getBoundingClientRect().top
	for (let ancestor = wrapper.parentElement; ancestor; ancestor = ancestor.parentElement) {
		offset += ancestor.scrollTop
		if (ancestor === viewport) {
			break
		}
	}
	return Math.max(0, offset)
}

function fitTable(wrapper: HTMLElement, viewport: HTMLElement, dialog: HTMLElement | null, area: HTMLElement | null) {
	const filledHeight = area?.hasAttribute('data-library-table-fill') ? heightOf(wrapper) : 0
	if (filledHeight) {
		return Math.floor(filledHeight)
	}
	const pagerHeight = heightOf(area?.querySelector('[data-table-pagination]'))
	const gap = area ? pixels(getComputedStyle(area).rowGap) : 0
	const footerSpace = heightOf(dialog?.querySelector('footer')) + (pagerHeight ? pagerHeight + gap : FOOTER_SPACE)
	const available = Math.max(1, viewportLimit(viewport, dialog) - footerSpace)
	// Each later table on a detail page can use the viewport when scrolled into view.
	const primaryTable = !area || viewport.querySelector('[data-library-table]') === area
	const offset = primaryTable ? tableOffset(wrapper, viewport) : 0
	return Math.floor(Math.max(Math.min(MIN_TABLE_HEIGHT, available), available - offset))
}

function tableChrome(table: HTMLTableElement, wrapper: HTMLElement) {
	const style = getComputedStyle(wrapper)
	return (
		heightOf(table.tHead) +
		pixels(style.paddingTop) +
		pixels(style.paddingBottom) +
		pixels(style.borderTopWidth) +
		pixels(style.borderBottomWidth)
	)
}

function rowCapacity(height: number, rowHeight: number) {
	return Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(height / rowHeight)))
}

function measureRow(table: HTMLTableElement) {
	const rows = Array.from(table.querySelectorAll('[data-list-table-row]')).slice(0, 5)
	const heights = rows.map(heightOf).filter((height) => height > 0)
	return heights.length > 0 ? Math.min(...heights) : 0
}

export function useTablePageSize(tableId?: string) {
	const [rowsPerPage, setSelection] = useLibraryTablePreference<TablePageSize>(tableId, 'rowsPerPage', DEFAULT_PAGE_SIZE, isPageSize)
	const [sizing, setSizing] = useState(() => ({
		viewportHeight: undefined as number | undefined,
		autoRows: rowCapacity(screenHeight() - FOOTER_SPACE, DEFAULT_ROW_HEIGHT),
	}))
	const tableRef = useRef<HTMLTableElement>(null)

	useEffect(() => {
		const table = tableRef.current
		const wrapper = table?.parentElement
		if (!(tableId && table && wrapper)) {
			return
		}
		const area = table.closest<HTMLElement>('[data-library-table]')
		const dialog = table.closest<HTMLElement>('[role="dialog"]')
		const viewport = dialog ?? table.closest('main') ?? document.documentElement
		let width = 0
		let rowHeight = 0
		const measure = () => {
			if (table.closest('[hidden], .hidden, details:not([open])')) {
				return
			}
			const currentWidth = wrapper.getBoundingClientRect().width
			if (width !== currentWidth) {
				width = currentWidth
				rowHeight = 0
			}
			// Retain the measured row height when a server-side page is loading.
			const measured = measureRow(table)
			if (measured) {
				rowHeight = rowHeight ? Math.min(rowHeight, measured) : measured
			}
			const viewportHeight = fitTable(wrapper, viewport, dialog, area)
			const autoRows = rowCapacity(viewportHeight - tableChrome(table, wrapper), rowHeight || DEFAULT_ROW_HEIGHT)
			setSizing((current) =>
				current.viewportHeight === viewportHeight && current.autoRows === autoRows ? current : { viewportHeight, autoRows }
			)
		}
		const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
		observer?.observe(viewport)
		observer?.observe(table)
		if (area?.hasAttribute('data-library-table-fill')) {
			observer?.observe(wrapper)
		}
		if (area?.parentElement) {
			observer?.observe(area.parentElement)
		}
		window.addEventListener('resize', measure)
		window.visualViewport?.addEventListener('resize', measure)
		measure()
		return () => {
			observer?.disconnect()
			window.removeEventListener('resize', measure)
			window.visualViewport?.removeEventListener('resize', measure)
		}
	}, [tableId])

	function setRowsPerPage(selected: Selection) {
		const size = getSelectedTablePageSize(selected)
		if (size) {
			setSelection(size)
		}
	}

	const pageSize = rowsPerPage === 'auto' ? sizing.autoRows : Number(rowsPerPage)
	return { rowsPerPage, pageSize, tableRef, setRowsPerPage, viewportHeight: sizing.viewportHeight }
}
