import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useRef } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import { MobileNavigation } from './MobileNavigation.tsx'

const transfer = { hash: 'torrent-hash', name: 'Harbor Lights S02E03', progress: 0.68, downloadSpeed: 2_500_000 }
const transferLink = /^Open transfer Harbor Lights S02E03, 68% downloaded/

function Fixture({ onSearch, searchOpen = false }: { onSearch: (trigger: HTMLElement | null) => void; searchOpen?: boolean }) {
	const mainRef = useRef<HTMLElement>(null)
	return (
		<>
			<main ref={mainRef}>
				<section aria-label="Torrent scroll area">
					<div role="listbox" aria-label="Sort options" tabIndex={0} />
				</section>
			</main>
			<MobileNavigation mainRef={mainRef} onSearch={onSearch} searchOpen={searchOpen} transfer={transfer} />
		</>
	)
}

function showFixture(onSearch = vi.fn(), desktop = false) {
	vi.stubGlobal('matchMedia', (query: string) => ({
		matches: query.includes('min-width') ? desktop : !desktop,
		addEventListener: vi.fn(),
		removeEventListener: vi.fn(),
	}))
	return render(
		<MemoryRouter initialEntries={['/']}>
			<Fixture onSearch={onSearch} />
		</MemoryRouter>
	)
}

function scroll(element: HTMLElement, top: number) {
	element.scrollTop = top
	fireEvent.scroll(element)
}

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
})

test('links the transfer to its exact torrent and opens the global search', () => {
	const onSearch = vi.fn()
	showFixture(onSearch)
	const dock = within(screen.getByRole('navigation', { name: 'Mobile navigation' }))

	expect(dock.getByRole('link', { name: 'Torrents' }).getAttribute('aria-current')).toBe('page')
	expect(dock.getByRole('link', { name: transferLink }).getAttribute('href')).toBe('/?torrent=torrent-hash')
	const search = dock.getByRole('button', { name: 'Search' })
	fireEvent.click(search)
	expect(onSearch).toHaveBeenCalledExactlyOnceWith(search)
})

test('collapses for a scrolled torrent list, keeps its transfer link, and restores tabs with focus', () => {
	showFixture()
	const dock = within(screen.getByRole('navigation', { name: 'Mobile navigation' }))
	const view = screen.getByRole('region', { name: 'Torrent scroll area' })
	scroll(screen.getByRole('listbox', { name: 'Sort options' }), 140)
	expect(dock.getByRole('link', { name: 'Library' })).toBeTruthy()

	scroll(view, 100)
	expect(dock.queryByRole('link', { name: 'Library' })).toBeNull()
	expect(dock.getByRole('button', { name: 'Search' })).toBeTruthy()
	expect(dock.getByRole('link', { name: transferLink })).toBeTruthy()

	fireEvent.click(dock.getByRole('button', { name: 'Show all sections, current section Torrents' }))
	expect(document.activeElement).toBe(dock.getByRole('link', { name: 'Torrents' }))
})

test('ignores a scroll clamp from resizing the dock and expands on a deliberate reverse scroll', () => {
	showFixture()
	const dock = within(screen.getByRole('navigation', { name: 'Mobile navigation' }))
	const view = screen.getByRole('region', { name: 'Torrent scroll area' })
	let height = 300
	Object.defineProperty(view, 'clientHeight', { get: () => height })

	scroll(view, 210)
	expect(dock.queryByRole('link', { name: 'Library' })).toBeNull()
	height += 50
	scroll(view, 160)
	expect(dock.queryByRole('link', { name: 'Library' })).toBeNull()
	scroll(view, 105)
	expect(dock.getByRole('link', { name: 'Library' })).toBeTruthy()
})

test('shows the full dock on the search page and preserves the compact button for focus restoration', () => {
	const onSearch = vi.fn()
	const { rerender } = showFixture(onSearch)
	const dock = within(screen.getByRole('navigation', { name: 'Mobile navigation' }))
	const view = screen.getByRole('region', { name: 'Torrent scroll area' })
	scroll(view, 100)
	const trigger = dock.getByRole('button', { name: 'Search' })
	fireEvent.click(trigger)
	expect(onSearch).toHaveBeenCalledExactlyOnceWith(trigger)

	rerender(
		<MemoryRouter initialEntries={['/']}>
			<Fixture onSearch={onSearch} searchOpen={true} />
		</MemoryRouter>
	)
	expect(trigger.isConnected).toBe(true)
	expect(dock.getByRole('button', { name: 'Search', expanded: true })).not.toBe(trigger)
	expect(dock.getByRole('link', { name: 'Library' })).toBeTruthy()
	expect(dock.queryByRole('link', { name: transferLink })).toBeNull()
	scroll(view, 10)
	rerender(
		<MemoryRouter initialEntries={['/']}>
			<Fixture onSearch={onSearch} />
		</MemoryRouter>
	)
	expect(dock.getByRole('button', { name: 'Search' })).toBe(trigger)
})

test('leaves navigation to the header at wide widths', () => {
	showFixture(vi.fn(), true)
	expect(screen.queryByRole('navigation', { name: 'Mobile navigation' })).toBeNull()
})
