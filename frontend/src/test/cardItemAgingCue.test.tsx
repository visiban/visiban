import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import CardItem from '../components/Card/CardItem'
import AgingCue from '../components/Card/AgingCue'
import type { Card, CardDensity } from '../types'

// #1843 — non-color age cue (AgingCue stage glyph) wherever the stale status
// line (`card-status-line`, kind `stale`, #2272) is not on the card face, so a
// stale tint is never color-only.
// #1863 — the yellow warning stage gets the same meter with a hollow
// shortest bar, so it is not color-only either.

vi.mock('@dnd-kit/core', () => ({
  useDraggable: () => ({ attributes: {}, listeners: {}, setNodeRef: () => {}, isDragging: false }),
}))

vi.mock('../components/Common/Avatar', () => ({
  default: ({ user }: { user: { display_name: string } }) => <span data-testid="avatar">{user.display_name}</span>,
}))

const DAY = 86_400_000
const daysAgo = (d: number) => new Date(Date.now() - d * DAY).toISOString()

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 1, uid: 'carduid00001', column: 10, swimlane: 20, title: 'Aging cue card',
    description: '', priority: 'low', assignee: null, labels: [],
    due_date: null, weight: 1, position: 0,
    created_by: { id: 1, username: 'u', display_name: 'U', avatar_url: '' },
    // Relative to now: a never-moved card ages from created_at (#1841).
    created_at: daysAgo(1), updated_at: daysAgo(1),
    last_moved_at: null, attachment_count: 0, checklist_total: 0, checklist_done: 0,
    is_stale: false, custom_field_values: [], blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    archived_at: null, version: 1,
    ...overrides,
  }
}

interface RenderOpts { density?: CardDensity; compact?: boolean; inDoneColumn?: boolean; threshold?: number }

/** Renders a card idle `idle` days against a 14-day threshold (unless overridden). */
function renderAged(idle: number, cardOverrides: Partial<Card> = {}, opts: RenderOpts = {}) {
  const { density = 'dense', compact = true, inDoneColumn = false, threshold = 14 } = opts
  return render(
    <CardItem
      card={makeCard({ last_moved_at: daysAgo(idle), is_stale: idle >= threshold, ...cardOverrides })}
      density={density}
      compact={compact}
      inDoneColumn={inDoneColumn}
      staleness_threshold_days={threshold}
      stale_warning_pct={50}
    />,
  )
}

const cue = (container: HTMLElement) => container.querySelector('svg[data-aging-cue]')
// #3317: in Compact the meter is a decorative glyph at the row's left edge (aria-hidden); its words follow the title.
const labelled = (name: string | RegExp) => {
  const el = Array.from(document.querySelectorAll('[aria-label]')).find((e) => {
    const l = e.getAttribute('aria-label') ?? ''
    return typeof name === 'string' ? l === name : name.test(l)
  })
  if (!el) throw new Error(`nothing labelled ${String(name)}`)
  return el
}
const solidBars = (svg: Element) => svg.querySelectorAll('rect[fill="currentColor"]:not([opacity])').length
const hollowBars = (svg: Element) => svg.querySelectorAll('rect[fill="none"][stroke="currentColor"]')

