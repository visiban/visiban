/**
 * The commitment point's edge bar (#2931): drawn inside the separator LEFT of the commitment
 * column, on the header separator and on every lane row's separator (expanded cells, collapsed
 * lane strips, collapsed column stubs). It is aria-hidden, never takes the pointer, and sits
 * under the admin hover "+" (z-[1] vs z-[2]). BoardView's index wiring is in
 * boardViewCommitmentBar2931.test.tsx.
 */
import type React from 'react'
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import SwimlaneRow from '../components/Board/SwimlaneRow'
import ColumnSeparator from '../components/Board/ColumnSeparator'
import type { Card, Column, Swimlane } from '../types'

vi.mock('../api/boards', () => ({ updateSwimlane: vi.fn(), patchSwimlane: vi.fn(), getSwimlaneDefaultTeamAccess: vi.fn().mockResolvedValue({ members: [] }) }))
vi.mock('@dnd-kit/core', () => ({
  useDroppable: () => ({ setNodeRef: () => {}, isOver: false }),
  useDndContext: () => ({ active: null }),
}))

vi.mock('@dnd-kit/sortable', () => ({
  SortableContext: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  verticalListSortingStrategy: {},
  useSortable: () => ({ setNodeRef: () => {}, attributes: {}, listeners: {}, transform: null, transition: undefined, isDragging: false }),
}))

vi.mock('../components/Board/BoardCell', () => ({
  default: ({ column, swimlane, overlayCell, overlayLabel, currentCardId }: { column: Column; swimlane: Swimlane; overlayCell?: { value: number } | null; overlayLabel?: string; currentCardId?: number | null }) => (
    <div
      data-testid={`cell-${column.id}-${swimlane.id}`}
      data-current-card-id={String(currentCardId ?? '')}
      data-overlay-value={overlayCell ? String(overlayCell.value) : ''}
      data-overlay-label={overlayLabel ?? ''}
    >
      Cell
    </div>
  ),
}))

vi.mock('../components/Board/EditSwimlaneModal', () => ({
  default: ({ userDateFormat }: { userDateFormat?: string }) => <div data-testid="edit-swimlane-modal" data-date-format={userDateFormat}>Edit Swimlane</div>,
}))

vi.mock('../api/cards', () => ({ createCard: vi.fn() }))

const col = (id: number, position: number, extra: Partial<Column> = {}): Column => ({
  id, uid: `coluid0000${id}`, name: `Col ${id}`, position, color: '#3B82F6', wip_limit: null, weight_limit: null,
  allow_card_creation: true, is_done: false, policy: null, ...extra,
})
// 11 is a gated stage with two sub-columns (#1102): one track, one separator on its left.
const columns: Column[] = [
  col(10, 0),
  col(11, 1, { sub_columns: [{ id: 1, uid: 'sub1', position: 0, name: 'Doing' }, { id: 2, uid: 'sub2', position: 1, name: 'Review' }] }),
  col(12, 2),
]

const swimlane: Swimlane = {
  id: 20, uid: 'laneuid00001', name: 'Customer A', contact_email: '', notes: '', position: 0,
  color: '#6B7280', is_collapsed: false, created_at: '2026-01-01', wip_limit: null, weight_limit: null, limit_enforcement: null, limit_column_ids: null, health_status: null, effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null,
}

const props = () => ({
  swimlane,
  columns,
  cards: [] as Card[],
  boardId: 1,
  isAdmin: true,
  canEdit: true,
  closeEditorOnEnter: false,
  collapsedColumnIds: new Set<number>(),
  filteredCardIds: null as Set<number> | null,
  selectedCardIds: new Set<number>(),
  onToggleCardSelection: vi.fn(),
  onCardClick: vi.fn(),
  onCardAdded: vi.fn(),
  onSwimlaneUpdated: vi.fn(),
  onSwimlaneDeleted: vi.fn(),
  collapsed: false,
  onToggleCollapse: vi.fn(),
  onFocus: vi.fn(),
  onExitFocus: vi.fn(),
  isFocused: false,
})

/** The column index whose wrapper holds the bar: each column renders a `contents` wrapper of separator + cell. */
function barColumnIndex(bar: HTMLElement): number {
  const wrapper = bar.parentElement!.parentElement!
  const wrappers = Array.from(wrapper.parentElement!.children).filter((el) => el.classList.contains('contents'))
  return wrappers.indexOf(wrapper)
}

function expectBarShape(bar: HTMLElement) {
  expect(bar).toHaveAttribute('aria-hidden', 'true')
  expect(bar.className).toContain('pointer-events-none')
  expect(bar.className).toContain('absolute')
  expect(bar.className).toContain('right-0')
  expect(bar.className).toContain('w-2')
  expect(bar.className).toContain('z-[1]')
  const line = bar.firstElementChild as HTMLElement
  expect(line.className).toContain('w-0.5')
  expect(line.className).toContain('rounded-[1px]')
  expect(line.className).toContain('bg-primary')
  // Never the sub-column divider's neutral tokens, never dashed (#2931 spec).
  expect(line.className).not.toMatch(/line-boundary|line-strong|dashed/)
}

