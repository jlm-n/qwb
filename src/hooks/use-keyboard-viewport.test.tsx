import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { useKeyboardViewport } from './useKeyboardViewport.ts'

function Form() {
	useKeyboardViewport()
	return (
		<main style={{ overflowY: 'auto' }}>
			<input aria-label="Torrent name" />
			<input aria-label="Read-only name" readOnly={true} />
		</main>
	)
}

function start() {
	const viewport = Object.assign(new EventTarget(), { height: 834, offsetTop: 0, scale: 1 })
	vi.stubGlobal('visualViewport', viewport)
	vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(834)
	render(<Form />)
	return { viewport, root: document.documentElement, field: screen.getByRole('textbox', { name: 'Torrent name' }) }
}

afterEach(() => {
	cleanup()
	vi.restoreAllMocks()
	vi.unstubAllGlobals()
})

test('fits the visible area and restores the layout when the keyboard closes without changing focus', async () => {
	const { field, root, viewport } = start()
	field.focus()
	viewport.height = 480
	viewport.offsetTop = 52
	viewport.dispatchEvent(new Event('resize'))
	await waitFor(() => expect(root.style.getPropertyValue('--qwb-keyboard-height')).toBe('480px'))
	expect(root.style.getPropertyValue('--qwb-keyboard-top')).toBe('52px')

	viewport.offsetTop = 70
	viewport.dispatchEvent(new Event('scroll'))
	await waitFor(() => expect(root.style.getPropertyValue('--qwb-keyboard-top')).toBe('70px'))

	viewport.height = 834
	viewport.offsetTop = 0
	viewport.dispatchEvent(new Event('resize'))
	await waitFor(() => expect(root.hasAttribute('data-qwb-keyboard')).toBe(false))
	expect(root.style.getPropertyValue('--qwb-keyboard-height')).toBe('')
	expect(document.activeElement).toBe(field)
})

test('reveals the focused field by scrolling its pane', async () => {
	const { field, viewport } = start()
	const pane = screen.getByRole('main')
	vi.spyOn(pane, 'clientHeight', 'get').mockReturnValue(350)
	vi.spyOn(pane, 'scrollHeight', 'get').mockReturnValue(700)
	vi.spyOn(pane, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 800, 350))
	vi.spyOn(field, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 600, 300, 30))

	field.focus()
	viewport.height = 480
	viewport.dispatchEvent(new Event('resize'))
	await waitFor(() => expect(pane.scrollTop).toBe(188))
	expect(document.activeElement).toBe(field)
})

test('leaves the layout alone for pinch zoom and read-only inputs', async () => {
	const { field, root, viewport } = start()
	field.focus()
	viewport.height = 480
	viewport.dispatchEvent(new Event('resize'))
	await waitFor(() => expect(root.hasAttribute('data-qwb-keyboard')).toBe(true))

	viewport.scale = 1.5
	viewport.dispatchEvent(new Event('resize'))
	await waitFor(() => expect(root.hasAttribute('data-qwb-keyboard')).toBe(false))

	viewport.scale = 1
	viewport.dispatchEvent(new Event('resize'))
	await waitFor(() => expect(root.hasAttribute('data-qwb-keyboard')).toBe(true))
	screen.getByRole('textbox', { name: 'Read-only name' }).focus()
	await waitFor(() => expect(root.hasAttribute('data-qwb-keyboard')).toBe(false))
})
