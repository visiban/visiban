import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { MAX_RECENT_GROUPS, clearRecentGroupsPrefs, useRecentGroupsPref } from '../hooks/useRecentGroupsPref'

const key = (id: number) => `user:prefs:recent-groups:${id}`

describe('useRecentGroupsPref (#3029)', () => {
  beforeEach(() => localStorage.clear())

  it('records visits newest first, deduplicated and capped, per user', () => {
    const { result } = renderHook(() => useRecentGroupsPref(7))
    act(() => { for (let id = 1; id <= MAX_RECENT_GROUPS + 1; id++) result.current.recordVisit(id) })
    act(() => result.current.recordVisit(4))
    expect(result.current.recentGroupIds).toEqual([4, 6, 5, 3, 2])
    expect(JSON.parse(localStorage.getItem(key(7)) ?? '[]')).toEqual([4, 6, 5, 3, 2])
    expect(localStorage.getItem(key(8))).toBeNull()
  })

  it('loads only numeric ids and survives corrupt storage', () => {
    localStorage.setItem(key(1), JSON.stringify([2, 'x', null, 3]))
    localStorage.setItem(key(2), '{not json')
    localStorage.setItem(key(3), JSON.stringify({ a: 1 }))
    expect(renderHook(() => useRecentGroupsPref(1)).result.current.recentGroupIds).toEqual([2, 3])
    expect(renderHook(() => useRecentGroupsPref(2)).result.current.recentGroupIds).toEqual([])
    expect(renderHook(() => useRecentGroupsPref(3)).result.current.recentGroupIds).toEqual([])
  })

  it('prunes ids that are no longer accessible, and writes nothing when all are', () => {
    localStorage.setItem(key(1), JSON.stringify([1, 2, 3]))
    const { result } = renderHook(() => useRecentGroupsPref(1))
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    act(() => result.current.pruneByIds(new Set([1, 2, 3, 4])))
    expect(setItem).not.toHaveBeenCalled()
    act(() => result.current.pruneByIds(new Set([3, 1])))
    expect(result.current.recentGroupIds).toEqual([1, 3])
    expect(JSON.parse(localStorage.getItem(key(1)) ?? '[]')).toEqual([1, 3])
    setItem.mockRestore()
  })

  it('reloads on an account switch and stores nothing without a user', () => {
    localStorage.setItem(key(1), JSON.stringify([5]))
    const { result, rerender } = renderHook(({ id }: { id: number | null }) => useRecentGroupsPref(id), { initialProps: { id: 1 as number | null } })
    expect(result.current.recentGroupIds).toEqual([5])
    rerender({ id: null })
    expect(result.current.recentGroupIds).toEqual([])
    act(() => result.current.recordVisit(9))
    expect(Object.keys(localStorage).filter((k) => k.startsWith('user:prefs:recent-groups'))).toEqual([key(1)])
  })

  it('keeps the in-memory list when storage throws', () => {
    const { result } = renderHook(() => useRecentGroupsPref(1))
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    act(() => result.current.recordVisit(2))
    expect(result.current.recentGroupIds).toEqual([2])
    setItem.mockRestore()
  })

  it('clearRecentGroupsPrefs removes every user\'s list and nothing else', () => {
    localStorage.setItem(key(1), '[1]')
    localStorage.setItem(key(2), '[2]')
    localStorage.setItem('user:prefs:groups-collapsed:1', '[3]')
    clearRecentGroupsPrefs()
    expect(localStorage.getItem(key(1))).toBeNull()
    expect(localStorage.getItem(key(2))).toBeNull()
    expect(localStorage.getItem('user:prefs:groups-collapsed:1')).toBe('[3]')
  })
})