describe('AgingCue on cards without a visible stale status line (#1843)', () => {
  // #2371: a planned child waits for its parent; it is not idle, so no clock and no tint.
  it('a planned child idle 45 days shows no cue and no tint', () => {
    const { container } = renderAged(45.5, { planned: true, is_stale: false })
    expect(cue(container)).toBeNull()
    expect(container.querySelector('.bg-stale-severe\\/20, [class*="bg-stale"]')).toBeNull()
  })

  it('a released child ages from its release, not its last move', () => {
    const { container } = renderAged(45.5, { planned: false, planned_released_at: daysAgo(1), is_stale: false })
    expect(cue(container)).toBeNull()
  })

  it.each([
    [15.5, 'stale', 1, 'text-warning-on-tint', 'Stale 15d'],
    [30.5, 'stale2x', 2, 'text-danger-on-tint', 'Stale 30d'],
    [45.5, 'stale3x', 3, 'text-danger-on-tint', 'Stale 45d'],
  ])('compact dense card idle %sd shows the %s meter', (idle, stage, bars, tone, label) => {
    const { container } = renderAged(idle)
    const svg = labelled(label)
    expect(svg).toHaveAttribute('data-aging-cue', stage)
    expect(solidBars(svg)).toBe(bars)
    expect(svg.querySelectorAll('rect')).toHaveLength(3)
    expect(svg.getAttribute('class')).toContain(tone)
    // #3317: the meter leads the Compact row (before the title), and its words follow the title in the name.
    expect(screen.getByTestId('card-compact-signal-glyph').firstElementChild).toBe(svg)
    expect(screen.getByTestId('card-compact-row').firstElementChild).toBe(screen.getByTestId('card-compact-signal-glyph'))
    const rowText = screen.getByTestId('card-compact-row').textContent ?? ''
    expect(rowText.startsWith('Aging cue card')).toBe(true)
    expect(rowText).toContain(`, ${svg.getAttribute('aria-label')}`)
    expect(cue(container)).toBe(svg)
  })

  it.each<CardDensity>(['comfortable', 'standard'])('compact %s stale card shows the cue (no status line in compact)', (density) => {
    renderAged(30.5, {}, { density })
    expect(labelled(/^Stale 30d/)).toBeInTheDocument()
    expect(screen.queryByTestId('card-status-line')).not.toBeInTheDocument()
  })

  it('non-compact dense stale card shows the status line, not the cue', () => {
    const { container } = renderAged(45.5, {}, { compact: false })
    expect(screen.getByTestId('card-status-line')).toHaveAttribute('data-status-kind', 'stale')
    expect(cue(container)).toBeNull()
  })

  it('non-compact comfortable card with the stale status line visible has no cue', () => {
    const { container } = renderAged(30.5, {}, { density: 'comfortable', compact: false })
    expect(screen.getByTestId('card-status-line')).toHaveAttribute('data-status-kind', 'stale')
    expect(cue(container)).toBeNull()
  })

  it('non-compact comfortable card whose stale status is preempted by overdue shows the cue', () => {
    renderAged(30.5, { due_date: daysAgo(3).slice(0, 10) }, { density: 'comfortable', compact: false })
    // One status line, and it is the overdue one: the stale status is preempted.
    expect(screen.getByTestId('card-status-line')).toHaveAttribute('data-status-kind', 'overdue')
    expect(screen.getByRole('img', { name: 'Stale 30d' })).toBeInTheDocument()
  })

  it('client-stale card the server does not yet call stale shows the cue (no status line)', () => {
    renderAged(15.5, { is_stale: false }, { density: 'comfortable', compact: false })
    expect(screen.queryByTestId('card-status-line')).not.toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Stale 15d' })).toBeInTheDocument()
  })

  it('fresh card (below the warning point) has no cue', () => {
    const { container } = renderAged(3)
    expect(cue(container)).toBeNull()
  })

  it('a card in a done column never shows the cue, however old', () => {
    const { container } = renderAged(60, { is_stale: true }, { inDoneColumn: true })
    expect(cue(container)).toBeNull()
  })

  it('uses the singular for one idle day', () => {
    renderAged(1.5, {}, { threshold: 1 })
    expect(labelled('Stale 1d')).toBeInTheDocument()
  })

  it('has no title attribute (the card aging tooltip covers hover)', () => {
    const { container } = renderAged(30.5)
    expect(cue(container)).not.toHaveAttribute('title')
  })

  it('a title-only compact stale card renders no empty metadata row (no height change)', () => {
    // Before #1843 hasMetadataRow counted the urgency badge even in compact,
    // where it never renders, adding an empty mt-1.5 row to a stale card.
    const { container } = renderAged(30.5, {}, { density: 'comfortable' })
    expect(container.querySelector('.mt-1\\.5')).toBeNull()
  })

  // hasMetadataRow must not count anything the compact branch never renders
  // (frontend/CLAUDE.md § Card aging ramp): each of these used to add an
  // empty mt-1.5 row to a compact card.
  it.each<[string, number, Partial<Card>, CardDensity]>([
    ['moved-ago text on a dense stale card', 30.5, {}, 'dense'],
    ['a label', 2, { labels: [{ id: 100, uid: 'lbluid001', name: 'backend', color: '#10B981' }] }, 'comfortable'],
    ['checklist progress', 2, { checklist_total: 3, checklist_done: 1 }, 'comfortable'],
    ['a description', 2, { description: 'Has one' }, 'dense'],
    ['attachments and weight', 2, { attachment_count: 2, weight: 5 }, 'dense'],
  ])('a compact card with %s renders no empty metadata row', (_name, idle, overrides, density) => {
    const { container } = renderAged(idle, overrides, { density })
    expect(container.querySelector('.mt-1\\.5')).toBeNull()
  })

  it('a compact card is one row that leads with the blocked glyph (#2906)', () => {
    renderAged(2, { blocker_count: 1 })
    expect(screen.getByTestId('card-compact-row')).toHaveTextContent('Blocked by 1 card')
    expect(screen.getByTestId('card-compact-row').firstElementChild).toBe(screen.getByTestId('card-compact-signal-glyph'))
  })
})

