import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useViewPrefs } from '../hooks/useViewPrefs'

const BOARD_ID = 42

function storageKey() {
  return `board:${BOARD_ID}:view-prefs`
}

describe('useViewPrefs', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    localStorage.clear()
  })

  it('returns default prefs when nothing is stored', () => {
    const { result } = renderHook(() => useViewPrefs(BOARD_ID))
    const { prefs } = result.current
    expect(prefs.hiddenColumnIds).toEqual([])
    expect(prefs.hiddenSwimlaneIds).toEqual([])
    expect(prefs.collapsedColumnIds).toEqual([])
    expect(prefs.swimlaneColumnWidth).toBeNull()
  })

  it('loads persisted prefs from localStorage', () => {
    localStorage.setItem(storageKey(), JSON.stringify({
      hiddenColumnIds: [5, 7],
    }))
    const { result } = renderHook(() => useViewPrefs(BOARD_ID))
    expect(result.current.prefs.hiddenColumnIds).toEqual([5, 7])
  })

  it('silently ignores legacy hideLabels/hideDueDate/hideAssignee/hidePriority/hideLastMoved keys (#961)', () => {
    // The 1.0 per-user per-field hide toggles are removed in 1.1 in favour of
    // the per-board ``card_density`` setting. Old localStorage payloads must
    // not crash the hook — they simply decay.
    localStorage.setItem(storageKey(), JSON.stringify({
      hiddenColumnIds: [1],
      hideLabels: true,
      hideDueDate: true,
      hideAssignee: true,
      hidePriority: true,
      hideLastMoved: true,
    }))
    const { result } = renderHook(() => useViewPrefs(BOARD_ID))
    const prefs = result.current.prefs as unknown as Record<string, unknown>
    expect(prefs.hiddenColumnIds).toEqual([1])
    expect(prefs.hideLabels).toBeUndefined()
    expect(prefs.hideDueDate).toBeUndefined()
    expect(prefs.hideAssignee).toBeUndefined()
    expect(prefs.hidePriority).toBeUndefined()
    expect(prefs.hideLastMoved).toBeUndefined()
  })

  it('persists prefs to localStorage on update', () => {
    const { result } = renderHook(() => useViewPrefs(BOARD_ID))
    act(() => { result.current.toggleHiddenColumn(3) })
    const stored = JSON.parse(localStorage.getItem(storageKey()) ?? '{}')
    expect(stored.hiddenColumnIds).toContain(3)
  })

  it('toggleHiddenColumn adds a column id', () => {
    const { result } = renderHook(() => useViewPrefs(BOARD_ID))
    act(() => { result.current.toggleHiddenColumn(10) })
    expect(result.current.prefs.hiddenColumnIds).toContain(10)
  })

  it('toggleHiddenColumn removes an already-hidden column id', () => {
    localStorage.setItem(storageKey(), JSON.stringify({ hiddenColumnIds: [10] }))
    const { result } = renderHook(() => useViewPrefs(BOARD_ID))
    act(() => { result.current.toggleHiddenColumn(10) })
    expect(result.current.prefs.hiddenColumnIds).not.toContain(10)
  })

  it('toggleHiddenSwimlane adds and removes a swimlane id', () => {
    const { result } = renderHook(() => useViewPrefs(BOARD_ID))
    act(() => { result.current.toggleHiddenSwimlane(20) })
    expect(result.current.prefs.hiddenSwimlaneIds).toContain(20)
    act(() => { result.current.toggleHiddenSwimlane(20) })
    expect(result.current.prefs.hiddenSwimlaneIds).not.toContain(20)
  })

  it('toggleCollapsedColumn adds and removes a column id', () => {
    const { result } = renderHook(() => useViewPrefs(BOARD_ID))
    act(() => { result.current.toggleCollapsedColumn(5) })
    expect(result.current.prefs.collapsedColumnIds).toContain(5)
    act(() => { result.current.toggleCollapsedColumn(5) })
    expect(result.current.prefs.collapsedColumnIds).not.toContain(5)
  })

  it('collapsedColumnIds defaults to empty — all columns are expanded by default', () => {
    const { result } = renderHook(() => useViewPrefs(BOARD_ID))
    expect(result.current.prefs.collapsedColumnIds).toEqual([])
  })

  it('expandAllColumns clears collapsedColumnIds so all columns are open', () => {
    localStorage.setItem(storageKey(), JSON.stringify({ collapsedColumnIds: [1, 2, 3] }))
    const { result } = renderHook(() => useViewPrefs(BOARD_ID))
    act(() => { result.current.expandAllColumns() })
    expect(result.current.prefs.collapsedColumnIds).toEqual([])
  })

  it('collapseAllColumns sets collapsedColumnIds to the provided list', () => {
    const { result } = renderHook(() => useViewPrefs(BOARD_ID))
    act(() => { result.current.collapseAllColumns([1, 2, 3]) })
    expect(result.current.prefs.collapsedColumnIds).toEqual([1, 2, 3])
  })

  it('setColumnWidth enforces 160..600 bounds', () => {
    const { result } = renderHook(() => useViewPrefs(BOARD_ID))
    act(() => { result.current.setColumnWidth(1, 50) })
    expect(result.current.prefs.columnWidths[1]).toBe(160)
    act(() => { result.current.setColumnWidth(1, 9999) })
    expect(result.current.prefs.columnWidths[1]).toBe(600)
    act(() => { result.current.setColumnWidth(1, 250) })
    expect(result.current.prefs.columnWidths[1]).toBe(250)
  })

  it('setSwimlaneHeight enforces 48..800 bounds', () => {
    const { result } = renderHook(() => useViewPrefs(BOARD_ID))
    act(() => { result.current.setSwimlaneHeight(1, 10) })
    expect(result.current.prefs.swimlaneHeights[1]).toBe(48)
    act(() => { result.current.setSwimlaneHeight(1, 9999) })
    expect(result.current.prefs.swimlaneHeights[1]).toBe(800)
    act(() => { result.current.setSwimlaneHeight(1, 200) })
    expect(result.current.prefs.swimlaneHeights[1]).toBe(200)
  })

  it('treats a stored legacy 220 as never resized, but keeps a deliberate width', () => {
    localStorage.setItem(storageKey(), JSON.stringify({ swimlaneColumnWidth: 220 }))
    expect(renderHook(() => useViewPrefs(BOARD_ID)).result.current.prefs.swimlaneColumnWidth).toBeNull()
    localStorage.setItem(storageKey(), JSON.stringify({ swimlaneColumnWidth: 310 }))
    expect(renderHook(() => useViewPrefs(BOARD_ID)).result.current.prefs.swimlaneColumnWidth).toBe(310)
  })

  it('uses board-scoped storage key (different boards are isolated)', () => {
    const { result: r1 } = renderHook(() => useViewPrefs(1))
    const { result: r2 } = renderHook(() => useViewPrefs(2))
    act(() => { r1.current.toggleHiddenColumn(99) })
    expect(r1.current.prefs.hiddenColumnIds).toContain(99)
    expect(r2.current.prefs.hiddenColumnIds).not.toContain(99)
  })

  it('falls back to defaults on malformed JSON in localStorage', () => {
    localStorage.setItem(storageKey(), 'not-json{{{{')
    const { result } = renderHook(() => useViewPrefs(BOARD_ID))
    expect(result.current.prefs.hiddenColumnIds).toEqual([])
    expect(result.current.prefs.swimlaneColumnWidth).toBeNull()
  })

  it('ignores legacy expandedColumnIds from old localStorage entries', () => {
    // Old entries stored expandedColumnIds; new code should ignore them and default to all expanded.
    localStorage.setItem(storageKey(), JSON.stringify({ expandedColumnIds: [1, 2, 3] }))
    const { result } = renderHook(() => useViewPrefs(BOARD_ID))
    expect(result.current.prefs.collapsedColumnIds).toEqual([])
  })

  // --- collapsedSwimlaneIds tests (#340) ---

  it('collapsedSwimlaneIds defaults to empty array', () => {
    const { result } = renderHook(() => useViewPrefs(BOARD_ID))
    expect(result.current.prefs.collapsedSwimlaneIds).toEqual([])
  })

  it('toggleCollapsedSwimlane adds a swimlane id', () => {
    const { result } = renderHook(() => useViewPrefs(BOARD_ID))
    act(() => { result.current.toggleCollapsedSwimlane(20) })
    expect(result.current.prefs.collapsedSwimlaneIds).toContain(20)
  })

  it('toggleCollapsedSwimlane removes an already-collapsed swimlane id', () => {
    localStorage.setItem(storageKey(), JSON.stringify({ collapsedSwimlaneIds: [20] }))
    const { result } = renderHook(() => useViewPrefs(BOARD_ID))
    act(() => { result.current.toggleCollapsedSwimlane(20) })
    expect(result.current.prefs.collapsedSwimlaneIds).not.toContain(20)
  })

  it('collapseAllSwimlanes sets collapsedSwimlaneIds to the provided list', () => {
    const { result } = renderHook(() => useViewPrefs(BOARD_ID))
    act(() => { result.current.collapseAllSwimlanes([10, 20, 30]) })
    expect(result.current.prefs.collapsedSwimlaneIds).toEqual([10, 20, 30])
  })

  it('expandAllSwimlanes clears collapsedSwimlaneIds', () => {
    localStorage.setItem(storageKey(), JSON.stringify({ collapsedSwimlaneIds: [10, 20] }))
    const { result } = renderHook(() => useViewPrefs(BOARD_ID))
    act(() => { result.current.expandAllSwimlanes() })
    expect(result.current.prefs.collapsedSwimlaneIds).toEqual([])
  })

  it('collapsedSwimlaneIds is persisted to localStorage', () => {
    const { result } = renderHook(() => useViewPrefs(BOARD_ID))
    act(() => { result.current.toggleCollapsedSwimlane(5) })
    const stored = JSON.parse(localStorage.getItem(storageKey()) ?? '{}')
    expect(stored.collapsedSwimlaneIds).toContain(5)
  })

  it('collapsedSwimlaneIds loads from localStorage on init', () => {
    localStorage.setItem(storageKey(), JSON.stringify({ collapsedSwimlaneIds: [7, 8] }))
    const { result } = renderHook(() => useViewPrefs(BOARD_ID))
    expect(result.current.prefs.collapsedSwimlaneIds).toEqual([7, 8])
  })

  describe('resize writes (#3378)', () => {
    afterEach(() => { vi.useRealTimers() })

    it('defers and coalesces the localStorage write of a width drag, then saves the last value', () => {
      vi.useFakeTimers()
      const { result } = renderHook(() => useViewPrefs(BOARD_ID))
      const setItem = vi.spyOn(Storage.prototype, 'setItem')
      act(() => { result.current.setColumnWidth(1, 200) })
      act(() => { result.current.setColumnWidth(1, 240) })
      expect(result.current.prefs.columnWidths[1]).toBe(240)
      expect(setItem).not.toHaveBeenCalled()
      act(() => { vi.advanceTimersByTime(300) })
      expect(setItem).toHaveBeenCalledTimes(1)
      expect(JSON.parse(localStorage.getItem(storageKey()) ?? '{}').columnWidths[1]).toBe(240)
      setItem.mockRestore()
    })

    it('flushes a pending swimlane height on unmount', () => {
      vi.useFakeTimers()
      const { result, unmount } = renderHook(() => useViewPrefs(BOARD_ID))
      act(() => { result.current.setSwimlaneHeight(7, 150) })
      expect(localStorage.getItem(storageKey())).toBeNull()
      unmount()
      expect(JSON.parse(localStorage.getItem(storageKey()) ?? '{}').swimlaneHeights[7]).toBe(150)
    })

    it('flushes on pagehide, and a following toggle saves the latest width with it', () => {
      vi.useFakeTimers()
      const { result } = renderHook(() => useViewPrefs(BOARD_ID))
      act(() => { result.current.setColumnWidth(1, 220) })
      act(() => { window.dispatchEvent(new Event('pagehide')) })
      expect(JSON.parse(localStorage.getItem(storageKey()) ?? '{}').columnWidths[1]).toBe(220)
      act(() => { result.current.setColumnWidth(1, 260) })
      act(() => { result.current.toggleHiddenColumn(3) })
      const stored = JSON.parse(localStorage.getItem(storageKey()) ?? '{}')
      expect(stored.columnWidths[1]).toBe(260)
      expect(stored.hiddenColumnIds).toContain(3)
      act(() => { vi.advanceTimersByTime(300) })
      expect(JSON.parse(localStorage.getItem(storageKey()) ?? '{}').hiddenColumnIds).toContain(3)
    })
  })
})
