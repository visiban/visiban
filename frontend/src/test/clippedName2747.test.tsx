/** #2747: a one-line header name is revealed in full on focus, tap or hover, and only while it is clipped. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRef } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import ClippedName from '../components/Common/ClippedName'
import ShareBoardHeader from '../components/Board/ShareBoardHeader'
import InlineBoardName from '../components/Board/InlineBoardName'

const LONG = 'Quarterly renewal pipeline for the northern region'
let textWidth = 500
let onResize: (() => void) | null = null

beforeEach(() => {
  textWidth = 500
  vi.useFakeTimers()
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(() => textWidth)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(100)
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: () => void) { onResize = cb }
    observe() {}
    disconnect() {}
    unobserve() {}
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
const settle = () => act(() => { vi.advanceTimersByTime(300) })

describe('ClippedName (#2747)', () => {
  it('makes a clipped plain name a tab stop whose focus shows it in full, read once', () => {
    render(<MemoryRouter><ShareBoardHeader boardName={LONG} /></MemoryRouter>)
    const h1 = screen.getByRole('heading', { level: 1, name: LONG })
    expect(h1).toHaveAttribute('tabindex', '0')
    expect(h1).not.toHaveAttribute('title')
    act(() => h1.focus())
    settle()
    expect(screen.getByRole('tooltip')).toHaveTextContent(LONG)
    // The heading's own text is already the full name; a description would make a screen reader say it twice.
    expect(h1).not.toHaveAttribute('aria-describedby')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('opens again on a second tap while the name still holds focus, and closes for a pen outside', () => {
    render(<ClippedName name={LONG}><span className="truncate">{LONG}</span></ClippedName>)
    const name = screen.getByText(LONG)
    act(() => name.focus())
    settle()
    const outside = (pointerType: string) => {
      const e = new Event('pointerdown', { bubbles: true })
      Object.defineProperty(e, 'pointerType', { value: pointerType })
      act(() => { document.body.dispatchEvent(e) })
    }
    outside('mouse')
    expect(screen.getByRole('tooltip')).toBeInTheDocument()
    outside('pen')
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(name).toHaveFocus()
    fireEvent.click(name)
    settle()
    expect(screen.getByRole('tooltip')).toHaveTextContent(LONG)
  })

  it('measures an inner label, and holds the reveal back while the popover is open', () => {
    const textRef = createRef<HTMLSpanElement>()
    const ui = (suspended: boolean) => (
      <ClippedName name={LONG} interactive textRef={textRef} suspended={suspended}>
        <button type="button"><span ref={textRef}>{LONG}</span></button>
      </ClippedName>
    )
    const { rerender } = render(ui(false))
    const button = screen.getByRole('button')
    expect(button).not.toHaveAttribute('tabindex')
    act(() => button.focus())
    settle()
    expect(screen.getByRole('tooltip')).toHaveTextContent(LONG)
    rerender(ui(true))
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('adds no tab stop and no tooltip when the name fits, and drops both when it starts to fit', () => {
    textWidth = 100
    render(<ClippedName name={LONG}><span className="truncate">{LONG}</span></ClippedName>)
    const name = screen.getByText(LONG)
    expect(name).not.toHaveAttribute('tabindex')
    fireEvent.mouseEnter(name)
    settle()
    expect(screen.queryByRole('tooltip')).toBeNull()
    textWidth = 500
    act(() => onResize?.())
    expect(name).toHaveAttribute('tabindex', '0')
    fireEvent.focus(name)
    settle()
    expect(screen.getByRole('tooltip')).toBeInTheDocument()
    textWidth = 100
    act(() => onResize?.())
    expect(name).not.toHaveAttribute('tabindex')
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('leaves a control its own tab stop, ref and click', () => {
    const ref = createRef<HTMLButtonElement>()
    const onClick = vi.fn()
    render(<ClippedName name={LONG} interactive><button ref={ref} onClick={onClick}>{LONG}</button></ClippedName>)
    const button = screen.getByRole('button')
    expect(button).not.toHaveAttribute('tabindex')
    expect(ref.current).toBe(button)
    fireEvent.click(button)
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('closes on a touch outside, which iOS reports as neither a blur nor a mouseleave', () => {
    render(<><ClippedName name={LONG}><span className="truncate">{LONG}</span></ClippedName><p>elsewhere</p></>)
    const name = screen.getByText(LONG)
    fireEvent.mouseEnter(name)
    settle()
    const touch = (el: Element, pointerType: string) => {
      const e = new Event('pointerdown', { bubbles: true })
      Object.defineProperty(e, 'pointerType', { value: pointerType })
      fireEvent(el, e)
    }
    touch(name, 'touch')
    touch(screen.getByRole('tooltip'), 'touch')
    touch(screen.getByText('elsewhere'), 'mouse')
    expect(screen.getByRole('tooltip')).toBeInTheDocument()
    touch(screen.getByText('elsewhere'), 'touch')
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('keeps inline rename working: focus reveals, a click edits, Escape returns focus to the name', () => {
    render(<InlineBoardName name={LONG} canEdit onSave={vi.fn()} />)
    const name = screen.getByRole('button', { name: LONG })
    act(() => name.focus())
    settle()
    expect(screen.getByRole('tooltip')).toHaveTextContent(LONG)
    fireEvent.click(name)
    expect(screen.getByRole('textbox', { name: 'Board name' })).toHaveValue(LONG)
    expect(screen.queryByRole('tooltip')).toBeNull()
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' })
    expect(screen.getByRole('button', { name: LONG })).toHaveFocus()
  })

  it('reveals a read-only board name the same way', () => {
    render(<InlineBoardName name={LONG} canEdit={false} onSave={vi.fn()} />)
    const name = screen.getByText(LONG)
    expect(name).toHaveAttribute('tabindex', '0')
    expect(name).not.toHaveAttribute('title')
  })
})
