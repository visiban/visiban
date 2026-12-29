import { describe, it, expect, vi } from 'vitest'
import { WeightLimitActiveContext } from '../components/Board/cardSections'
import { render, screen, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import Avatar from '../components/Common/Avatar'

// ---------------------------------------------------------------------------
// Mocks — keep components isolated from heavy dependencies
// ---------------------------------------------------------------------------

// Mock @dnd-kit so components that call useDraggable / useSortable don't crash
vi.mock('@dnd-kit/core', () => ({
  useDraggable: () => ({ attributes: {}, listeners: {}, setNodeRef: () => {}, isDragging: false }),
  useDroppable: () => ({ setNodeRef: () => {}, isOver: false }),
}))

vi.mock('../api/boards', () => ({
  updateColumn: vi.fn(),
  getSwimlaneDefaultTeamAccess: vi.fn().mockResolvedValue({ members: [] }),
  updateSwimlane: vi.fn().mockResolvedValue({
    id: 20, name: 'Renamed', contact_email: '', notes: '', position: 0,
    color: '#6B7280', is_collapsed: false, created_at: '',
  }),
}))

vi.mock('../components/Board/BoardCell', () => ({ default: () => <div /> }))
vi.mock('../components/Board/EditSwimlaneModal', () => ({ default: () => <div data-testid="edit-modal" /> }))
vi.mock('../components/Board/ColumnSettingsDialog', () => ({ default: () => <div data-testid="column-settings-dialog" /> }))

vi.mock('@dnd-kit/sortable', () => ({
  useSortable: () => ({ attributes: {}, listeners: {}, setNodeRef: () => {}, transform: null, transition: null, isDragging: false }),
}))

vi.mock('@dnd-kit/utilities', () => ({
  CSS: { Transform: { toString: () => undefined } },
}))

import CardItem from '../components/Card/CardItem'
import ColumnHeader from '../components/Board/ColumnHeader'
import { updateColumn } from '../api/boards'
import type { Card, Column } from '../types'

const mockUpdateColumn = updateColumn as ReturnType<typeof vi.fn>

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 1,
    uid: 'carduid00001',
    column: 10,
    swimlane: 20,
    title: 'Test Card',
    description: '',
    priority: 'medium',
    assignee: null,
    labels: [],
    due_date: null,
    weight: 1,
    position: 0,
    created_by: { id: 1, username: "user1", display_name: "User 1", avatar_url: "" },
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    last_moved_at: null,
    attachment_count: 0,
    checklist_total: 0,
    checklist_done: 0,
    is_stale: false,
    custom_field_values: [],
    blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    archived_at: null,
    version: 1,
    ...overrides,
  }
}

function makeColumn(overrides: Partial<Column> = {}): Column {
  return {
    id: 10,
    uid: 'coluid000001',
    name: 'To Do',
    position: 0,
    color: '#3B82F6',
    wip_limit: null,
    weight_limit: null,
    allow_card_creation: true,
    is_done: false,
    policy: null,
    ...overrides,
  }
}

// ---------------------------------------------------------------------------
// CardItem
// ---------------------------------------------------------------------------

