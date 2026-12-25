import { describe, it, expect, vi } from 'vitest'
import { WeightLimitActiveContext } from '../components/Board/cardSections'
import { render, screen } from '@testing-library/react'
import { computeAccessibleName } from 'dom-accessibility-api'
import CardItem from '../components/Card/CardItem'
import { RollupLoadingContext } from '../components/Card/rollupLoading'
import type { Card } from '../types'

// #1376 — spy on the KeyboardSensor handler dnd-kit hands back in `listeners`
const { mockDragKeyDown } = vi.hoisted(() => ({ mockDragKeyDown: vi.fn() }))

vi.mock('@dnd-kit/core', () => ({
  useDraggable: () => ({
    attributes: { role: 'group', tabIndex: 0 },
    listeners: { onKeyDown: mockDragKeyDown },
    setNodeRef: () => {},
    isDragging: false,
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
  // Registered by the card saves (api/saveOrder) when the module loads.
  onPageHide: () => () => {},
}))

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 1,
    uid: 'carduid00001',
    column: 10,
    swimlane: 20,
    title: 'Test Card Title',
    description: '',
    priority: 'low',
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

describe('CardItem — compact vs expanded rendering', () => {
  // --- Title truncation ---

  it('title is one truncated line in compact mode (#3317)', () => {
    const { container } = render(<CardItem density="dense" card={makeCard()} compact />)
    const titleEl = container.querySelector('p[data-testid="card-compact-title"].truncate')
    expect(titleEl).toBeInTheDocument()
    expect(titleEl).toHaveTextContent('Test Card Title')
  })

  it('title uses line-clamp-2 in expanded mode', () => {
    const { container } = render(<CardItem density="comfortable" card={makeCard()} compact={false} />)
    const titleEl = container.querySelector('p.line-clamp-2')
    expect(titleEl).toBeInTheDocument()
    expect(titleEl).toHaveTextContent('Test Card Title')
  })

  // --- Creation is not a move (#1576) ---


  it('does not show "Just moved" when the only movement is the card creation', () => {
    const card = makeCard({
      last_moved_at: new Date(Date.now() - 60_000).toISOString(),
      last_move_is_creation: true,
    })
    render(<CardItem density="comfortable" card={card} />)
    expect(screen.queryByText('Just moved')).not.toBeInTheDocument()
  })

  // --- Blocked indicator (#449) ---

  it('renders the blocked indicator in the compact per-user layout', () => {
    // The badge sits outside the `!compact` branch on purpose: compact keeps
    // only the universal signals, and "cannot move at all" is one of them.
    render(<CardItem density="comfortable" card={makeCard({ blocker_count: 2 })} compact />)
    // #3317: the glyph is decorative at the row's left edge; its words follow the title.
    expect(screen.getByTestId('card-compact-row')).toHaveTextContent('Blocked by 2 cards')
  })

  // --- Padding ---

  // #3317: density sets the Compact row height: 36 / 30 / 26 px with the 1 px borders.
  it.each([['comfortable', 'py-\\[7px\\]'], ['standard', 'py-1'], ['dense', 'py-\\[3px\\]']] as const)('compact %s body padding is %s', (density, cls) => {
    const { container } = render(<CardItem density={density} card={makeCard()} compact />)
    expect(container.querySelector(`.px-2.${cls}`)).toBeInTheDocument()
  })

  it('expanded mode applies standard vertical padding py-2', () => {
    const { container } = render(<CardItem density="dense" card={makeCard()} compact={false} />)
    const inner = container.querySelector('.py-2')
    expect(inner).toBeInTheDocument()
  })

  // --- Metadata hidden in compact mode ---

  it('a label is a value slot in compact mode (#3317)', () => {
    const card = makeCard({
      labels: [{ id: 1, uid: 'lbluid000001', name: 'Bug', color: '#EF4444' }],
    })
    render(<CardItem density="dense" card={card} compact />)
    expect(screen.getByTestId('card-compact-v1')).toHaveTextContent('Bug')
    expect(screen.getByTestId('card-compact-row')).toHaveTextContent('Label: Bug')
  })

  it('label pills are shown in expanded mode', () => {
    const card = makeCard({
      labels: [{ id: 1, uid: 'lbluid000001', name: 'Bug', color: '#EF4444' }],
    })
    render(<CardItem density="standard" card={card} compact={false} />)
    expect(screen.getByText('Bug')).toBeInTheDocument()
  })

  it('description icon is hidden in compact mode', () => {
    const card = makeCard({ description: 'Some description text' })
    const { container } = render(<CardItem density="dense" card={card} compact />)
    // The SVG carries aria-label="Has description" on the element itself
    expect(container.querySelector('svg[aria-label="Has description"]')).not.toBeInTheDocument()
  })

  it('checklist indicator is hidden in compact mode', () => {
    const card = makeCard({ checklist_total: 3, checklist_done: 1 })
    render(<CardItem density="dense" card={card} compact />)
    expect(screen.queryByText(/✓1\/3/)).not.toBeInTheDocument()
  })

  it('checklist indicator is shown in expanded mode', () => {
    const card = makeCard({ checklist_total: 3, checklist_done: 1 })
    render(<CardItem density="standard" card={card} compact={false} />)
    expect(screen.getByText('1/3')).toBeInTheDocument()
  })

  it('attachment count is hidden in compact mode', () => {
    const card = makeCard({ attachment_count: 2 })
    render(<CardItem density="dense" card={card} compact />)
    expect(screen.queryByText(/📎/)).not.toBeInTheDocument()
  })

  it('attachment count is shown in expanded mode', () => {
    const card = makeCard({ attachment_count: 2 })
    render(<CardItem density="standard" card={card} compact={false} />)
    expect(screen.getByText('📎2')).toBeInTheDocument()
  })

  it('due date is hidden in compact mode', () => {
    const card = makeCard({ due_date: '2026-01-15' })
    render(<CardItem density="dense" card={card} compact />)
    expect(screen.queryByText('Jan 15')).not.toBeInTheDocument()
  })

  it('due date is shown in expanded mode', () => {
    const card = makeCard({ due_date: '2026-01-15' })
    render(<CardItem density="standard" card={card} compact={false} />)
    expect(screen.getByText('Jan 15')).toBeInTheDocument()
  })

  it('moved text label is hidden in compact mode', () => {
    // last_moved_at > 24h ago so movedLabel would be set in expanded mode
    const movedAt = new Date(Date.now() - 3 * 86_400_000).toISOString()
    const card = makeCard({ last_moved_at: movedAt })
    render(<CardItem density="dense" card={card} compact />)
    expect(screen.queryByText('moved 3 days ago')).not.toBeInTheDocument()
  })

  it('weight indicator is hidden in compact mode', () => {
    const card = makeCard({ weight: 5 })
    render(<CardItem density="dense" card={card} compact />)
    expect(screen.queryByTitle('Weight: 5')).not.toBeInTheDocument()
  })

  it('weight indicator is shown in expanded mode when weight > 1', () => {
    const card = makeCard({ weight: 5 })
    render(<WeightLimitActiveContext.Provider value><CardItem density="standard" card={card} compact={false} /></WeightLimitActiveContext.Provider>)
    expect(screen.getByTitle('Weight: 5')).toBeInTheDocument()
  })

  // --- Indicators shown in both modes ---

  it('stale indicator clock emoji is not rendered in compact mode (the stale meter replaces it)', () => {
    const card = makeCard({ is_stale: true })
    render(<CardItem density="dense" card={card} compact />)
    expect(screen.queryByTitle('Stale — no movement recently')).not.toBeInTheDocument()
  })

  it('stale indicator clock emoji is not rendered in expanded mode (replaced by overlay)', () => {
    const card = makeCard({ is_stale: true })
    render(<CardItem density="dense" card={card} compact={false} />)
    expect(screen.queryByTitle('Stale — no movement recently')).not.toBeInTheDocument()
  })

  it('compact mode draws no aging overlay past the threshold: the stale meter at the left edge carries it (#3317)', () => {
    const fifteenDaysAgo = new Date(Date.now() - 15 * 86_400_000).toISOString()
    const card = makeCard({ last_moved_at: fifteenDaysAgo })
    const { container } = render(
      <CardItem density="dense" card={card} compact staleness_threshold_days={14} stale_warning_pct={50} />
    )
    expect(container.querySelector('.pointer-events-none.inset-0.rounded-md')).toBeNull()
    expect(screen.getByTestId('card-compact-signal-glyph')).toBeInTheDocument()
  })

  it('aging overlay is shown in expanded mode when card is past threshold', () => {
    const fifteenDaysAgo = new Date(Date.now() - 15 * 86_400_000).toISOString()
    const card = makeCard({ last_moved_at: fifteenDaysAgo })
    const { container } = render(
      <CardItem density="dense" card={card} compact={false} staleness_threshold_days={14} stale_warning_pct={50} />
    )
    expect(container.querySelector('.pointer-events-none.inset-0.rounded-md')).toBeInTheDocument()
  })



  it('priority badge is not shown for low priority in either mode', () => {
    const card = makeCard({ priority: 'low' })
    render(<CardItem density="dense" card={card} compact />)
    expect(screen.queryByTitle('Priority: low')).not.toBeInTheDocument()
  })

  it('assignee avatar is shown in compact mode', () => {
    const card = makeCard({
      assignee: {
        id: 2, username: 'jdoe', avatar_url: '',
        display_name: 'Jane Doe',
      },
    })
    render(<CardItem density="dense" card={card} compact />)
    // #3317 (owner decision 4): the 18 px avatar replaces #2906's text initials, last on the row's line.
    const owner = screen.getByTestId('card-owner')
    expect(owner).toHaveTextContent(/, Assigned to Jane Doe$/)
    expect(owner).toHaveAttribute('title', 'Jane Doe')
    expect(owner).toHaveAttribute('data-drop-fixed')
    // The last child is the line break; the owner is the last item drawn on the line.
    expect(screen.getByTestId('card-compact-row').lastElementChild?.previousElementSibling).toBe(owner)
    expect(screen.queryByTestId('card-owner-initials')).not.toBeInTheDocument()
  })

  it('compact layout keeps the unassigned marker last in the row (#2906)', () => {
    render(<CardItem density="comfortable" card={makeCard({ assignee: null })} compact />)
    expect(screen.getByTestId('card-unassigned')).toHaveTextContent('Unassigned')
  })

  it('assignee avatar is shown in expanded mode', () => {
    const card = makeCard({
      assignee: {
        id: 2, username: 'jdoe', avatar_url: '',
        display_name: 'Jane Doe',
      },
    })
    render(<CardItem density="dense" card={card} compact={false} />)
    expect(screen.getByTestId('avatar')).toBeInTheDocument()
  })

  // --- No metadata row when card has nothing to show ---

  it('metadata row is not rendered when card has no metadata in either mode', () => {
    // Default card: no labels, no description, no due date, priority=low (excluded),
    // weight=1 (excluded), no assignee, not stale, last_moved_at=null
    // — hasMetadata evaluates to false.
    const card = makeCard()
    const { container } = render(<CardItem density="dense" card={card} compact />)
    // The metadata row carries a distinctive mt-1.5 class; [class*="mt-1.5"] avoids
    // issues with jsdom's handling of escaped dots in compound class selectors.
    expect(container.querySelector('[class*="mt-1.5"]')).not.toBeInTheDocument()
  })

  // --- readOnly disables interaction ---

  it('readOnly card has cursor-default class', () => {
    const { container } = render(<CardItem density="dense" card={makeCard()} readOnly compact />)
    const card = container.querySelector('[data-tour-step="card"]') as HTMLElement
    expect(card.className).toMatch(/cursor-default/)
  })
})

describe('CardItem — keyboard (#1376)', () => {
  it('is focusable with a group role and forwards keydown to the drag sensor listener', async () => {
    const userEvent = (await import('@testing-library/user-event')).default
    const onClick = vi.fn()
    mockDragKeyDown.mockClear()
    render(<CardItem density="comfortable" card={makeCard()} onClick={onClick} />)
    const card = screen.getByText('Test Card Title').closest('[data-tour-step="card"]') as HTMLElement
    expect(card).toHaveAttribute('role', 'group')
    card.focus()
    expect(card).toHaveFocus()
    await userEvent.setup().keyboard('a')
    expect(mockDragKeyDown).toHaveBeenCalledTimes(1)
    expect(onClick).not.toHaveBeenCalled()
    // Enter opens the card (#2273): the board mounts no dnd-kit KeyboardSensor, so
    // nothing else claims it, and the focusable div gets no native click from it.
    await userEvent.setup().keyboard('{Enter}')
    expect(onClick).toHaveBeenCalledTimes(1)
  })
})

// #1914 — the card open in the card detail sheet is marked on the board.
describe('CardItem — open in the card detail sheet (#1914)', () => {
  it('carries data-card-id so the sheet can anchor to it, but the drag overlay copy does not', () => {
    const { container, rerender } = render(<CardItem card={makeCard({ id: 42 })} />)
    expect(container.querySelector('[data-card-id="42"]')).not.toBeNull()
    rerender(<CardItem card={makeCard({ id: 42 })} overlay />)
    expect(container.querySelector('[data-card-id]')).toBeNull()
  })

  it('shows a 2px primary border, a ring and aria-current while current, never color alone', () => {
    const { rerender } = render(<CardItem card={makeCard({ priority: 'urgent' })} current />)
    const face = screen.getByRole('group', { name: /Test Card Title/ })
    expect(face).toHaveAttribute('aria-current', 'true')
    expect(face.className).toContain('border-2')
    expect(face.className).toContain('border-primary-emphasis')
    expect(face.className).toContain('ring-primary-emphasis')
    expect(face.className).toContain('ring-offset-2')
    // No priority-colored border exists on the calm face, so none to step aside.
    expect(face.style.borderColor).toBe('')

    rerender(<CardItem card={makeCard({ priority: 'urgent' })} />)
    expect(face).not.toHaveAttribute('aria-current')
    expect(face.className).not.toContain('border-2')
    expect(face.style.borderColor).toBe('')
  })
})

describe('CardItem — embedded label changes (#1888)', () => {
  it('re-renders when a label is renamed or recolored without its id changing', () => {
    const bug = { id: 1, uid: 'lbluid000001', name: 'Bug', color: '#EF4444' }
    const { rerender } = render(<CardItem density="comfortable" card={makeCard({ labels: [bug] })} compact={false} />)
    expect(screen.getByText('Bug')).toBeInTheDocument()
    rerender(<CardItem density="comfortable" card={makeCard({ labels: [{ ...bug, name: 'Defect' }] })} compact={false} />)
    expect(screen.getByText('Defect')).toBeInTheDocument()
    expect(screen.queryByText('Bug')).not.toBeInTheDocument()
  })

  it('re-renders when a label is recolored without its id or name changing', () => {
    const bug = { id: 1, uid: 'lbluid000001', name: 'Bug', color: '#EF4444' }
    const { rerender } = render(<CardItem density="comfortable" card={makeCard({ labels: [bug] })} compact={false} />)
    // #2906: the admin color is the label chip's dot.
    const dot = () => screen.getByText('Bug').closest('[data-testid="card-label-chip"]')!.querySelector('[data-testid="card-label-dot"]') as HTMLElement
    const before = dot().outerHTML
    rerender(<CardItem density="comfortable" card={makeCard({ labels: [{ ...bug, color: '#00FF00' }] })} compact={false} />)
    expect(dot().outerHTML).not.toBe(before)
  })
})

describe('CardItem — child progress footer gate and memo (#2210)', () => {
  const rollup = (done: number): NonNullable<Card['children_rollup']> => ({
    visible: true, total: 3, done, doing: 0, todo: 3 - done, blocked: 0, last_moved_at: null,
  })

  it('renders the rollup as a footer count, not a block above the footer (#2906)', () => {
    render(<CardItem density="comfortable" card={makeCard({ children_rollup: rollup(1) })} />)
    const count = screen.getByTestId('card-children-count')
    expect(screen.getByTestId('card-footer')).toContainElement(count)
    expect(count).toHaveTextContent('1/3')
    expect(screen.queryByTestId('card-children-rollup')).not.toBeInTheDocument()
  })

  it('cuts the rollup first when the counts exceed the tier budget (#2892 cut order)', () => {
    const card = makeCard({ children_rollup: rollup(1), checklist_total: 4, checklist_done: 1, attachment_count: 2 })
    const { rerender } = render(<CardItem density="comfortable" card={card} />)
    expect(screen.getByTestId('card-children-count')).toBeInTheDocument()
    rerender(<CardItem density="standard" card={card} />)
    expect(screen.queryByTestId('card-children-count')).not.toBeInTheDocument()
    expect(screen.getByTestId('card-links-files')).toBeInTheDocument()
    expect(screen.getByText('Checklist 1 of 4')).toBeInTheDocument()
  })

  it('speaks the rollup at Dense, which draws no counts', () => {
    render(<CardItem density="dense" card={makeCard({ children_rollup: rollup(2) })} />)
    expect(screen.getByTestId('card-dense-sr')).toHaveTextContent('Children: 2 of 3 done')
  })

  it('renders no footer in the compact layout', () => {
    render(<CardItem density="comfortable" card={makeCard({ children_rollup: rollup(1) })} compact />)
    expect(screen.queryByTestId('card-children-count')).not.toBeInTheDocument()
  })

  it('renders no footer for a card without a rollup', () => {
    render(<CardItem density="comfortable" card={makeCard()} />)
    expect(screen.queryByTestId('card-children-count')).not.toBeInTheDocument()
  })

  it('shows the loading skeleton only for a card whose first rollup read is in flight', () => {
    const loading = (ids: number[], card: Card, compact = false) => (
      <RollupLoadingContext.Provider value={new Set(ids)}><CardItem density="comfortable" card={card} compact={compact} /></RollupLoadingContext.Provider>
    )
    const card = makeCard()
    const { rerender } = render(loading([card.id], card))
    expect(screen.getByRole('status')).toHaveTextContent('Loading children')
    rerender(loading([], card))
    expect(screen.queryByTestId('card-children-count-loading')).not.toBeInTheDocument()
    rerender(loading([card.id], card, true))
    expect(screen.queryByTestId('card-children-count-loading')).not.toBeInTheDocument()
    rerender(loading([card.id], makeCard({ children_rollup: rollup(1) })))
    expect(screen.queryByTestId('card-children-count-loading')).not.toBeInTheDocument()
    expect(screen.getByTestId('card-children-count')).toBeInTheDocument()
  })

  it('re-renders when only the rollup changes', () => {
    const { rerender } = render(<CardItem density="comfortable" card={makeCard({ children_rollup: rollup(1) })} />)
    expect(screen.getByTestId('card-children-count')).toHaveAttribute('aria-label', expect.stringContaining('1 of 3 done'))
    rerender(<CardItem density="comfortable" card={makeCard({ children_rollup: rollup(2) })} />)
    expect(screen.getByTestId('card-children-count')).toHaveAttribute('aria-label', expect.stringContaining('2 of 3 done'))
    expect(screen.getByTestId('card-children-count-live')).toHaveTextContent('Children: 2 of 3 done')
  })
})

describe('CardItem — accessible name with the selection checkbox (#2468)', () => {
  it.each(['comfortable', 'standard', 'dense'] as const)(
    'does not lead the card name with "Select card" at %s density',
    (density) => {
      // The name without a checkbox is the baseline (what origin/main gave with one).
      const plain = render(<CardItem density={density} card={makeCard({ title: 'Fix login' })} />)
      const baseline = computeAccessibleName(plain.container.querySelector('[data-card-id]') as HTMLElement)
      plain.unmount()
      render(<CardItem density={density} card={makeCard({ title: 'Fix login' })} onSelect={() => {}} />)
      const root = document.querySelector('[data-card-id]') as HTMLElement
      expect(root).toHaveAttribute('role', 'group')
      expect(baseline).toContain('Fix login')
      expect(root).toHaveAccessibleName(baseline)
      expect(root).not.toHaveAccessibleName(/Select card/)
      // The checkbox keeps its own name, which is what #2466 added it for.
      expect(screen.getByRole('checkbox', { name: 'Select card Fix login' })).toBeInTheDocument()
    },
  )
})
