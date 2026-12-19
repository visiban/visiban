import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useKeyboardUp } from '../hooks/useKeyboardUp'

function fakeViewport(height: number) {
  const listeners = new Set<() => void>()
  const vv = { height, addEventListener: (_: string, l: () => void) => listeners.add(l), removeEventListener: (_: string, l: () => void) => listeners.delete(l) }
  Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true })
  return { set: (h: number) => { vv.height = h; listeners.forEach((l) => l()) }, listeners }
}
const coarse = (matches: boolean) => { window.matchMedia = vi.fn().mockReturnValue({ matches }) as never }

describe('useKeyboardUp (#3198)', () => {
  afterEach(() => { Object.defineProperty(window, 'visualViewport', { value: undefined, configurable: true }) })

  it('is up when the visual viewport loses a keyboard-sized strip on a touch device', () => {
    coarse(true)
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true })
    const vp = fakeViewport(800)
    const { result, unmount } = renderHook(() => useKeyboardUp())
    expect(result.current).toBe(false)
    act(() => vp.set(480))
    expect(result.current).toBe(true)
    act(() => vp.set(790))
    expect(result.current).toBe(false)
    unmount()
    expect(vp.listeners.size).toBe(0)
  })

  it('never on a fine pointer: browser zoom or devtools also shrink the viewport', () => {
    coarse(false)
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true })
    const vp = fakeViewport(800)
    const { result } = renderHook(() => useKeyboardUp())
    act(() => vp.set(400))
    expect(result.current).toBe(false)
  })

  it('a pinch zoom is not a keyboard: the visible height counts at its on-screen size (#3256)', () => {
    coarse(true)
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true })
    const vp = fakeViewport(800)
    const { result } = renderHook(() => useKeyboardUp())
    const vv = window.visualViewport as unknown as { scale: number }
    act(() => { vv.scale = 2; vp.set(400) })
    expect(result.current).toBe(false)
    // Zoomed with the keyboard up: 200 CSS px at 2x is 400 screen px, so 400 of 800 are covered.
    act(() => vp.set(200))
    expect(result.current).toBe(true)
  })

  it('is never up without visualViewport', () => {
    const { result } = renderHook(() => useKeyboardUp())
    expect(result.current).toBe(false)
  })
})