describe('CardItem', () => {
  it('renders the card title', () => {
    render(<CardItem density="dense" card={makeCard({ title: 'Fix login bug' })} />)
    expect(screen.getByText('Fix login bug')).toBeInTheDocument()
  })

  it('renders label pills when labels are provided', () => {
    const card = makeCard({
      labels: [{ id: 1, uid: 'lbluid000001', name: 'Bug', color: '#EF4444' }],
    })
    render(<CardItem density="standard" card={card} />)
    expect(screen.getByText('Bug')).toBeInTheDocument()
  })

  it('shows assignee initials when an assignee exists', () => {
    const card = makeCard({
      assignee: {
        id: 2,
        username: 'jdoe',
        avatar_url: '',
        display_name: 'Jane Doe',
      },
    })
    render(<CardItem density="dense" card={card} />)
    expect(screen.getByTitle('Jane Doe')).toBeInTheDocument()
    expect(screen.getByText('JD')).toBeInTheDocument()
  })

  it('shows checklist progress when checklist items exist', () => {
    const card = makeCard({ checklist_total: 5, checklist_done: 3 })
    render(<CardItem density="standard" card={card} />)
    expect(screen.getByTitle('3/5 checklist items')).toBeInTheDocument()
  })

  it('applies highlight ring classes when highlighted prop is true', () => {
    const { container } = render(<CardItem density="dense" card={makeCard()} highlighted />)
    // CardItem now returns a relative wrapper div; the card root is its first child
    const root = (container.firstChild as HTMLElement).firstElementChild as HTMLElement
    expect(root.className).toContain('ring-2')
    expect(root.className).toContain('ring-card-ring')
    expect(root.className).toContain('animate-pulse')
    expect(root.className).toContain('motion-reduce:animate-none')
  })

  it('does not apply highlight ring classes when highlighted is false', () => {
    const { container } = render(<CardItem density="dense" card={makeCard()} highlighted={false} />)
    const root = container.firstChild as HTMLElement
    expect(root.className).not.toContain('animate-pulse')
  })

  it('shows due date string when due_date is set to tomorrow', () => {
    // Use a fixed date well in the future (more than 1 day, less than 7) to avoid timezone edge cases
    // The card renders "Nd" format for 2-6 days out
    const futureDate = new Date()
    futureDate.setDate(futureDate.getDate() + 3)
    // Format as local YYYY-MM-DD to match how the component interprets dates
    const iso = `${futureDate.getFullYear()}-${String(futureDate.getMonth() + 1).padStart(2, '0')}-${String(futureDate.getDate()).padStart(2, '0')}`
    render(<CardItem density="dense" card={makeCard({ due_date: iso })} />)
    // Should show "3d" label — test that the due date indicator renders
    expect(screen.getByTitle(`Due ${iso}`)).toBeInTheDocument()
  })

  it('shows overdue styling with red text when due_date is in the past', () => {
    // Use a date 5 days in the past — safely overdue in any timezone
    const pastDate = new Date()
    pastDate.setDate(pastDate.getDate() - 5)
    const iso = `${pastDate.getFullYear()}-${String(pastDate.getMonth() + 1).padStart(2, '0')}-${String(pastDate.getDate()).padStart(2, '0')}`
    render(<CardItem density="dense" card={makeCard({ due_date: iso })} />)
    // The overdue span has text-danger class
    const dueBadge = screen.getByTitle(`Due ${iso}`)
    expect(dueBadge.className).toContain('text-danger')
  })

  it('shows attachment count when attachment_count > 0', () => {
    render(<CardItem density="standard" card={makeCard({ attachment_count: 3 })} />)
    expect(screen.getByTitle('3 files')).toBeInTheDocument()
  })

  it('shows weight value when weight > 1', () => {
    render(<WeightLimitActiveContext.Provider value><CardItem density="standard" card={makeCard({ weight: 5 })} /></WeightLimitActiveContext.Provider>)
    expect(screen.getByTitle('Weight: 5')).toBeInTheDocument()
  })

  it('does not show weight when weight === 1 (backend default / unset state)', () => {
    render(<CardItem density="dense" card={makeCard({ weight: 1 })} />)
    expect(screen.queryByTitle('Weight: 1')).not.toBeInTheDocument()
  })

  it('does not show weight when weight === 0', () => {
    render(<CardItem density="dense" card={makeCard({ weight: 0 })} />)
    expect(screen.queryByTitle('Weight: 0')).not.toBeInTheDocument()
  })

  it('does not apply amber ring class when is_stale is true (removed in favor of overlay)', () => {
    const { container } = render(<CardItem density="dense" card={makeCard({ is_stale: true })} />)
    const root = container.firstChild as HTMLElement
    expect(root.className).not.toContain('ring-warning-emphasis')
  })

  it('does not render clock emoji when is_stale is true (removed in favor of overlay)', () => {
    render(<CardItem density="dense" card={makeCard({ is_stale: true })} />)
    expect(screen.queryByTitle('Stale — no movement recently')).not.toBeInTheDocument()
  })

  it('shows warning overlay when card is in warning stage (past warnRatio, before threshold)', () => {
    // threshold=14, warning=50% → warning starts at 7 days. Use 10 days ago.
    const tenDaysAgo = new Date(Date.now() - 10 * 86_400_000).toISOString()
    const { container } = render(
      <CardItem
        card={makeCard({ last_moved_at: tenDaysAgo })}
        staleness_threshold_days={14}
        stale_warning_pct={50}
      />
    )
    // The overlay div should be the first child of the root card div
    const root = container.firstChild as HTMLElement
    const overlay = root.querySelector('[aria-hidden="true"]')
    expect(overlay).toBeInTheDocument()
    expect(overlay?.className).toContain('bg-warning-emphasis/10')
  })

  it('shows stale overlay when card is past the threshold', () => {
    const fifteenDaysAgo = new Date(Date.now() - 15 * 86_400_000).toISOString()
    const { container } = render(
      <CardItem
        card={makeCard({ last_moved_at: fifteenDaysAgo })}
        staleness_threshold_days={14}
        stale_warning_pct={50}
      />
    )
    const root = container.firstChild as HTMLElement
    const overlay = root.querySelector('[aria-hidden="true"]')
    expect(overlay).toBeInTheDocument()
    expect(overlay?.className).toContain('bg-stale-tint/15')
  })

  // ---- #1841: graduated staleness ramp ----

  const renderAged = (days: number, overrides: Partial<Card> = {}, density: 'comfortable' | 'dense' = 'comfortable', inDoneColumn = false) =>
    render(
      <CardItem
        density={density}
        card={makeCard({ last_moved_at: new Date(Date.now() - days * 86_400_000 - 60_000).toISOString(), ...overrides })}
        staleness_threshold_days={14}
        stale_warning_pct={50}
        inDoneColumn={inDoneColumn}
      />
    )
  const overlayOf = (container: HTMLElement) =>
    (container.firstChild as HTMLElement).querySelector('[aria-hidden="true"]') as HTMLElement | null

  it('renders distinct overlays at 1.5x, 2.5x and 4x the threshold, with no ring at any stage (#2911)', () => {
    const a = overlayOf(renderAged(21).container)
    const b = overlayOf(renderAged(35).container)
    const c = overlayOf(renderAged(56).container)
    expect(a?.className).toContain('bg-stale-tint/15')
    expect(b?.className).toContain('bg-danger/15')
    expect(c?.className).toContain('bg-stale-severe/20')
    expect(c?.className).not.toContain('ring-')
    expect(b?.className).not.toContain('ring-')
  })

  it('stale badge states the idle days and uses the stage on-tint tone', () => {
    renderAged(41, { is_stale: true })
    const badge = screen.getByTestId('card-status-line')
    expect(badge).toHaveTextContent(/^Stale 41d$/)
    expect(badge.className).toContain('text-danger-on-tint')
    expect(badge).toHaveAttribute('title', 'Stale · 41d · 2.9× the 14d threshold')
  })

  it('stale badge below 2x uses the warning on-tint tone', () => {
    renderAged(20, { is_stale: true })
    const badge = screen.getByTestId('card-status-line')
    expect(badge).toHaveTextContent(/^Stale 20d$/)
    expect(badge.className).toContain('text-warning-on-tint')
  })

  // A never-moved card (e.g. Trello/CSV import) ages from created_at, like the
  // server's is_stale fallback — the imported-board case #1841 opens with.
  it.each([
    [21, 'bg-stale-tint/15', 'Stale 21d'],
    [56, 'bg-stale-severe/20', 'Stale 56d'],
  ])('a never-moved card created %i days ago ages from created_at', (days, overlay, label) => {
    const { container } = render(
      <CardItem
        density="comfortable"
        card={makeCard({ is_stale: true, last_moved_at: null, created_at: new Date(Date.now() - days * 86_400_000 - 60_000).toISOString() })}
        staleness_threshold_days={14}
        stale_warning_pct={50}
      />
    )
    expect(overlayOf(container)?.className).toContain(overlay)
    expect(screen.getByText(label)).toBeInTheDocument()
  })

  it('a never-moved card created just now has no tint', () => {
    const { container } = render(
      <CardItem density="comfortable" card={makeCard({ last_moved_at: null, created_at: new Date().toISOString() })} staleness_threshold_days={14} stale_warning_pct={50} />
    )
    expect(container.querySelector('div.absolute.inset-0.rounded-md.pointer-events-none')).not.toBeInTheDocument()
  })

  it('a selected card drops the bg-primary-emphasis/20 fill under an aging tint but keeps the ring', () => {
    const { container } = render(
      <CardItem
        density="comfortable"
        card={makeCard({ is_stale: true, last_moved_at: new Date(Date.now() - 56 * 86_400_000).toISOString() })}
        staleness_threshold_days={14}
        stale_warning_pct={50}
        selected
      />
    )
    const cardEl = container.querySelector('[data-tour-step="card"]') as HTMLElement
    expect(cardEl.className).toContain('ring-card-ring')
    expect(cardEl.className).not.toContain('bg-primary-emphasis/20')
  })

  // #1844: the metadata row rescopes its text tokens to on-tint values on every tinted stage.
  it.each([8, 21, 35, 56])('a card idle %i days scopes its metadata row to on-tint text', (days) => {
    renderAged(days, { checklist_total: 2, checklist_done: 1 })
    expect(screen.getByText('1/2').closest('.card-aging-meta')).not.toBeNull()
  })

  it('an untinted card and a done-column card keep the plain metadata tokens', () => {
    renderAged(1, { checklist_total: 2, checklist_done: 1 })
    expect(screen.getByText('1/2').closest('.card-aging-meta')).toBeNull()
    renderAged(56, { checklist_total: 3, checklist_done: 1 }, 'comfortable', true)
    expect(screen.getByText('1/3').closest('.card-aging-meta')).toBeNull()
  })

  it('a compact card draws no aging tint, so it needs no on-tint scope (#3317, owner decision 2)', () => {
    render(
      <CardItem
        compact
        density="dense"
        card={makeCard({ blocker_count: 1, last_moved_at: new Date(Date.now() - 56 * 86_400_000).toISOString() })}
        staleness_threshold_days={14}
        stale_warning_pct={50}
      />
    )
    expect(document.querySelector('.card-aging-meta')).toBeNull()
    expect(screen.getByTestId('card-compact-row')).toHaveTextContent('Blocked by 1 card')
  })

  it('a selected untinted card keeps the bg-primary-emphasis/20 fill', () => {
    const { container } = render(
      <CardItem density="comfortable" card={makeCard({ last_moved_at: new Date().toISOString() })} selected />
    )
    expect((container.querySelector('[data-tour-step="card"]') as HTMLElement).className).toContain('bg-primary-emphasis/20')
  })

  it('a non-stale urgency badge on a tinted card uses its on-tint tone', () => {
    const past = new Date(Date.now() - 2 * 86_400_000).toISOString()
    renderAged(10, { due_date: past.slice(0, 10) })
    const badge = document.querySelector('span[title^="Due "]') as HTMLElement
    expect(badge.className).toContain('text-danger-on-tint')
  })

  it('hover tooltip on a stale, blocked card states idle days and blockers', () => {
    const { container } = renderAged(41, { is_stale: true, blocker_count: 2 })
    fireEvent.mouseEnter(container.querySelector('[data-tour-step="card"]') as HTMLElement)
    expect(screen.getByRole('tooltip')).toHaveTextContent('Stale · 41d · 2.9× the 14d threshold · blocked by 2 cards')
  })

  it('aging tooltip opens on keyboard focus and closes on blur', () => {
    const { container } = renderAged(41, { is_stale: true })
    const cardEl = container.querySelector('[data-tour-step="card"]') as HTMLElement
    // jsdom has no input modality, so stand in for :focus-visible matching.
    const spy = vi.spyOn(cardEl, 'matches').mockReturnValue(true)
    fireEvent.focus(cardEl)
    expect(screen.getByRole('tooltip')).toHaveTextContent('Stale · 41d')
    fireEvent.blur(cardEl)
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    spy.mockRestore()
  })

  it('aging tooltip opens on focus where :focus-visible is unsupported', () => {
    const { container } = renderAged(41, { is_stale: true })
    const cardEl = container.querySelector('[data-tour-step="card"]') as HTMLElement
    const spy = vi.spyOn(cardEl, 'matches').mockImplementation(() => { throw new SyntaxError('unsupported') })
    fireEvent.focus(cardEl)
    expect(screen.getByRole('tooltip')).toBeInTheDocument()
    spy.mockRestore()
  })

  it('aging tooltip does not open when focus is not keyboard-driven', () => {
    const { container } = renderAged(41, { is_stale: true })
    const cardEl = container.querySelector('[data-tour-step="card"]') as HTMLElement
    const spy = vi.spyOn(cardEl, 'matches').mockReturnValue(false)
    fireEvent.focus(cardEl)
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    spy.mockRestore()
  })

  it('a card in a done column at 4x gets no tint, no Stale badge and no aging tooltip', () => {
    const { container } = renderAged(56, { is_stale: true, blocker_count: 1 }, 'comfortable', true)
    expect(container.querySelector('div.absolute.inset-0.rounded-md.pointer-events-none')).not.toBeInTheDocument()
    const cardEl = container.querySelector('[data-tour-step="card"]') as HTMLElement
    expect(cardEl.querySelector('.opacity-85, .opacity-90')).not.toBeInTheDocument()
    expect(screen.queryByText(/^Stale/)).not.toBeInTheDocument()
    fireEvent.mouseEnter(cardEl)
    expect(screen.queryByText(/Stale ·|Idle \d+d/)).not.toBeInTheDocument()
  })

  it('the same 4x card outside a done column is tinted and badged', () => {
    const { container } = renderAged(56, { is_stale: true }, 'comfortable', false)
    expect(overlayOf(container)?.className).toContain('bg-stale-severe/20')
    expect(screen.getByText('Stale 56d')).toBeInTheDocument()
  })

  it('a due-soon badge on a red (2x) stage uses danger-on-tint, not sub-AA amber', () => {
    const soon = new Date(Date.now() + 24 * 3600_000).toISOString()
    renderAged(35, { due_date: soon })
    const badge = document.querySelector('span[title^="Due "]') as HTMLElement
    expect(badge.className).not.toContain('text-warning')
  })

  it('hover tooltip in the warning stage states idle days and both edges', () => {
    const { container } = renderAged(9, {}, 'dense')
    fireEvent.mouseEnter(container.querySelector('[data-tour-step="card"]') as HTMLElement)
    expect(screen.getByRole('tooltip')).toHaveTextContent('Idle 9d · warning at 7d · stale at 14d')
  })

  it('shows no overlay when card is fresh (moved recently)', () => {
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString()
    const { container } = render(
      <CardItem
        card={makeCard({ last_moved_at: oneHourAgo })}
        staleness_threshold_days={14}
        stale_warning_pct={50}
      />
    )
    const root = container.firstChild as HTMLElement
    const overlay = root.querySelector('[aria-hidden="true"]')
    expect(overlay).not.toBeInTheDocument()
  })

  it('renders cleanly with no metadata (all null/zero values)', () => {
    const card = makeCard({
      labels: [], checklist_total: 0, attachment_count: 0, due_date: null,
      assignee: null, weight: 1, is_stale: false, last_moved_at: null,
    })
    const { container } = render(<CardItem density="dense" card={card} />)
    // Should render title without crashing
    expect(screen.getByText('Test Card')).toBeInTheDocument()
    // No metadata section should render (no labels, checklist, etc.)
    expect(container.firstChild).toBeInTheDocument()
  })

  it('renders selection checkbox when onSelect is provided and selected', () => {
    render(<CardItem density="dense" card={makeCard()} onSelect={vi.fn()} selected={true} />)
    // selected card should have blue ring
    const { container } = render(<CardItem density="dense" card={makeCard()} onSelect={vi.fn()} selected={true} />)
    // CardItem now returns a relative wrapper div; the card root is its first child
    const root = (container.firstChild as HTMLElement).firstElementChild as HTMLElement
    expect(root.className).toContain('ring-card-ring')
  })

  it('shows a due date indicator when due_date is set to today (local date)', () => {
    const now = new Date()
    // Format as local YYYY-MM-DD (same interpretation as formatDueDate)
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    render(<CardItem density="dense" card={makeCard({ due_date: today })} />)
    // Component shows "Today" for local today — verify the due date element renders
    expect(screen.getByTitle(`Due ${today}`)).toBeInTheDocument()
  })

  it('shows label overflow count when beyond the density cap (2 at standard)', () => {
    const card = makeCard({
      labels: [
        { id: 1, uid: 'lbluid000001', name: 'Bug', color: '#EF4444' },
        { id: 2, uid: 'lbluid000002', name: 'Feature', color: '#3B82F6' },
        { id: 3, uid: 'lbluid000003', name: 'Docs', color: '#10B981' },
        { id: 4, uid: 'lbluid000004', name: 'Test', color: '#F59E0B' },
      ],
    })
    render(<CardItem density="standard" card={card} />)
    expect(screen.getByText('+2')).toBeInTheDocument()
  })

  it('shows the priority chip for High and Urgent (#2892)', () => {
    render(<CardItem density="comfortable" card={makeCard({ priority: 'high' })} />)
    expect(screen.getByTitle('Priority: high')).toBeInTheDocument()
  })

  it('does not show priority badge for low priority', () => {
    render(<CardItem density="dense" card={makeCard({ priority: 'low', labels: [], checklist_total: 0, attachment_count: 0, due_date: null, assignee: null, weight: 1, is_stale: false, last_moved_at: null })} />)
    expect(screen.queryByTitle(/Priority:/)).not.toBeInTheDocument()
  })

  it('never cuts a long label name: the full name wraps, the admin color is a dot on a neutral chip (#2906)', () => {
    const card = makeCard({ labels: [{ id: 1, uid: 'lbluid000001', name: 'VeryLongLabelName', color: '#EF4444' }] })
    render(<CardItem density="standard" card={card} />)
    const chip = screen.getByTestId('card-label-chip')
    expect(chip).toHaveTextContent('VeryLongLabelName')
    expect(chip.textContent).not.toContain('…')
    expect(chip.className).toContain('border-line')
    expect(chip.className).not.toMatch(/\btruncate\b/)
    expect(screen.getByTestId('card-label-dot')).toHaveStyle({ backgroundColor: '#EF4444' })
  })

  it('uses slate color tokens (not gray)', () => {
    const { container } = render(<CardItem density="dense" card={makeCard()} />)
    const html = container.innerHTML
    expect(html).not.toMatch(/bg-gray-|text-gray-|border-gray-/)
  })

  it('does not show description indicator when card has no description', () => {
    const { container } = render(<CardItem density="dense" card={makeCard({ description: '' })} />)
    const svg = container.querySelector('svg[aria-label="Has description"]')
    expect(svg).not.toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// Avatar
// ---------------------------------------------------------------------------

describe('Avatar', () => {
  const baseUser = {
    username: 'jdoe', avatar_url: '', display_name: 'Jane Doe',
    first_name: 'Jane', last_name: 'Doe',
  }

  it('renders ? when user is null', () => {
    render(<Avatar user={null} />)
    expect(screen.getByText('?')).toBeInTheDocument()
  })

  it('renders ? when user is undefined', () => {
    render(<Avatar user={undefined} />)
    expect(screen.getByText('?')).toBeInTheDocument()
  })

  it('renders an img when avatar_url is set', () => {
    render(<Avatar user={{ ...baseUser, avatar_url: 'https://example.com/avatar.png' }} />)
    const img = screen.getByRole('img')
    expect(img).toHaveAttribute('src', 'https://example.com/avatar.png')
    expect(img).toHaveAttribute('alt', 'Jane Doe')
  })

  it('renders initials from display_name when no avatar', () => {
    render(<Avatar user={baseUser} />)
    expect(screen.getByText('JD')).toBeInTheDocument()
  })

  it('falls back to username initials when no name fields', () => {
    render(<Avatar user={{ username: 'xray', avatar_url: '', display_name: '' }} />)
    expect(screen.getByText('XR')).toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// ColumnHeader
// ---------------------------------------------------------------------------

describe('ColumnHeader', () => {
  const noop = () => {}

  it('renders the column name', () => {
    render(
      <ColumnHeader
        column={makeColumn({ name: 'In Progress' })}
        cards={[]}
        boardId={1}
        isAdmin={false}
        onColumnUpdated={noop}
        onRequestDelete={noop}
        collapsed={false}
        onToggleCollapse={noop}
      />,
    )
    expect(screen.getByText('In Progress')).toBeInTheDocument()
  })

  // ---- Redesigned header states (#2270): board-redesign.md § Column headers ----

  const renderHeader = (colOver: Partial<Column>, cards: Card[], extra: Partial<React.ComponentProps<typeof ColumnHeader>> = {}) =>
    render(
      <ColumnHeader
        column={makeColumn(colOver)}
        cards={cards}
        boardId={1}
        isAdmin={false}
        onColumnUpdated={noop}
        onRequestDelete={noop}
        collapsed={false}
        onToggleCollapse={noop}
        {...extra}
      />,
    )
  const cardsOf = (n: number, weight = 1) => Array.from({ length: n }, (_, i) => makeCard({ id: i + 1, weight }))

  it('no limit: count line reads "N cards" and there is no meter', () => {
    renderHeader({ wip_limit: null }, cardsOf(2))
    // #2926: the visible stat is the bare count; the screen-reader sentence says "cards".
    expect(screen.getByTestId('column-count').textContent).toBe('2')
    expect(screen.getByTestId('column-stat-sentence')).toHaveTextContent('2 cards')
    expect(screen.queryByTestId('column-meter')).not.toBeInTheDocument()
  })

  it('no limit and empty: still shows "0 cards" and uses the singular for one', () => {
    const { unmount } = renderHeader({ wip_limit: null }, [])
    expect(screen.getByTestId('column-count').textContent).toBe('0')
    expect(screen.getByTestId('column-stat-sentence')).toHaveTextContent('0 cards')
    unmount()
    renderHeader({ wip_limit: null }, cardsOf(1))
    expect(screen.getByTestId('column-stat-sentence').textContent).toBe('1 card')
  })

  it('under limit: "2 / 4" with a proportional meter in the column color', () => {
    renderHeader({ wip_limit: 4, color: '#3B82F6' }, cardsOf(2))
    expect(screen.getByTestId('column-count').textContent).toBe('2/4')
    const meter = screen.getByRole('meter', { name: 'WIP in To Do' })
    expect(meter).toHaveAttribute('aria-valuenow', '2')
    expect(meter).toHaveAttribute('aria-valuemax', '4')
    expect(meter).toHaveAttribute('aria-valuetext', '2 of 4')
    const fill = screen.getByTestId('column-meter-fill')
    expect(fill).toHaveStyle({ width: '50%', backgroundColor: '#3B82F6' })
    expect(fill).not.toHaveClass('bg-warning')
  })

  it('at limit: "4 / 4", full meter in the column color, neutral count', () => {
    renderHeader({ wip_limit: 4, color: '#3B82F6' }, cardsOf(4))
    const count = screen.getByTestId('column-count')
    expect(count.textContent).toBe('4/4')
    expect(screen.getByTestId('column-stat-sentence').textContent).toBe('4 of 4 cards')
    expect(count).not.toHaveClass('text-warning-on-tint')
    expect(screen.getByTestId('column-meter-fill')).toHaveStyle({ width: '100%' })
  })

  it('over limit: "⚠ 8/6" in warning text and a full warning meter ("8 / 6 over" before #2926)', () => {
    renderHeader({ wip_limit: 6 }, cardsOf(8))
    const count = screen.getByTestId('column-count')
    // #2926: the marker and the warning tone on the line; "over" in the sentence and the tooltip.
    expect(count.textContent).toBe('8/6')
    expect(count).toHaveClass('text-warning-on-tint')
    expect(screen.getByTestId('column-stat-sentence').textContent).toBe('8 of 6 cards, over WIP limit')
    const fill = screen.getByTestId('column-meter-fill')
    expect(fill).toHaveClass('bg-warning')
    expect(fill).toHaveStyle({ width: '100%' })
    expect(screen.getByRole('meter')).toHaveAttribute('aria-valuenow', '6')
  })

  it('over limit with a hard limit keeps the no-override reason and the glyph', () => {
    renderHeader({ wip_limit: 2 }, cardsOf(3), { hardWipEnforced: true })
    expect(screen.getByTestId('column-count').textContent).toBe('3/2')
    expect(screen.getByTestId('column-stat-sentence').textContent).toBe('3 of 2 cards, over hard WIP limit')
  })

  it('a zero WIP limit is treated as no limit', () => {
    renderHeader({ wip_limit: 0 }, cardsOf(2))
    expect(screen.getByTestId('column-count').textContent).toBe('2')
    expect(screen.queryByTestId('column-meter')).not.toBeInTheDocument()
  })

  it('shows the weight budget in warning text when over weight, alongside the count', () => {
    renderHeader({ weight_limit: 10, wip_limit: 5 }, cardsOf(2, 7))
    const w = screen.getByTestId('column-weight')
    expect(w.textContent).toBe('· W 14/10')
    expect(w).toHaveClass('text-warning-on-tint')
    expect(screen.getByTestId('column-count').textContent).toBe('2/5')
    expect(screen.getByTestId('column-stat-sentence').textContent).toBe('2 of 5 cards, weight 14 of 10, over weight budget')
  })

  it('shows Weight n / limit whenever the column has a weight limit, neutral until over (#2892)', () => {
    renderHeader({ weight_limit: 13 }, cardsOf(1, 13))
    const w = screen.getByTestId('column-weight')
    expect(w.textContent).toBe('· W 13/13')
    expect(w).not.toHaveClass('text-warning-on-tint')
  })

  it('shows no weight text for a column without a weight limit (#2892)', () => {
    renderHeader({ weight_limit: null }, cardsOf(5, 8))
    expect(screen.queryByTestId('column-weight')).not.toBeInTheDocument()
  })

  it('shows "n / limit" at the limit regardless of the board at-limit opt-in', () => {
    renderHeader({ wip_limit: 2 }, cardsOf(2), { showWipAtLimit: false })
    expect(screen.getByTestId('column-count').textContent).toBe('2/2')
  })

  it('tints the panel with the column color and truncates the name on one line (#2389)', () => {
    const { container } = renderHeader({ color: '#3B82F6', name: 'A very long column name that must wrap' }, [])
    const panel = container.querySelector('.group\\/col') as HTMLElement
    expect(panel.getAttribute('style')).toContain('color-mix')
    expect(panel).toHaveClass('rounded-lg')
    const name = screen.getByText('A very long column name that must wrap')
    expect(name).toHaveClass('truncate')
    expect(name).not.toHaveClass('break-words')
  })

  it('add-card button: accessible name names the column and it calls onAddCard', async () => {
    const onAddCard = vi.fn()
    renderHeader({ name: 'Review' }, [], { onAddCard })
    await userEvent.setup().click(screen.getByRole('button', { name: 'Add card to Review' }))
    expect(onAddCard).toHaveBeenCalledTimes(1)
  })

  it('add-card with several lanes: menu lists each lane, collapsed marked, and picking calls onAddCard(laneId)', async () => {
    const onAddCard = vi.fn()
    const addCardLanes = [
      { id: 1, name: 'Web App', color: '#3B82F6', collapsed: false },
      { id: 2, name: 'Mobile', color: '#10B981', collapsed: true },
    ]
    renderHeader({ name: 'Review' }, [], { onAddCard, addCardLanes })
    const user = userEvent.setup()
    const plus = screen.getByRole('button', { name: 'Add card to Review' })
    expect(plus).toHaveAttribute('aria-haspopup', 'menu')
    await user.click(plus)
    expect(onAddCard).not.toHaveBeenCalled()
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Web App', 'Mobile (collapsed)'])
    await user.click(screen.getByRole('menuitem', { name: 'Mobile (collapsed)' }))
    expect(onAddCard).toHaveBeenCalledWith(2)
  })

  it('add-card with a single lane skips the menu and passes that lane', async () => {
    const onAddCard = vi.fn()
    renderHeader({ name: 'Review' }, [], { onAddCard, addCardLanes: [{ id: 7, name: 'Only', color: '#000', collapsed: false }] })
    await userEvent.setup().click(screen.getByRole('button', { name: 'Add card to Review' }))
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(onAddCard).toHaveBeenCalledWith(7)
  })

  it('no add-card button when onAddCard is not provided (viewer, or creation disabled)', () => {
    renderHeader({}, [])
    expect(screen.queryByRole('button', { name: /^Add card to/ })).not.toBeInTheDocument()
  })

  it('double-clicking the header opens Column settings for admin', async () => {
    render(
      <ColumnHeader
        column={makeColumn()}
        cards={[]}
        boardId={1}
        isAdmin={true}
        onColumnUpdated={noop}
        onRequestDelete={noop}
        collapsed={false}
        onToggleCollapse={noop}
      />,
    )
    await userEvent.setup().dblClick(screen.getByText('To Do').closest('div[class*="group/col"]')!)
    expect(screen.getByTestId('column-settings-dialog')).toBeInTheDocument()
  })

  // ---- Column kebab menu (#965) ----

  it('renders the column kebab trigger for admins with a column-scoped accessible name', () => {
    render(
      <ColumnHeader
        column={makeColumn({ name: 'Doing' })}
        cards={[]}
        boardId={1}
        isAdmin={true}
        onColumnUpdated={noop}
        onRequestDelete={noop}
        collapsed={false}
        onToggleCollapse={noop}
      />,
    )
    expect(
      screen.getByRole('button', { name: 'Actions for column "Doing"' }),
    ).toBeInTheDocument()
  })

  it('gives non-admins a kebab holding only Column details (#2913)', () => {
    render(
      <ColumnHeader
        column={makeColumn({ name: 'Doing' })}
        cards={[]}
        boardId={1}
        isAdmin={false}
        onColumnUpdated={noop}
        onRequestDelete={noop}
        collapsed={false}
        onToggleCollapse={noop}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Actions for column "Doing"' }))
    expect(screen.getAllByRole('menuitem').map((el) => el.textContent)).toEqual(['Column details'])
  })

  it('opens the column menu and exposes Column settings and Delete column items', async () => {
    render(
      <ColumnHeader
        column={makeColumn({ name: 'Doing' })}
        cards={[]}
        boardId={1}
        isAdmin={true}
        onColumnUpdated={noop}
        onRequestDelete={noop}
        collapsed={false}
        onToggleCollapse={noop}
      />,
    )
    await userEvent.setup().click(
      screen.getByRole('button', { name: 'Actions for column "Doing"' }),
    )
    const menu = screen.getByRole('menu', { name: 'Actions for column "Doing"' })
    expect(menu).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Rename' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Column settings…' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Delete column…' })).toBeInTheDocument()
  })

  it('kebab → Rename switches the column name into an inline editor', async () => {
    render(
      <ColumnHeader
        column={makeColumn({ name: 'Doing' })}
        cards={[]}
        boardId={1}
        isAdmin={true}
        onColumnUpdated={noop}
        onRequestDelete={noop}
        collapsed={false}
        onToggleCollapse={noop}
      />,
    )
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Actions for column "Doing"' }))
    await user.click(screen.getByRole('menuitem', { name: 'Rename' }))
    expect(screen.getByDisplayValue('Doing')).toBeInTheDocument()
  })

  // #1373 — commitRename's updateColumn() call used to be a floating promise:
  // a rejection vanished silently and the user saw nothing.
  it('shows an inline error and does not call onColumnUpdated when the rename request fails', async () => {
    mockUpdateColumn.mockRejectedValueOnce(new Error('network error'))
    const onColumnUpdated = vi.fn()
    render(
      <ColumnHeader
        column={makeColumn({ name: 'Doing' })}
        cards={[]}
        boardId={1}
        isAdmin={true}
        onColumnUpdated={onColumnUpdated}
        onRequestDelete={noop}
        collapsed={false}
        onToggleCollapse={noop}
      />,
    )
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Actions for column "Doing"' }))
    await user.click(screen.getByRole('menuitem', { name: 'Rename' }))
    const input = screen.getByDisplayValue('Doing')
    await user.clear(input)
    await user.type(input, 'Done{Enter}')

    expect(await screen.findByText('Failed to rename column. Please try again.')).toBeInTheDocument()
    expect(onColumnUpdated).not.toHaveBeenCalled()
    // The column reverts to showing the name from props (the parent never updated it).
    expect(screen.getByRole('button', { name: /^Doing/ })).toBeInTheDocument()
  })

  it('kebab → Column settings… opens Column settings', async () => {
    render(
      <ColumnHeader
        column={makeColumn({ name: 'Doing' })}
        cards={[]}
        boardId={1}
        isAdmin={true}
        onColumnUpdated={noop}
        onRequestDelete={noop}
        collapsed={false}
        onToggleCollapse={noop}
      />,
    )
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Actions for column "Doing"' }))
    await user.click(screen.getByRole('menuitem', { name: 'Column settings…' }))
    expect(screen.getByTestId('column-settings-dialog')).toBeInTheDocument()
  })

  it('kebab → Delete column calls onRequestDelete with the column', async () => {
    const onRequestDelete = vi.fn()
    const column = makeColumn({ name: 'Doing' })
    render(
      <ColumnHeader
        column={column}
        cards={[]}
        boardId={1}
        isAdmin={true}
        onColumnUpdated={noop}
        onRequestDelete={onRequestDelete}
        collapsed={false}
        onToggleCollapse={noop}
      />,
    )
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Actions for column "Doing"' }))
    await user.click(screen.getByRole('menuitem', { name: 'Delete column…' }))
    expect(onRequestDelete).toHaveBeenCalledWith(column)
  })

  it('double-clicking the header does nothing for non-admin', async () => {
    render(
      <ColumnHeader
        column={makeColumn()}
        cards={[]}
        boardId={1}
        isAdmin={false}
        onColumnUpdated={noop}
        onRequestDelete={noop}
        collapsed={false}
        onToggleCollapse={noop}
      />,
    )
    await userEvent.setup().dblClick(screen.getByText('To Do').closest('div[class*="group/col"]')!)
    expect(screen.queryByTestId('column-settings-dialog')).not.toBeInTheDocument()
  })

  it('the expanded header has no top accent strip: the meter and count carry the over-limit state (#2270)', () => {
    const { container } = renderHeader({ wip_limit: 2 }, cardsOf(3))
    expect(container.querySelector('.border-t-2')).not.toBeInTheDocument()
  })

  it('the collapsed header keeps a warning-colored accent strip when over WIP or weight', () => {
    const { container, unmount } = renderHeader({ wip_limit: 2 }, cardsOf(3), { collapsed: true })
    expect(container.querySelector('.border-t-warning-emphasis')).toBeInTheDocument()
    expect(container.querySelector('.border-t-danger-emphasis')).not.toBeInTheDocument()
    unmount()
    const calm = renderHeader({ wip_limit: 5 }, cardsOf(1), { collapsed: true })
    expect(calm.container.querySelector('.border-t-warning-emphasis')).not.toBeInTheDocument()
  })

  // #2926: the strip no longer draws a vertical name (it cannot fit the compact header row); the count
  // is drawn and the name is in the Expand button's tooltip and accessible name.
  it('renders collapsed state with its count, and the name in the Expand tooltip', () => {
    render(
      <ColumnHeader
        column={makeColumn({ name: 'Done' })}
        cards={[]}
        boardId={1}
        isAdmin={false}
        onColumnUpdated={noop}
        onRequestDelete={noop}
        collapsed={true}
        onToggleCollapse={noop}
      />,
    )
    expect(screen.queryByText('DON')).not.toBeInTheDocument()
    expect(screen.getByTestId('collapsed-column-count')).toHaveTextContent('0')
    expect(screen.getByTitle('Expand "Done"')).toHaveAccessibleName('Expand Done')
  })

  it('collapsed column is keyboard-accessible with role=button and tabIndex', () => {
    render(
      <ColumnHeader
        column={makeColumn({ name: 'Done' })}
        cards={[]}
        boardId={1}
        isAdmin={false}
        onColumnUpdated={noop}
        onRequestDelete={noop}
        collapsed={true}
        onToggleCollapse={noop}
      />,
    )
    // A real <button> (#2839): implicit role and tab stop, and no widget role on the strip around it.
    const btn = screen.getByTitle('Expand "Done"')
    expect(btn.tagName).toBe('BUTTON')
    expect(screen.getByRole('button', { name: /^Expand Done/ })).toBe(btn)
    expect(btn.parentElement).not.toHaveAttribute('role')
  })

  it('collapsed column fires onToggleCollapse on Enter key', () => {
    const onToggleCollapse = vi.fn()
    render(
      <ColumnHeader
        column={makeColumn({ name: 'Done' })}
        cards={[]}
        boardId={1}
        isAdmin={false}
        onColumnUpdated={noop}
        onRequestDelete={noop}
        collapsed={true}
        onToggleCollapse={onToggleCollapse}
      />,
    )
    // A native button turns Enter into a click (jsdom does not synthesize it from keyDown).
    const btn = screen.getByTitle('Expand "Done"')
    fireEvent.click(btn)
    expect(onToggleCollapse).toHaveBeenCalledOnce()
  })

  it('collapsed over-WIP: shows warning glyph and updated title when cardCount > wip_limit', () => {
    const cards = [makeCard(), makeCard(), makeCard()]
    render(
      <ColumnHeader
        column={makeColumn({ name: 'Review', wip_limit: 2 })}
        cards={cards}
        boardId={1}
        isAdmin={false}
        onColumnUpdated={noop}
        onRequestDelete={noop}
        collapsed={true}
        onToggleCollapse={noop}
      />,
    )
    expect(screen.getByTitle('Expand "Review" · Over WIP limit (3/2)')).toBeInTheDocument()
    expect(document.querySelector('[data-status-icon="warning"]')).not.toBeNull()
  })

  it('collapsed at WIP limit: no warning glyph when cardCount === wip_limit', () => {
    const cards = [makeCard(), makeCard()]
    render(
      <ColumnHeader
        column={makeColumn({ name: 'Review', wip_limit: 2 })}
        cards={cards}
        boardId={1}
        isAdmin={false}
        onColumnUpdated={noop}
        onRequestDelete={noop}
        collapsed={true}
        onToggleCollapse={noop}
      />,
    )
    expect(screen.getByTitle('Expand "Review"')).toBeInTheDocument()
    expect(document.querySelector('[data-status-icon="warning"]')).toBeNull()
  })

  it('collapsed no WIP limit: no warning glyph when wip_limit is null', () => {
    const cards = [makeCard(), makeCard(), makeCard()]
    render(
      <ColumnHeader
        column={makeColumn({ name: 'Review', wip_limit: null })}
        cards={cards}
        boardId={1}
        isAdmin={false}
        onColumnUpdated={noop}
        onRequestDelete={noop}
        collapsed={true}
        onToggleCollapse={noop}
      />,
    )
    expect(document.querySelector('[data-status-icon="warning"]')).toBeNull()
  })

  it('collapsed over-weight (not over WIP): shows amber glyph and weight title', () => {
    render(
      <ColumnHeader
        column={makeColumn({ name: 'Review', weight_limit: 5, wip_limit: 10 })}
        cards={[makeCard({ weight: 4 }), makeCard({ id: 2, weight: 4 })]}
        boardId={1}
        isAdmin={false}
        onColumnUpdated={noop}
        onRequestDelete={noop}
        collapsed={true}
        onToggleCollapse={noop}
      />,
    )
    expect(screen.getByTitle('Expand "Review" · Over weight limit (8/5)')).toBeInTheDocument()
    expect(document.querySelector('[data-status-icon="warning"]')).not.toBeNull()
  })

  it('collapsed wip_limit=0: no warning glyph (0 treated as no limit)', () => {
    const cards = [makeCard()]
    render(
      <ColumnHeader
        column={makeColumn({ name: 'Review', wip_limit: 0 })}
        cards={cards}
        boardId={1}
        isAdmin={false}
        onColumnUpdated={noop}
        onRequestDelete={noop}
        collapsed={true}
        onToggleCollapse={noop}
      />,
    )
    expect(document.querySelector('[data-status-icon="warning"]')).toBeNull()
  })

  // #1240 — the collapse button's only content is the glyph "◀"; it must carry
  // an aria-label describing the action, not rely on title alone.
  it('gives the expanded-state collapse button an aria-label', () => {
    render(
      <ColumnHeader
        column={makeColumn({ name: 'Review' })}
        cards={[]}
        boardId={1}
        isAdmin={false}
        onColumnUpdated={noop}
        onRequestDelete={noop}
        collapsed={false}
        onToggleCollapse={noop}
      />,
    )
    expect(screen.getByTitle('Collapse column Review')).toHaveAttribute('aria-label', 'Collapse column Review')
  })
})

// ---------------------------------------------------------------------------
// SwimlaneRow — inline rename
// ---------------------------------------------------------------------------

import SwimlaneRow from '../components/Board/SwimlaneRow'
import { updateSwimlane } from '../api/boards'
import type { Swimlane } from '../types'

const mockUpdateSwimlane = updateSwimlane as ReturnType<typeof vi.fn>

function makeSwimlane(overrides: Partial<Swimlane> = {}): Swimlane {
  return {
    id: 20, uid: 'laneuid00001', name: 'Customer A', contact_email: 'a@example.com', notes: '',
    position: 0, color: '#6B7280', is_collapsed: false, created_at: '2026-01-01', wip_limit: null, weight_limit: null, limit_enforcement: null, limit_column_ids: null, health_status: null, effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null,
    ...overrides,
  }
}

const swimlaneRowBaseProps = {
  columns: [],
  cards: [],
  boardId: 1,
  canEdit: true,
  closeEditorOnEnter: false,
  collapsedColumnIds: new Set<number>(),
  filteredCardIds: null,
  selectedCardIds: new Set<number>(),
  onToggleCardSelection: () => {},
  onCardClick: () => {},
  onCardAdded: () => {},
  onSwimlaneUpdated: () => {},
  onSwimlaneDeleted: () => {},
  collapsed: false,
  onToggleCollapse: () => {},
  onFocus: () => {},
  onExitFocus: () => {},
  isFocused: false,
}

describe('SwimlaneRow', () => {
  it('renders the swimlane name', () => {
    render(<SwimlaneRow swimlane={makeSwimlane()} isAdmin={false} {...swimlaneRowBaseProps} />)
    expect(screen.getByText('Customer A')).toBeInTheDocument()
  })

  it('clicking the swimlane name shows a rename input when isAdmin', async () => {
    render(<SwimlaneRow swimlane={makeSwimlane()} isAdmin={true} {...swimlaneRowBaseProps} />)
    await userEvent.setup().click(screen.getByText('Customer A'))
    const input = screen.getByRole('textbox')
    expect(input).toBeInTheDocument()
    expect((input as HTMLInputElement).value).toBe('Customer A')
  })

  it('does not enter rename mode when isAdmin is false', async () => {
    render(<SwimlaneRow swimlane={makeSwimlane()} isAdmin={false} {...swimlaneRowBaseProps} />)
    await userEvent.setup().click(screen.getByText('Customer A'))
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })

  it('pressing Escape cancels the rename', async () => {
    render(<SwimlaneRow swimlane={makeSwimlane()} isAdmin={true} {...swimlaneRowBaseProps} />)
    const user = userEvent.setup()
    await user.click(screen.getByText('Customer A'))
    expect(screen.getByRole('textbox')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    // #2926: focus returns to the rename button, whose tooltip repeats the name; read the name span.
    expect(screen.getByTestId('swimlane-name')).toHaveTextContent('Customer A')
  })

  // #1373 — commitRename's updateSwimlane() call used to be a floating promise:
  // a rejection vanished silently and the user saw nothing.
  it('shows an inline error and does not call onSwimlaneUpdated when the rename request fails', async () => {
    mockUpdateSwimlane.mockRejectedValueOnce(new Error('network error'))
    const onSwimlaneUpdated = vi.fn()
    render(
      <SwimlaneRow
        swimlane={makeSwimlane()}
        isAdmin={true}
        {...swimlaneRowBaseProps}
        onSwimlaneUpdated={onSwimlaneUpdated}
      />,
    )
    const user = userEvent.setup()
    await user.click(screen.getByText('Customer A'))
    const input = screen.getByRole('textbox')
    await user.clear(input)
    await user.type(input, 'Customer B{Enter}')

    expect(await screen.findByText('Failed to rename swimlane. Please try again.')).toBeInTheDocument()
    expect(onSwimlaneUpdated).not.toHaveBeenCalled()
    // #2926: focus returns to the rename button, whose tooltip repeats the name; read the name span.
    expect(screen.getByTestId('swimlane-name')).toHaveTextContent('Customer A')
  })

  it('lane menu "Edit swimlane…" opens the EditSwimlaneModal when isAdmin', async () => {
    render(<SwimlaneRow swimlane={makeSwimlane()} isAdmin={true} {...swimlaneRowBaseProps} />)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: /^Actions for swimlane/ }))
    await user.click(screen.getByRole('menuitem', { name: 'Edit swimlane…' }))
    expect(screen.getByTestId('edit-modal')).toBeInTheDocument()
  })

  it('collapsed cell shows total count when no filter is active', () => {
    const col = makeColumn({ id: 5 })
    const card = makeCard({ id: 99, column: 5, swimlane: 20 })
    const { container } = render(
      <SwimlaneRow
        swimlane={makeSwimlane()}
        isAdmin={false}
        {...swimlaneRowBaseProps}
        columns={[col]}
        cards={[card]}
        collapsedColumnIds={new Set([5])}
        filteredCardIds={null}
      />
    )
    expect(screen.getByText('1')).toBeInTheDocument()
    // no pulse class when filter is inactive
    const cell = container.querySelector('.animate-pulse')
    expect(cell).toBeNull()
  })

  it('collapsed cell pulses and shows match count when filter has matches', () => {
    const col = makeColumn({ id: 5 })
    const matchCard = makeCard({ id: 99, column: 5, swimlane: 20 })
    const otherCard = makeCard({ id: 100, column: 5, swimlane: 20 })
    const { container } = render(
      <SwimlaneRow
        swimlane={makeSwimlane()}
        isAdmin={false}
        {...swimlaneRowBaseProps}
        columns={[col]}
        cards={[matchCard, otherCard]}
        collapsedColumnIds={new Set([5])}
        filteredCardIds={new Set([99])}
      />
    )
    // shows match count (1), not total (2)
    expect(screen.getByText('1')).toBeInTheDocument()
    expect(screen.queryByText('2')).not.toBeInTheDocument()
    // pulse highlight applied
    expect(container.querySelector('.animate-pulse')).not.toBeNull()
    // every pulse opts out under prefers-reduced-motion (#199)
    container.querySelectorAll('.animate-pulse').forEach((el) => expect(el).toHaveClass('motion-reduce:animate-none'))
  })

  it('collapsed cell shows total count (no pulse) when filter is active but no matches in this cell', () => {
    const col = makeColumn({ id: 5 })
    const card = makeCard({ id: 99, column: 5, swimlane: 20 })
    const { container } = render(
      <SwimlaneRow
        swimlane={makeSwimlane()}
        isAdmin={false}
        {...swimlaneRowBaseProps}
        columns={[col]}
        cards={[card]}
        collapsedColumnIds={new Set([5])}
        filteredCardIds={new Set([999])}
      />
    )
    // total count still shown
    expect(screen.getByText('1')).toBeInTheDocument()
    // no pulse when no matches
    expect(container.querySelector('.animate-pulse')).toBeNull()
  })

  it('double-clicking the swimlane label opens EditSwimlaneModal for admin', async () => {
    render(<SwimlaneRow swimlane={makeSwimlane()} isAdmin={true} {...swimlaneRowBaseProps} />)
    const label = screen.getByTestId('swimlane-band')
    await userEvent.setup().dblClick(label)
    expect(screen.getByTestId('edit-modal')).toBeInTheDocument()
  })

  it('double-clicking the swimlane label does nothing for non-admin', async () => {
    render(<SwimlaneRow swimlane={makeSwimlane()} isAdmin={false} {...swimlaneRowBaseProps} />)
    const label = screen.getByTestId('swimlane-band')
    await userEvent.setup().dblClick(label)
    expect(screen.queryByTestId('edit-modal')).not.toBeInTheDocument()
  })

  it('the band replaces the left label panel (#2271)', () => {
    const { container } = render(
      <SwimlaneRow swimlane={makeSwimlane()} isAdmin={false} {...swimlaneRowBaseProps} />,
    )
    expect(screen.getByTestId('swimlane-band')).toBeInTheDocument()
    expect(container.querySelector('.border-l-4')).not.toBeInTheDocument()
  })

  it('swimlane name is 15px semibold (#2926; was 17px) text-fg per the band spec (#2271)', () => {
    render(<SwimlaneRow swimlane={makeSwimlane()} isAdmin={false} {...swimlaneRowBaseProps} />)
    const name = screen.getByText('Customer A')
    expect(name.className).toContain('text-fg')
    expect(name.className).toContain('text-[15px]')
    expect(name.className).toContain('font-semibold')
  })
})

// #3576: an inline box-shadow without the ring variables hides every ring class on the card.
describe('card ring layers (#3576)', () => {
  it.each([false, true])('inline box-shadow keeps the ring layers, compact %s', (compact) => {
    const { container } = render(<CardItem card={makeCard()} selected compact={compact} />)
    const shadow = container.querySelector<HTMLElement>('[data-card-id]')!.style.boxShadow
    expect(shadow).toContain('var(--tw-ring-offset-shadow')
    expect(shadow).toContain('var(--tw-ring-shadow')
  })
})