describe('SwimlaneRow commitment bar (#2931)', () => {
  it('draws nothing without a commitment separator index', () => {
    render(<SwimlaneRow {...props()} />)
    expect(screen.queryByTestId('commitment-bar')).toBeNull()
  })

  it('draws nothing when the index is null', () => {
    render(<SwimlaneRow {...props()} commitmentSepIndex={null} />)
    expect(screen.queryByTestId('commitment-bar')).toBeNull()
  })

  it('draws one bar, in the separator left of the commitment column of an expanded lane', () => {
    render(<SwimlaneRow {...props()} commitmentSepIndex={2} />)
    const bars = screen.getAllByTestId('commitment-bar')
    expect(bars).toHaveLength(1)
    expectBarShape(bars[0])
    expect(barColumnIndex(bars[0])).toBe(2)
    // The separator holds it; the cell after the separator is the commitment column's.
    expect(bars[0].parentElement!.nextElementSibling).toHaveAttribute('data-testid', 'cell-12-20')
  })

  it('draws the first column\'s bar in the outer gutter separator (index 0), with no special case', () => {
    render(<SwimlaneRow {...props()} commitmentSepIndex={0} />)
    const bars = screen.getAllByTestId('commitment-bar')
    expect(bars).toHaveLength(1)
    expect(barColumnIndex(bars[0])).toBe(0)
    expect(bars[0].parentElement!.nextElementSibling).toHaveAttribute('data-testid', 'cell-10-20')
  })

  it('a gated stage gets one bar at its outer left edge, never between its sub-columns', () => {
    render(<SwimlaneRow {...props()} collapsed commitmentSepIndex={1} />)
    const bars = screen.getAllByTestId('commitment-bar')
    expect(bars).toHaveLength(1)
    expect(bars[0].parentElement!.nextElementSibling).toHaveAttribute('data-testid', 'swimlane-strip-cell-11')
    // The dashed sub-column divider stays inside the stage and carries no bar.
    const divider = screen.getByTestId('swimlane-strip-sub-divider')
    expect(divider.querySelector('[data-testid="commitment-bar"]')).toBeNull()
  })

  it('draws the bar on a collapsed lane strip', () => {
    render(<SwimlaneRow {...props()} collapsed commitmentSepIndex={2} />)
    const bars = screen.getAllByTestId('commitment-bar')
    expect(bars).toHaveLength(1)
    expect(bars[0].parentElement!.nextElementSibling).toHaveAttribute('data-testid', 'swimlane-strip-cell-12')
  })

  it('draws the bar left of a collapsed column stub', () => {
    render(<SwimlaneRow {...props()} collapsedColumnIds={new Set([12])} commitmentSepIndex={2} />)
    const bars = screen.getAllByTestId('commitment-bar')
    expect(bars).toHaveLength(1)
    expect(barColumnIndex(bars[0])).toBe(2)
    expect(screen.queryByTestId('cell-12-20')).toBeNull()
  })

  it('raises the admin hover "+" above the bar (z-[2] over z-[1])', () => {
    render(<SwimlaneRow {...props()} commitmentSepIndex={1} hoveredSepIndex={1} onInsertColumn={vi.fn()} />)
    const bar = screen.getByTestId('commitment-bar')
    const plus = bar.parentElement!.querySelector('.z-\\[2\\]') as HTMLElement
    expect(plus).not.toBeNull()
    expect(plus.textContent).toBe('+')
    expect(plus.className).toContain('pointer-events-none')
  })

  it('a press on the bar still reaches its separator, which inserts a column', () => {
    const onInsertColumn = vi.fn()
    render(<SwimlaneRow {...props()} commitmentSepIndex={2} onInsertColumn={onInsertColumn} />)
    const bar = screen.getByTestId('commitment-bar')
    fireEvent.mouseDown(bar, { clientX: 50 })
    fireEvent.mouseUp(window, { clientX: 50 })
    expect(onInsertColumn).toHaveBeenCalledWith(12, expect.objectContaining({ anchor: expect.any(HTMLElement) }))
  })
})

describe('ColumnSeparator commitment bar (#2931)', () => {
  const base = { isAdmin: true, onOpenAdd: vi.fn(), sepIndex: 1, hoveredSepIndex: null, onSepHoverChange: vi.fn() }

  it('draws no bar by default', () => {
    render(<ColumnSeparator {...base} />)
    expect(screen.queryByTestId('commitment-bar')).toBeNull()
  })

  it('draws the bar inside the separator when commitment is set', () => {
    const { container } = render(<ColumnSeparator {...base} commitment />)
    const bar = screen.getByTestId('commitment-bar')
    expectBarShape(bar)
    expect(bar.parentElement).toBe(container.firstElementChild)
  })

  it('a press on the bar still resizes the column to the left', () => {
    const setWidth = vi.fn()
    render(<ColumnSeparator {...base} commitment currentWidth={200} setWidth={setWidth} />)
    fireEvent.mouseDown(screen.getByTestId('commitment-bar'), { clientX: 100 })
    fireEvent.mouseMove(window, { clientX: 130 })
    fireEvent.mouseUp(window)
    expect(setWidth).toHaveBeenLastCalledWith(230)
  })

  it('raises the admin hover "+" above the bar', () => {
    const { container } = render(<ColumnSeparator {...base} commitment hoveredSepIndex={1} />)
    const plus = (container.firstElementChild as HTMLElement).querySelector('.z-\\[2\\]') as HTMLElement
    expect(plus).not.toBeNull()
    expect(plus.textContent).toBe('+')
  })
})