describe('AgingCue on warning-stage cards (#1863)', () => {
  it.each<[string, RenderOpts]>([
    ['compact dense', { compact: true, density: 'dense' }],
    ['compact comfortable', { compact: true, density: 'comfortable' }],
    ['non-compact dense', { compact: false, density: 'dense' }],
    ['non-compact comfortable', { compact: false, density: 'comfortable' }],
    ['non-compact standard', { compact: false, density: 'standard' }],
  ])('%s warning card shows the hollow-bar cue in the title', (_name, opts) => {
    const { container } = renderAged(9, {}, opts)
    const svg = labelled('9 days idle, approaching stale')
    expect(svg).toHaveAttribute('data-aging-cue', 'warning')
    expect(svg.getAttribute('class')).toContain('text-warning-on-tint')
    // #3317: Compact draws the meter at the row's left edge; the other faces keep it in the title.
    expect((opts.compact ? screen.getByTestId('card-compact-signal-glyph') : screen.getByText('Aging cue card')).firstElementChild).toBe(svg)
    expect(cue(container)).toBe(svg)
    // The warning stage never shows the stale status line.
    expect(screen.queryByText(/^Stale/)).not.toBeInTheDocument()
  })

  it('a warning card in a done column has no cue', () => {
    const { container } = renderAged(9, {}, { inDoneColumn: true })
    expect(cue(container)).toBeNull()
  })

  it('no cue when the warning stage is turned off (stale_warning_pct 0)', () => {
    const { container } = render(
      <CardItem card={makeCard({ last_moved_at: daysAgo(9) })} compact density="dense" staleness_threshold_days={14} stale_warning_pct={0} />,
    )
    expect(cue(container)).toBeNull()
  })
})

