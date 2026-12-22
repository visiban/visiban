import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import Tooltip from '../components/Common/Tooltip'
import RoleInfoTooltip from '../components/Common/RoleInfoTooltip'

const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })

afterEach(() => vi.useRealTimers())

describe('tooltips can be hovered (#3385)', () => {
  /* eslint-disable jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- a bare parent stands in for a clickable card */
  it.each([
    ['Tooltip', (onClick: () => void) => <div onClick={onClick}><Tooltip content="Tip" delay={0}><button>trigger</button></Tooltip></div>],
    ['RoleInfoTooltip', (onClick: () => void) => <div onClick={onClick}><RoleInfoTooltip label="trigger">Tip</RoleInfoTooltip></div>],
  /* eslint-enable jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */
  ])('%s stays while the pointer is on the box and describes its trigger', (_, ui) => {
    vi.useFakeTimers()
    const parent = vi.fn()
    render(ui(parent))
    const trigger = screen.getByRole('button', { name: 'trigger' })
    fireEvent.mouseEnter(trigger)
    tick(0)
    const tip = screen.getByRole('tooltip')
    expect(trigger).toHaveAttribute('aria-describedby', tip.id)
    fireEvent.mouseLeave(trigger)
    fireEvent.mouseEnter(tip)
    tick(500)
    expect(screen.getByRole('tooltip')).toBe(tip)
    fireEvent.pointerDown(tip)
    fireEvent.click(tip)
    expect(parent).not.toHaveBeenCalled()
    fireEvent.mouseLeave(tip)
    tick(500)
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  })
})
