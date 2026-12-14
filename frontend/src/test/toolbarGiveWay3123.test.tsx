import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { useState } from 'react'
import { useToolbarGiveWay, GIVE_WAY_LAST_STEP } from '../hooks/useToolbarGiveWay'
import { BoardCountStatus, ToolbarShowChips } from '../components/Board/ShowChips'

// #3123 — the give-way order is measured, not set by breakpoint. jsdom lays nothing out, so the row's widths are
// stubbed: `scrollWidth` reads the content width each step needs, `clientWidth` the room the row has.
const room = { avail: 0, needs: [0, 0, 0, 0, 0, 0] }

function Row({ contentKey, enabled = true }: { contentKey: string; enabled?: boolean }) {
  const [el, setEl] = useState<HTMLDivElement | null>(null)
  const step = useToolbarGiveWay(el, enabled, contentKey)
  const ref = (node: HTMLDivElement | null) => {
    if (node && !('stubbed' in node.dataset)) {
      node.dataset.stubbed = ''
      Object.defineProperty(node, 'clientWidth', { configurable: true, get: () => room.avail })
      Object.defineProperty(node, 'scrollWidth', { configurable: true, get: () => room.needs[Number(node.dataset.step ?? 0)] })
    }
    setEl(node)
  }
  return <div ref={ref} data-testid="row" data-step={step} />
}

const stepOf = () => Number(screen.getByTestId('row').getAttribute('data-step'))

describe('useToolbarGiveWay (#3123)', () => {
  it('takes one step at a time until the row fits, and no more', () => {
    room.needs = [1500, 1450, 1450, 1300, 1200, 1100]
    room.avail = 1320
    render(<Row contentKey="a" />)
    expect(stepOf()).toBe(3)
  })

  it('a wider row gives the steps back, but only as far as the earlier step fits', () => {
    room.needs = [1500, 1450, 1450, 1300, 1200, 1100]
    room.avail = 1320
    const { rerender } = render(<Row contentKey="a" />)
    expect(stepOf()).toBe(3)
    room.avail = 1460
    rerender(<Row contentKey="b" />)
    expect(stepOf()).toBe(1)
  })

  it('a filter turned on then off returns the row to the step it had before (#3123)', () => {
    // No filter: the row overflows by 20px at step 0 and fits once the counts shorten.
    const off = [1300, 1250, 1250, 1210, 1150, 1100]
    // A filter on: Filters gains its count badge and Clear shows, so every step needs 80px more.
    const on = off.map((n) => n + 80)
    room.avail = 1280
    room.needs = off
    const key = (active: number) => `board|cards|false|false|false|3|4|${active}|true|`
    const { rerender } = render(<Row contentKey={key(0)} />)
    expect(stepOf()).toBe(1)
    room.needs = on
    rerender(<Row contentKey={key(1)} />)
    expect(stepOf()).toBe(4)
    room.needs = off
    rerender(<Row contentKey={key(0)} />)
    expect(stepOf()).toBe(1)
  })

  it('a scroll collapse at step 4 keeps the tabs on their own line: no key change, so no step back (#3123)', () => {
    // Step 4 is where the tabs line exists; stepping back to 3 on collapse would unmount it mid-animation and drop
    // the #2927 scrollTop compensation with it. BoardView leaves the collapse state out of the content key.
    room.needs = [1500, 1450, 1450, 1300, 1200, 1100]
    room.avail = 1250
    const { rerender } = render(<Row contentKey="k" />)
    expect(stepOf()).toBe(4)
    // Collapsed: Board ▾ joins the row and it widens a little; the row is measured again with the same key.
    room.needs = [1500, 1450, 1450, 1300, 1240, 1100]
    rerender(<Row contentKey="k" />)
    expect(stepOf()).toBe(4)
  })

  it('stops at the last step when nothing fits (the caller lets the row wrap there)', () => {
    room.needs = [1500, 1450, 1450, 1300, 1200, 1100]
    room.avail = 600
    render(<Row contentKey="a" />)
    expect(stepOf()).toBe(GIVE_WAY_LAST_STEP)
  })

  it('reads 0 when disabled (a phone, another tab), whatever the widths', () => {
    room.needs = [1500, 1500, 1500, 1500, 1500, 1500]
    room.avail = 600
    render(<Row contentKey="a" enabled={false} />)
    expect(stepOf()).toBe(0)
  })
})

