import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { recordBoardLastEvent, useBoardLastEventAt, useIsBoardSocketStale } from '../hooks/useBoardLastEvent'
import type { SocketStatus } from '../hooks/useBoardSocket'

describe('useBoardLastEvent (#3375)', () => {
  beforeEach(() => { vi.useFakeTimers({ now: new Date('2026-04-23T12:00:00Z') }) })
  afterEach(() => { act(() => { recordBoardLastEvent(1, null); recordBoardLastEvent(2, null) }); vi.useRealTimers() })

  it('keeps boards apart', () => {
    const { result } = renderHook(() => useBoardLastEventAt(1))
    act(() => { recordBoardLastEvent(2, 5) })
    expect(result.current).toBeNull()
    act(() => { recordBoardLastEvent(1, 7) })
    expect(result.current).toBe(7)
  })

  it('goes stale 60s after the last frame, comes back on the next, and re-renders only on those flips', () => {
    let renders = 0
    const { result } = renderHook(() => { renders += 1; return useIsBoardSocketStale(1, 'connected') })
    act(() => { vi.advanceTimersByTime(120_000) })
    expect(result.current).toBe(false) // nothing has arrived yet: not stale
    act(() => { recordBoardLastEvent(1, Date.now()) })
    act(() => { vi.advanceTimersByTime(30_000); recordBoardLastEvent(1, Date.now()) })
    act(() => { vi.advanceTimersByTime(59_999) })
    expect(result.current).toBe(false)
    expect(renders).toBe(1)
    act(() => { vi.advanceTimersByTime(1) })
    expect(result.current).toBe(true)
    act(() => { recordBoardLastEvent(1, Date.now()) })
    expect(result.current).toBe(false)
  })

  it('is stale at once when it connects past the threshold, and never while disconnected', () => {
    act(() => { recordBoardLastEvent(1, Date.now() - 61_000) })
    const { result, rerender } = renderHook(({ status }: { status: SocketStatus }) => useIsBoardSocketStale(1, status), { initialProps: { status: 'connected' as SocketStatus } })
    expect(result.current).toBe(true)
    rerender({ status: 'reconnecting' })
    expect(result.current).toBe(false)
  })
})
