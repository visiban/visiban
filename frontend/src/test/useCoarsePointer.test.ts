import { describe, it, expect, vi, afterEach } from 'vitest'
import { renderHook, cleanup, act } from '@testing-library/react'
import { useCoarsePointer } from '../hooks/useCoarsePointer'

type MQListener = (e: { matches: boolean }) => void

function makeMatchMedia(initial: boolean) {
  let matches = initial
  const listeners = new Set<MQListener>()
  const mq = {
    get matches() { return matches },
    addEventListener: vi.fn((_e: string, cb: MQListener) => { listeners.add(cb) }),
    removeEventListener: vi.fn((_e: string, cb: MQListener) => { listeners.delete(cb) }),
  }
  const matchMedia = vi.fn(() => mq)
  return { matchMedia, mq, listeners, setMatches(next: boolean) { matches = next; listeners.forEach((cb) => cb({ matches: next })) } }
}

afterEach(() => {
  cleanup()
  Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: undefined })
})

describe('useCoarsePointer (#2843)', () => {
  it('is false when matchMedia is unavailable', () => {
    Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: undefined })
    expect(renderHook(() => useCoarsePointer()).result.current).toBe(false)
  })

  it('reflects the initial match and queries (pointer: coarse)', () => {
    const { matchMedia } = makeMatchMedia(true)
    window.matchMedia = matchMedia as unknown as typeof window.matchMedia
    expect(renderHook(() => useCoarsePointer()).result.current).toBe(true)
    expect(matchMedia).toHaveBeenCalledWith('(pointer: coarse)')
  })

  it('flips on a change event', () => {
    const { matchMedia, setMatches } = makeMatchMedia(false)
    window.matchMedia = matchMedia as unknown as typeof window.matchMedia
    const { result } = renderHook(() => useCoarsePointer())
    expect(result.current).toBe(false)
    act(() => setMatches(true))
    expect(result.current).toBe(true)
  })

  it('removes its listener on unmount', () => {
    const { matchMedia, mq, listeners } = makeMatchMedia(false)
    window.matchMedia = matchMedia as unknown as typeof window.matchMedia
    const { unmount } = renderHook(() => useCoarsePointer())
    expect(listeners.size).toBe(1)
    unmount()
    expect(mq.removeEventListener).toHaveBeenCalled()
    expect(listeners.size).toBe(0)
  })
})
