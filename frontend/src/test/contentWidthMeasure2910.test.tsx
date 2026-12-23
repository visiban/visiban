import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, act } from '@testing-library/react'
import { useRef } from 'react'
import { useContentWidth } from '../hooks/useContentWidth'
import { resetSharedResizeObserverForTests } from '../hooks/useSharedResizeObserver'

// #2910: the two measurements behind the pinned-chip value reservation.
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.resetModules()
  resetSharedResizeObserverForTests()
})

describe('measureTextPx (#2910)', () => {
  it('returns 0 where canvas text measurement is unavailable', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    const { measureTextPx } = await import('../utils/textWidth')
    expect(measureTextPx('$1.3M')).toBe(0)
  })

  it('measures at the requested weight and caches the result', async () => {
    const measureText = vi.fn((t: string) => ({ width: t.length * 7 }) as TextMetrics)
    const ctx = { font: '', measureText } as unknown as CanvasRenderingContext2D
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as never)
    const { measureTextPx } = await import('../utils/textWidth')
    expect(measureTextPx('$1.3M')).toBe(35)
    expect(ctx.font).toMatch(/^600 12px /)
    expect(measureTextPx('$1.3M')).toBe(35)
    expect(measureText).toHaveBeenCalledTimes(1)
    measureTextPx('$1.3M', 400)
    expect(ctx.font).toMatch(/^400 12px /)
  })
})

function Probe({ enabled, selector = null }: { enabled: boolean; selector?: string | null }) {
  const ref = useRef<HTMLDivElement>(null)
  const w = useContentWidth(ref, enabled, selector)
  return (
    <div ref={ref} data-testid="root" style={{ paddingLeft: '10px', paddingRight: '10px' }}>
      <div data-testid="row" className="row" />
      <output data-testid="w">{w}</output>
    </div>
  )
}

describe('useContentWidth (#2910)', () => {
  it('is 0 while disabled and where there is no layout', () => {
    render(<Probe enabled={false} />)
    expect(screen.getByTestId('w')).toHaveTextContent('0')
  })

  it('reads the content box (client width minus padding) and follows resizes', () => {
    let fire: () => void = () => {}
    resetSharedResizeObserverForTests()
    vi.stubGlobal('ResizeObserver', class {
      el?: Element
      cb: (entries: unknown[]) => void
      constructor(cb: (entries: unknown[]) => void) { this.cb = cb; fire = () => cb([{ target: this.el, contentRect: { width: 0 } }]) }
      observe(el: Element) { this.el = el }
      unobserve() {}
      disconnect() {}
    })
    let cw = 137
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => cw)
    render(<Probe enabled />)
    expect(screen.getByTestId('w')).toHaveTextContent('117')
    cw = 340
    act(() => fire())
    expect(screen.getByTestId('w')).toHaveTextContent('320')
  })

  it('measures a descendant when given a selector', () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('row') ? 90 : 500
    })
    render(<Probe enabled selector=".row" />)
    expect(screen.getByTestId('w')).toHaveTextContent('90')
  })
})

describe('font readiness (#2910 ux-review)', () => {
  it('clears the text measurements and re-renders once fonts are ready', async () => {
    let resolveFonts: () => void = () => {}
    const ready = new Promise<void>((r) => { resolveFonts = r })
    Object.defineProperty(document, 'fonts', { configurable: true, value: { status: 'loading', ready } })
    const textWidth = await import('../utils/textWidth')
    const reset = vi.spyOn(textWidth, 'resetTextWidthCache')
    const { useContentWidth: hook } = await import('../hooks/useContentWidth')
    function P() { const ref = useRef<HTMLDivElement>(null); hook(ref, true); return <div ref={ref} /> }
    render(<P />)
    await act(async () => { resolveFonts(); await ready })
    expect(reset).toHaveBeenCalled()
    delete (document as unknown as { fonts?: unknown }).fonts
  })
})