describe('AgingCue component', () => {
  it('renders nothing for stage none', () => {
    const { container } = render(<AgingCue stage="none" idleDays={9} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('warning: hollow shortest bar at full opacity, no solid bars, two ghosts', () => {
    render(<AgingCue stage="warning" idleDays={9} />)
    const svg = screen.getByRole('img', { name: '9 days idle, approaching stale' })
    expect(svg.querySelectorAll('rect')).toHaveLength(3)
    expect(solidBars(svg)).toBe(0)
    const hollow = hollowBars(svg)
    expect(hollow).toHaveLength(1)
    // The only stage-bearing mark must not be ghosted (WCAG 1.4.11 needs 3:1).
    expect(hollow[0]).not.toHaveAttribute('opacity')
    expect(hollow[0]).toHaveAttribute('stroke-width', '1')
    // Inset by half the stroke: the outline's outer edge is the filled bar's x 0–3, y 7–12.
    expect(hollow[0]).toHaveAttribute('x', '0.5')
    expect(hollow[0]).toHaveAttribute('y', '7.5')
    expect(hollow[0]).toHaveAttribute('width', '2')
    expect(hollow[0]).toHaveAttribute('height', '4')
    expect(svg.querySelectorAll('rect[fill="currentColor"][opacity="0.3"]')).toHaveLength(2)
  })

  it('warning uses the singular for one idle day', () => {
    render(<AgingCue stage="warning" idleDays={1} />)
    expect(screen.getByRole('img', { name: '1 day idle, approaching stale' })).toBeInTheDocument()
  })

  it.each(['stale', 'stale2x', 'stale3x'] as const)('%s draws no hollow bar', (stage) => {
    render(<AgingCue stage={stage} idleDays={20} />)
    expect(hollowBars(screen.getByRole('img'))).toHaveLength(0)
  })
})

describe('CardItem — per-column threshold (#2918)', () => {
  const col = (days: number | null, source: 'column' | 'board' | 'never' = 'column') =>
    ({ name: 'Review', is_done: false, effective_staleness_threshold_days: days, staleness_source: source })
  const renderIn = (column: ReturnType<typeof col>, idle: number) => {
    const card = makeCard({ column_entered_at: daysAgo(idle), is_stale: column.effective_staleness_threshold_days !== null })
    return render(<CardItem card={card} density="dense" compact staleness_threshold_days={7} staleColumn={column} />)
  }

  it("judges the card against its column's number and names it", () => {
    renderIn(col(30), 40)
    expect(labelled('Stale: 40 days in Review')).toBeInTheDocument()
    expect(screen.getByTestId('card-compact-row')).toHaveTextContent('Stale: 40 days in Review')
  })

  it('shows no aging inside the column number, though past the board default', () => {
    renderIn(col(90), 20)
    expect(screen.queryByRole('img', { name: /^Stale/ })).not.toBeInTheDocument()
  })

  it.each([[15, 'column', 'stale', 14], [11, 'board', 'fresh', 14], [1, 'column', 'stale', 1]] as const)(
    'card tooltip carries the shared stale summary (#3177), idle %s days, %s',
    (idle, source, state, limit) => {
      const column = col(limit, source)
      const card = makeCard({ column_entered_at: daysAgo(idle), last_moved_at: daysAgo(idle), is_stale: state === 'stale' })
      const { container } = render(<CardItem card={card} density="dense" compact staleness_threshold_days={7} staleColumn={column} canConfigureColumns />)
      fireEvent.mouseEnter(container.querySelector('[data-card-id]') as HTMLElement)
      const tip = document.querySelector('[role="tooltip"]')?.textContent ?? ''
      // #3200: the admin text carries the exact age, the limit and the source (no separate idle part).
      expect(tip).toContain(`${idle === 1 ? '1 day' : `${idle} days`} in Review, stale after ${limit === 1 ? '1 day' : `${limit} days`} (${source === 'column' ? 'set on this column' : 'board default'})`)
      expect(tip).toContain('Age counts from when the card entered the column')
      expect(tip).toMatch(idle >= limit ? /× the \d+d threshold/ : /warning at \d+d/)
    },
  )

  it('a touch press on the aging tooltip closes it, so it cannot swallow taps (#3452)', () => {
    const { container } = renderAged(20)
    fireEvent.mouseEnter(container.querySelector('[data-card-id]') as HTMLElement)
    const tip = screen.getByRole('tooltip')
    fireEvent.pointerDown(tip, { pointerType: 'mouse' })
    expect(screen.getByRole('tooltip')).toBe(tip)
    fireEvent.pointerDown(tip, { pointerType: 'touch' })
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it.each([[true], [false]])(
    'card tooltip for a card released from planned names the release, not column entry (#3200), admin=%s',
    (canConfigureColumns) => {
      const column = col(14, 'column')
      const card = makeCard({ column_entered_at: daysAgo(40), planned_released_at: daysAgo(15), last_moved_at: daysAgo(15), is_stale: true })
      const { container } = render(<CardItem card={card} density="dense" compact staleness_threshold_days={7} staleColumn={column} canConfigureColumns={canConfigureColumns} />)
      fireEvent.mouseEnter(container.querySelector('[data-card-id]') as HTMLElement)
      const tip = document.querySelector('[role="tooltip"]')?.textContent ?? ''
      expect(tip).toContain('Age counts from when it was released from planned on')
      expect(tip).not.toContain('entered the column')
    },
  )

  it('shows no aging at all in a never-stale column', () => {
    renderIn(col(null, 'never'), 400)
    expect(screen.queryByRole('img', { name: /^Stale/ })).not.toBeInTheDocument()
  })
})
