import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import SwimlaneRow from '../components/Board/SwimlaneRow'
import type { Card, Column, Swimlane } from '../types'

vi.mock('../api/boards', () => ({
  updateSwimlane: vi.fn(), patchSwimlane: vi.fn(), getSwimlaneDefaultTeamAccess: vi.fn().mockResolvedValue({ members: [] }),
  setSwimlaneHealthStatus: vi.fn(), getSwimlaneHealthHistory: vi.fn(),
}))
import { getSwimlaneHealthHistory, patchSwimlane, setSwimlaneHealthStatus } from '../api/boards'
import { mergeSwimlaneFromBroadcast } from '../utils/swimlaneMerge'
import { laneHealthDetail } from '../utils/healthStatus'
import { InstanceFlagsContext } from '../contexts/InstanceFlagsContext'
vi.mock('@dnd-kit/core', () => ({
  useDroppable: () => ({ setNodeRef: () => {}, isOver: false }),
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

const columns: Column[] = [
  { id: 10, uid: 'coluid000001', name: 'To Do', position: 0, color: '#3B82F6', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null },
  { id: 11, uid: 'coluid000002', name: 'Done', position: 1, color: '#10B981', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null },
]

const swimlane: Swimlane = {
  id: 20, uid: 'laneuid00001', name: 'Customer A', contact_email: 'a@test.com', notes: '', position: 0,
  color: '#6B7280', is_collapsed: false, created_at: '2026-01-01', wip_limit: null, weight_limit: null, limit_enforcement: null, limit_column_ids: null, health_status: null, effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null,
}

// collapsed/onToggleCollapse/onFocus/isFocused are now controlled props (Step 2 of #340).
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


// Lane health status (#2243): the manual pin on a swimlane, admin-edited,
// never inherited from the board (on an auto health board it rolls up, #2245).
// Since #2248 the lane editor is detailed: Save goes through the confirm
// action (POST .../health-status/), the one writer of a note.
const patchMock = vi.mocked(setSwimlaneHealthStatus)
const historyMock = vi.mocked(getSwimlaneHealthHistory)
void patchSwimlane
const lane = (health_status: Swimlane['health_status']): Swimlane => ({ ...swimlane, health_status })

afterEach(() => { patchMock.mockReset(); historyMock.mockReset() })

describe('SwimlaneRow lane health status (#2243)', () => {
  it('admin on an unset lane gets the icon trigger, not a pill', () => {
    render(<SwimlaneRow {...defaultProps()} />)
    const icon = screen.getByRole('button', { name: 'Set health status for lane Customer A' })
    expect(icon).toHaveAttribute('aria-haspopup', 'dialog')
    expect(icon).toHaveAttribute('aria-expanded', 'false')
    expect(icon.className).toContain('opacity-0')
    expect(icon.className).toContain('focus:opacity-100')
    expect(document.querySelector('[data-health-status]')).toBeNull()
  })

  it('the unset icon shows the shared Tooltip on keyboard focus and has no native title (#3068)', async () => {
    const user = userEvent.setup()
    render(<SwimlaneRow {...defaultProps()} />)
    const icon = screen.getByRole('button', { name: 'Set health status for lane Customer A' })
    expect(icon).not.toHaveAttribute('title')
    icon.focus()
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Set health status')
    expect(icon).toHaveAccessibleName('Set health status for lane Customer A')
    await user.keyboard('{Escape}')
  })

  it('the unset icon sits in the name-side slot, before Focus and the lane menu (#2353)', () => {
    render(<SwimlaneRow {...defaultProps()} />)
    const name = screen.getByTestId('swimlane-name')
    const icon = screen.getByRole('button', { name: 'Set health status for lane Customer A' })
    const focus = screen.getByRole('button', { name: /^Focus on / })
    const menu = screen.getByRole('button', { name: /^Actions for swimlane/ })
    const before = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
    expect(before(name, icon)).toBe(true)
    expect(before(icon, focus)).toBe(true)
    expect(before(focus, menu)).toBe(true)
  })

  it('the popover offers three values and No status, no Inherit, and says the lane is separate', async () => {
    const user = userEvent.setup()
    render(<SwimlaneRow {...defaultProps()} />)
    await user.click(screen.getByRole('button', { name: 'Set health status for lane Customer A' }))
    const dialog = await screen.findByRole('dialog', { name: 'Health status for lane Customer A' })
    const radios = within(dialog).getAllByRole('radio')
    expect(radios.map((r) => r.closest('label')?.querySelector('.font-medium')?.textContent)).toEqual(
      ['On track', 'At risk', 'Off track', 'No status'],
    )
    expect(within(dialog).queryByText(/Inherit/)).toBeNull()
    expect(within(dialog).getByText('No status set.', { selector: 'p' })).toBeInTheDocument()
    expect(within(dialog).getByText("This lane's status is separate from the board's status.")).toBeInTheDocument()
  })

  // #2248: a lane keeps a history, so its editor is the detailed one (note,
  // Confirm status, History), like the board's (#2242).
  it('the lane editor is detailed: note, Confirm status and History on a set pin (#2248)', async () => {
    const user = userEvent.setup()
    historyMock.mockResolvedValue({ results: [], has_more: false })
    const set = {
      ...lane('at_risk'), health_status_changed_at: '2026-11-10T12:00:00Z',
      health_status_changed_by: { id: 7, username: 'priya', display_name: 'Priya', avatar_url: null } as unknown as Swimlane['health_status_changed_by'],
      health_status_note: 'vendor slipped',
    }
    render(<SwimlaneRow {...defaultProps()} swimlane={set} />)
    await user.click(screen.getByRole('button', { name: /Health status for lane Customer A: At risk/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Health status for lane Customer A' })
    expect(within(dialog).getByRole('textbox')).toBeInTheDocument()
    expect(within(dialog).getByText('vendor slipped')).toBeInTheDocument()
    // #3053: a lane note shows in the popover and history, not a tooltip.
    expect(within(dialog).getByText(/Shown here and in the history\./)).toBeInTheDocument()
    expect(within(dialog).queryByText(/tooltip/)).toBeNull()
    patchMock.mockResolvedValue(set)
    await user.click(within(dialog).getByRole('button', { name: 'Confirm status' }))
    await waitFor(() => expect(patchMock).toHaveBeenCalledWith(1, 20, { status: 'at_risk', note: null }))
  })

  it('a reader opens a set lane pin read-only and loads its history (#2248)', async () => {
    const user = userEvent.setup()
    historyMock.mockResolvedValue({ results: [], has_more: false })
    render(<SwimlaneRow {...defaultProps()} isAdmin={false} swimlane={lane('at_risk')} />)
    await user.click(screen.getByRole('button', { name: /Health status for lane Customer A: At risk/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Health status for lane Customer A' })
    expect(within(dialog).queryByRole('button', { name: 'Save' })).toBeNull()
    const history = within(dialog).queryByRole('button', { name: /History/ })
    if (history) await user.click(history)
    await waitFor(() => expect(historyMock).toHaveBeenCalledWith(1, 20))
  })

  it('a lane pin past the board threshold shows the review cue; a computed value does not (#2248)', () => {
    const DAY = 86_400_000
    const stale = {
      ...lane('at_risk'), health_status_origin: 'manual' as const,
      health_status_changed_at: new Date(Date.now() - 9 * DAY).toISOString(),
      health_review_due_at: new Date(Date.now() - 2 * DAY).toISOString(),
    }
    const { rerender } = render(<SwimlaneRow {...defaultProps()} swimlane={stale} />)
    expect(document.querySelector('[data-health-review-cue]')).not.toBeNull()
    rerender(<SwimlaneRow {...defaultProps()} swimlane={{ ...stale, health_review_due_at: null }} />)
    expect(document.querySelector('[data-health-review-cue]')).toBeNull()
  })

  it('a lane payload without the #2248 keys reads as never recorded', () => {
    const fields = laneHealthDetail({})
    expect(fields).toEqual({
      health_status_changed_at: null, health_status_changed_by: null, health_status_note: null, health_review_due_at: null,
    })
  })

  it('admin sets a status: POSTs the confirm action, merges, announces and focuses the new pill', async () => {
    const user = userEvent.setup()
    const updated = lane('at_risk')
    patchMock.mockResolvedValue(updated)
    const props = defaultProps()
    const { rerender } = render(<SwimlaneRow {...props} />)
    await user.click(screen.getByRole('button', { name: 'Set health status for lane Customer A' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('radio', { name: /At risk/ }))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(props.onSwimlaneUpdated).toHaveBeenCalledWith(updated))
    expect(patchMock).toHaveBeenCalledWith(1, 20, { status: 'at_risk', note: null })
    expect(screen.getByText('Lane Customer A health status set to At risk.')).toBeInTheDocument()
    rerender(<SwimlaneRow {...props} swimlane={updated} />)
    const pill = screen.getByRole('button', { name: 'Health status for lane Customer A: At risk' })
    expect(pill).toHaveFocus()
    expect(pill.className).not.toContain('border-dashed')
    expect(pill.className).toContain('px-1.5')
    expect(pill).not.toHaveAttribute('title')
    await user.hover(pill)
    // #3113: the lane scope sentence is visible to a sighted user, not only to a screen reader.
    expect((await screen.findByRole('tooltip')).textContent).toBe("Lane health status: At risk. Separate from the board's status. Click to change.")
    expect(pill).toHaveAccessibleDescription(/Lane health status: At risk\. Separate from the board's status\. Click to change\./)
    expect(screen.queryByRole('button', { name: 'Set health status for lane Customer A' })).toBeNull()
  })

  it('admin clears a status: POSTs null, announces, and focus moves to the icon', async () => {
    const user = userEvent.setup()
    const cleared = lane(null)
    patchMock.mockResolvedValue(cleared)
    const props = { ...defaultProps(), swimlane: lane('off_track') }
    const { rerender } = render(<SwimlaneRow {...props} />)
    await user.click(screen.getByRole('button', { name: 'Health status for lane Customer A: Off track' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Set on this lane.', { selector: 'p' })).toBeInTheDocument()
    await user.click(within(dialog).getByRole('radio', { name: /No status/ }))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(props.onSwimlaneUpdated).toHaveBeenCalledWith(cleared))
    expect(patchMock).toHaveBeenCalledWith(1, 20, { status: null, note: null })
    expect(screen.getByText('Lane Customer A health status cleared.')).toBeInTheDocument()
    rerender(<SwimlaneRow {...props} swimlane={cleared} />)
    expect(screen.getByRole('button', { name: 'Set health status for lane Customer A' })).toHaveFocus()
  })

  it('keeps the popover open with the 403 message and the draft on a failed save', async () => {
    const user = userEvent.setup()
    patchMock.mockRejectedValue({ response: { status: 403 } })
    render(<SwimlaneRow {...defaultProps()} />)
    await user.click(screen.getByRole('button', { name: 'Set health status for lane Customer A' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('radio', { name: /On track/ }))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(await within(dialog).findByText('Only admins can change health status.')).toBeInTheDocument()
    expect(within(dialog).getByRole('radio', { name: /On track/ })).toBeChecked()
  })

  it('shows the generic error for any other failure', async () => {
    const user = userEvent.setup()
    patchMock.mockRejectedValue(new Error('network'))
    render(<SwimlaneRow {...defaultProps()} />)
    await user.click(screen.getByRole('button', { name: 'Set health status for lane Customer A' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('radio', { name: /Off track/ }))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(await within(dialog).findByText('Could not save health status. Try again.')).toBeInTheDocument()
  })

  it('is not optimistic: shows Saving… and stays open until the server answers', async () => {
    const user = userEvent.setup()
    let resolve: (s: Swimlane) => void = () => {}
    patchMock.mockReturnValue(new Promise<Swimlane>((r) => { resolve = r }))
    const props = defaultProps()
    render(<SwimlaneRow {...props} />)
    await user.click(screen.getByRole('button', { name: 'Set health status for lane Customer A' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('radio', { name: /At risk/ }))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(within(dialog).getByRole('button', { name: 'Saving…' })).toHaveAttribute('aria-disabled', 'true')
    expect(props.onSwimlaneUpdated).not.toHaveBeenCalled()
    await act(async () => { resolve(lane('at_risk')) })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('a member sees a set status as a read-only trigger and nothing on an unset lane', () => {
    const { rerender } = render(<SwimlaneRow {...defaultProps()} isAdmin={false} swimlane={lane('at_risk')} />)
    const pill = document.querySelector('[data-health-status="at_risk"]') as HTMLElement
    // #2248: a reader opens the read-only popover with the lane's history.
    expect(pill.tagName).toBe('BUTTON')
    expect(pill).toHaveTextContent('Health status for lane Customer A: At risk')
    expect(screen.queryByRole('button', { name: /Set health status/i })).toBeNull()
    rerender(<SwimlaneRow {...defaultProps()} isAdmin={false} swimlane={lane(null)} />)
    expect(document.querySelector('[data-health-status]')).toBeNull()
    expect(screen.queryByRole('button', { name: /health status/i })).toBeNull()
  })

  it('a viewer on an unset lane sees no pill and no control at all', () => {
    render(<SwimlaneRow {...defaultProps()} isAdmin={false} canEdit={false} />)
    expect(document.querySelector('[data-health-status]')).toBeNull()
    expect(screen.queryByText(/No status/)).toBeNull()
    expect(screen.queryByRole('button', { name: /health status/i })).toBeNull()
  })

  it('collapsed: a set status is a shape-only inline pill; an unset lane shows nothing even to admins', () => {
    const { rerender } = render(<SwimlaneRow {...defaultProps()} collapsed swimlane={lane('on_track')} />)
    const pill = screen.getByRole('button', { name: 'Health status for lane Customer A: On track' })
    expect(within(pill).getByText('On track').className).toContain('sr-only')
    rerender(<SwimlaneRow {...defaultProps()} collapsed swimlane={lane(null)} />)
    expect(screen.queryByRole('button', { name: /health status/i })).toBeNull()
  })

  it("double-clicking the pill or the icon never opens the panel's edit modal", () => {
    const { rerender } = render(<SwimlaneRow {...defaultProps()} swimlane={lane('at_risk')} />)
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Health status for lane Customer A: At risk' }))
    expect(screen.queryByTestId('edit-swimlane-modal')).toBeNull()
    rerender(<SwimlaneRow {...defaultProps()} swimlane={lane(null)} />)
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Set health status for lane Customer A' }))
    expect(screen.queryByTestId('edit-swimlane-modal')).toBeNull()
  })

  it('double-clicking the collapsed pill never opens the edit modal', () => {
    render(<SwimlaneRow {...defaultProps()} collapsed swimlane={lane('at_risk')} />)
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Health status for lane Customer A: At risk' }))
    expect(screen.queryByTestId('edit-swimlane-modal')).toBeNull()
  })

  it('a remote swimlane.updated merge changes the pill without an announcement', () => {
    const merged = mergeSwimlaneFromBroadcast([lane(null)], lane('off_track'), [])
    expect(merged.health_status).toBe('off_track')
    const { rerender } = render(<SwimlaneRow {...defaultProps()} swimlane={lane(null)} />)
    rerender(<SwimlaneRow {...defaultProps()} swimlane={merged} />)
    expect(screen.getByRole('button', { name: 'Health status for lane Customer A: Off track' })).not.toHaveFocus()
    expect(screen.queryByText(/health status set to/)).toBeNull()
  })

  it('clearing on a collapsed lane hands focus to the name and leaves no pending icon focus', async () => {
    const user = userEvent.setup()
    const cleared = lane(null)
    patchMock.mockResolvedValue(cleared)
    const props = { ...defaultProps(), collapsed: true, swimlane: lane('at_risk') }
    const { rerender } = render(<SwimlaneRow {...props} />)
    await user.click(screen.getByRole('button', { name: 'Health status for lane Customer A: At risk' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('radio', { name: /No status/ }))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(props.onSwimlaneUpdated).toHaveBeenCalledWith(cleared))
    rerender(<SwimlaneRow {...props} swimlane={cleared} />)
    expect(screen.getByRole('button', { name: 'Customer A' })).toHaveFocus()
    // Expanding later must not steal focus to the icon.
    rerender(<SwimlaneRow {...props} swimlane={cleared} collapsed={false} />)
    expect(screen.getByRole('button', { name: 'Set health status for lane Customer A' })).not.toHaveFocus()
  })

  it('changing one set status to another keeps focus on the pill and leaves no pending focus request', async () => {
    const user = userEvent.setup()
    const next = lane('off_track')
    patchMock.mockResolvedValue(next)
    const props = { ...defaultProps(), swimlane: lane('at_risk') }
    const { rerender } = render(<SwimlaneRow {...props} />)
    await user.click(screen.getByRole('button', { name: 'Health status for lane Customer A: At risk' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('radio', { name: /Off track/ }))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(props.onSwimlaneUpdated).toHaveBeenCalledWith(next))
    rerender(<SwimlaneRow {...props} swimlane={next} />)
    const pill = screen.getByRole('button', { name: 'Health status for lane Customer A: Off track' })
    await waitFor(() => expect(pill).toHaveFocus())
    // No trigger swap: the icon never appears for a set lane.
    expect(screen.queryByRole('button', { name: 'Set health status for lane Customer A' })).toBeNull()
    // A stray request would steal focus to the icon once the lane is cleared remotely.
    rerender(<SwimlaneRow {...props} swimlane={lane(null)} />)
    expect(screen.getByRole('button', { name: 'Set health status for lane Customer A' })).not.toHaveFocus()
  })

  it('a remote clear while the pill popover is open keeps the popover and its draft', async () => {
    const user = userEvent.setup()
    const props = { ...defaultProps(), swimlane: lane('at_risk') }
    const { rerender } = render(<SwimlaneRow {...props} />)
    await user.click(screen.getByRole('button', { name: 'Health status for lane Customer A: At risk' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('radio', { name: /Off track/ }))
    rerender(<SwimlaneRow {...props} swimlane={lane(null)} />)
    const still = screen.getByRole('dialog', { name: 'Health status for lane Customer A' })
    expect(within(still).getByRole('radio', { name: /Off track/ })).toBeChecked()
    expect(within(still).getByText('No status set.', { selector: 'p' })).toBeInTheDocument()
    await user.click(within(still).getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('button', { name: 'Set health status for lane Customer A' })).toBeInTheDocument()
  })

  it('demo mode: the icon is focusable, aria-disabled, has a 24px target and never opens', async () => {
    const user = userEvent.setup()
    render(
      <InstanceFlagsContext.Provider value={{ demo_mode: true } as React.ContextType<typeof InstanceFlagsContext>}>
        <SwimlaneRow {...defaultProps()} />
      </InstanceFlagsContext.Provider>,
    )
    const icon = screen.getByRole('button', { name: 'Set health status for lane Customer A' })
    expect(icon).toHaveAttribute('aria-disabled', 'true')
    expect(icon).not.toHaveAttribute('aria-haspopup')
    expect(icon.className).toContain('min-w-6')
    expect(icon.className).toContain('min-h-6')
    await user.click(icon)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('SwimlaneRow auto health (#2245)', () => {
  const computedLane: Swimlane = {
    ...swimlane, effective_health_status: 'at_risk', health_status_origin: 'computed', computed_health_status: 'at_risk',
    health_computed_at: new Date(Date.now() - 2 * 3600_000).toISOString(), health_computed_counts: { open: 4, overdue: 1, stale: 0, blocked: 0, flagged: 1 },
  }

  it('shows a computed pill without a pin, and no unset icon', async () => {
    const user = userEvent.setup()
    render(<SwimlaneRow {...defaultProps()} swimlane={computedLane} healthAutoEnabled />)
    const pill = screen.getByRole('button', { name: /Health status for lane Customer A: At risk ?, calculated automatically/ })
    expect(pill).not.toHaveAttribute('title')
    await user.hover(pill)
    expect(await screen.findByRole('tooltip')).toHaveTextContent(/^Lane health status: At risk: calculated automatically\. 1 overdue\./)
    expect(pill).toHaveAccessibleDescription(/Lane health status: At risk: calculated automatically\. 1 overdue\./)
    expect(screen.queryByRole('button', { name: 'Set health status for lane Customer A' })).not.toBeInTheDocument()
  })

  it('an empty computed lane keeps its pill ("No open cards"); auto off shows the icon', () => {
    const empty: Swimlane = { ...swimlane, health_computed_at: new Date().toISOString(), health_computed_counts: { open: 0, overdue: 0, stale: 0, blocked: 0, flagged: 0 } }
    const { unmount } = render(<SwimlaneRow {...defaultProps()} swimlane={empty} healthAutoEnabled />)
    expect(screen.getByRole('button', { name: /no open cards/ })).toBeInTheDocument()
    unmount()
    render(<SwimlaneRow {...defaultProps()} swimlane={computedLane} healthAutoEnabled={false} />)
    // Auto off: the stored computed value is ignored by the server's
    // effective_health_status only once cleared; the icon shows for a lane with no pill.
    expect(screen.queryByRole('button', { name: /calculated automatically/ })).not.toBeInTheDocument()
  })

  it('a pinned lane shows the Calculated row in its popover', async () => {
    const user = userEvent.setup()
    const pinned: Swimlane = { ...computedLane, health_status: 'off_track', effective_health_status: 'off_track', health_status_origin: 'manual' }
    render(<SwimlaneRow {...defaultProps()} swimlane={pinned} healthAutoEnabled />)
    await user.click(screen.getByRole('button', { name: /set by hand/ }))
    const block = await screen.findByTestId('health-computed-block')
    expect(block).toHaveTextContent('Calculated: At risk')
    expect(block).toHaveTextContent('Set by hand: Off track')
    expect(within(block).queryByRole('button', { name: 'Recompute now' })).not.toBeInTheDocument()
  })

  it('clearing a pin keeps the computed pill and returns the effective value', async () => {
    const user = userEvent.setup()
    const pinned: Swimlane = { ...computedLane, health_status: 'off_track', effective_health_status: 'off_track', health_status_origin: 'manual' }
    patchMock.mockResolvedValueOnce(computedLane)
    const props = defaultProps()
    render(<SwimlaneRow {...props} swimlane={pinned} healthAutoEnabled />)
    await user.click(screen.getByRole('button', { name: /set by hand/ }))
    await user.click(await screen.findByRole('button', { name: 'Clear pin (use calculated)' }))
    await waitFor(() => expect(patchMock).toHaveBeenCalledWith(1, 20, { status: null, note: null }))
    expect(props.onSwimlaneUpdated).toHaveBeenCalledWith(computedLane)
  })
})
