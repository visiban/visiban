import type React from 'react'
import { useState } from 'react'
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, within, cleanup, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import SwimlaneRow, { type LaneBandReport } from '../components/Board/SwimlaneRow'
import { laneSortOptions, laneSortBandValue } from '../utils/laneSort'
import { EscapeLowerHandlers } from './escapeSelectionProbe'
import type { Card, Column, CustomFieldDefinition, Swimlane, SwimlaneCustomFieldDefinition } from '../types'
import { cellKey } from '../gridOverlays/types'
import { encodeOverlayLevel } from '../gridOverlays/scale'

vi.mock('../api/boards', () => ({ updateSwimlane: vi.fn(), patchSwimlane: vi.fn(), getSwimlaneDefaultTeamAccess: vi.fn().mockResolvedValue({ members: [] }) }))
import { updateSwimlane } from '../api/boards'
import { findFilledAlert, filledAlert, filledAlerts } from "./findAlert";
vi.mock('@dnd-kit/core', () => ({
  useDroppable: () => ({ setNodeRef: () => {}, isOver: false }),
}))

vi.mock('@dnd-kit/sortable', () => ({
  SortableContext: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  verticalListSortingStrategy: {},
  useSortable: () => ({ setNodeRef: () => {}, attributes: {}, listeners: {}, transform: null, transition: undefined, isDragging: false }),
}))

vi.mock('../components/Board/BoardCell', () => ({
  default: ({ column, swimlane, overlayCell, overlayLabel, currentCardId, canModifyOthers }: { canModifyOthers?: boolean; column: Column; swimlane: Swimlane; overlayCell?: { value: number } | null; overlayLabel?: string; currentCardId?: number | null }) => (
    <div
      data-testid={`cell-${column.id}-${swimlane.id}`}
      data-current-card-id={String(currentCardId ?? '')}
      data-overlay-value={overlayCell ? String(overlayCell.value) : ''}
      data-overlay-label={overlayLabel ?? ''}
      data-can-modify-others={String(canModifyOthers ?? false)}
    >
      Cell
    </div>
  ),
}))

vi.mock('../components/Board/EditSwimlaneModal', () => ({
  default: ({ userDateFormat }: { userDateFormat?: string }) => <div data-testid="edit-swimlane-modal" data-date-format={userDateFormat}>Edit Swimlane</div>,
}))

vi.mock('../api/cards', () => ({ createCard: vi.fn() }))

const columns: Column[] = [
  { id: 10, uid: 'coluid000001', name: 'To Do', position: 0, color: '#3B82F6', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null },
  { id: 11, uid: 'coluid000002', name: 'Done', position: 1, color: '#10B981', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null },
]

const swimlane: Swimlane = {
  id: 20, uid: 'laneuid00001', name: 'Customer A', contact_email: 'a@test.com', notes: '', position: 0,
  color: '#6B7280', is_collapsed: false, created_at: '2026-01-01', wip_limit: null, weight_limit: null, limit_enforcement: null, limit_column_ids: null, health_status: null, effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null,
}

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 1, uid: 'carduid00001', column: 10, swimlane: 20, title: 'Test Card', description: '',
    priority: 'medium', assignee: null, labels: [], due_date: null, weight: 1,
    position: 0, created_by: { id: 1, username: "user1", display_name: "User 1", avatar_url: "" }, created_at: '', updated_at: '',
    last_moved_at: null, attachment_count: 0, checklist_total: 0, checklist_done: 0, is_stale: false, archived_at: null,
    version: 1,
    custom_field_values: [],
    blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    ...overrides,
  }
}

// collapsed/onToggleCollapse/onFocus/isFocused are now controlled props (Step 2 of #340).
// #2926 / #2940: Band fields that fit and the rollup are on the band; overflow Band fields, Details
// fields, the calm limit line, the team row and the contact email live in the Details panel under
// the band, so these tests open it first.
function renderOpen(ui: React.ReactElement) {
  const result = render(ui)
  const toggle = screen.queryByTestId('swimlane-fields-toggle')
  if (toggle?.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle)
  return result
}

