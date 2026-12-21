import { render, renderHook, act } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MOTION_MS, useCardSettle, useColumnToggleFade } from '../hooks/useMotion'

const animate = vi.fn()
const reducedMotion = (matches: boolean) =>
  vi.stubGlobal('matchMedia', vi.fn().mockImplementation((query: string) => ({ matches: matches && query.includes('reduce') })))

beforeEach(() => {
  reducedMotion(false)
  Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: animate })
})
afterEach(() => {
  animate.mockReset()
  delete (Element.prototype as { animate?: unknown }).animate
  vi.unstubAllGlobals()
})

const settle = () => {
  render(<div data-card-id="7" />)
  const { result } = renderHook(() => useCardSettle((id) => `[data-card-id="${id}"]`))
  return result
}

describe('useCardSettle', () => {
  it('settles the dropped card once, for at most 200ms, with scale only', () => {
    const result = settle()
    expect(animate).not.toHaveBeenCalled()
    act(() => result.current(7))
    expect(animate).toHaveBeenCalledTimes(1)
    const [frames, options] = animate.mock.calls[0]
    expect(options.duration).toBe(MOTION_MS)
    expect(MOTION_MS).toBeLessThanOrEqual(200)
    // Never opacity: the card reads as landed from the first frame.
    expect(frames.every((f: Record<string, unknown>) => Object.keys(f).join() === 'transform')).toBe(true)
  })

  it('does nothing under reduced motion', () => {
    reducedMotion(true)
    const result = settle()
    act(() => result.current(7))
    expect(animate).not.toHaveBeenCalled()
  })

  it('skips a card that is not drawn, and a browser without element.animate', () => {
    const result = settle()
    act(() => result.current(99))
    expect(animate).not.toHaveBeenCalled()
    delete (Element.prototype as { animate?: unknown }).animate
    expect(() => act(() => result.current(7))).not.toThrow()
  })
})

describe('useColumnToggleFade', () => {
  const columns = () => render(
    <>
      <div data-motion-column="1" />
      <div data-board-cell data-column-id="1" />
      <div data-board-cell data-column-id="2" />
    </>,
  )
  const mount = () => renderHook(
    ({ board, ids }) => useColumnToggleFade(board, ids),
    { initialProps: { board: 1, ids: new Set<number>() as ReadonlySet<number> } },
  )

  it('fades the header and cells of the toggled column only, both ways, never on first render', () => {
    columns()
    const hook = mount()
    expect(animate).not.toHaveBeenCalled()
    hook.rerender({ board: 1, ids: new Set([1]) })
    expect(animate).toHaveBeenCalledTimes(2)
    hook.rerender({ board: 1, ids: new Set() })
    expect(animate).toHaveBeenCalledTimes(4)
  })

  it('does not fade on a board switch, or under reduced motion', () => {
    columns()
    const hook = mount()
    hook.rerender({ board: 2, ids: new Set([1]) })
    expect(animate).not.toHaveBeenCalled()
    reducedMotion(true)
    hook.rerender({ board: 2, ids: new Set() })
    expect(animate).not.toHaveBeenCalled()
  })
})