describe('give-way states of the counts and quick filters (#3123)', () => {
  const counts = { all: 129, overdue: 4, stale: 2, due_soon: 1 }

  it('step 1: the counts shorten to "N cards"; the full text stays the accessible name', () => {
    render(<BoardCountStatus active={[]} total={129} laneCount={3} inProgress={12} onClear={() => {}} short />)
    const count = screen.getByTestId('board-count')
    expect(count).toHaveAttribute('data-short', 'true')
    expect(count.querySelector('[aria-hidden="true"]')).toHaveTextContent(/^129 cards$/)
    expect(count.querySelector('.sr-only')).toHaveTextContent('129 cards · 3 lanes · 12 in progress')
    expect(screen.queryByTestId('board-count-in-progress')).toBeNull()
  })

  it('step 5: the count text hides, and Clear (the active-filter control) stays', () => {
    render(<BoardCountStatus active={['overdue']} drawn={4} total={129} laneCount={3} onClear={() => {}} short hideText />)
    expect(screen.queryByTestId('board-count')).toBeNull()
    expect(screen.getByTestId('show-chips-clear')).toBeInTheDocument()
  })

  it('a short count with a chip on keeps "Showing X of N" (only the unfiltered line shortens)', () => {
    render(<BoardCountStatus active={['overdue']} drawn={4} total={129} laneCount={3} onClear={() => {}} short />)
    expect(screen.getByTestId('board-count')).toHaveTextContent('Showing 4 of 129')
  })

  it('step 3: the quick filters drop their word, which stays in the accessible name', () => {
    render(<ToolbarShowChips active={[]} counts={counts} onChange={() => {}} compact />)
    const overdue = screen.getByRole('button', { name: /^Overdue, 4 cards$/ })
    expect(overdue.querySelector('span:nth-child(2)')).toHaveClass('sr-only')
  })

  it('without the step the quick filters show their word', () => {
    render(<ToolbarShowChips active={[]} counts={counts} onChange={() => {}} />)
    expect(screen.getByRole('button', { name: /^Overdue, 4 cards$/ }).querySelector('span:nth-child(2)')).not.toHaveClass('sr-only')
    // The tour's "Filter to focus" step spotlights this group (#3123).
    expect(screen.getByRole('group', { name: 'Quick filters' })).toHaveAttribute('data-tour-step', 'quick-filters')
  })

  it('each chip has its glyph, the group is "Quick filters", and a pressed chip adds a check (#3123)', () => {
    render(<ToolbarShowChips active={['stale']} counts={counts} onChange={() => {}} />)
    expect(screen.getByRole('group', { name: 'Quick filters' })).toBeInTheDocument()
    for (const [key, color] of [['overdue', 'text-danger'], ['stale', 'text-warning'], ['due_soon', 'text-fg-tertiary']] as const) {
      expect(document.querySelector(`[data-chip-glyph="${key}"]`)).toHaveClass(color)
    }
    expect(screen.getByTestId('show-chip-check-stale')).toBeInTheDocument()
    expect(screen.queryByTestId('show-chip-check-overdue')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Stale, / })).toHaveAttribute('aria-pressed', 'true')
  })

  it('a count of one reads "1 card" in the accessible name', () => {
    render(<ToolbarShowChips active={[]} counts={{ ...counts, due_soon: 1 }} onChange={() => {}} />)
    expect(screen.getByRole('button', { name: 'Due soon, 1 card' })).toBeInTheDocument()
  })
})
