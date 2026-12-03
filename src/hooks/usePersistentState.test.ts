import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { usePersistentState } from './usePersistentState.tsx'

afterEach(() => {
	cleanup()
	localStorage.clear()
})

test('restores a saved false value after remounting with a true default', () => {
	const { result, unmount } = renderHook(() => usePersistentState('autoRefresh', true))
	expect(result.current[0]).toBe(true)

	act(() => {
		result.current[1](false)
	})
	expect(localStorage.getItem('autoRefresh')).toBe('false')
	unmount()

	const { result: remounted } = renderHook(() => usePersistentState('autoRefresh', true))
	expect(remounted.current[0]).toBe(false)
})
