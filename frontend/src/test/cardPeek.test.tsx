import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act, within } from '@testing-library/react'
import CardItem from '../components/Card/CardItem'
import CardPeekPopover from '../components/Card/CardPeekPopover'
import type { Card, CustomFieldDefinition } from '../types'
import { PRIORITY_COLORS, PRIORITY_HIGH_DIMMED_FILL, readableTextOn } from '../constants/colors'

// Mock dnd-kit — CardItem calls useDraggable unconditionally (hook rules).
// We expose a mutable `isDraggingRef` so individual tests can simulate dragging.
const isDraggingRef = { current: false }

vi.mock('@dnd-kit/core', () => ({
  useDraggable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: () => {},
    get isDragging() { return isDraggingRef.current },
  }),
}))

vi.mock('../components/Common/Avatar', () => ({
  default: ({ user }: { user: { display_name: string } }) => (
    <span data-testid="avatar">{user.display_name}</span>
  ),
}))

vi.mock('../utils/date', () => ({
  // Used by checklistToday (#445) to compare checklist due dates against today.
  todayInTimezone: (_tz: string) => '2026-01-10',
  formatDueDate: (_date: string, _tz: string, _fmt: string) => ({ label: 'Jan 15', overdue: false }),
  // Used by CardPeekPopover to render the footer timestamp.
  formatRelativeTime: (iso: string) => iso ? '2d ago' : '',
  // Registered by the card saves (api/saveOrder) when the module loads.
  onPageHide: () => () => {},
}))

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 1,
    uid: 'carduid00001',
    column: 10,
    swimlane: 20,
    title: 'Peek Test Card',
    description: 'A description for the card peek popover.',
    priority: 'medium',
    assignee: null,
    labels: [],
    due_date: null,
    weight: 1,
    position: 0,
    created_by: { id: 1, username: 'user1', display_name: 'User One', avatar_url: '' },
    // Relative to now: a never-moved card ages from created_at (#1841).
    created_at: new Date(Date.now() - 2 * 86_400_000).toISOString(),
    updated_at: '2026-01-01T00:00:00Z',
    last_moved_at: new Date(Date.now() - 2 * 86_400_000).toISOString(),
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

// Helper: get the card's interactive div (the one with data-tour-step="card").
function getCardEl(container: HTMLElement): HTMLElement {
  return container.querySelector('[data-tour-step="card"]') as HTMLElement
}

