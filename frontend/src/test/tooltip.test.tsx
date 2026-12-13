import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import Tooltip from '../components/Common/Tooltip'

describe('Tooltip', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('does not show the tooltip initially', () => {
    render(
      <Tooltip content="Hello">
        <button>Trigger</button>
      </Tooltip>,
    )
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  })

  it('shows the tooltip after the delay on mouseenter', () => {
    render(
      <Tooltip content="Hello">
        <button>Trigger</button>
      </Tooltip>,
    )
    fireEvent.mouseEnter(screen.getByText('Trigger'))
    act(() => { vi.advanceTimersByTime(300) })
    expect(screen.getByRole('tooltip')).toHaveTextContent('Hello')
  })

  it('hides the tooltip immediately on mouseleave', () => {
    render(
      <Tooltip content="Hello">
        <button>Trigger</button>
      </Tooltip>,
    )
    const trigger = screen.getByText('Trigger')
    fireEvent.mouseEnter(trigger)
    act(() => { vi.advanceTimersByTime(300) })
    expect(screen.getByRole('tooltip')).toBeInTheDocument()

    fireEvent.mouseLeave(trigger)
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  })

  // Regression guard (#1305): the hover-delay show timer had no unmount
  // cleanup at all. Unmounting the trigger while the timer is still pending
  // (e.g. the parent removes it in response to a broadcast) must clear it,
  // not fire setVisible/setCoords against a torn-down component.
  it('clears the pending show timer on unmount, without throwing', () => {
    const { unmount } = render(
      <Tooltip content="Hello">
        <button>Trigger</button>
      </Tooltip>,
    )
    fireEvent.mouseEnter(screen.getByText('Trigger'))

    const clearSpy = vi.spyOn(globalThis, 'clearTimeout')
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() => unmount()).not.toThrow()
    expect(clearSpy).toHaveBeenCalled()
    expect(errorSpy).not.toHaveBeenCalled()

    // Advancing past the original delay after unmount must not throw.
    expect(() => act(() => { vi.advanceTimersByTime(300) })).not.toThrow()
    expect(errorSpy).not.toHaveBeenCalled()

    clearSpy.mockRestore()
    errorSpy.mockRestore()
  })

  it("keeps the child's own aria-describedby and adds the tooltip id while shown (#3068)", () => {
    render(
      <>
        <span id="own-desc">Own description</span>
        <Tooltip content="Hello">
          <button aria-describedby="own-desc">Trigger</button>
        </Tooltip>
      </>,
    )
    const trigger = screen.getByText('Trigger')
    expect(trigger).toHaveAttribute('aria-describedby', 'own-desc')
    fireEvent.mouseEnter(trigger)
    act(() => { vi.advanceTimersByTime(300) })
    const id = screen.getByRole('tooltip').id
    expect(trigger.getAttribute('aria-describedby')).toBe(`own-desc ${id}`)
  })
})

describe('Tooltip wrap and describe (#3113, #3114)', () => {
  afterEach(() => vi.restoreAllMocks())

  it('wraps and pulls a box near the screen edge back inside the viewport', async () => {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(300)
    render(<Tooltip content="A long sentence" delay={0} wrap><button type="button">edge</button></Tooltip>)
    fireEvent.focus(screen.getByRole('button'))
    const tip = await screen.findByRole('tooltip')
    expect(tip).toHaveClass('whitespace-normal')
    expect(tip.style.left).toBe('158px')
  })

  it('mouseenter then focus (a tap) leaves no timer that reopens it after blur', () => {
    vi.useFakeTimers()
    render(<Tooltip content="Name" delay={300}><button type="button">tap</button></Tooltip>)
    const btn = screen.getByRole('button')
    fireEvent.mouseEnter(btn)
    fireEvent.focus(btn)
    fireEvent.blur(btn)
    act(() => { vi.advanceTimersByTime(1000) })
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    vi.useRealTimers()
  })

  it('describe={false} keeps the tooltip out of the trigger description', async () => {
    render(<Tooltip content="Name" delay={0} describe={false}><button type="button">Name</button></Tooltip>)
    const btn = screen.getByRole('button')
    fireEvent.focus(btn)
    await screen.findByRole('tooltip')
    expect(btn).not.toHaveAttribute('aria-describedby')
  })
})
