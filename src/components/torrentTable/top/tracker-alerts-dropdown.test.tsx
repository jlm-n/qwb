import { fireEvent, render, screen } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { TrackerAlertsDropdown } from './TrackerAlertsDropdown.tsx'

test('shows live tracker alert counts and selects an alert filter', async () => {
	const onFilterChange = vi.fn()
	const { rerender } = render(
		<TrackerAlertsDropdown counts={{ any: 4, error: 3, warning: 2 }} filter="all" onFilterChange={onFilterChange} />
	)
	const trigger = screen.getByRole('button', { name: 'Tracker alerts: 3 errors, 2 warnings' })
	fireEvent.keyDown(trigger, { key: 'ArrowDown' })

	expect(await screen.findByText('Any tracker alert (4)')).toBeTruthy()
	expect(screen.getByText('Tracker errors (3)')).toBeTruthy()
	fireEvent.click(screen.getByText('Tracker warnings (2)'))
	expect(onFilterChange).toHaveBeenCalledWith('warning')

	rerender(<TrackerAlertsDropdown counts={{ any: 1, error: 1, warning: 0 }} filter="warning" onFilterChange={onFilterChange} />)
	expect(screen.getByRole('button', { name: 'Tracker alerts: 1 error, 0 warnings' })).toBeTruthy()
})