describe('Card peek popover', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    isDraggingRef.current = false
    // jsdom returns zeroed DOMRect by default; provide a realistic rect so the
    // popover positioning logic in CardPeekPopover has valid coordinates to use.
    Element.prototype.getBoundingClientRect = vi.fn(() => ({
      top: 100, left: 50, bottom: 160, right: 250, width: 200, height: 60,
      x: 50, y: 100, toJSON: () => {},
    }))
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('does not show the popover on initial render', () => {
    const { container } = render(<CardItem card={makeCard()} />)
    expect(getCardEl(container)).toBeTruthy()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('shows the popover after 600 ms hover', async () => {
    const { container } = render(<CardItem card={makeCard()} />)
    const cardEl = getCardEl(container)

    fireEvent.mouseEnter(cardEl)
    // Advance past the 600 ms delay.
    await act(async () => { vi.advanceTimersByTime(600) })

    expect(screen.getByRole('dialog')).toBeInTheDocument()
    // The popover should contain the card's title and description.
    expect(screen.getByRole('dialog')).toHaveTextContent('Peek Test Card')
    expect(screen.getByRole('dialog')).toHaveTextContent('A description for the card peek popover.')
  })

  // #1918 — the card detail sheet suppresses every hover peek.
  it('never starts a peek while peekSuppressed, but still sets hover state', async () => {
    const { container } = render(<CardItem card={makeCard()} peekSuppressed />)
    fireEvent.mouseEnter(getCardEl(container))
    await act(async () => { vi.advanceTimersByTime(1000) })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('unmounts a visible peek when peekSuppressed flips true', async () => {
    const card = makeCard()
    const { container, rerender } = render(<CardItem card={card} />)
    fireEvent.mouseEnter(getCardEl(container))
    await act(async () => { vi.advanceTimersByTime(600) })
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    rerender(<CardItem card={card} peekSuppressed />)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('clears a pending peek timer when peekSuppressed flips true', async () => {
    const card = makeCard()
    const { container, rerender } = render(<CardItem card={card} />)
    fireEvent.mouseEnter(getCardEl(container))
    await act(async () => { vi.advanceTimersByTime(300) })
    rerender(<CardItem card={card} peekSuppressed />)
    await act(async () => { vi.advanceTimersByTime(1000) })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    // Flip back: a timer that was merely ignored (not cleared) would fire now.
    rerender(<CardItem card={card} peekSuppressed={false} />)
    await act(async () => { vi.advanceTimersByTime(1000) })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('does not start a peek on a suppressed mouseenter even after suppression lifts', async () => {
    const card = makeCard()
    const { container, rerender } = render(<CardItem card={card} peekSuppressed />)
    fireEvent.mouseEnter(getCardEl(container))
    await act(async () => { vi.advanceTimersByTime(1000) })
    rerender(<CardItem card={card} peekSuppressed={false} />)
    await act(async () => { vi.advanceTimersByTime(1000) })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('does not re-show a peek when peekSuppressed flips back, until the next mouseenter', async () => {
    const card = makeCard()
    const { container, rerender } = render(<CardItem card={card} />)
    const cardEl = getCardEl(container)
    fireEvent.mouseEnter(cardEl)
    await act(async () => { vi.advanceTimersByTime(600) })
    rerender(<CardItem card={card} peekSuppressed />)
    rerender(<CardItem card={card} peekSuppressed={false} />)
    await act(async () => { vi.advanceTimersByTime(1000) })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    fireEvent.mouseLeave(cardEl)
    fireEvent.mouseEnter(cardEl)
    await act(async () => { vi.advanceTimersByTime(600) })
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  // Regression guard (#1305): mouseleave/drag-start already clear peekTimer,
  // but a card can also unmount directly while the timer is still pending
  // (e.g. a WebSocket move/delete broadcast removes it from the board while
  // the pointer rests on it). Unmounting must clear the timer too, not fire
  // setPeekVisible/setAnchorRect against a torn-down component.
  it('clears the pending peek timer on unmount, without throwing', async () => {
    const { container, unmount } = render(<CardItem card={makeCard()} />)
    const cardEl = getCardEl(container)

    fireEvent.mouseEnter(cardEl)

    const clearSpy = vi.spyOn(globalThis, 'clearTimeout')
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() => unmount()).not.toThrow()
    expect(clearSpy).toHaveBeenCalled()
    expect(errorSpy).not.toHaveBeenCalled()

    // Advancing past the original 600ms delay after unmount must not throw.
    expect(() => act(() => { vi.advanceTimersByTime(600) })).not.toThrow()
    expect(errorSpy).not.toHaveBeenCalled()

    clearSpy.mockRestore()
    errorSpy.mockRestore()
  })

  it('does not show the popover when mouseleave fires before 600 ms', async () => {
    const { container } = render(<CardItem card={makeCard()} />)
    const cardEl = getCardEl(container)

    fireEvent.mouseEnter(cardEl)
    await act(async () => { vi.advanceTimersByTime(300) }) // half-way
    fireEvent.mouseLeave(cardEl)
    await act(async () => { vi.advanceTimersByTime(400) }) // past 600 ms total

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('hides the popover when mouse leaves the card after it appeared', async () => {
    const { container } = render(<CardItem card={makeCard()} />)
    const cardEl = getCardEl(container)

    fireEvent.mouseEnter(cardEl)
    await act(async () => { vi.advanceTimersByTime(600) })
    expect(screen.getByRole('dialog')).toBeInTheDocument()

    fireEvent.mouseLeave(cardEl)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('does not show the popover when readOnly={true}', async () => {
    const { container } = render(<CardItem card={makeCard()} readOnly />)
    const cardEl = getCardEl(container)

    fireEvent.mouseEnter(cardEl)
    await act(async () => { vi.advanceTimersByTime(600) })

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('does not show the popover when overlay={true}', async () => {
    const { container } = render(<CardItem card={makeCard()} overlay />)
    const cardEl = getCardEl(container)

    fireEvent.mouseEnter(cardEl)
    await act(async () => { vi.advanceTimersByTime(600) })

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('shows checklist progress in the popover when checklist is present', async () => {
    const card = makeCard({ checklist_total: 4, checklist_done: 2 })
    const { container } = render(<CardItem card={card} />)
    const cardEl = getCardEl(container)

    fireEvent.mouseEnter(cardEl)
    await act(async () => { vi.advanceTimersByTime(600) })

    expect(screen.getByRole('dialog')).toHaveTextContent('2/4')
  })

  it('shows the edit and open hint in the footer', async () => {
    const { container } = render(<CardItem card={makeCard()} />)
    const cardEl = getCardEl(container)

    fireEvent.mouseEnter(cardEl)
    await act(async () => { vi.advanceTimersByTime(600) })

    expect(screen.getByRole('dialog')).toHaveTextContent('Enter to open')
    expect(screen.getByRole('dialog')).toHaveTextContent('Shift+Enter to edit')
  })

  // ---- #961: peek surfaces metrics hidden from card face at lower densities ----

  it('peek shows weight + attachments on a single muted line when present (last-moved is in the footer, not duplicated here)', async () => {
    // last_moved_at must be relative-to-now: a hardcoded ISO drifts past the
    // staleness warning threshold over time and triggers the aging-tint tooltip,
    // whose role="tooltip" once collided with the peek's (the peek is a dialog since #2920).
    const card = makeCard({ weight: 5, attachment_count: 3, last_moved_at: new Date(Date.now() - 2 * 86_400_000).toISOString() })
    const { container } = render(<CardItem card={card} density="comfortable" />)
    fireEvent.mouseEnter(getCardEl(container))
    await act(async () => { vi.advanceTimersByTime(600) })
    const tooltip = screen.getByRole('dialog')
    expect(tooltip).toHaveTextContent('Weight 5')
    expect(tooltip).toHaveTextContent('3 files')
    // Single line — verify "·" separator is used (discipline check)
    expect(tooltip.textContent).toMatch(/Weight 5 · 3 files/)
    // last_moved_at is intentionally NOT in the metrics line — the footer already
    // shows "Last activity 2d ago" so listing it twice is noise.
    expect(tooltip.textContent).not.toMatch(/Moved 2d ago/)
  })

  it('peek metrics line counts links and files, singular at one (#2906 reference_count)', async () => {
    const card = makeCard({ weight: 1, attachment_count: 1, reference_count: 1, last_moved_at: null })
    const { container } = render(<CardItem card={card} density="comfortable" />)
    fireEvent.mouseEnter(getCardEl(container))
    await act(async () => { vi.advanceTimersByTime(600) })
    const tooltip = screen.getByRole('dialog')
    expect(tooltip.textContent).toMatch(/1 link · 1 file(?!s)/)
  })

  it('peek omits the metrics line entirely when no metric applies', async () => {
    const card = makeCard({ weight: 1, attachment_count: 0, last_moved_at: null })
    const { container } = render(<CardItem card={card} />)
    fireEvent.mouseEnter(getCardEl(container))
    await act(async () => { vi.advanceTimersByTime(600) })
    const tooltip = screen.getByRole('dialog')
    expect(tooltip).not.toHaveTextContent(/Weight \d|attachment|\d files?\b/)
  })
})

// ---- #1308: peek custom fields must not read as the card-face chip disagreeing with itself ----

function makeDef(overrides: Partial<CustomFieldDefinition> = {}): CustomFieldDefinition {
  return {
    id: 1, uid: 'cfuid001', name: 'Field', field_type: 'text', choices: [],
    position: 0, show_on_card: false, is_required: false, help_text: '',
    number_prefix: '', number_suffix: '', number_decimals: null, number_style: 'plain' as const, choice_colors: {},
    threshold_direction: '', threshold_warn: null, threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, created_at: '2026-01-01T00:00:00Z',
    ...overrides,
  }
}

async function openPeek(card: Card, defs: CustomFieldDefinition[]) {
  const { container } = render(<CardItem card={card} customFieldDefinitions={defs} />)
  fireEvent.mouseEnter(getCardEl(container))
  await act(async () => { vi.advanceTimersByTime(600) })
  return screen.getByRole('dialog')
}

describe('Card peek popover — custom fields (#1308)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    isDraggingRef.current = false
    Element.prototype.getBoundingClientRect = vi.fn(() => ({
      top: 100, left: 50, bottom: 160, right: 250, width: 200, height: 60,
      x: 50, y: 100, toJSON: () => {},
    }))
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  // The reported case: SA pinned on the card face, AE non-pinned in the peek.
  const SA = makeDef({ id: 1, name: 'SA', show_on_card: true, position: 0, help_text: 'Solutions Architect' })
  const AE = makeDef({ id: 2, name: 'AE', show_on_card: false, position: 1, help_text: 'Account Executive' })
  const reportedCard = () => makeCard({
    custom_field_values: [
      { field_definition: 1, value: 'Glenda' },
      { field_definition: 2, value: 'Bob' },
    ],
  })

  it('labels the non-pinned group "Other fields" when the board pins a field, and does not repeat the pinned one', async () => {
    const tooltip = await openPeek(reportedCard(), [SA, AE])
    const line = within(tooltip).getByTestId('card-peek-custom-fields')
    expect(line).toHaveTextContent(/^Other fields — AE: Bob$/)
    // #2906: the pinned field is listed once, in its own list (the face may drop it into +N), never in "Other fields".
    expect(line).not.toHaveTextContent('SA: Glenda')
    expect(within(tooltip).getByTestId('card-peek-pinned')).toHaveTextContent(/^SA: Glenda$/)
  })

  it('omits the label when no field is pinned (no card-face chip to confuse it with)', async () => {
    const tooltip = await openPeek(reportedCard(), [{ ...SA, show_on_card: false }, AE])
    const line = within(tooltip).getByTestId('card-peek-custom-fields')
    expect(line).not.toHaveTextContent('Other fields')
    expect(line).toHaveTextContent(/^SA: Glenda · AE: Bob$/)
  })

  it('keys the label off show_on_card, not a pin count (#1146 presets may pin more)', async () => {
    const pinnedA = makeDef({ id: 3, name: 'P1', show_on_card: true, position: 2 })
    const pinnedB = makeDef({ id: 4, name: 'P2', show_on_card: true, position: 3 })
    const pinnedC = makeDef({ id: 5, name: 'P3', show_on_card: true, position: 4 })
    const tooltip = await openPeek(reportedCard(), [SA, AE, pinnedA, pinnedB, pinnedC])
    expect(within(tooltip).getByTestId('card-peek-custom-fields')).toHaveTextContent(/^Other fields — AE: Bob$/)
  })

  it('gives each entry a title with the full field help text as a name fallback', async () => {
    const tooltip = await openPeek(reportedCard(), [SA, AE])
    expect(within(tooltip).getByText('AE: Bob')).toHaveAttribute('title', 'AE: Bob — Account Executive')
  })

  it('truncates a long unbroken value inside the 288px panel, keeping the full text in the title', async () => {
    const long = 'https://example.com/' + 'x'.repeat(200)
    const card = makeCard({ custom_field_values: [{ field_definition: 2, value: long }] })
    const tooltip = await openPeek(card, [SA, AE])
    const entry = within(tooltip).getByText(`AE: ${long}`)
    // jsdom has no layout, so assert the clipping classes rather than a width.
    expect(entry).toHaveClass('inline-block', 'max-w-full', 'truncate')
    expect(entry).toHaveAttribute('title', `AE: ${long} — Account Executive`)
  })

  it('falls back to name: value in the title when the field has no help text', async () => {
    const tooltip = await openPeek(reportedCard(), [SA, { ...AE, help_text: '' }])
    expect(within(tooltip).getByText('AE: Bob')).toHaveAttribute('title', 'AE: Bob')
  })

  it('renders custom fields on their own line, separate from the metrics line', async () => {
    const card = { ...reportedCard(), weight: 5 }
    const tooltip = await openPeek(card, [SA, AE])
    const line = within(tooltip).getByTestId('card-peek-custom-fields')
    expect(line).not.toHaveTextContent('Weight 5')
    expect(tooltip).toHaveTextContent('Weight 5')
  })

  it('renders no custom-field line when no non-pinned field is populated', async () => {
    const card = makeCard({ custom_field_values: [{ field_definition: 1, value: 'Glenda' }] })
    const tooltip = await openPeek(card, [SA, AE])
    expect(within(tooltip).queryByTestId('card-peek-custom-fields')).not.toBeInTheDocument()
    expect(tooltip).not.toHaveTextContent('Other fields')
  })

  it('shows exactly 6 entries without a "+N more" marker', async () => {
    const defs = Array.from({ length: 6 }, (_, i) => makeDef({ id: 10 + i, name: `F${i}`, position: i }))
    const card = makeCard({ custom_field_values: defs.map((d) => ({ field_definition: d.id, value: `v${d.id}` })) })
    const tooltip = await openPeek(card, defs)
    const line = within(tooltip).getByTestId('card-peek-custom-fields')
    expect(line).toHaveTextContent('F5: v15')
    expect(line).not.toHaveTextContent(/more/)
  })

  it('caps at 5 entries + "+N more" beyond 6, in position order, with hidden names in the title', async () => {
    // Defined out of position order to prove the sort.
    const defs = Array.from({ length: 8 }, (_, i) => makeDef({ id: 20 + i, name: `F${i}`, position: 7 - i }))
    const card = makeCard({ custom_field_values: defs.map((d) => ({ field_definition: d.id, value: `v${d.id}` })) })
    const tooltip = await openPeek(card, [SA, ...defs])
    const line = within(tooltip).getByTestId('card-peek-custom-fields')
    expect(line).toHaveTextContent(/^Other fields — F7: v27 · F6: v26 · F5: v25 · F4: v24 · F3: v23 · \+3 more$/)
    expect(within(line).getByText('+3 more')).toHaveAttribute('title', 'F2, F1, F0')
  })
})

// #1457 — the peek was top-aligned with the card with no vertical clamp, so a
// card near the bottom of the board pushed it off the viewport.
describe('CardPeekPopover viewport fit (#1457)', () => {
  afterEach(() => { vi.restoreAllMocks() })
  const rectAt = (top: number) =>
    ({ top, bottom: top + 60, left: 50, right: 250, width: 200, height: 60, x: 50, y: top, toJSON: () => ({}) }) as DOMRect
  const mount = (top: number) =>
    render(<CardPeekPopover card={makeCard()} anchorRect={rectAt(top)} onMouseEnter={() => {}} onMouseLeave={() => {}} />)

  it('aligns with the card top when the measured height fits', () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(200)
    mount(100)
    expect(screen.getByRole('dialog').style.top).toBe('100px')
  })

  it('slides up to stay on screen for a card near the bottom of the viewport', () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(200)
    mount(window.innerHeight - 80)
    expect(screen.getByRole('dialog').style.top).toBe(`${window.innerHeight - 8 - 200}px`)
  })
})


describe('CardPeekPopover — threshold words (#1122)', () => {
  const rect = { top: 100, left: 50, bottom: 160, right: 250, width: 200, height: 60, x: 50, y: 100, toJSON: () => {} } as DOMRect
  const spend = (overrides: Partial<CustomFieldDefinition> = {}) => makeDef({
    id: 1, name: 'Spend', field_type: 'number', threshold_direction: 'above', threshold_warn: 10, threshold_alert: 20, ...overrides,
  })

  it('spells out a crossed threshold on a pinned field in its own line', () => {
    render(
      <CardPeekPopover
        card={makeCard({ custom_field_values: [{ field_definition: 1, value: '25' }] })}
        anchorRect={rect} onMouseEnter={() => {}} onMouseLeave={() => {}}
        customFieldDefinitions={[spend({ show_on_card: true })]}
      />,
    )
    const line = screen.getByTestId('card-peek-thresholds')
    expect(line).toHaveTextContent('Spend: Alert: at or above 20')
    expect(line.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
  })

  it('adds the words to a non-pinned value and shows no threshold line when nothing pinned is marked', () => {
    render(
      <CardPeekPopover
        card={makeCard({ custom_field_values: [{ field_definition: 1, value: '12' }] })}
        anchorRect={rect} onMouseEnter={() => {}} onMouseLeave={() => {}}
        customFieldDefinitions={[spend({ show_on_card: false })]}
      />,
    )
    expect(screen.queryByTestId('card-peek-thresholds')).toBeNull()
    expect(screen.getByTestId('card-peek-custom-fields')).toHaveTextContent('Spend: 12 (Warning: at or above 10)')
  })
})

// #2391 / #2399 (owner decision): the hover peek carries the due date and the labels
// the calm face leaves off (an on-track date at Comfortable, labels at Dense).
describe('CardPeekPopover — due date and labels rows', () => {
  const rect = { top: 100, left: 50, bottom: 160, right: 250, width: 200, height: 60, x: 50, y: 100, toJSON: () => {} } as DOMRect
  const peek = (card: Card) =>
    render(<CardPeekPopover card={card} anchorRect={rect} onMouseEnter={() => {}} onMouseLeave={() => {}} />)

  it('shows the due date in words, with no raw ISO title', () => {
    peek(makeCard({ due_date: '2026-01-15' }))
    const due = screen.getByTestId('card-peek-due')
    expect(due).toHaveTextContent('Jan 15')
    expect(due).not.toHaveAttribute('title')
  })

  it('lists every label as a named chip, in order', () => {
    peek(makeCard({ labels: [
      { id: 1, uid: 'l1', name: 'Renewal', color: '#10B981' },
      { id: 2, uid: 'l2', name: 'a-very-long-label-name', color: '#8B5CF6' },
    ] }))
    const list = screen.getByRole('list', { name: 'Labels' })
    const items = within(list).getAllByRole('listitem')
    expect(items.map((i) => i.textContent)).toEqual(['Renewal', 'a-very-long-label-name'])
    expect(items[1]).toHaveAttribute('title', 'a-very-long-label-name')
    expect(items[0]).toHaveClass('cf-choice-badge')
  })

  it('omits both rows when the card has no due date and no labels', () => {
    peek(makeCard())
    expect(screen.queryByTestId('card-peek-due')).toBeNull()
    expect(screen.queryByTestId('card-peek-labels')).toBeNull()
  })
})

describe('CardPeekPopover — a card payload without labels (#2391)', () => {
  it('still renders, with no labels row', () => {
    const rect = { top: 100, left: 50, bottom: 160, right: 250, width: 200, height: 60, x: 50, y: 100, toJSON: () => {} } as DOMRect
    const { labels: _omit, ...noLabels } = makeCard()
    render(<CardPeekPopover card={noLabels as Card} anchorRect={rect} onMouseEnter={() => {}} onMouseLeave={() => {}} />)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.queryByTestId('card-peek-labels')).toBeNull()
  })
})

describe('priority pill text color (#2466)', () => {
  const rect = { top: 100, left: 50, bottom: 160, right: 250, width: 200, height: 60, x: 50, y: 100, toJSON: () => {} } as DOMRect

  // #2892: the face draws priority at High and Urgent only.
  it.each(['high', 'urgent'] as const)('CardItem %s pill uses readableTextOn(its fill)', (priority) => {
    render(<CardItem card={makeCard({ priority })} />)
    expect(screen.getByTitle(`Priority: ${priority}`)).toHaveStyle({ color: readableTextOn(PRIORITY_COLORS[priority]) })
  })

  // #3582: the aging body's opacity took the High label to 3.66:1.
  it.each([
    ['high', PRIORITY_HIGH_DIMMED_FILL],
    ['urgent', PRIORITY_COLORS.urgent],
  ] as const)('CardItem %s pill on an aging card', (priority, fill) => {
    render(<CardItem card={makeCard({ priority, column_entered_at: '2020-01-01T00:00:00Z', last_moved_at: '2020-01-01T00:00:00Z' })} />)
    expect(screen.getByTitle(`Priority: ${priority}`)).toHaveStyle({ backgroundColor: fill, color: readableTextOn(fill) })
  })

  it('CardItem high pill keeps the priority color on a fresh card', () => {
    const now = new Date().toISOString()
    render(<CardItem card={makeCard({ priority: 'high', column_entered_at: now, last_moved_at: now })} />)
    expect(screen.getByTitle('Priority: high')).toHaveStyle({ backgroundColor: PRIORITY_COLORS.high })
  })

  it.each(['medium', 'high', 'urgent'] as const)('CardPeekPopover %s pill uses readableTextOn(its fill)', (priority) => {
    render(<CardPeekPopover card={makeCard({ priority })} anchorRect={rect} onMouseEnter={() => {}} onMouseLeave={() => {}} />)
    expect(screen.getByText(priority, { selector: 'span.capitalize' })).toHaveStyle({ color: readableTextOn(PRIORITY_COLORS[priority]) })
  })
})

describe('read-only summary: child rollup in full (#2906)', () => {
  it('draws the full rollup (bar and sentence) that the face shows only as a count', () => {
    const rect = { top: 100, bottom: 160, left: 10, right: 250, width: 240, height: 60, x: 10, y: 100, toJSON: () => ({}) } as DOMRect
    const children_rollup = { visible: true as const, total: 3, done: 1, doing: 1, todo: 1, blocked: 0, last_moved_at: null }
    render(<CardPeekPopover card={makeCard({ children_rollup })} anchorRect={rect} stalenessDays={7} onMouseEnter={() => {}} onMouseLeave={() => {}} />)
    const full = screen.getByTestId('card-children-rollup')
    expect(full).toHaveAttribute('aria-label', expect.stringMatching(/^Children: 1 of 3 done/))
    expect(full.querySelectorAll('[data-segment]')).toHaveLength(3)
  })

  it('draws no rollup for a card without children', () => {
    const rect = { top: 100, bottom: 160, left: 10, right: 250, width: 240, height: 60, x: 10, y: 100, toJSON: () => ({}) } as DOMRect
    render(<CardPeekPopover card={makeCard()} anchorRect={rect} onMouseEnter={() => {}} onMouseLeave={() => {}} />)
    expect(screen.queryByTestId('card-children-rollup')).toBeNull()
  })
})

describe('read-only summary: signals in words and every pinned field (#2906)', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })
  const rect = { top: 100, bottom: 160, left: 10, right: 250, width: 240, height: 60, x: 10, y: 100, toJSON: () => ({}) } as DOMRect

  it('lists every signal in words, lead first, from the card face', async () => {
    const past = new Date(Date.now() - 5 * 86_400_000).toISOString().slice(0, 10)
    const card = makeCard({ is_blocked: true, blocker_count: 1, blocked_at: new Date(Date.now() - 3 * 86_400_000).toISOString(), blocked_reason: 'Waiting on legal', due_date: past })
    const { container } = render(<CardItem card={card} density="comfortable" />)
    fireEvent.mouseEnter(getCardEl(container))
    await act(async () => { vi.advanceTimersByTime(600) })
    const items = within(screen.getByTestId('card-peek-signals')).getAllByRole('listitem').map((li) => li.textContent)
    expect(items[0]).toMatch(/^Blocked · Waiting on legal/)
    // The secondary signal is words, never a bare date.
    expect(items[1]).toMatch(/^[A-Z][a-z]+[a-z ]* · |^[A-Z][a-z]+ [a-z]/)
    expect(items[1]).not.toMatch(/^[A-Z][a-z]{2} \d+$/)
  })

  it('draws no signal list when nothing needs attention', () => {
    render(<CardPeekPopover card={makeCard()} anchorRect={rect} onMouseEnter={() => {}} onMouseLeave={() => {}} />)
    expect(screen.queryByTestId('card-peek-signals')).toBeNull()
  })

  it('lists every populated pinned field in full, so a chip dropped into +N is readable here', () => {
    const defs = [
      { id: 1, name: 'Deal value', field_type: 'text', show_on_card: true, position: 0, choices: [] },
      { id: 2, name: 'Region', field_type: 'text', show_on_card: true, position: 1, choices: [] },
      { id: 3, name: 'Empty', field_type: 'text', show_on_card: true, position: 2, choices: [] },
    ] as unknown as CustomFieldDefinition[]
    const long = 'A forty character value that never fits!'
    render(<CardPeekPopover card={makeCard({ custom_field_values: [{ field_definition: 1, value: '$4,250,000' }, { field_definition: 2, value: long }] })} anchorRect={rect} customFieldDefinitions={defs} onMouseEnter={() => {}} onMouseLeave={() => {}} />)
    const items = within(screen.getByTestId('card-peek-pinned')).getAllByRole('listitem').map((li) => li.textContent)
    expect(items).toEqual(['Deal value: $4,250,000', `Region: ${long}`])
  })
})
