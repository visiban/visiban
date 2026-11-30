import { describe, it, expect, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useBoardViewWidthVar } from '../components/Board/boardGrid'

// #2671 — Children mode never mounts the board scroll box, so the hook gets no element. The slot count (and so
// Board settings' "{K} fit on this screen") must then come from the viewport, not the default of 2.
describe('useBoardViewWidthVar without a scroll box (#2671)', () => {
  const original = window.innerWidth
  afterEach(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: original })
  })

  it('derives the slot count from the viewport width when no element is mounted, and follows a resize', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1800 })
    const { result } = renderHook(() => useBoardViewWidthVar(null))
    expect(result.current).toBe(5)
    act(() => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1200 })
      window.dispatchEvent(new Event('resize'))
    })
    expect(result.current).toBe(2)
  })

  it('prefers the mounted element width over the viewport', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1800 })
    const el = document.createElement('div')
    Object.defineProperty(el, 'clientWidth', { configurable: true, value: 1000 })
    const { result } = renderHook(() => useBoardViewWidthVar(el))
    expect(result.current).toBe(2)
  })
})
