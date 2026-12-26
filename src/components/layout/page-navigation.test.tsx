import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import { PageNavigation } from './PageNavigation.tsx'

const groups = [
	{ label: 'qBittorrent', links: [{ label: 'Torrents', path: '/', icon: IconTransfer }] },
	{ label: 'Media library', links: [{ label: 'Files', path: '/library/files', icon: IconFolders }] },
]

function Fixture() {
	const { pathname } = useLocation()
	const navigate = useNavigate()
	return (
		<>
			<PageNavigation groups={groups} />
			<output>{pathname}</output>
			<button type="button" onClick={() => navigate('/library/files')}>
				Go to Files
			</button>
			<button type="button" onClick={() => navigate(-1)}>
				Go back
			</button>
		</>
	)
}

function renderNavigation() {
	render(
		<MemoryRouter>
			<Fixture />
		</MemoryRouter>
	)
	return screen.getByRole('button', { name: 'QWB navigation' })
}

function navigation() {
	return within(screen.getByRole('navigation', { name: 'QWB views' }))
}

afterEach(() => {
	cleanup()
	vi.useRealTimers()
})

test('shows the links on mouse hover and pins the menu on the first click', () => {
	vi.useFakeTimers()
	const button = renderNavigation()
	expect(within(button).getByText('QWB')).toBeTruthy()
	expect(button.getAttribute('aria-expanded')).toBe('false')
	fireEvent.pointerEnter(button, { pointerType: 'mouse' })
	expect(navigation().getByRole('link', { name: 'Torrents' }).getAttribute('aria-current')).toBe('page')

	fireEvent.pointerLeave(button, { pointerType: 'mouse' })
	act(() => vi.advanceTimersByTime(75))
	fireEvent.pointerEnter(navigation().getByRole('link', { name: 'Files' }), { pointerType: 'mouse' })
	act(() => vi.advanceTimersByTime(100))
	expect(button.getAttribute('aria-expanded')).toBe('true')

	fireEvent.click(button)
	fireEvent.pointerLeave(button, { pointerType: 'mouse' })
	act(() => vi.advanceTimersByTime(200))
	expect(button.getAttribute('aria-expanded')).toBe('true')
	fireEvent.click(button)
	expect(button.getAttribute('aria-expanded')).toBe('false')
})

test('dismisses hover when the mouse leaves and leaves touch opening to a tap', () => {
	vi.useFakeTimers()
	const button = renderNavigation()
	fireEvent.pointerEnter(button, { pointerType: 'mouse' })
	expect(button.getAttribute('aria-expanded')).toBe('true')
	fireEvent.pointerLeave(button, { pointerType: 'mouse' })
	act(() => vi.advanceTimersByTime(200))
	expect(button.getAttribute('aria-expanded')).toBe('false')

	fireEvent.pointerEnter(button, { pointerType: 'touch' })
	expect(button.getAttribute('aria-expanded')).toBe('false')
	fireEvent.click(button)
	expect(button.getAttribute('aria-expanded')).toBe('true')
	fireEvent.pointerDown(screen.getByRole('button', { name: 'Go to Files' }), { pointerType: 'touch' })
	expect(button.getAttribute('aria-expanded')).toBe('false')
})

test('returns focus to the logo on Escape and closes when a link is chosen', () => {
	const button = renderNavigation()
	fireEvent.click(button)
	const files = navigation().getByRole('link', { name: 'Files' })
	files.focus()
	fireEvent.keyDown(files, { key: 'Escape' })
	expect(document.activeElement).toBe(button)
	expect(button.getAttribute('aria-expanded')).toBe('false')

	fireEvent.click(button)
	fireEvent.click(navigation().getByRole('link', { name: 'Files' }))
	expect(screen.getByText('/library/files')).toBeTruthy()
	expect(button.getAttribute('aria-expanded')).toBe('false')
	fireEvent.click(button)
	expect(navigation().getByRole('link', { name: 'Files' }).getAttribute('aria-current')).toBe('page')
})

test('keeps the menu closed when leaving a page and going back', () => {
	const button = renderNavigation()
	fireEvent.click(button)
	fireEvent.click(screen.getByRole('button', { name: 'Go to Files' }))
	expect(button.getAttribute('aria-expanded')).toBe('false')
	fireEvent.click(screen.getByRole('button', { name: 'Go back' }))
	expect(button.getAttribute('aria-expanded')).toBe('false')
})
import { IconFolders, IconTransfer } from '@tabler/icons-react'