const defaultProps = () => ({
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

async function openEdit() {
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Actions for swimlane "Customer A"' }))
  await user.click(screen.getByRole('menuitem', { name: 'Edit swimlane…' }))
}

describe('SwimlaneRow', () => {
  // #2885 — the dragged lane's old-slot outline comes from one prop, and only that lane has it.
  it('draws the old-slot outline and chip only with a laneDragCue', () => {
    const { rerender } = render(<SwimlaneRow {...defaultProps()} />)
    expect(screen.queryByTestId('lane-old-slot')).toBeNull()
    rerender(<SwimlaneRow {...defaultProps()} laneDragCue={{ was: 'Was 3rd' }} />)
    const outline = screen.getByTestId('lane-old-slot')
    expect(outline).toHaveAttribute('aria-hidden', 'true')
    expect(outline.className).toContain('pointer-events-none')
    expect(outline).toHaveTextContent('Was 3rd')
    expect(outline.querySelector('.border-dashed')).not.toBeNull()
  })

  it('the lane name tooltip takes the pointer and keeps its presses from the band (#3452)', () => {
    const [onClick, onDoubleClick] = [vi.fn(), vi.fn()]
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events -- a spy standing in for the band's parent
    render(<div onClick={onClick} onDoubleClick={onDoubleClick}><SwimlaneRow {...defaultProps()} /></div>)
    fireEvent.focus(screen.getByTitle('Customer A (click to rename)'))
    const tip = screen.getByTestId('swimlane-name-tooltip')
    expect(tip.className).not.toContain('pointer-events-none')
    fireEvent.pointerDown(tip)
    // A prevented mousedown keeps focus on the name, whose blur would close the box.
    expect(fireEvent.mouseDown(tip)).toBe(false)
    fireEvent.click(tip)
    fireEvent.doubleClick(tip)
    expect(screen.getByTestId('swimlane-name-tooltip')).toBe(tip)
    expect(onClick).not.toHaveBeenCalled()
    expect(onDoubleClick).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('a touch press on the lane name tooltip closes it, a mouse press does not (#3452)', () => {
    render(<SwimlaneRow {...defaultProps()} />)
    fireEvent.focus(screen.getByTitle('Customer A (click to rename)'))
    const tip = screen.getByTestId('swimlane-name-tooltip')
    fireEvent.pointerDown(tip, { pointerType: 'mouse' })
    expect(tip).toBeInTheDocument()
    fireEvent.pointerDown(tip, { pointerType: 'touch' })
    expect(screen.queryByTestId('swimlane-name-tooltip')).toBeNull()
  })

  it('renders swimlane name', () => {
    render(<SwimlaneRow {...defaultProps()} />)
    expect(screen.getByText('Customer A')).toBeInTheDocument()
  })

  // #2271: the left label panel is gone. The band spans the grid, is tinted with the lane
  // color, and forwards currentCardId to the cells.
  it('renders a full-width band tinted with the lane color and no left label panel', () => {
    const { container } = render(<SwimlaneRow {...defaultProps()} currentCardId={7} />)
    const band = screen.getByTestId('swimlane-band')
    expect(band.className).toContain('mx-4')
    expect(band.style.backgroundColor).not.toBe('')
    expect(screen.getByTestId('swimlane-color-square')).toHaveStyle({ backgroundColor: '#6B7280' })
    expect(container.querySelector('[data-lane-label]')).toBeNull()
    expect(container.querySelector('.border-l-4')).toBeNull()
    expect(container.querySelector('[data-current-card-id="7"]')).not.toBeNull()
  })

  // #2926 round 2: the non-admin name is a tab stop (it opens the name tooltip), so it must draw a
  // focus ring (focus:, never focus-visible:); the admin name is a rename button with its own ring.
  it('the focusable non-admin lane name draws a focus ring; the admin span does not add a second one', () => {
    render(<SwimlaneRow {...defaultProps()} isAdmin={false} />)
    const name = screen.getByTestId('swimlane-name')
    expect(name).toHaveAttribute('tabindex', '0')
    for (const c of ['focus:outline-none', 'focus:ring-2', 'focus:ring-primary-emphasis', 'rounded', 'p-0.5', '-m-0.5']) expect(name).toHaveClass(c)
    expect(name.className).not.toContain('focus-visible:')
    cleanup()
    render(<SwimlaneRow {...defaultProps()} isAdmin />)
    const adminName = screen.getByTestId('swimlane-name')
    expect(adminName).not.toHaveAttribute('tabindex')
    expect(adminName).not.toHaveClass('focus:ring-2')
    expect(adminName.querySelector('button')).toHaveClass('focus:ring-2')
  })

  it('shows the name at 15px semibold and no card count (#2328: the band ends at the rollup)', () => {
    render(<SwimlaneRow {...defaultProps()} cards={[makeCard({ id: 1 }), makeCard({ id: 2 })]} />)
    expect(screen.getByTestId('swimlane-name').className).toContain('text-[15px]')
    expect(screen.getByTestId('swimlane-name').className).toContain('font-semibold')
    expect(screen.queryByTestId('swimlane-card-count')).toBeNull()
    // No "N cards" text anywhere in the band, expanded or collapsed.
    expect(screen.getByTestId('swimlane-band')).not.toHaveTextContent(/\d+ cards?\b/)
    cleanup()
    render(<SwimlaneRow {...defaultProps()} collapsed cards={[makeCard({ id: 1 }), makeCard({ id: 2 })]} />)
    expect(screen.queryByTestId('swimlane-card-count')).toBeNull()
    expect(screen.getByTestId('swimlane-band')).not.toHaveTextContent(/\d+ cards?\b/)
  })

  it('tags a collapsed column cell, expanded or strip, so the collapse fade reaches it (#1219)', () => {
    for (const laneCollapsed of [false, true]) {
      const { container } = render(<SwimlaneRow {...defaultProps()} collapsed={laneCollapsed} collapsedColumnIds={new Set([columns[0].id])} />)
      expect(container.querySelector(`[data-motion-column="${columns[0].id}"]`)).not.toBeNull()
      cleanup()
    }
  })

  it('tints the overflow trigger while its menu is open (#2353)', async () => {
    const user = userEvent.setup()
    render(<SwimlaneRow {...defaultProps()} isAdmin />)
    const trigger = screen.getByRole('button', { name: 'Actions for swimlane "Customer A"' })
    expect(trigger.className).not.toContain('bg-info/10')
    await user.click(trigger)
    expect(trigger.className).toContain('text-info-on-tint')
    expect(trigger.className).toContain('bg-info/10')
  })

  it('keeps the band controls on demand: hidden until hover or focus, shown without hover (#2335)', () => {
    render(<SwimlaneRow {...defaultProps()} isAdmin />)
    const menuWrap = screen.getByRole('button', { name: 'Actions for swimlane "Customer A"' }).parentElement!.parentElement!
    expect(menuWrap.className).toContain('opacity-0')
    expect(menuWrap.className).toContain('group-hover:opacity-100')
    expect(menuWrap.className).toContain('focus-within:opacity-100')
    const focusBtn = screen.getByRole('button', { name: /^Focus on / })
    expect(focusBtn.className).toContain('opacity-0')
    expect(focusBtn.className).toContain('focus:opacity-100')
    expect(focusBtn.className).toContain('min-w-6')
    expect(focusBtn.className).toContain('min-h-6')
    // No hover on a touch device: every on-demand control is shown there.
    // The reorder handle is always visible (#2701): never a hover reveal.
    expect(screen.getByRole('button', { name: 'Reorder Customer A' }).className).not.toContain('opacity-0')
    for (const el of [menuWrap, focusBtn]) {
      expect(el.className).toContain('[@media(hover:none)]:opacity-100')
    }
  })

  it('shows overdue and stale counts as text and omits them at zero', () => {
    const past = '2020-01-01'
    const props = defaultProps()
    props.cards = [makeCard({ id: 1, due_date: past }), makeCard({ id: 2, due_date: past }), makeCard({ id: 3, is_stale: true }), makeCard({ id: 4 })]
    const { rerender } = render(<SwimlaneRow {...props} />)
    expect(screen.getByTestId('swimlane-overdue-count')).toHaveTextContent('2 overdue')
    expect(screen.getByTestId('swimlane-stale-count')).toHaveTextContent('1 stale')
    rerender(<SwimlaneRow {...props} cards={[makeCard({ id: 4 })]} />)
    expect(screen.queryByTestId('swimlane-overdue-count')).toBeNull()
    expect(screen.queryByTestId('swimlane-stale-count')).toBeNull()
  })

  it('counts a stale card that is also overdue under both (#3708)', () => {
    const props = defaultProps()
    props.cards = [makeCard({ id: 1, due_date: '2020-01-01', is_stale: true }), makeCard({ id: 2, is_stale: true })]
    render(<SwimlaneRow {...props} />)
    expect(screen.getByTestId('swimlane-overdue-count')).toHaveTextContent('1 overdue')
    expect(screen.getByTestId('swimlane-stale-count')).toHaveTextContent('2 stale')
  })

  it('does not count a stale card in a done column as stale', () => {
    const props = defaultProps()
    props.columns = [columns[0], { ...columns[1], is_done: true }]
    props.cards = [makeCard({ id: 1, column: 11, is_stale: true })]
    render(<SwimlaneRow {...props} />)
    expect(screen.queryByTestId('swimlane-stale-count')).toBeNull()
  })

  // #2300: the cells row uses the board's shared template; #2305: the band is pinned left
  // and capped to the visible width so its stats stay on screen while the grid scrolls.
  it('lays the cells out on the shared grid template it is given', () => {
    const tpl = '16px minmax(0, 1fr) 8px 40px 16px'
    render(<SwimlaneRow {...defaultProps()} gridTemplate={tpl} collapsed />)
    const strip = screen.getByTestId('swimlane-collapsed-strip')
    expect(strip.className).toContain('grid')
    expect(strip.style.gridTemplateColumns).toBe(tpl)
  })

  it('builds a template from its columns when none is passed', () => {
    render(<SwimlaneRow {...defaultProps()} collapsed />)
    const strip = screen.getByTestId('swimlane-collapsed-strip')
    expect(strip.style.gridTemplateColumns).toBe(`16px ${columns.map(() => 'minmax(0, 1fr)').join(' 8px ')} 16px`)
    // A strip cell fills its track rather than carrying a pixel width.
    expect(screen.getByTestId(`swimlane-strip-cell-${columns[0].id}`).style.width).toBe('')
  })

  it('pins the band to the left edge and caps it to the visible board width (#2305)', () => {
    render(<SwimlaneRow {...defaultProps()} />)
    const band = screen.getByTestId('swimlane-band')
    expect(band.className).toContain('sticky')
    expect(band.className).toContain('left-4')
    expect(band.getAttribute('style')).toContain('max-width: calc(var(--board-view-w, 100%) - 32px)')
    // The stats live inside the pinned band, so they move with it.
    expect(within(band).getByTestId('swimlane-band-stats')).toBeInTheDocument()
  })

  it('inserts a column from a cell separator on release, and not for a non-admin (#2300)', () => {
    const onInsertColumn = vi.fn()
    const { container, unmount } = render(<SwimlaneRow {...defaultProps()} onInsertColumn={onInsertColumn} />)
    const sep = container.querySelector('.cursor-pointer.select-none') as HTMLElement
    expect(container.querySelector('.cursor-col-resize')).toBeNull()
    fireEvent.mouseDown(sep, { clientX: 10 })
    expect(onInsertColumn).not.toHaveBeenCalled()
    fireEvent.mouseUp(window)
    expect(onInsertColumn).toHaveBeenCalledWith(columns[0].id, expect.objectContaining({ anchor: expect.any(HTMLElement) }))
    fireEvent.mouseUp(window)
    expect(onInsertColumn).toHaveBeenCalledTimes(1)
    // A drag past 4px is not a click (same gesture as the header separator).
    fireEvent.mouseDown(sep, { clientX: 10 })
    fireEvent.mouseMove(window, { clientX: 40 })
    fireEvent.mouseUp(window)
    expect(onInsertColumn).toHaveBeenCalledTimes(1)
    unmount()
    const { container: c2 } = render(<SwimlaneRow {...defaultProps()} isAdmin={false} onInsertColumn={onInsertColumn} />)
    expect(c2.querySelector('.cursor-pointer.select-none')).toBeNull()
  })

  // #1990 kept under #2300: a lane separator drag resizes the column to its left,
  // the same gesture (and the same saved width) as the header separator.
  it('resizes the column left of a cell separator on drag, and inserts on a tiny drag (#1990, #2300)', () => {
    const onInsertColumn = vi.fn()
    const setColumnWidth = vi.fn()
    const colWidths = new Map([[columns[0].id, 300]])
    const { container } = render(
      <SwimlaneRow {...defaultProps()} onInsertColumn={onInsertColumn} colWidths={colWidths} setColumnWidth={setColumnWidth} />,
    )
    // The first separator has nothing to its left: insert only.
    expect(container.querySelectorAll('.cursor-pointer.select-none')).toHaveLength(1)
    const sep = container.querySelector('.cursor-col-resize') as HTMLElement
    expect(sep).not.toBeNull()
    fireEvent.mouseDown(sep, { clientX: 100 })
    fireEvent.mouseMove(window, { clientX: 140 })
    fireEvent.mouseUp(window)
    // Unmeasured track (jsdom): the drag adds to the saved width.
    expect(setColumnWidth).toHaveBeenLastCalledWith(columns[0].id, 340)
    expect(onInsertColumn).not.toHaveBeenCalled()
    setColumnWidth.mockClear()
    fireEvent.mouseDown(sep, { clientX: 100 })
    fireEvent.mouseMove(window, { clientX: 102 })
    fireEvent.mouseUp(window)
    expect(setColumnWidth).not.toHaveBeenCalled()
    expect(onInsertColumn).toHaveBeenCalledWith(columns[1].id, expect.objectContaining({ anchor: expect.any(HTMLElement) }))
  })

  it('does not resize a collapsed column from a lane separator: it is a 40px stub (#2300)', () => {
    const { container } = render(
      <SwimlaneRow {...defaultProps()} collapsedColumnIds={new Set([columns[0].id])} colWidths={new Map()} setColumnWidth={vi.fn()} />,
    )
    expect(container.querySelector('.cursor-col-resize')).toBeNull()
  })

  it('has no tint styles when the lane has no color', () => {
    render(<SwimlaneRow {...defaultProps()} swimlane={{ ...swimlane, color: '' }} />)
    expect(screen.getByTestId('swimlane-band').className).toContain('bg-surface')
    expect(screen.queryByTestId('swimlane-color-square')).toBeNull()
  })

  it('hides the hover "+" in the column separator from assistive tech (#2012)', () => {
    render(<SwimlaneRow {...defaultProps()} onInsertColumn={vi.fn()} hoveredSepIndex={1} />)
    const glyph = screen.getByText('+')
    expect(glyph).toHaveAttribute('aria-hidden', 'true')
  })

  it('renders swimlane contact email', () => {
    renderOpen(<SwimlaneRow {...defaultProps()} />)
    expect(screen.getByText('a@test.com')).toBeInTheDocument()
  })

  it('renders BoardCell for each column', () => {
    render(<SwimlaneRow {...defaultProps()} />)
    expect(screen.getByTestId('cell-10-20')).toBeInTheDocument()
    expect(screen.getByTestId('cell-11-20')).toBeInTheDocument()
  })

  it('renders collapse toggle button', () => {
    render(<SwimlaneRow {...defaultProps()} />)
    expect(screen.getByTitle('Collapse Customer A')).toBeInTheDocument()
  })

  it('collapse button calls onToggleCollapse (controlled — no internal state)', async () => {
    const props = defaultProps()
    render(<SwimlaneRow {...props} />)
    await userEvent.setup().click(screen.getByTitle('Collapse Customer A'))
    expect(props.onToggleCollapse).toHaveBeenCalledTimes(1)
  })

  it('collapsed=true shows compact count (controlled prop)', () => {
    const props = defaultProps()
    props.cards = [makeCard({ id: 1, column: 10 }), makeCard({ id: 2, column: 10 })]
    props.collapsed = true
    render(<SwimlaneRow {...props} />)
    expect(screen.getByText('2')).toBeInTheDocument()
  })

  it('collapsed=true hides contact email', () => {
    const props = defaultProps()
    props.collapsed = true
    render(<SwimlaneRow {...props} />)
    expect(screen.queryByText('a@test.com')).not.toBeInTheDocument()
  })

  it('collapsed=true keeps the edit button (#2271)', () => {
    const props = defaultProps()
    props.collapsed = true
    render(<SwimlaneRow {...props} />)
    expect(screen.getByRole('button', { name: 'Actions for swimlane "Customer A"' })).toBeInTheDocument()
  })

  it('collapsed=true shows nothing for empty cells', () => {
    const props = defaultProps()
    props.cards = []
    props.collapsed = true
    render(<SwimlaneRow {...props} />)
    expect(screen.queryByText('0')).not.toBeInTheDocument()
  })

  it('shows edit button for admin', () => {
    render(<SwimlaneRow {...defaultProps()} />)
    expect(screen.getByRole('button', { name: 'Actions for swimlane "Customer A"' })).toBeInTheDocument()
  })

  it('keeps the edit button on a collapsed lane, and a double-click on a control does not open the modal', async () => {
    const props = defaultProps()
    props.collapsed = true
    render(<SwimlaneRow {...props} />)
    expect(screen.getByRole('button', { name: 'Actions for swimlane "Customer A"' })).toBeInTheDocument()
    await userEvent.setup().dblClick(screen.getByTitle('Expand Customer A'))
    expect(screen.queryByTestId('edit-swimlane-modal')).not.toBeInTheDocument()
  })

  it('hides the admin items for a non-admin (#2763: the menu itself stays)', async () => {
    const props = defaultProps()
    props.isAdmin = false
    render(<SwimlaneRow {...props} />)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Actions for swimlane "Customer A"' }))
    expect(screen.queryByRole('menuitem', { name: 'Edit swimlane…' })).not.toBeInTheDocument()
  })

  it('shows card count for collapsed columns', () => {
    const props = defaultProps()
    props.collapsedColumnIds = new Set([10])
    props.cards = [makeCard({ id: 1, column: 10 })]
    render(<SwimlaneRow {...props} />)
    // Collapsed column should show count instead of BoardCell
    expect(screen.queryByTestId('cell-10-20')).not.toBeInTheDocument()
    expect(screen.getByText('1')).toBeInTheDocument()
  })

  it('clicking edit shows EditSwimlaneModal', async () => {
    render(<SwimlaneRow {...defaultProps()} />)
    await openEdit()
    expect(screen.getByTestId('edit-swimlane-modal')).toBeInTheDocument()
  })

  it('passes userDateFormat through to EditSwimlaneModal (#1993)', async () => {
    render(<SwimlaneRow {...defaultProps()} userDateFormat="DD/MM/YYYY" />)
    await openEdit()
    expect(screen.getByTestId('edit-swimlane-modal')).toHaveAttribute('data-date-format', 'DD/MM/YYYY')
  })

  it('collapsed=true shows card count pill for non-empty cells', () => {
    const props = defaultProps()
    props.cards = [makeCard({ id: 1, column: 10 }), makeCard({ id: 2, column: 10 })]
    props.collapsed = true
    render(<SwimlaneRow {...props} />)
    expect(screen.getByText('2')).toBeInTheDocument()
  })

  it('collapsed=true counts only filter matches in the strip cell', () => {
    const props = defaultProps()
    const [a, b] = [makeCard({ id: 1, column: 10 }), makeCard({ id: 2, column: 10 })]
    props.cards = [a, b]
    props.filteredCardIds = new Set([a.id])
    props.collapsed = true
    render(<SwimlaneRow {...props} />)
    const cell = screen.getByTestId('swimlane-strip-cell-10')
    expect(within(cell).getByText('1', { selector: '[aria-hidden="true"]' })).toBeInTheDocument()
    expect(cell.querySelectorAll('[data-status]')).toHaveLength(1)
  })

  it('collapsed=true match cell pulses with a reduced-motion opt-out (#199)', () => {
    const props = defaultProps()
    const card = makeCard({ id: 1, column: 10 })
    props.cards = [card]
    props.filteredCardIds = new Set([card.id])
    props.collapsed = true
    render(<SwimlaneRow {...props} />)
    expect(screen.getByTestId('swimlane-strip-cell-10')).toHaveClass('animate-pulse', 'motion-reduce:animate-none')
  })

  it('renders focus icon button with tooltip when not focused', () => {
    render(<SwimlaneRow {...defaultProps()} />)
    expect(screen.getByTitle('Focus on Customer A')).toBeInTheDocument()
  })

  it('focus button has an accessible name that does not depend on title alone', () => {
    render(<SwimlaneRow {...defaultProps()} />)
    // title alone is not a reliable accessible name (Firefox/VoiceOver skip it); assert the
    // attribute directly since aria-label and title share the same text here, so getByRole's
    // computed-name resolution would pass via the title fallback even without aria-label
    expect(screen.getByTitle('Focus on Customer A')).toHaveAttribute('aria-label', 'Focus on Customer A')
  })

  it('isFocused=true keeps the focus button accessible name stable (aria-pressed carries state)', () => {
    const props = defaultProps()
    props.isFocused = true
    render(<SwimlaneRow {...props} />)
    // assert the attribute directly — aria-label and title share the same text here, so
    // getByRole's computed-name resolution would pass via the title fallback regardless
    expect(screen.getByTitle('Exit focus')).toHaveAttribute('aria-label', 'Focus on Customer A')
    expect(screen.getByRole('button', { name: 'Focus on Customer A' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('clicking focus button calls onFocus with swimlane id when not focused', async () => {
    const props = defaultProps()
    render(<SwimlaneRow {...props} />)
    await userEvent.setup().click(screen.getByTitle('Focus on Customer A'))
    expect(props.onFocus).toHaveBeenCalledWith(20)
    expect(props.onExitFocus).not.toHaveBeenCalled()
  })

  it('isFocused=true renders focus icon with blue color class and updated title', () => {
    const props = defaultProps()
    props.isFocused = true
    render(<SwimlaneRow {...props} />)
    const btn = screen.getByTitle('Exit focus')
    expect(btn.className).toContain('text-info')
  })

  it('isFocused=true sets aria-pressed=true on focus button', () => {
    const props = defaultProps()
    props.isFocused = true
    render(<SwimlaneRow {...props} />)
    const btn = screen.getByTitle('Exit focus')
    expect(btn).toHaveAttribute('aria-pressed', 'true')
    // Non-color active cue (#2188): the underline bar, not the text-info tint alone.
    expect(within(btn).getByTestId('active-underline')).toBeInTheDocument()
  })

  it('aria-pressed=false when not focused', () => {
    render(<SwimlaneRow {...defaultProps()} />)
    const btn = screen.getByTitle('Focus on Customer A')
    expect(btn).toHaveAttribute('aria-pressed', 'false')
    expect(within(btn).queryByTestId('active-underline')).not.toBeInTheDocument()
  })

  it('clicking focused crosshair calls onExitFocus, not onFocus', async () => {
    const props = defaultProps()
    props.isFocused = true
    render(<SwimlaneRow {...props} />)
    await userEvent.setup().click(screen.getByTitle('Exit focus'))
    expect(props.onExitFocus).toHaveBeenCalled()
    expect(props.onFocus).not.toHaveBeenCalled()
  })

  it('collapse button has aria-expanded=true when not collapsed', () => {
    render(<SwimlaneRow {...defaultProps()} />)
    const btn = screen.getByTitle('Collapse Customer A')
    expect(btn).toHaveAttribute('aria-expanded', 'true')
    expect(btn.querySelector('svg')).not.toHaveClass('-rotate-90')
    expect(within(btn).queryByTestId('active-underline')).not.toBeInTheDocument()
  })

  it('collapse button has aria-expanded=false and a turned chevron when collapsed', () => {
    const props = defaultProps()
    props.collapsed = true
    render(<SwimlaneRow {...props} />)
    const btn = screen.getByTitle('Expand Customer A')
    expect(btn).toHaveAttribute('aria-expanded', 'false')
    expect(btn.querySelector('svg')).toHaveClass('-rotate-90')
    expect(within(btn).getByTestId('active-underline')).toBeInTheDocument()
  })

  it('collapse button title reflects collapsed state', () => {
    render(<SwimlaneRow {...defaultProps()} />)
    expect(screen.getByTitle('Collapse Customer A')).toBeInTheDocument()
  })

  it('collapse button title reflects expanded state when collapsed=true', () => {
    const props = defaultProps()
    props.collapsed = true
    render(<SwimlaneRow {...props} />)
    expect(screen.getByTitle('Expand Customer A')).toBeInTheDocument()
  })

  it('calls onHoverEnter on mouseenter', () => {
    const props = defaultProps()
    const onHoverEnter = vi.fn()
    const onHoverLeave = vi.fn()
    const { container } = render(<SwimlaneRow {...props} onHoverEnter={onHoverEnter} onHoverLeave={onHoverLeave} />)
    const row = container.querySelector('[data-swimlane-id]') as HTMLElement
    fireEvent.mouseEnter(row)
    expect(onHoverEnter).toHaveBeenCalled()
  })

  it('calls onHoverLeave on mouseleave', () => {
    const props = defaultProps()
    const onHoverEnter = vi.fn()
    const onHoverLeave = vi.fn()
    const { container } = render(<SwimlaneRow {...props} onHoverEnter={onHoverEnter} onHoverLeave={onHoverLeave} />)
    const row = container.querySelector('[data-swimlane-id]') as HTMLElement
    fireEvent.mouseEnter(row)
    fireEvent.mouseLeave(row)
    expect(onHoverLeave).toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// Grid overlay plumbing (#1147)
// ---------------------------------------------------------------------------

describe('SwimlaneRow — grid overlay lookup (#1147)', () => {
  const overlayCells = () =>
    new Map([
      [cellKey(10, 20), { value: 3, label: '3 cards', display: '3', encoding: encodeOverlayLevel(4) }],
    ])

  it('hands each cell its own value and nothing to the cells with none', () => {
    render(<SwimlaneRow {...defaultProps()} overlayCells={overlayCells()} overlayLabel="Card count" />)
    expect(screen.getByTestId('cell-10-20')).toHaveAttribute('data-overlay-value', '3')
    expect(screen.getByTestId('cell-10-20')).toHaveAttribute('data-overlay-label', 'Card count')
    // Column 11 has no entry in the map — the cell renders untouched.
    expect(screen.getByTestId('cell-11-20')).toHaveAttribute('data-overlay-value', '')
  })

  it('passes nothing at all when no overlay is active', () => {
    render(<SwimlaneRow {...defaultProps()} />)
    expect(screen.getByTestId('cell-10-20')).toHaveAttribute('data-overlay-value', '')
    expect(screen.getByTestId('cell-10-20')).toHaveAttribute('data-overlay-label', '')
  })

  it('leaves a collapsed column as its count stub, with no BoardCell to shade', () => {
    render(
      <SwimlaneRow
        {...defaultProps()}
        cards={[makeCard({ id: 1, column: 10 })]}
        collapsedColumnIds={new Set([10])}
        overlayCells={overlayCells()}
        overlayLabel="Card count"
      />,
    )
    expect(screen.queryByTestId('cell-10-20')).not.toBeInTheDocument()
  })
})

describe('SwimlaneRow — keyboard rename (#1376)', () => {
  it('admin name is a button; Enter starts inline rename', async () => {
    const user = userEvent.setup()
    render(<SwimlaneRow {...defaultProps()} />)
    const nameBtn = screen.getByRole('button', { name: 'Customer A' })
    nameBtn.focus()
    await user.keyboard('{Enter}')
    expect(screen.getByDisplayValue('Customer A')).toBeInTheDocument()
  })

  it('non-admin name is plain text, not a button', () => {
    render(<SwimlaneRow {...defaultProps()} isAdmin={false} />)
    expect(screen.queryByRole('button', { name: 'Customer A' })).not.toBeInTheDocument()
    expect(screen.getByText('Customer A')).toBeInTheDocument()
  })
})

describe('SwimlaneRow — row limit state (#1150)', () => {
  const cardsIn = (n: number, weight = 1, column = 10) =>
    Array.from({ length: n }, (_, i) => makeCard({ id: 100 + i, uid: `c${i}`, column, weight }))
  const stat = () => screen.queryByTestId('swimlane-limit-stat')
  const limited = (overrides: Partial<Swimlane>) => ({ ...swimlane, ...overrides })

  it('shows nothing for a row without limits', () => {
    render(<SwimlaneRow {...defaultProps()} cards={cardsIn(3)} />)
    expect(stat()).toBeNull()
  })

  it('under: calm WIP n / limit in the foreground tone, no accent (#2275)', () => {
    const { container } = renderOpen(<SwimlaneRow {...defaultProps()} swimlane={limited({ wip_limit: 6 })} cards={cardsIn(4)} />)
    expect(stat()).toHaveTextContent(/^WIP 4 \/ 6$/)
    expect(stat()!.className).toContain('text-fg')
    expect(stat()!.className).not.toContain('text-warning')
    expect(container.querySelector('.bg-danger-emphasis.h-0\\.5')).toBeNull()
  })

  it('at: says "at limit" in text, not color alone, when the board opts in', () => {
    renderOpen(<SwimlaneRow {...defaultProps()} showWipAtLimit swimlane={limited({ wip_limit: 5 })} cards={cardsIn(5)} />)
    expect(stat()).toHaveTextContent('WIP 5 / 5 · at limit')
    expect(stat()!.className).toContain('text-fg')
  })

  it('at, with the board opt-in off (the default): reads like under, as the column header does', () => {
    renderOpen(<SwimlaneRow {...defaultProps()} swimlane={limited({ wip_limit: 5 })} cards={cardsIn(5)} />)
    expect(stat()).toHaveTextContent(/^WIP 5 \/ 5$/)
    expect(stat()).not.toHaveTextContent('at limit')
  })

  it('over WIP: "WIP n / limit over" in warning text, no accent strip; ⛔ when hard (#2275)', () => {
    const { container, rerender } = render(
      <SwimlaneRow {...defaultProps()} swimlane={limited({ wip_limit: 4 })} cards={cardsIn(5)} />,
    )
    expect(stat()).toHaveTextContent(/^WIP 5 \/ 4 over limit$/)
    expect(stat()!.className).toContain('text-warning-on-tint')
    expect(stat()!.className).not.toContain('text-danger')
    expect(stat()).toHaveAttribute('title', "Over the swimlane's WIP limit")
    expect(container.querySelector('.bg-danger-emphasis.h-0\\.5')).toBeNull()
    rerender(<SwimlaneRow {...defaultProps()} swimlane={limited({ wip_limit: 4, limit_enforcement: 'hard' })} cards={cardsIn(5)} />)
    expect(stat()).toHaveTextContent('WIP 5 / 4 over')
    expect(stat()!.querySelector('[data-status-icon="blocked"]')).not.toBeNull()
    expect(stat()).toHaveAttribute('title', "Over the swimlane's hard WIP limit — no override possible")
  })

  it('a null mode takes the hard glyph from the board flags', () => {
    render(
      <SwimlaneRow
        {...defaultProps()} swimlane={limited({ wip_limit: 1 })} cards={cardsIn(2)}
        limitFlags={{ enforce_wip_limits: false, enforce_wip_hard: true, enforce_weight_limits: false }}
      />,
    )
    expect(stat()).toHaveTextContent('WIP 2 / 1 over')
    expect(stat()!.querySelector('[data-status-icon="blocked"]')).not.toBeNull()
  })

  it('over weight: warning text naming the weight (#2275)', () => {
    render(<SwimlaneRow {...defaultProps()} swimlane={limited({ wip_limit: 9, weight_limit: 12 })} cards={cardsIn(3, 6)} />)
    expect(stat()).toHaveTextContent(/^Weight 18 \/ 12 over$/)
    expect(stat()!.className).toContain('text-warning-on-tint')
    expect(stat()).toHaveAttribute('title', "Over the swimlane's weight limit")
  })

  it('names the metric that is at its limit, not the other one', () => {
    renderOpen(<SwimlaneRow {...defaultProps()} showWipAtLimit swimlane={limited({ wip_limit: 5, weight_limit: 6 })} cards={cardsIn(3, 2)} />)
    expect(stat()).toHaveTextContent('Weight 6 / 6 · at limit')
  })

  it('keeps the numbers on one line in the band stats', () => {
    render(<SwimlaneRow {...defaultProps()} swimlane={limited({ wip_limit: 4 })} cards={cardsIn(5)} />)
    expect(stat()!.className).toContain('whitespace-nowrap')
    expect(stat()!.closest('[data-testid="swimlane-band-stats"]')).not.toBeNull()
  })

  it('counts only the counted columns and active cards', () => {
    const cards = [...cardsIn(2), makeCard({ id: 200, uid: 'x1', column: 11 }), makeCard({ id: 201, uid: 'x2', archived_at: '2026-01-01' })]
    renderOpen(<SwimlaneRow {...defaultProps()} swimlane={limited({ wip_limit: 5, limit_column_ids: [10] })} cards={cards} />)
    expect(stat()).toHaveTextContent('WIP 2 / 5')
  })

  it('a collapsed row keeps an over-limit state and folds the calm ones', () => {
    const { rerender } = render(
      <SwimlaneRow {...defaultProps()} collapsed swimlane={limited({ wip_limit: 4 })} cards={cardsIn(5)} />,
    )
    expect(stat()).toHaveTextContent('WIP 5 / 4 over')
    rerender(<SwimlaneRow {...defaultProps()} collapsed swimlane={limited({ wip_limit: 6 })} cards={cardsIn(5)} />)
    expect(stat()).toBeNull()
  })

  it('puts the limit line after overdue and stale', () => {
    render(<SwimlaneRow {...defaultProps()} swimlane={limited({ wip_limit: 4 })} cards={[...cardsIn(5), makeCard({ id: 300, uid: 'od', due_date: '2020-01-01' })]} />)
    const kids = Array.from(screen.getByTestId('swimlane-band-stats').children)
    const idx = (id: string) => kids.findIndex((k) => k.getAttribute('data-testid') === id)
    expect(idx('swimlane-overdue-count')).toBeLessThan(idx('swimlane-limit-stat'))
    expect(idx('swimlane-limit-stat')).toBe(kids.length - 1)
  })
})

describe('SwimlaneRow — number rollup (#2275)', () => {
  const amount: CustomFieldDefinition = {
    id: 7, uid: 'cfuid007', name: 'Amount', field_type: 'number', choices: [],
    position: 0, show_on_card: false, is_required: false, help_text: '',
    number_prefix: '$', number_suffix: 'k', number_decimals: null, number_style: 'plain' as const, choice_colors: {},
    threshold_direction: '', threshold_warn: null, threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, created_at: '2026-01-01T00:00:00Z',
  }
  const doneColumns: Column[] = [columns[0], { ...columns[1], is_done: true }]
  const valued = (id: number, value: string, column = 10) =>
    makeCard({ id, uid: `v${id}`, column, custom_field_values: [{ field_definition: 7, value }] })
  const rollup = () => screen.queryByTestId('swimlane-rollup')

  it('is hidden when the board chose no rollup field', () => {
    render(<SwimlaneRow {...defaultProps()} cards={[valued(1, '33')]} />)
    expect(rollup()).toBeNull()
  })

  it('shows "{total} open" over the lane\'s cards not in a done column', () => {
    renderOpen(
      <SwimlaneRow
        {...defaultProps()} columns={doneColumns} rollupField={amount}
        cards={[valued(1, '33'), valued(2, '380'), valued(3, '500', 11), makeCard({ id: 4, uid: 'nv' })]}
      />,
    )
    // Visible "$413k open"; the sr-only prefix names the field for screen readers.
    expect(rollup()).toHaveTextContent(/^Amount: \$413k open$/)
    expect(rollup()!.querySelector('.sr-only')).toHaveTextContent('Amount:')
    expect(rollup()).toHaveAttribute('title', 'Amount: total of the cards not in a done column')
    expect(rollup()!.className).toContain('text-fg')
  })

  it('updates when a card moves into a done column (live, from the card list)', () => {
    const { rerender } = renderOpen(
      <SwimlaneRow {...defaultProps()} columns={doneColumns} rollupField={amount} cards={[valued(1, '33'), valued(2, '380')]} />,
    )
    expect(rollup()).toHaveTextContent('$413k open')
    rerender(
      <SwimlaneRow {...defaultProps()} columns={doneColumns} rollupField={amount} cards={[valued(1, '33'), valued(2, '380', 11)]} />,
    )
    expect(rollup()).toHaveTextContent('$33k open')
  })

  it('is on the band after the overdue and violated-limit stats, never in Details (#2328, #2940)', async () => {
    const user = userEvent.setup()
    render(
      <SwimlaneRow {...defaultProps()} swimlane={{ ...swimlane, wip_limit: 9 }} rollupField={amount} cards={[valued(1, '33')]} />,
    )
    const stats = within(screen.getByTestId('swimlane-band')).getByTestId('swimlane-band-stats')
    const kids = Array.from(stats.children)
    expect(kids[kids.length - 1]).toBe(screen.getByTestId('swimlane-rollup'))
    expect(screen.getByTestId('swimlane-rollup').className).toContain('whitespace-nowrap')
    // The rollup is not a reason for Details: with a calm limit as the only content the toggle shows for
    // the limit, and the opened panel does not repeat the rollup.
    await user.click(screen.getByTestId('swimlane-fields-toggle'))
    expect(within(screen.getByTestId('swimlane-details')).queryByTestId('swimlane-rollup')).toBeNull()
    expect(screen.getAllByTestId('swimlane-rollup')).toHaveLength(1)
  })

  it('does not by itself make a Details toggle appear, and stays on a collapsed lane (#2940)', () => {
    const { unmount } = render(<SwimlaneRow {...defaultProps()} swimlane={{ ...swimlane, contact_email: '' }} rollupField={amount} cards={[valued(1, '33')]} />)
    expect(screen.getByTestId('swimlane-rollup')).toHaveTextContent('$33k open')
    expect(screen.queryByTestId('swimlane-fields-toggle')).toBeNull()
    unmount()
    render(<SwimlaneRow {...defaultProps()} collapsed swimlane={swimlane} rollupField={amount} cards={[valued(1, '33')]} />)
    expect(within(screen.getByTestId('swimlane-band')).getByTestId('swimlane-rollup')).toBeInTheDocument()
  })
})

describe('SwimlaneRow — collapsed strip (#2271)', () => {
  it('speaks every stale card while each square keeps one status (#3708)', () => {
    const props = defaultProps()
    props.collapsed = true
    props.cards = [makeCard({ id: 1, column: 10, due_date: '2020-01-01', is_stale: true })]
    render(<SwimlaneRow {...props} />)
    const cell = screen.getByTestId('swimlane-strip-cell-10')
    expect(cell).toHaveTextContent('To Do: 1 card, 1 overdue, 1 stale')
    expect(Array.from(cell.querySelectorAll('[data-status]')).map((q) => q.getAttribute('data-status'))).toEqual(['overdue'])
  })

  it('shows a text count and one status square per card, an en dash when empty', () => {
    const props = defaultProps()
    props.collapsed = true
    props.cards = [
      makeCard({ id: 1, column: 10, due_date: '2020-01-01' }),
      makeCard({ id: 2, column: 10, is_stale: true }),
      makeCard({ id: 3, column: 10 }),
    ]
    render(<SwimlaneRow {...props} />)
    const cell = screen.getByTestId('swimlane-strip-cell-10')
    expect(cell).toHaveTextContent('To Do: 3 cards, 1 overdue, 1 stale')
    const squares = Array.from(cell.querySelectorAll('[data-status]'))
    expect(squares.map((q) => q.getAttribute('data-status'))).toEqual(['overdue', 'stale', 'ok'])
    expect(squares[0]).toHaveClass('bg-danger-emphasis')
    expect(squares[1]).toHaveClass('bg-warning-emphasis')
    expect(squares[2]).toHaveClass('bg-primary-emphasis/60')
    const empty = screen.getByTestId('swimlane-strip-cell-11')
    expect(empty).toHaveTextContent('–')
    expect(empty).toHaveTextContent('Done: no cards')
    expect(empty.querySelector('[data-status]')).toBeNull()
  })

  it('gives the count tabular digits and a minimum width, and quiets only the empty dash (#2411)', () => {
    render(<SwimlaneRow {...defaultProps()} cards={[makeCard({ id: 1, column: 10 })]} collapsed />)
    const count = within(screen.getByTestId('swimlane-strip-cell-10')).getByText('1')
    expect(count).toHaveClass('tabular-nums', 'min-w-[14px]', 'text-fg')
    const dash = within(screen.getByTestId('swimlane-strip-cell-11')).getByText('–')
    expect(dash).toHaveClass('tabular-nums', 'min-w-[14px]', 'text-fg-tertiary')
    expect(dash).not.toHaveClass('text-fg')
  })

  it('does not render the cells while collapsed, and keeps them when expanded', () => {
    const props = defaultProps()
    const { rerender } = render(<SwimlaneRow {...props} collapsed />)
    expect(screen.queryByTestId('cell-10-20')).toBeNull()
    expect(screen.getByTestId('swimlane-collapsed-strip')).toBeInTheDocument()
    rerender(<SwimlaneRow {...props} />)
    expect(screen.getByTestId('cell-10-20')).toBeInTheDocument()
    expect(screen.queryByTestId('swimlane-collapsed-strip')).toBeNull()
  })
})

describe('SwimlaneRow — Escape in the rename input (#1860)', () => {
  it('cancels the rename without reaching the selection-clear handler', async () => {
    const user = userEvent.setup()
    const onLower = vi.fn()
    render(<><EscapeLowerHandlers onLower={onLower} /><SwimlaneRow {...defaultProps()} /></>)
    await user.click(screen.getByRole('button', { name: 'Customer A' }))
    await user.type(screen.getByDisplayValue('Customer A'), 'x{Escape}')
    expect(screen.queryByDisplayValue('Customer Ax')).not.toBeInTheDocument()
    expect(onLower).not.toHaveBeenCalled()
    // Focus is back on the name, so its tooltip shows and takes the next Escape (#3155).
    await user.keyboard('{Escape}')
    expect(onLower).not.toHaveBeenCalled()
    await user.keyboard('{Escape}')
    expect(onLower).toHaveBeenCalled()
  })
})

describe('SwimlaneRow — focus returns to the rename opener (#2087)', () => {
  it('Escape returns focus to the name button', async () => {
    const user = userEvent.setup()
    render(<SwimlaneRow {...defaultProps()} />)
    await user.click(screen.getByRole('button', { name: 'Customer A' }))
    await user.keyboard('{Escape}')
    expect(screen.getByRole('button', { name: 'Customer A' })).toHaveFocus()
  })
  it('Enter commit returns focus to the name button', async () => {
    const user = userEvent.setup()
    render(<SwimlaneRow {...defaultProps()} />)
    await user.click(screen.getByRole('button', { name: 'Customer A' }))
    await user.keyboard('{Enter}')
    expect(screen.getByRole('button', { name: 'Customer A' })).toHaveFocus()
  })
  it('a changed-name Enter commit saves via updateSwimlane and returns focus', async () => {
    const user = userEvent.setup()
    const props = defaultProps()
    const updated = { ...props.swimlane, name: 'Customer A2' }
    vi.mocked(updateSwimlane).mockResolvedValue(updated)
    render(<SwimlaneRow {...props} />)
    await user.click(screen.getByRole('button', { name: 'Customer A' }))
    await user.type(screen.getByDisplayValue('Customer A'), '2{Enter}')
    await waitFor(() => expect(props.onSwimlaneUpdated).toHaveBeenCalledWith(updated))
    expect(updateSwimlane).toHaveBeenCalledWith(props.boardId, props.swimlane.id, expect.objectContaining({ name: 'Customer A2' }))
    expect(screen.getByRole('button', { name: 'Customer A' })).toHaveFocus()
  })
  it('a blur commit does not pull focus back', async () => {
    const user = userEvent.setup()
    render(<SwimlaneRow {...defaultProps()} />)
    await user.click(screen.getByRole('button', { name: 'Customer A' }))
    await user.click(document.body)
    expect(screen.getByRole('button', { name: 'Customer A' })).not.toHaveFocus()
  })
})

describe('SwimlaneRow — no matching cards (#2324)', () => {
  it('shrinks to its band reading No matching cards, with no cells or strip, expanded or collapsed', () => {
    const props = defaultProps()
    const { rerender } = render(<SwimlaneRow {...props} filteredCardIds={new Set()} noMatch />)
    expect(screen.getByTestId('swimlane-band')).toHaveTextContent('No matching cards')
    expect(screen.queryByTestId('cell-10-20')).toBeNull()
    expect(screen.queryByTestId('swimlane-band-stats')).toBeNull()
    rerender(<SwimlaneRow {...props} filteredCardIds={new Set()} noMatch collapsed />)
    expect(screen.getByTestId('swimlane-no-match')).toBeInTheDocument()
    expect(screen.queryByTestId('swimlane-collapsed-strip')).toBeNull()
    rerender(<SwimlaneRow {...props} />)
    expect(screen.queryByTestId('swimlane-no-match')).toBeNull()
    expect(screen.getByTestId('cell-10-20')).toBeInTheDocument()
    expect(screen.getByTestId('swimlane-band-stats')).toBeInTheDocument()
  })
  it('menu: Edit swimlane… opens the modal; Change field order… calls onEditFieldOrder (#2353)', async () => {
    const onEditFieldOrder = vi.fn()
    render(<SwimlaneRow {...defaultProps()} onEditFieldOrder={onEditFieldOrder} />)
    const user = userEvent.setup()
    const trigger = screen.getByRole('button', { name: 'Actions for swimlane "Customer A"' })
    await user.click(trigger)
    expect(screen.getByRole('menuitem', { name: 'Edit swimlane…' })).toBeInTheDocument()
    await user.click(screen.getByRole('menuitem', { name: 'Change field order…' }))
    expect(onEditFieldOrder.mock.calls).toEqual([[swimlane.id]]) // the lane, for its own order (#1456)
  })

  it('menu: Add swimlane above / below call onInsertSwimlane, and are absent without it (#3026)', async () => {
    const onInsertSwimlane = vi.fn()
    const { unmount } = render(<SwimlaneRow {...defaultProps()} onInsertSwimlane={onInsertSwimlane} />)
    const user = userEvent.setup()
    const name = 'Actions for swimlane "Customer A"'
    await user.click(screen.getByRole('button', { name }))
    await user.click(screen.getByRole('menuitem', { name: 'Add swimlane above…' }))
    expect(onInsertSwimlane).toHaveBeenLastCalledWith('above')
    await user.click(screen.getByRole('button', { name }))
    await user.click(screen.getByRole('menuitem', { name: 'Add swimlane below…' }))
    expect(onInsertSwimlane).toHaveBeenLastCalledWith('below')
    unmount()
    render(<SwimlaneRow {...defaultProps()} />)
    await user.click(screen.getByRole('button', { name }))
    expect(screen.queryByRole('menuitem', { name: 'Add swimlane above…' })).not.toBeInTheDocument()
  })

  it('menu: no field-order item without onEditFieldOrder, and the wrapper holds opacity while open (#2353)', async () => {
    render(<SwimlaneRow {...defaultProps()} />)
    const trigger = screen.getByRole('button', { name: 'Actions for swimlane "Customer A"' })
    expect(trigger.parentElement!.parentElement!.className).not.toContain('!opacity-100')
    await userEvent.setup().click(trigger)
    expect(screen.queryByRole('menuitem', { name: 'Change field order…' })).not.toBeInTheDocument()
    expect(trigger.parentElement!.parentElement!.className).toContain('!opacity-100')
  })

  it('non-admins get the Focus button and a menu with only Focus and Copy link (#2353, #2763)', async () => {
    const onFocus = vi.fn()
    render(<SwimlaneRow {...defaultProps()} isAdmin={false} onFocus={onFocus} />)
    expect(screen.getByRole('button', { name: 'Focus on Customer A' })).toHaveAttribute('aria-pressed', 'false')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Actions for swimlane "Customer A"' }))
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Focus lane', 'Copy link'])
    await user.click(screen.getByRole('menuitem', { name: 'Focus lane' }))
    expect(onFocus).toHaveBeenCalledWith(20)
  })

  it('the menu lists Focus and Copy link first, then the admin items; Exit focus when focused (#2763)', async () => {
    const onExitFocus = vi.fn()
    render(<SwimlaneRow {...defaultProps()} isFocused onExitFocus={onExitFocus} onEditFieldOrder={vi.fn()} onInsertSwimlane={vi.fn()} />)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Actions for swimlane "Customer A"' }))
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual([
      'Exit focus', 'Copy link', 'Edit swimlane…', 'Change field order…', 'Add swimlane above…', 'Add swimlane below…',
    ])
    await user.click(screen.getByRole('menuitem', { name: 'Exit focus' }))
    expect(onExitFocus).toHaveBeenCalled()
  })

  it('Copy link (button and menu) writes the lane link and says so (#2763)', async () => {
    const { unmount } = render(<SwimlaneRow {...defaultProps()} isAdmin={false} />)
    const user = userEvent.setup()
    // userEvent.setup() installs its own clipboard stub; spy on that one.
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined)
    await user.click(screen.getByRole('button', { name: 'Copy link to Customer A' }))
    // The documented lane link is ?focus=<id>: Children mode's ?show=children&lane= is ignored on a board without it.
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/boards/1?focus=20`)
    expect(await screen.findByRole('button', { name: 'Link copied' })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Link to Customer A copied')
    await user.click(screen.getByRole('button', { name: 'Actions for swimlane "Customer A"' }))
    await user.click(screen.getByRole('menuitem', { name: 'Copy link' }))
    expect(writeText).toHaveBeenCalledTimes(2)
    expect(writeText).toHaveBeenLastCalledWith(`${window.location.origin}/boards/1?focus=20`)
    unmount()
    // Same URL on a board with Children mode (childrenAction set): never the mode-switching link.
    render(<SwimlaneRow {...defaultProps()} isAdmin={false} childrenAction={{ inProgress: 3, onOpen: vi.fn() }} />)
    await user.click(screen.getByRole('button', { name: 'Copy link to Customer A' }))
    expect(writeText).toHaveBeenLastCalledWith(`${window.location.origin}/boards/1?focus=20`)
  })

  it('the lane menu wrapper reveals without the no-op focus: class; the focusable buttons keep it (#2763)', () => {
    render(<SwimlaneRow {...defaultProps()} isAdmin={false} />)
    const wrap = screen.getByRole('button', { name: 'Actions for swimlane "Customer A"' }).parentElement!.parentElement!
    expect(wrap.className).toContain('group-hover:opacity-100')
    expect(wrap.className).not.toContain('focus:opacity-100')
    expect(screen.getByRole('button', { name: 'Copy link to Customer A' }).className).toContain('focus:opacity-100')
  })

  it('Copy link failure is said on screen (#2763)', async () => {
    render(<SwimlaneRow {...defaultProps()} isAdmin={false} />)
    const user = userEvent.setup()
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('no'))
    await user.click(screen.getByRole('button', { name: 'Copy link to Customer A' }))
    await waitFor(() => expect(filledAlert()).toHaveTextContent("Couldn't copy the link"))
  })

  it('the lane actions reveal on hover AND keyboard focus anywhere in the band, and show without hover (#2763)', () => {
    render(<SwimlaneRow {...defaultProps()} isAdmin={false} />)
    const focusBtn = screen.getByRole('button', { name: 'Focus on Customer A' })
    const copyBtn = screen.getByRole('button', { name: 'Copy link to Customer A' })
    const menuWrap = screen.getByRole('button', { name: 'Actions for swimlane "Customer A"' }).parentElement!.parentElement!
    for (const el of [focusBtn, copyBtn, menuWrap]) {
      expect(el.className).toContain('opacity-0')
      expect(el.className).toContain('group-hover:opacity-100')
      expect(el.className).toContain('group-focus-within:opacity-100')
      expect(el.className).toContain('[@media(hover:none)]:opacity-100')
    }
  })

  it('double-clicking the band opens Edit for admins (#2353)', async () => {
    render(<SwimlaneRow {...defaultProps()} />)
    await userEvent.setup().dblClick(screen.getByTestId('swimlane-band'))
    expect(screen.getByTestId('edit-swimlane-modal')).toBeInTheDocument()
  })
})

describe('collapsed lane over a split stage (#1102, spec § Lanes, Collapsed)', () => {
  const split = [{ ...columns[0], sub_columns: [{ id: 1, uid: 'sub1', position: 0, name: 'Doing' }, { id: 2, uid: 'sub2', position: 1, name: 'Ready' }] }, ...columns.slice(1)] as Column[]
  const cards = [makeCard({ id: 501, column: columns[0].id, swimlane: swimlane.id, gates_passed: 0 }), makeCard({ id: 502, column: columns[0].id, swimlane: swimlane.id, gates_passed: 1 }), makeCard({ id: 503, column: columns[0].id, swimlane: swimlane.id, gates_passed: 1 })]
  it('shows a count and square row per sub-column with the dashed divider', () => {
    render(<SwimlaneRow {...defaultProps()} columns={split} cards={cards} collapsed />)
    const cell = screen.getByTestId(`swimlane-strip-cell-${columns[0].id}`)
    expect(within(cell).getByTestId(`swimlane-strip-sub-${columns[0].id}-0`).textContent).toBe('1')
    expect(within(cell).getByTestId(`swimlane-strip-sub-${columns[0].id}-1`).textContent).toBe('2')
    expect(within(cell).getAllByTestId('swimlane-strip-sub-divider')).toHaveLength(1)
    expect(cell.querySelectorAll('[data-status]')).toHaveLength(3)
    expect(cell).toHaveTextContent(`${columns[0].name}: Doing 1 card, Ready 2 cards`)
  })
  it.each([2, 3, 4])('gives %i sub-columns equal tracks, like the expanded cell (#2411)', (n) => {
    const subColumns = Array.from({ length: n }, (_, i) => ({ id: i + 1, uid: `sub${i + 1}`, position: i, name: `Step ${i + 1}` }))
    render(<SwimlaneRow {...defaultProps()} columns={[{ ...columns[0], sub_columns: subColumns }, ...columns.slice(1)] as Column[]} cards={cards} collapsed />)
    const cell = screen.getByTestId(`swimlane-strip-cell-${columns[0].id}`)
    expect(cell).toHaveStyle({ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` })
    expect(cell).toHaveClass('grid', 'px-1.5')
    expect(within(cell).getAllByTestId('swimlane-strip-sub-divider')).toHaveLength(n - 1)
    // The 1px divider plus the artboard's 8px inset.
    expect(screen.getByTestId(`swimlane-strip-sub-${columns[0].id}-1`)).toHaveClass('pl-[9px]')
  })
  it('shows one count when sub-columns are switched off', () => {
    render(<SwimlaneRow {...defaultProps()} columns={split} cards={cards} collapsed showSubColumns={false} />)
    const cell = screen.getByTestId(`swimlane-strip-cell-${columns[0].id}`)
    expect(within(cell).queryByTestId('swimlane-strip-sub-divider')).toBeNull()
    expect(cell).not.toHaveClass('grid')
    expect(cell.style.gridTemplateColumns).toBe('')
    expect(cell).toHaveTextContent(`${columns[0].name}: 3 cards`)
  })
})

describe('SwimlaneRow default team row behind "+N" (#2211)', () => {
  const members = [
    { id: 10, role: 'member' as const, joined_at: '', user: { id: 10, username: 'mia', display_name: 'Mia Reyes', avatar_url: '' } },
    { id: 11, role: 'member' as const, joined_at: '', user: { id: 11, username: 'dan', display_name: 'Dan Kovacs', avatar_url: '' } },
  ]

  it('lists the default team in the Details panel (#2662, #2926)', async () => {
    const user = userEvent.setup()
    render(<SwimlaneRow {...defaultProps()} swimlane={{ ...swimlane, default_team: [10, 11] }} members={members} />)
    expect(screen.queryByTestId('lane-default-team-row')).toBeNull()
    const toggle = screen.getByTestId('swimlane-fields-toggle')
    expect(toggle).toHaveTextContent('Details')
    expect(toggle).toHaveAccessibleName('Show details for Customer A')
    await user.click(toggle)
    expect(within(screen.getByTestId('swimlane-details')).getByTestId('lane-default-team-row')).toHaveTextContent('Default team: Mia Reyes, Dan Kovacs')
  })

  it('shows no toggle or row for a lane without a team', () => {
    // isAdmin off: an admin's contact email is a Details reason of its own (#2926).
    render(<SwimlaneRow {...defaultProps()} isAdmin={false} members={members} />)
    expect(screen.queryByTestId('swimlane-fields-toggle')).toBeNull()
  })
})

describe('SwimlaneRow: the Children lane action (#2370 way in 1)', () => {
  it('shows "Children N in progress" beside Focus for everyone and opens Children mode', () => {
    const onOpen = vi.fn()
    render(<SwimlaneRow {...defaultProps()} isAdmin={false} childrenAction={{ inProgress: 12, onOpen }} />)
    const btn = screen.getByTestId('lane-children-action')
    expect(btn).toHaveTextContent('Children 12 in progress') // the space keeps the visible text inside the accessible name (#3306)
    expect(btn.getAttribute('aria-label')).toMatch(/^Children 12 in progress, /)
    // Like the other lane actions: hidden until hover or focus, always shown on touch.
    expect(btn.className).toContain('group-hover:opacity-100')
    expect(btn.className).toContain('focus:opacity-100')
    expect(btn.className).toContain('[@media(hover:none)]:opacity-100')
    const focusBtn = screen.getByRole('button', { name: /^Focus on / })
    expect(focusBtn.compareDocumentPosition(btn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(btn)
    expect(onOpen).toHaveBeenCalled()
  })

  it('has no count before it lands, and no action where cards cannot have children', () => {
    const { unmount } = render(<SwimlaneRow {...defaultProps()} childrenAction={{ inProgress: null, onOpen: vi.fn() }} />)
    expect(screen.getByTestId('lane-children-action')).toHaveTextContent(/^Children$/)
    unmount()
    render(<SwimlaneRow {...defaultProps()} />)
    expect(screen.queryByTestId('lane-children-action')).toBeNull()
  })
})


describe('SwimlaneRow — one-line sticky band and Details (#2926)', () => {
  const defs = [1, 2, 3].map((id) => ({
    id, uid: `sf${id}`, name: `Field ${id}`, field_type: 'text', choices: [], choice_colors: {}, position: id,
    show_on_row: false, is_admin_only: false, band_visibility: id === 3 ? 'details' : 'band',
  })) as unknown as SwimlaneCustomFieldDefinition[]
  const lane = { ...swimlane, custom_field_values: defs.map((d) => ({ field_definition: d.id, value: `value ${d.id}` })) }

  it('the band is one fixed-height sticky line under the column headers; it never wraps', () => {
    render(<SwimlaneRow {...defaultProps()} swimlane={lane} swimlaneFieldDefinitions={defs} />)
    const band = screen.getByTestId('swimlane-band')
    for (const cls of ['sticky', 'left-4', 'top-[calc(var(--board-header-h)-1px)]', 'z-[21]', 'focus-within:z-[22]', 'has-[[aria-expanded=true]]:z-[22]', 'h-[var(--board-band-h,38px)]', 'flex-nowrap']) expect(band.className).toContain(cls)
    // #2950: above a hovered card (hover:z-20), below the header row (z-[25]).
    expect(band.className).not.toMatch(/(^| )z-10( |$)/)
    expect(band.className).not.toMatch(/\bflex-wrap\b|overflow-/)
    // The lane wrapper is the band's containing block, so the next lane's band pushes it off.
    expect(band.parentElement).toHaveAttribute('data-swimlane-id', String(swimlane.id))
    expect(band.parentElement!.className).not.toMatch(/overflow-|contain-/)
  })

  it('Details and Edit swimlane list the lane\'s own field order while the board allows it; the band does not (#1456)', async () => {
    const user = userEvent.setup()
    const many = [1, 2, 3, 4, 5].map((id) => ({ id, uid: `sf${id}`, name: `Field ${id}`, field_type: 'text', choices: [], choice_colors: {}, position: id, show_on_row: false, is_admin_only: false })) as unknown as SwimlaneCustomFieldDefinition[]
    const own = { ...swimlane, custom_field_order: [5, 2, 4], custom_field_values: many.map((d) => ({ field_definition: d.id, value: `v${d.id}` })) }
    const { rerender } = render(<SwimlaneRow {...defaultProps()} swimlane={own} swimlaneFieldDefinitions={many} perSwimlaneFieldOrder />)
    expect(screen.getByTestId('swimlane-band-fields')).toHaveTextContent(/v1.*v2/)
    await user.click(screen.getByRole('button', { name: 'Show details for Customer A' }))
    const terms = () => within(screen.getByTestId('swimlane-details')).getAllByRole('term').map((t) => t.textContent)
    expect(terms()).toEqual(['Field 5', 'Field 4', 'Field 3'])
    expect(screen.getByTestId('swimlane-lane-details-footer')).toHaveTextContent('3 in details · Own field order')
    rerender(<SwimlaneRow {...defaultProps()} swimlane={own} swimlaneFieldDefinitions={many} />)
    expect(terms()).toEqual(['Field 3', 'Field 4', 'Field 5'])
    expect(screen.getByTestId('swimlane-lane-details-footer')).not.toHaveTextContent('Own field order')
  })

  it('Band fields render inline on the one-line band, before Details; the closed panel is absent (#2940)', () => {
    render(<SwimlaneRow {...defaultProps()} swimlane={lane} swimlaneFieldDefinitions={defs} />)
    const band = screen.getByTestId('swimlane-band')
    const fields = within(band).getByTestId('swimlane-band-fields')
    expect(fields).toHaveTextContent('value 1')
    expect(fields).toHaveTextContent('value 2')
    expect(fields).not.toHaveTextContent('value 3')
    expect(fields.className).toMatch(/overflow-clip/)
    expect(band.className).toContain('flex-nowrap')
    const toggle = screen.getByRole('button', { name: 'Show details for Customer A' })
    expect(fields.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.queryByTestId('swimlane-details')).toBeNull()
  })

  it('Details opens a sibling panel with the Details tier only; fitting Band fields are not repeated (#2940)', async () => {
    const user = userEvent.setup()
    render(<SwimlaneRow {...defaultProps()} swimlane={lane} swimlaneFieldDefinitions={defs} />)
    const toggle = screen.getByRole('button', { name: 'Show details for Customer A' })
    expect(toggle).toHaveTextContent(/^Details$/)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(toggle).not.toHaveAttribute('aria-controls')
    await user.click(toggle)
    const panel = screen.getByTestId('swimlane-details')
    expect(toggle).toHaveAccessibleName('Hide details for Customer A')
    expect(toggle).toHaveAttribute('aria-controls', panel.id)
    expect(toggle).toHaveFocus()
    expect(panel).toHaveTextContent('value 3')
    expect(within(panel).queryByText('value 1')).toBeNull()
    expect(within(panel).queryByText('value 2')).toBeNull()
    expect(screen.getAllByText('value 1')).toHaveLength(1)
    // A sibling of the band inside the lane wrapper, stuck directly beneath the band (#2953).
    expect(panel.parentElement).toBe(screen.getByTestId('swimlane-band').parentElement)
    for (const cls of ['sticky', 'top-[calc(var(--board-header-h)-1px+var(--lane-band-h,var(--board-band-h,38px)))]', 'z-[21]', 'max-h-[calc(100dvh-var(--board-header-h)-var(--lane-band-h,var(--board-band-h,38px))-16px)]', 'overflow-y-auto']) expect(panel.className).toContain(cls)
    expect(panel.parentElement!.className).not.toMatch(/overflow-|contain-/)
    expect(screen.getByTestId('swimlane-band').className).toContain('rounded-b-none')
    await user.click(toggle)
    expect(screen.queryByTestId('swimlane-details')).toBeNull()
  })

  it('Band fields past bandSlots are first in Details, in order, and the same count shows on every lane (#2940)', async () => {
    const user = userEvent.setup()
    const four = [1, 2, 3, 4].map((id) => ({ id, uid: `sf${id}`, name: `Field ${id}`, field_type: 'text', choices: [], choice_colors: {}, position: id, show_on_row: false, is_admin_only: false, band_visibility: 'band' })) as unknown as SwimlaneCustomFieldDefinition[]
    const laneOf = (n: number) => ({ ...swimlane, id: n, custom_field_values: four.map((d) => ({ field_definition: d.id, value: `v${n}-${d.id}` })) })
    const { unmount } = render(<SwimlaneRow {...defaultProps()} swimlane={laneOf(1)} swimlaneFieldDefinitions={four} bandSlots={3} />)
    expect(within(screen.getByTestId('swimlane-band-fields')).getAllByText(/^v1-\d$/)).toHaveLength(3)
    await user.click(screen.getByTestId('swimlane-fields-toggle'))
    const panel = screen.getByTestId('swimlane-details')
    expect(panel).toHaveTextContent('v1-4')
    expect(within(panel).queryByText('v1-1')).toBeNull()
    unmount()
    // A lane with an empty value still holds its slot: the count stays the same on every lane.
    render(<SwimlaneRow {...defaultProps()} swimlane={{ ...laneOf(2), custom_field_values: [{ field_definition: 1, value: 'v2-1' }, { field_definition: 4, value: 'v2-4' }] }} swimlaneFieldDefinitions={four} bandSlots={3} />)
    expect(screen.getByTestId('swimlane-fields-toggle')).toBeInTheDocument()
    expect(within(screen.getByTestId('swimlane-band-fields')).getAllByText(/^v2-\d$/)).toHaveLength(1)
  })

  it('a lane whose only content is fitting Band fields has no Details toggle (#2940)', () => {
    const two = defs.slice(0, 2)
    render(<SwimlaneRow {...defaultProps()} swimlane={{ ...lane, contact_email: '' }} swimlaneFieldDefinitions={two} />)
    expect(screen.getByTestId('swimlane-band-fields')).toHaveTextContent('value 1')
    expect(screen.queryByTestId('swimlane-fields-toggle')).toBeNull()
  })

  it('a long Band value truncates inside the clipped group and shows its full text on focus (#2940, #2943)', () => {
    const long = 'x'.repeat(80)
    render(<SwimlaneRow {...defaultProps()} swimlane={{ ...lane, custom_field_values: [{ field_definition: 1, value: long }] }} swimlaneFieldDefinitions={defs} />)
    const group = screen.getByTestId('swimlane-band-fields')
    expect(group.className).toMatch(/min-w-24/)
    const pair = within(group).getByTestId('band-field')
    expect(pair).toHaveAttribute('tabindex', '0')
    act(() => pair.focus())
    expect(screen.getByRole('tooltip')).toHaveTextContent(long)
  })

  it('a lane with nothing to show has no Details toggle', () => {
    render(<SwimlaneRow {...defaultProps()} swimlane={{ ...swimlane, contact_email: '' }} />)
    expect(screen.queryByTestId('swimlane-fields-toggle')).toBeNull()
  })

  it('#1075 — with isAdmin false the contact email is not a Details reason', () => {
    render(<SwimlaneRow {...defaultProps()} isAdmin={false} swimlane={{ ...swimlane, contact_email: 'ops@example.com' }} />)
    expect(screen.queryByTestId('swimlane-fields-toggle')).toBeNull()
    expect(screen.queryByText('ops@example.com')).toBeNull()
  })

  it('a collapsed lane keeps its band, Band fields and stats but has no Details toggle (#2940)', () => {
    render(<SwimlaneRow {...defaultProps()} collapsed swimlane={lane} swimlaneFieldDefinitions={defs} />)
    expect(screen.getByTestId('swimlane-band').className).toContain('sticky')
    expect(screen.getByTestId('swimlane-band-fields')).toHaveTextContent('value 1')
    expect(screen.queryByTestId('swimlane-fields-toggle')).toBeNull()
  })

  it('a violated limit stays on the band; a calm one moves into Details', async () => {
    const { unmount } = render(<SwimlaneRow {...defaultProps()} swimlane={{ ...swimlane, wip_limit: 1 }} cards={[makeCard({ id: 401, uid: 'a1' }), makeCard({ id: 402, uid: 'a2' })]} />)
    expect(within(screen.getByTestId('swimlane-band-stats')).getByTestId('swimlane-limit-stat')).toBeInTheDocument()
    unmount()
    render(<SwimlaneRow {...defaultProps()} swimlane={{ ...swimlane, wip_limit: 9 }} cards={[makeCard({ id: 403, uid: 'a3' })]} />)
    expect(within(screen.getByTestId('swimlane-band-stats')).queryByTestId('swimlane-limit-stat')).toBeNull()
    await userEvent.setup().click(screen.getByTestId('swimlane-fields-toggle'))
    expect(within(screen.getByTestId('swimlane-details')).getByTestId('swimlane-limit-stat')).toBeInTheDocument()
  })

  it('the lane name is 15px, one line, truncated', () => {
    render(<SwimlaneRow {...defaultProps()} isAdmin={false} />)
    const name = screen.getByText('Customer A')
    expect(name.className).toContain('text-[15px]')
    expect(name.className).toContain('truncate')
  })
})

describe('SwimlaneRow — Details open state is remembered per lane (#2936)', () => {
  const key = `board:${1}:lane-details-open`
  const open = () => screen.queryByTestId('swimlane-details')

  it('is collapsed by default, stores nothing, and remembers an opened lane across a remount', () => {
    const view = render(<SwimlaneRow {...defaultProps()} />)
    expect(open()).toBeNull()
    expect(localStorage.getItem(key)).toBeNull()
    fireEvent.click(screen.getByTestId('swimlane-fields-toggle'))
    expect(open()).not.toBeNull()
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual([swimlane.id])
    view.unmount()
    render(<SwimlaneRow {...defaultProps()} />)
    expect(open()).not.toBeNull()
  })

  it('closing it forgets it, and another lane stays collapsed', () => {
    localStorage.setItem(key, JSON.stringify([swimlane.id, 999]))
    const view = render(<SwimlaneRow {...defaultProps()} />)
    expect(open()).not.toBeNull()
    fireEvent.click(screen.getByTestId('swimlane-fields-toggle'))
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual([999])
    view.unmount()
    render(<SwimlaneRow {...defaultProps()} swimlane={{ ...swimlane, id: swimlane.id + 1 }} />)
    expect(open()).toBeNull()
  })

  it('survives a corrupt or unavailable store by staying collapsed', () => {
    localStorage.setItem(key, '{not json')
    render(<SwimlaneRow {...defaultProps()} />)
    expect(open()).toBeNull()
  })
})

describe('SwimlaneRow — swimlane values (#1851)', () => {
  const computedValues = {
    definitions: [1, 2, 3].map((id) => ({
      id, uid: `cv${id}`, label: `Value ${id}`, aggregate: 'count' as const, field: null, card_scope: 'all' as const, scope_label: null,
      scope_column_ids: [], filter_mode: 'follow' as const, placement: 'swimlane' as const, group_by: 'swimlane' as const, group_field: null, show_on_share_link: false, version: 'v1', position: id,
    })) as unknown as import('../types').ComputedValueDefinition[],
    results: new Map([1, 2, 3].map((id) => [id, { id, uid: `cv${id}`, version: 'v1', shown_only: false, group_by: 'swimlane' as const, groups: [], lanes: [{ swimlane_id: 20, value: id, cards: id, without_number: 0 }] }])),
    filterActive: false,
    changed: new Set<string>(),
    fields: [],
  }

  it('shows the values last in the band stats, after the rollup, with its +N pill', () => {
    render(<SwimlaneRow {...defaultProps()} computedValues={computedValues} />)
    const stats = screen.getByTestId('swimlane-band-stats')
    const group = within(stats).getByRole('group', { name: 'Swimlane values for Customer A' })
    expect(stats.lastElementChild).toBe(group)
    expect(group).toHaveTextContent('Value 1 1')
    expect(within(group).getByRole('button', { name: 'Show 1 more value for Customer A' })).toBeInTheDocument()
  })

  it('lets a band with values grow to wrapped lines instead of running past the board edge', () => {
    render(<SwimlaneRow {...defaultProps()} computedValues={computedValues} />)
    const band = screen.getByTestId('swimlane-band')
    // At least one line tall, never a fixed height that would clip or overflow the wrapped values.
    expect(band.className).toContain('min-h-[var(--board-band-h,38px)]')
    expect(band.className).not.toMatch(/(^| )h-\[var\(--board-band-h/)
    expect(screen.getByTestId('swimlane-band-stats').className).not.toContain('shrink-0')
    expect(screen.getByTestId('swimlane-values').className).toContain('flex-wrap')
  })

  it('keeps the fixed one-line band when the board has no values', () => {
    render(<SwimlaneRow {...defaultProps()} computedValues={null} />)
    expect(screen.getByTestId('swimlane-band').className).toContain('h-[var(--board-band-h,38px)]')
    expect(screen.getByTestId('swimlane-band-stats').className).toContain('shrink-0')
  })

  it('sticks the open Details panel under the measured height of a band with values', async () => {
    const user = userEvent.setup()
    const observed: Element[] = []
    const Original = globalThis.ResizeObserver
    globalThis.ResizeObserver = class { constructor(_cb: ResizeObserverCallback) {} observe(el: Element) { observed.push(el) } unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ height: 84 } as DOMRect)
    try {
      const defs = [1, 2, 3].map((id) => ({
        id, uid: `sf${id}`, name: `Field ${id}`, field_type: 'text', choices: [], choice_colors: {}, position: id,
        show_on_row: false, is_admin_only: false, band_visibility: id === 3 ? 'details' : 'band',
      })) as unknown as SwimlaneCustomFieldDefinition[]
      const lane = { ...swimlane, custom_field_values: defs.map((d) => ({ field_definition: d.id, value: `value ${d.id}` })) }
      render(<SwimlaneRow {...defaultProps()} swimlane={lane} swimlaneFieldDefinitions={defs} computedValues={computedValues} />)
      await user.click(screen.getByRole('button', { name: 'Show details for Customer A' }))
      expect(observed).toContain(screen.getByTestId('swimlane-band'))
      expect(screen.getByTestId('swimlane-details').style.getPropertyValue('--lane-band-h')).toBe('84px')
    } finally {
      rect.mockRestore()
      globalThis.ResizeObserver = Original
    }
  })

  it('keeps the old-slot outline at --board-band-h: a dragged lane is collapsed, so no wrapped band is framed (#3226)', () => {
    const Original = globalThis.ResizeObserver
    globalThis.ResizeObserver = class { constructor(_cb: ResizeObserverCallback) {} observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ height: 84 } as DOMRect)
    try {
      render(<SwimlaneRow {...defaultProps()} computedValues={computedValues} laneDragCue={{ was: 'Was 3rd' }} />)
      const frame = screen.getByTestId('lane-old-slot').firstElementChild as HTMLElement
      expect(frame.style.height).toBe('')
      expect(frame.className).toContain('h-[var(--board-band-h,38px)]')
    } finally {
      rect.mockRestore()
      globalThis.ResizeObserver = Original
    }
  })

  it('folds the values and their +N away on a collapsed lane', () => {
    render(<SwimlaneRow {...defaultProps()} collapsed computedValues={computedValues} />)
    expect(screen.queryByTestId('swimlane-values')).toBeNull()
    expect(screen.queryByRole('button', { name: /more value/ })).toBeNull()
  })
})

// #1900: the write flows that had no assertions. A rename that the server refuses must surface
// an alert and must not report the lane as updated; a blank or unchanged name never calls the API.
describe('SwimlaneRow — rename commit outcomes (#1900)', () => {
  async function startRename(props: ReturnType<typeof defaultProps>) {
    const user = userEvent.setup()
    render(<SwimlaneRow {...props} />)
    await user.click(screen.getByRole('button', { name: 'Customer A' }))
    return { user, input: screen.getByDisplayValue('Customer A') }
  }

  it('shows an alert and does not call onSwimlaneUpdated when the rename fails', async () => {
    vi.mocked(updateSwimlane).mockReset()
    vi.mocked(updateSwimlane).mockRejectedValue(new Error('500'))
    const props = defaultProps()
    const { user, input } = await startRename(props)
    await user.clear(input)
    await user.type(input, 'Renamed{Enter}')
    await waitFor(() => expect(filledAlert()).toHaveTextContent('Failed to rename swimlane. Please try again.'))
    expect(props.onSwimlaneUpdated).not.toHaveBeenCalled()
  })

  it('a blank name closes the editor without calling the API', async () => {
    vi.mocked(updateSwimlane).mockReset()
    const props = defaultProps()
    const { user, input } = await startRename(props)
    await user.clear(input)
    await user.type(input, '   {Enter}')
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(updateSwimlane).not.toHaveBeenCalled()
    expect(props.onSwimlaneUpdated).not.toHaveBeenCalled()
  })

  it('an unchanged name closes the editor without calling the API', async () => {
    vi.mocked(updateSwimlane).mockReset()
    const props = defaultProps()
    const { user } = await startRename(props)
    await user.keyboard('{Enter}')
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(updateSwimlane).not.toHaveBeenCalled()
  })

  it('a later successful rename clears an earlier failure alert', async () => {
    vi.mocked(updateSwimlane).mockReset()
    vi.mocked(updateSwimlane).mockRejectedValueOnce(new Error('500'))
    vi.mocked(updateSwimlane).mockResolvedValueOnce({ ...swimlane, name: 'Second' })
    const props = defaultProps()
    const user = userEvent.setup()
    render(<SwimlaneRow {...props} />)
    await user.click(screen.getByRole('button', { name: 'Customer A' }))
    await user.clear(screen.getByDisplayValue('Customer A'))
    await user.type(screen.getByRole('textbox'), 'First{Enter}')
    expect(await findFilledAlert()).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Customer A' }))
    await user.clear(screen.getByRole('textbox'))
    await user.type(screen.getByRole('textbox'), 'Second{Enter}')
    await waitFor(() => expect((filledAlerts()[0] ?? null)).toBeNull())
    expect(props.onSwimlaneUpdated).toHaveBeenCalledTimes(1)
  })
})

describe('SwimlaneRow — height resize handle (#1900)', () => {
  const handle = (c: HTMLElement) => c.querySelector('.cursor-row-resize') as HTMLElement | null

  // #3378 — the handle also renders on a collapsed lane, whose strip React gives no min height.
  it('does not leave a collapsed lane\'s strip tall after a height drag', () => {
    function Harness() {
      const [h, setH] = useState<number | undefined>(undefined)
      return <SwimlaneRow {...defaultProps()} collapsed setSwimlaneHeight={setH} minHeight={h} />
    }
    const { container } = render(<Harness />)
    fireEvent.mouseDown(handle(container)!, { clientY: 100 })
    fireEvent.mouseMove(window, { clientY: 400 })
    fireEvent.mouseUp(window)
    expect((screen.getByTestId('swimlane-collapsed-strip')).style.minHeight).toBe('')
  })

  it('hands the row back to React on release and when it unmounts mid-drag', () => {
    const frames: FrameRequestCallback[] = []
    const spy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => frames.push(cb))
    const setH = vi.fn()
    const { container, unmount } = render(<SwimlaneRow {...defaultProps()} setSwimlaneHeight={setH} />)
    const row = container.querySelector('[data-swimlane-grid="expanded"]') as HTMLElement
    fireEvent.mouseDown(handle(container)!, { clientY: 100 })
    fireEvent.mouseMove(window, { clientY: 300 })
    frames.shift()!(0)
    expect(row.style.minHeight).toBe('200px')
    unmount()
    expect(row.style.minHeight).toBe('')
    fireEvent.mouseUp(window)
    expect(setH).not.toHaveBeenCalled()
    spy.mockRestore()
  })

  it('is absent without setSwimlaneHeight (absent-input branch) and for a no-match lane', () => {
    const a = render(<SwimlaneRow {...defaultProps()} />)
    expect(handle(a.container)).toBeNull()
    a.unmount()
    const b = render(<SwimlaneRow {...defaultProps()} setSwimlaneHeight={vi.fn()} noMatch />)
    expect(handle(b.container)).toBeNull()
  })

  it('drags the height by the vertical delta from the row height and stops on mouseup', () => {
    const setH = vi.fn()
    const { container } = render(<SwimlaneRow {...defaultProps()} setSwimlaneHeight={setH} minHeight={80} />)
    fireEvent.mouseDown(handle(container)!, { clientY: 100 })
    fireEvent.mouseMove(window, { clientY: 130 })
    // One update per frame (#3378): the moves coalesce and mouseup flushes the last.
    expect(setH).not.toHaveBeenCalled()
    fireEvent.mouseMove(window, { clientY: 90 })
    fireEvent.mouseUp(window)
    // jsdom lays nothing out, so the measured start height is 0.
    expect(setH.mock.calls).toEqual([[-10]])
    setH.mockClear()
    fireEvent.mouseMove(window, { clientY: 200 })
    expect(setH).not.toHaveBeenCalled()
  })
})

// #2714 — the real band tells the lane sort what it draws; nothing here mocks that wiring.
describe('SwimlaneRow — sortBand wiring (#2714)', () => {
  const defs = [1, 2, 3].map((id) => ({
    id, uid: `sf${id}`, name: `Field ${id}`, field_type: 'text', choices: [], choice_colors: {}, position: id,
    show_on_row: false, is_admin_only: false, band_visibility: id === 3 ? 'details' : 'band',
  })) as unknown as SwimlaneCustomFieldDefinition[]
  const lane = { ...swimlane, custom_field_values: defs.map((d) => ({ field_definition: d.id, value: `value ${d.id}` })) }
  const probe = (key: string, probed: Swimlane = lane) => (band: LaneBandReport) => {
    const o = laneSortOptions(defs, [], true).find((x) => x.key === key)
    const ctx = { cards: [] as Card[], columns, shownCardIds: null }
    return <span data-testid="probe" data-collapsed={String(band.collapsed)} data-wip-shown={String(band.wipShown)}>{laneSortBandValue(probed, o, ctx, { fieldIds: band.fieldIds, wipShown: band.wipShown, valueKeysShown: band.valueKeysShown, healthWordShown: band.healthWordShown, fieldDefs: defs }) ?? 'none'}</span>
  }

  it('shows a Details-tier field once, and nothing for a field the band draws', () => {
    const { unmount } = render(<SwimlaneRow {...defaultProps()} swimlane={lane} swimlaneFieldDefinitions={defs} sortBand={probe('f:3')} />)
    expect(screen.getByTestId('probe')).toHaveTextContent('Field 3: value 3')
    unmount()
    render(<SwimlaneRow {...defaultProps()} swimlane={lane} swimlaneFieldDefinitions={defs} sortBand={probe('f:1')} />)
    expect(screen.getByTestId('probe')).toHaveTextContent('none')
  })

  it('reports collapsed only for a collapsed lane', () => {
    const { unmount } = render(<SwimlaneRow {...defaultProps()} swimlane={lane} swimlaneFieldDefinitions={defs} sortBand={probe('f:3')} />)
    expect(screen.getByTestId('probe')).toHaveAttribute('data-collapsed', 'false')
    unmount()
    render(<SwimlaneRow {...defaultProps()} swimlane={lane} swimlaneFieldDefinitions={defs} collapsed sortBand={probe('f:3')} />)
    expect(screen.getByTestId('probe')).toHaveAttribute('data-collapsed', 'true')
  })

  it('reports a WIP line only for a violated WIP limit, not an over-weight one', () => {
    const heavy = [makeCard({ id: 1, weight: 9 })]
    const { unmount } = render(<SwimlaneRow {...defaultProps()} swimlane={{ ...lane, wip_limit: 5, weight_limit: 3 }} cards={heavy} sortBand={probe('f:3')} />)
    expect(screen.getByTestId('probe')).toHaveAttribute('data-wip-shown', 'false')
    unmount()
    const two = [makeCard({ id: 1 }), makeCard({ id: 2, uid: 'carduid00002' })]
    render(<SwimlaneRow {...defaultProps()} swimlane={{ ...lane, wip_limit: 1 }} cards={two} sortBand={probe('f:3')} />)
    expect(screen.getByTestId('probe')).toHaveAttribute('data-wip-shown', 'true')
  })

  it('shows a Card count sort once: not while the expanded band draws it as a value, and again once collapsed', () => {
    const countValue = { id: 1, uid: 'cv1', label: 'Cards', aggregate: 'count' as const, field: null, card_scope: 'all' as const, scope_label: null, scope_column_ids: [], filter_mode: 'follow' as const, placement: 'swimlane' as const, group_by: 'swimlane' as const, group_field: null, show_on_share_link: false, position: 1 }
    const cv = { definitions: [countValue] as unknown as import('../types').ComputedValueDefinition[], results: new Map(), filterActive: false, changed: new Set<string>(), fields: [] }
    const { unmount } = render(<SwimlaneRow {...defaultProps()} swimlane={lane} computedValues={cv} sortBand={probe('card_count')} />)
    expect(screen.getByTestId('probe')).toHaveTextContent('none')
    unmount()
    render(<SwimlaneRow {...defaultProps()} swimlane={lane} collapsed computedValues={cv} sortBand={probe('card_count')} />)
    expect(screen.getByTestId('probe')).toHaveTextContent('0 cards')
  })

  it('names the health status on a collapsed band (shape only) and not on an expanded one', () => {
    const l = { ...lane, effective_health_status: 'off_track' as const, health_status: 'off_track' as const }
    const { unmount } = render(<SwimlaneRow {...defaultProps()} swimlane={l} sortBand={probe('health', l)} />)
    expect(screen.getByTestId('probe')).toHaveTextContent('none')
    unmount()
    render(<SwimlaneRow {...defaultProps()} swimlane={l} collapsed sortBand={probe('health', l)} />)
    expect(screen.getByTestId('probe')).toHaveTextContent('Health: Off track')
  })
})

describe('SwimlaneRow hands the card ownership rule to its cells (#3089)', () => {
  it.each([true, false])('passes canModifyOthers=%s to every cell', (canModifyOthers) => {
    render(<SwimlaneRow {...defaultProps()} canModifyOthers={canModifyOthers} />)
    for (const c of columns) {
      expect(screen.getByTestId(`cell-${c.id}-${swimlane.id}`)).toHaveAttribute('data-can-modify-others', String(canModifyOthers))
    }
  })
})
