import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useLensViewPrefs } from '../hooks/useLensViewPrefs'

const BOARD_ID = 42

function storageKey() {
  return `board:${BOARD_ID}:lens-view-prefs`
}

describe('useLensViewPrefs (#1065)', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    localStorage.clear()
  })

  it('returns default sidebar width and empty column widths when nothing is stored', () => {
    const { result } = renderHook(() => useLensViewPrefs(BOARD_ID))
    expect(result.current.prefs.sidebarWidth).toBe(200)
    expect(result.current.prefs.columnWidths).toEqual({})
  })

  it('loads persisted prefs from localStorage', () => {
    localStorage.setItem(storageKey(), JSON.stringify({ sidebarWidth: 300, columnWidths: { open: 400 } }))
    const { result } = renderHook(() => useLensViewPrefs(BOARD_ID))
    expect(result.current.prefs.sidebarWidth).toBe(300)
    expect(result.current.prefs.columnWidths).toEqual({ open: 400 })
  })

  it('falls back to defaults on malformed JSON in localStorage', () => {
    localStorage.setItem(storageKey(), 'not-json{{{{')
    const { result } = renderHook(() => useLensViewPrefs(BOARD_ID))
    expect(result.current.prefs.sidebarWidth).toBe(200)
    expect(result.current.prefs.columnWidths).toEqual({})
  })

  it('falls back to defaults when columnWidths is a corrupt shape (array instead of object)', () => {
    localStorage.setItem(storageKey(), JSON.stringify({ sidebarWidth: 250, columnWidths: [1, 2, 3] }))
    const { result } = renderHook(() => useLensViewPrefs(BOARD_ID))
    // sidebarWidth is still honored — only the corrupt field falls back.
    expect(result.current.prefs.sidebarWidth).toBe(250)
    expect(result.current.prefs.columnWidths).toEqual({})
  })

  it('falls back to defaults when sidebarWidth is a non-number', () => {
    localStorage.setItem(storageKey(), JSON.stringify({ sidebarWidth: 'wide', columnWidths: { open: 300 } }))
    const { result } = renderHook(() => useLensViewPrefs(BOARD_ID))
    expect(result.current.prefs.sidebarWidth).toBe(200)
    expect(result.current.prefs.columnWidths).toEqual({ open: 300 })
  })

  it('setSidebarWidth enforces 120..480 bounds (#1065 clamp range)', () => {
    const { result } = renderHook(() => useLensViewPrefs(BOARD_ID))
    act(() => { result.current.setSidebarWidth(10) })
    expect(result.current.prefs.sidebarWidth).toBe(120)
    act(() => { result.current.setSidebarWidth(9999) })
    expect(result.current.prefs.sidebarWidth).toBe(480)
    act(() => { result.current.setSidebarWidth(300) })
    expect(result.current.prefs.sidebarWidth).toBe(300)
  })

  it('setColumnWidth enforces 160..640 bounds (#1065 clamp range), keyed by string', () => {
    const { result } = renderHook(() => useLensViewPrefs(BOARD_ID))
    act(() => { result.current.setColumnWidth('in_review', 50) })
    expect(result.current.prefs.columnWidths.in_review).toBe(160)
    act(() => { result.current.setColumnWidth('in_review', 9999) })
    expect(result.current.prefs.columnWidths.in_review).toBe(640)
    act(() => { result.current.setColumnWidth('in_review', 320) })
    expect(result.current.prefs.columnWidths.in_review).toBe(320)
  })

  it('setColumnWidth does not disturb other column keys', () => {
    const { result } = renderHook(() => useLensViewPrefs(BOARD_ID))
    act(() => { result.current.setColumnWidth('open', 300) })
    act(() => { result.current.setColumnWidth('closed', 400) })
    expect(result.current.prefs.columnWidths).toEqual({ open: 300, closed: 400 })
  })

  it('persists sidebar and column widths to localStorage on update', () => {
    const { result } = renderHook(() => useLensViewPrefs(BOARD_ID))
    act(() => { result.current.setSidebarWidth(250) })
    act(() => { result.current.setColumnWidth('open', 350) })
    // Deferred (#3378): flushed by the timer, or at once on pagehide.
    act(() => { window.dispatchEvent(new Event('pagehide')) })
    const stored = JSON.parse(localStorage.getItem(storageKey()) ?? '{}')
    expect(stored.sidebarWidth).toBe(250)
    expect(stored.columnWidths.open).toBe(350)
  })

  it('uses board-scoped storage key (different boards are isolated)', () => {
    const { result: r1 } = renderHook(() => useLensViewPrefs(1))
    const { result: r2 } = renderHook(() => useLensViewPrefs(2))
    act(() => { r1.current.setSidebarWidth(300) })
    expect(r1.current.prefs.sidebarWidth).toBe(300)
    expect(r2.current.prefs.sidebarWidth).toBe(200)
  })

  // #3378: a width change is saved deferred and coalesced, never as a synchronous write per change.
  describe('deferred save (#3378)', () => {
    afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

    it('coalesces a burst of width changes into one write of the last value', () => {
      vi.useFakeTimers()
      const setItem = vi.spyOn(Storage.prototype, 'setItem')
      const { result } = renderHook(() => useLensViewPrefs(BOARD_ID))
      for (let w = 200; w <= 400; w += 8) act(() => { result.current.setColumnWidth('open', w) })
      expect(setItem).not.toHaveBeenCalled()
      expect(result.current.prefs.columnWidths.open).toBe(400)
      act(() => { vi.advanceTimersByTime(300) })
      expect(setItem).toHaveBeenCalledTimes(1)
      expect(JSON.parse(localStorage.getItem(storageKey())!).columnWidths.open).toBe(400)
    })

    it('flushes a pending write on unmount', () => {
      vi.useFakeTimers()
      const { result, unmount } = renderHook(() => useLensViewPrefs(BOARD_ID))
      act(() => { result.current.setSidebarWidth(333) })
      expect(localStorage.getItem(storageKey())).toBeNull()
      unmount()
      expect(JSON.parse(localStorage.getItem(storageKey())!).sidebarWidth).toBe(333)
    })
  })
})
