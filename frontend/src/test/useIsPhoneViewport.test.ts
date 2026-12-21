import { describe, it, expect, vi, afterEach } from 'vitest'
import { renderHook, cleanup, act } from '@testing-library/react'
import { useIsPhoneViewport } from '../hooks/useIsPhoneViewport'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('useIsPhoneViewport', () => {
  it('is false without matchMedia', () => {
    Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: undefined })
    expect(renderHook(() => useIsPhoneViewport()).result.current).toBe(false)
  })

  it('tracks the max-width query and cleans up', () => {
    let matches = true
    const listeners = new Set<() => void>()
    const mq = {
      get matches() { return matches },
      addEventListener: (_: string, cb: () => void) => listeners.add(cb),
      removeEventListener: (_: string, cb: () => void) => listeners.delete(cb),
    }
    Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: vi.fn(() => mq) })
    const { result, unmount } = renderHook(() => useIsPhoneViewport())
    expect(result.current).toBe(true)
    act(() => { matches = false; listeners.forEach((cb) => cb()) })
    expect(result.current).toBe(false)
    unmount()
    expect(listeners.size).toBe(0)
  })

  // #3253 — the app shell goes phone below 640px, the board toolbar below 600px; 600-639 is where they differ.
  it.each([
    ['app', 599, true], ['app', 600, true], ['app', 639, true], ['app', 640, false],
    ['board', 599, true], ['board', 600, false], ['board', 639, false], ['board', 640, false],
  ] as const)('%s scope at %ipx is phone: %s', (scope, width, expected) => {
    const queries: string[] = []
    Object.defineProperty(window, 'matchMedia', {
      configurable: true, writable: true,
      value: vi.fn((q: string) => {
        queries.push(q)
        const max = Number(/max-width: (\d+)px/.exec(q)![1])
        return { matches: width <= max, addEventListener: vi.fn(), removeEventListener: vi.fn() }
      }),
    })
    expect(renderHook(() => useIsPhoneViewport(scope)).result.current).toBe(expected)
    expect(queries[0]).toBe(scope === 'board' ? '(max-width: 599px)' : '(max-width: 639px)')
  })
})
