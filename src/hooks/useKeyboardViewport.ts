import { useEffect } from 'react'

const keyboardInputTypes = new Set(['email', 'number', 'password', 'search', 'tel', 'text', 'url'])
const minimumKeyboardHeight = 100

function focusedEditor() {
	const element = document.activeElement
	if (!(element instanceof HTMLElement) || element.inputMode === 'none') {
		return null
	}
	if (element instanceof HTMLInputElement && !keyboardInputTypes.has(element.type)) {
		return null
	}
	if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
		return element.disabled || element.readOnly ? null : element
	}
	return element.isContentEditable ? element : null
}

function revealEditor(editor: HTMLElement, top: number, height: number) {
	// Scroll the pane that owns the input without panning the page or changing focus.
	for (let pane = editor.parentElement; pane && pane !== document.body; pane = pane.parentElement) {
		if (pane.scrollHeight <= pane.clientHeight || !['auto', 'scroll'].includes(getComputedStyle(pane).overflowY)) {
			continue
		}
		const paneBounds = pane.getBoundingClientRect()
		const field = editor.getBoundingClientRect()
		const visibleTop = Math.max(top, paneBounds.top) + 8
		const visibleBottom = Math.min(top + height, paneBounds.bottom) - 8
		if (visibleBottom <= visibleTop) {
			continue
		}
		if (field.top < visibleTop || field.height > visibleBottom - visibleTop) {
			pane.scrollTop += field.top - visibleTop
		} else if (field.bottom > visibleBottom) {
			pane.scrollTop += field.bottom - visibleBottom
		}
	}
}

export function useKeyboardViewport() {
	useEffect(() => {
		const viewport = window.visualViewport
		if (!viewport) {
			return
		}
		const root = document.documentElement
		let frame = 0

		function resetLayout() {
			root.removeAttribute('data-qwb-keyboard')
			root.style.removeProperty('--qwb-keyboard-height')
			root.style.removeProperty('--qwb-keyboard-top')
		}

		const update = () => {
			frame = 0
			const editor = focusedEditor()
			if (!editor || viewport.height <= 0 || Math.abs(viewport.scale - 1) > 0.01) {
				resetLayout()
				return
			}
			const height = Math.round(viewport.height)
			const top = Math.max(0, Math.round(viewport.offsetTop))
			// A browser that resizes its layout viewport already positions the app with CSS.
			if (root.clientHeight - height < minimumKeyboardHeight) {
				resetLayout()
			} else {
				root.style.setProperty('--qwb-keyboard-height', `${height}px`)
				root.style.setProperty('--qwb-keyboard-top', `${top}px`)
				root.dataset.qwbKeyboard = ''
			}
			revealEditor(editor, top, height)
		}

		function scheduleUpdate() {
			if (!frame) {
				frame = requestAnimationFrame(update)
			}
		}

		scheduleUpdate()
		document.addEventListener('focusin', scheduleUpdate)
		document.addEventListener('focusout', scheduleUpdate)
		viewport.addEventListener('resize', scheduleUpdate)
		viewport.addEventListener('scroll', scheduleUpdate)
		return () => {
			cancelAnimationFrame(frame)
			document.removeEventListener('focusin', scheduleUpdate)
			document.removeEventListener('focusout', scheduleUpdate)
			viewport.removeEventListener('resize', scheduleUpdate)
			viewport.removeEventListener('scroll', scheduleUpdate)
			resetLayout()
		}
	}, [])
}
