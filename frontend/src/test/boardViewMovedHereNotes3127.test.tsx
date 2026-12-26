/**
 * BoardView wiring for the one-time "Moved here" notes (#3127), now first-meet messages decided by #3201's
 * `useFirstMeetMessage`: what opening Board actions or View spends, that a note is never spent unseen, Esc order,
 * the tour hold-back, the phone flag on the View note, and that a column tip never shows with a note.
 */
import { BoardHeaderSlotContext } from '../components/Board/boardHeaderSlot'
import { flagsWrapper } from './instanceFlagsWrapper'
import { useColumnRulesSwitchSnapshot } from '../utils/columnRulesSwitchStore'
import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockDismiss = vi.hoisted(() => vi.fn())
const mockPrefs = vi.hoisted(() => vi.fn())
vi.mock('../api/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/auth')>()),
  dismissNotice: (...a: unknown[]) => mockDismiss(...a),
  updateQuietDefaultsPrefs: (...a: unknown[]) => mockPrefs(...a),
}))
import React from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEscapeStack } from '../hooks/useEscapeStack'
import { markOnboardingTourRunning } from '../utils/onboardingTourRunning'
import { ADD_CARD_EVENT } from '../utils/addCardEvent'
import BoardView from '../components/Board/BoardView'
import type { BoardFull, User } from '../types'
import type { BoardContextType } from '../contexts/BoardContext'
import type { CollisionDetection } from '@dnd-kit/core'

let mockSearchParams = new URLSearchParams()
const mockSetSearchParams = vi.fn()

// The latest DndContext onDragStart, so a test can start a drag (mouse or keyboard: both reach BoardView this way).
const dnd = vi.hoisted(() => ({ onDragStart: null as null | ((e: { active: { id: string } }) => void) }))
vi.mock('@dnd-kit/core', () => ({
  DndContext: ({ children, onDragStart }: { children: React.ReactNode; onDragStart: (e: { active: { id: string } }) => void }) => {
    dnd.onDragStart = onDragStart
    return <div>{children}</div>
  },
  DragOverlay: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  MouseSensor: class { static activators = [] },
  TouchSensor: class {},
  KeyboardSensor: class {},
  closestCenter: vi.fn((_args: Parameters<CollisionDetection>[0]) => []),
  useSensor: () => ({}),
  useSensors: () => [],
  useDroppable: () => ({ setNodeRef: () => {}, isOver: false }),
}))

vi.mock('@dnd-kit/sortable', () => ({
  SortableContext: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  horizontalListSortingStrategy: {},
  verticalListSortingStrategy: {},
  arrayMove: vi.fn(),
  useSortable: () => ({ setNodeRef: () => {}, attributes: {}, listeners: {}, transform: null, transition: undefined, isDragging: false }),
}))

vi.mock('react-router-dom', () => ({
  // BoardView reads navigation state for the board-invite joined notice (#1444).
  useLocation: () => ({ pathname: '/', search: '', hash: '', state: null, key: 'default' }),
  useSearchParams: () => {
    const [params, setParams] = React.useState<URLSearchParams>(() => new URLSearchParams(mockSearchParams))
    const setter = (next: URLSearchParams | Record<string, string> | ((prev: URLSearchParams) => URLSearchParams), _opts?: unknown) => {
      mockSetSearchParams(next, _opts)
      const resolved = typeof next === 'function'
        ? next(params)
        : next instanceof URLSearchParams
          ? next
          : new URLSearchParams(next as Record<string, string>)
      setParams(new URLSearchParams(resolved))
    }
    return [params, setter] as const
  },
  useNavigate: () => vi.fn(),
  MemoryRouter: ({ children }: { children: React.ReactNode }) => children,
}))

const env = vi.hoisted(() => ({ status: 'connected', stale: false, phone: false }))
vi.mock('../hooks/useBoardSocket', () => ({
  useBoardSocket: () => ({ connected: env.status === 'connected', status: env.status, lastEventAt: null, reconnectAttempt: 0 }),
}))
vi.mock('../hooks/useIsStale', () => ({ useIsStale: () => env.stale }))
vi.mock('../hooks/useBoardLastEvent', () => ({ useBoardLastEventAt: () => null, useIsBoardSocketStale: () => env.stale }))
vi.mock('../hooks/useIsPhoneViewport', () => ({ useIsPhoneViewport: () => env.phone }))

vi.mock('../hooks/useBoardPan', () => ({
  useBoardPan: () => {},
}))

let mockBoardContextValue: BoardContextType
vi.mock('../contexts/BoardContext', () => ({
  useBoardContext: () => mockBoardContextValue,
}))

vi.mock('../api/boards', () => ({
  exportBoardCsv: vi.fn(),
  exportBoardJson: vi.fn(),
}))

vi.mock('../components/Board/SummaryView', () => ({
  default: () => <div data-testid="summary-view">Summary</div>,
}))
vi.mock('../components/Board/AnalyticsView', () => ({
  default: () => <div data-testid="analytics-view">Analytics</div>,
}))
// SwimlaneRow double: one cell per column, exposing the same data attributes as BoardCell and
// recording the add-card request the header sends (#2317). A collapsed lane renders no cells.
// `lateCells.on` makes a lane mount its cells one commit after it expands, to exercise the
// requestAnimationFrame fallback in BoardView's pending add-card effect.
const lateCells = vi.hoisted(() => ({ on: false }))
vi.mock('../components/Board/SwimlaneRow', () => ({
  default: function SwimlaneRowDouble({ swimlane, columns, collapsed }: { swimlane: { id: number; name: string }; columns: { id: number }[]; collapsed: boolean }) {
    // While collapsed, arm the delay; on expand the effect below flips it one commit after the
    // parent's effect has already looked for the cells.
    const [ready, setReady] = React.useState(true)
    React.useEffect(() => { setReady(!collapsed || !lateCells.on) }, [collapsed])
    return (
    <div data-testid={`swim-${swimlane.id}`}>
      {!collapsed && ready && columns.map((c) => (
        <div
          key={c.id}
          data-board-cell
          data-column-id={c.id}
          data-swimlane-id={swimlane.id}
          data-testid={`cell-${swimlane.id}-${c.id}`}
          ref={(el) => {
            if (el && !(el as HTMLElement & { _wired?: boolean })._wired) {
              (el as HTMLElement & { _wired?: boolean })._wired = true
              el.addEventListener(ADD_CARD_EVENT, () => el.setAttribute('data-adding', 'true'))
            }
          }}
        />
      ))}
    </div>
    )
  },
}))
vi.mock('../components/Card/CardItem', () => ({
  default: ({ card }: { card: { title: string } }) => <div>{card.title}</div>,
}))
vi.mock('../components/Card/CardDetail', () => ({
  default: ({ card, onClose }: { card: { title: string }; onClose: () => void }) => (
    <div data-testid="card-detail">{card.title}<button onClick={onClose}>Close Detail</button></div>
  ),
}))
vi.mock('../components/Board/AddColumnModal', () => ({
  default: () => <div data-testid="add-column-modal" />,
}))
vi.mock('../components/Swimlane/AddSwimlaneModal', () => ({
  default: () => <div data-testid="add-swimlane-modal" />,
}))
vi.mock('../components/Board/BoardSettingsModal', () => ({
  default: () => <div data-testid="settings-modal" />,
}))
vi.mock('../components/Board/FilterBar', () => ({
  default: () => <div data-testid="filter-bar">FilterBar</div>,
  EMPTY_FILTER: { search: '', assigneeIds: [], labelIds: [], priorities: [], dueDate: null, customFields: {}, visibleCustomFieldFilterIds: [] },
  countActiveFilters: () => 0,
  isCustomFieldFilterActive: () => false,
}))
vi.mock('../components/Board/KeyboardShortcutsOverlay', () => ({
  default: ({ onClose }: { onClose: () => void }) => (
    <div data-testid="shortcuts-overlay"><button onClick={onClose}>Close Shortcuts</button></div>
  ),
}))
// A test double that stamps data-tooltip; `realTooltip.on` swaps in the real component for the focus test (#3041).
const realTooltip = vi.hoisted(() => ({ on: false }))
vi.mock('../components/Common/Tooltip', async () => {
  const { default: RealTooltip } = await vi.importActual<typeof import('../components/Common/Tooltip')>('../components/Common/Tooltip')
  return {
    /* eslint-disable-next-line @typescript-eslint/no-explicit-any -- test double for Tooltip's loosely-typed children prop, see Tooltip.tsx */
    default: (props: { content: string; children: React.ReactElement<any>; disabled?: boolean }) =>
      realTooltip.on ? <RealTooltip {...props} /> : React.cloneElement(props.children, { 'data-tooltip': props.content }),
  }
})
vi.mock('../components/Board/BulkActionToolbar', () => ({
  default: () => <div data-testid="bulk-toolbar" />,
}))
vi.mock('../components/Board/ArchivedCardsPanel', () => ({
  default: () => <div data-testid="archived-panel">Archived</div>,
}))
vi.mock('../hooks/useSavedFilters', () => ({
  useSavedFilters: () => ({
    savedFilters: [],
    loading: false,
    loaded: true,
    saveFilter: vi.fn(),
    removeFilter: vi.fn(),
    hydrateFilter: vi.fn(),
  }),
}))
vi.mock('../components/Board/MovementHistoryView', () => ({
  default: () => <div data-testid="movement-history-view" />,
}))

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const fakeUser: User = {
  id: 1, username: 'jdoe', email: 'j@example.com', first_name: 'Jane',
  last_name: 'Doe', avatar_url: '', display_name: 'Jane Doe',
  is_site_admin: false, must_change_password: false, must_change_username: false, has_usable_password: true,
  has_completed_tour: true,
}

function makeBoard(overrides: Partial<BoardFull> = {}): BoardFull {
  return {
    health_status: null, effective_health_status: null, health_status_source: null, health_status_changed_at: null, health_status_changed_by: null, health_status_note: null, health_review_days: null, health_review_due_at: null, health_auto_enabled: false, health_off_track_cards: 3, computed_health_status: null, health_computed_at: null, health_computed_counts: null, health_status_origin: null, default_preset: null,
    swimlane_rollup_field: null,
    commitment_column_uid: null,
    time_zone: null,
    cards_can_have_children: false,
    default_child_board: null,
    parent_name_singular: "",
    parent_name_plural: "",
    id: 1, uid: 'boarduid0001', name: 'Test Board', description: '', group: null, group_name: null,
    archived_card_count: 0,
    columns: [
      { id: 10, uid: 'coluid000001', name: 'To Do', position: 0, color: '#3B82F6', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null, staleness_threshold_days: 14, staleness_source: 'column' },
    ],
    swimlanes: [
      { id: 20, uid: 'laneuid00001', name: 'Customer A', contact_email: '', notes: '', position: 0, color: '#6B7280', is_collapsed: false, created_at: '2026-01-01', wip_limit: null, weight_limit: null, limit_enforcement: null, limit_column_ids: null, health_status: null, effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null },
    ],
    cards: [],
    labels: [],
    members: [{ id: 1, user: fakeUser, role: 'admin', is_moderator: false, joined_at: '' }],
    staleness_threshold_days: 7,
    stale_warning_pct: 50,
    allowed_priorities: ['low', 'medium', 'high', 'critical'] as BoardFull['allowed_priorities'],
    enforce_wip_limits: false, enforce_wip_hard: false, enforce_weight_limits: false, show_wip_at_limit: false, show_row_chip_field_names: true, lane_details_cap: 6, export_min_role: 'viewer', card_density: 'comfortable',
    is_starred: false,
    created_at: '', updated_at: '',
    current_user_role: 'admin',
    // #3285: Show as (so the View note) needs a mode beyond Cards; Matrix is offered once the board has a dimension.
    custom_field_definitions: [{ id: 7, uid: 'cfu7', name: 'Review', field_type: 'dropdown', is_dimension: true, choices: [], position: 0 }] as unknown as BoardFull['custom_field_definitions'],
    swimlane_custom_field_definitions: [],
    owner: fakeUser,
    capabilities: { movement_export: false },
    share_token: null,
    share_token_expires_at: null,
    share_link_active: false,
    ...overrides,
  }
}

function defaultContext(overrides: Partial<BoardContextType> = {}): BoardContextType {
  return {
    board: makeBoard(),
    loading: false,
    error: null,
    reload: vi.fn(),
    silentReload: vi.fn(),
    moveCard: vi.fn(),
    forceMoveCard: vi.fn(), forceMoveCardTo: vi.fn(),
    moveError: null,
    clearMoveError: vi.fn(),
    addCard: vi.fn(),
    removeCard: vi.fn(),
    archiveCard: vi.fn(),
    archiveCardByUid: vi.fn(),
    unarchiveCard: vi.fn(),
    addColumn: vi.fn(),
    removeColumn: vi.fn(),
    addSwimlane: vi.fn(),
    updateCard: vi.fn(),
    updateColumn: vi.fn(),
    addLabel: vi.fn(),
    updateLabel: vi.fn(),
    removeLabel: vi.fn(),
    applyCustomFieldDefinitions: vi.fn(),
    applyFieldSets: vi.fn(),
    applySwimlaneFieldDefinitions: vi.fn(),
    addMember: vi.fn(),
    updateMember: vi.fn(),
    removeMember: vi.fn(),
    applyColumnOrder: vi.fn(),
    applySwimlaneOrder: vi.fn(),
    reorderColumns: vi.fn(),
    reorderSwimlanes: vi.fn(),
    updateSwimlane: vi.fn(),
    removeSwimlane: vi.fn(),
    updateBoardSettings: vi.fn(),
    evictColumn: vi.fn(),
    evictSwimlane: vi.fn(),
    evictCardByUid: vi.fn(),
    mergeBoardState: vi.fn(),
    applyCardParents: vi.fn(),
    applyCardChildrenRollups: vi.fn(),
    ...overrides,
  }
}





function setBoard(overrides: Partial<BoardFull> = {}) {
  mockBoardContextValue = defaultContext({ board: makeBoard(overrides) })
}
/** An account that knew the old toolbar: the server lists only what it dismissed (plus the upgrade lines, off here). */
const knewOldToolbar = (dismissed: string[] = []) => ({ ...fakeUser, dismissed_notices: ['upgrade_line', 'upgrade_line_admin', ...dismissed] }) as User
const retired = () => mockDismiss.mock.calls.map((c) => c[0])
const newVisit = () => sessionStorage.clear()
const boardNote = () => screen.queryByTestId('moved-here-moved_board_actions')
const viewNote = () => screen.queryByTestId('moved-here-moved_view')
const viewButton = () => screen.getByRole('button', { name: 'View' })
const boardActionsButton = () => screen.getByRole('button', { name: /Board actions/ })

describe('BoardView — Moved here notes (#3127)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockDismiss.mockResolvedValue(undefined)
    mockSearchParams = new URLSearchParams()
    localStorage.clear()
    sessionStorage.clear()
    env.status = 'connected'
    env.stale = false
    env.phone = false
    setBoard()
  })

  it('a new account (the server lists the notes as dismissed) and an older server (no list) see no note', () => {
    const { unmount } = render(<BoardView currentUser={{ ...fakeUser, dismissed_notices: ['moved_board_actions', 'moved_view', 'upgrade_line', 'upgrade_line_admin'] } as User} />)
    expect(boardNote()).toBeNull()
    expect(viewNote()).toBeNull()
    unmount()
    render(<BoardView currentUser={fakeUser} />)
    expect(boardNote()).toBeNull()
  })

  it('an admin gets the issue copy; opening Board actions spends its note, and View follows on the next visit only', async () => {
    const { unmount } = render(<BoardView currentUser={knewOldToolbar()} onRenameBoard={vi.fn()} />)
    expect(boardNote()).toHaveTextContent(/Rename board, Board settings \(.+\), Export board and Full history are in Board actions now\./)
    expect(viewNote()).toBeNull()
    await userEvent.click(boardActionsButton())
    await waitFor(() => expect(retired()).toEqual(['moved_board_actions']))
    await userEvent.keyboard('{Escape}')
    expect(viewNote()).toBeNull() // one first-meet message per visit
    unmount()
    newVisit()
    render(<BoardView currentUser={knewOldToolbar(['moved_board_actions'])} />)
    expect(viewNote()).toHaveTextContent('Cards and Matrix are under Show as in View now. Press M to switch.')
  })

  it('a member is not told that admin-only items moved', () => {
    setBoard({ current_user_role: 'member', members: [{ id: 1, user: fakeUser, role: 'member', is_moderator: false, joined_at: '' }] })
    render(<BoardView currentUser={knewOldToolbar()} />)
    expect(boardNote()).toHaveTextContent('Export board and Full history are in Board actions now.')
    expect(boardNote()).not.toHaveTextContent(/Rename board|Board settings/)
  })

  it('a column tip and a Moved here note never show together', async () => {
    const tracked = { ...makeBoard().columns[0], tracks: [{ id: 1, field_id: 9, field_uid: 'f9', name: 'Design', position: 0 }] }
    setBoard({ current_user_role: 'member', members: [{ id: 1, user: fakeUser, role: 'member', is_moderator: false, joined_at: '' }], columns: [tracked] as BoardFull['columns'], cards_can_have_children: true })
    const tip = () => screen.queryByText(/has a check: Design/)
    const first = render(<BoardView currentUser={knewOldToolbar()} />)
    expect(boardNote()).toBeInTheDocument()
    expect(tip()).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Got it' }))
    // The visit was the note's: the waiting tip does not take its place.
    expect(boardNote()).toBeNull()
    expect(tip()).toBeNull()
    first.unmount()
    newVisit()
    const second = render(<BoardView currentUser={knewOldToolbar(['moved_board_actions'])} />)
    expect(viewNote()).toBeInTheDocument()
    expect(tip()).toBeNull()
    second.unmount()
    newVisit()
    render(<BoardView currentUser={knewOldToolbar(['moved_board_actions', 'moved_view'])} />)
    expect(tip()).toBeInTheDocument()
    expect(boardNote()).toBeNull()
    expect(viewNote()).toBeNull()
  })

  it('opening View while the Board actions note is up does not spend the View note unseen', async () => {
    render(<BoardView currentUser={knewOldToolbar()} />)
    expect(boardNote()).toBeInTheDocument()
    await userEvent.click(viewButton())
    await userEvent.keyboard('{Escape}')
    expect(retired()).toEqual([])
    expect(boardNote()).toBeInTheDocument()
  })

  it('opening View while its note is up spends it, and Got it returns focus to the trigger', async () => {
    const { unmount } = render(<BoardView currentUser={knewOldToolbar(['moved_board_actions'])} />)
    expect(viewNote()).toBeInTheDocument()
    await userEvent.click(viewButton())
    await waitFor(() => expect(retired()).toEqual(['moved_view']))
    expect(viewNote()).toBeNull()
    unmount()
    newVisit()
    mockDismiss.mockClear()
    render(<BoardView currentUser={knewOldToolbar()} />)
    screen.getByRole('button', { name: 'Got it' }).focus()
    await userEvent.keyboard('{Enter}')
    expect(retired()).toEqual(['moved_board_actions'])
    expect(document.activeElement).toBe(boardActionsButton())
  })

  it('opening Board actions while the tour holds the notes back spends nothing', async () => {
    const release = markOnboardingTourRunning()
    try {
      render(<BoardView currentUser={knewOldToolbar()} />)
      expect(boardNote()).toBeNull()
      await userEvent.click(boardActionsButton())
      await waitFor(() => expect(screen.getByRole('menu', { name: 'Board actions' })).toBeInTheDocument())
      await userEvent.keyboard('{Escape}')
    } finally {
      act(() => release())
    }
    expect(retired()).toEqual([])
    await waitFor(() => expect(boardNote()).toBeInTheDocument())
  })

  it('opening View while the tour holds the notes back spends nothing', async () => {
    const release = markOnboardingTourRunning()
    try {
      render(<BoardView currentUser={knewOldToolbar(['moved_board_actions'])} />)
      await userEvent.click(viewButton())
      await userEvent.keyboard('{Escape}')
    } finally {
      act(() => release())
    }
    expect(retired()).toEqual([])
    await waitFor(() => expect(viewNote()).toBeInTheDocument())
  })

  it('the View note gets phone on a phone (no key hints) and not on desktop', () => {
    setBoard({ cards_can_have_children: true })
    env.phone = true
    const { unmount } = render(<BoardView currentUser={knewOldToolbar(['moved_board_actions'])} />)
    expect(viewNote()).toHaveAttribute('data-align', 'right')
    expect(viewNote()).not.toHaveTextContent(/Press M|Esc closes/)
    unmount()
    env.phone = false
    render(<BoardView currentUser={knewOldToolbar(['moved_board_actions'])} />)
    expect(viewNote()).toHaveAttribute('data-align', 'left')
  })

  it('Esc goes to an open dropdown (the filter facets, priority 25) before the note, and the note then takes the next', async () => {
    function Facet() {
      const [open, setOpen] = React.useState(true)
      useEscapeStack(() => { if (!open) return false; setOpen(false) }, 25)
      return open ? <div data-testid="facet-open" /> : null
    }
    render(<><BoardView currentUser={knewOldToolbar()} /><Facet /></>)
    expect(boardNote()).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByTestId('facet-open')).toBeNull()
    expect(boardNote()).toBeInTheDocument()
    expect(retired()).toEqual([])
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(boardNote()).toBeNull())
    expect(retired()).toEqual(['moved_board_actions'])
  })

  it('Esc closes an open View menu before its note; the menu opening is what spends the shown note', async () => {
    render(<BoardView currentUser={knewOldToolbar(['moved_board_actions'])} />)
    expect(viewNote()).toBeInTheDocument()
    await userEvent.click(viewButton())
    expect(screen.getByRole('dialog', { name: 'View options' })).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'View options' })).toBeNull()
    expect(retired()).toEqual(['moved_view'])
  })
})

describe('Board actions › Show column rules on a phone (#3233)', () => {
  const seenAll = { ...fakeUser, dismissed_notices: ['moved_board_actions', 'moved_view', 'upgrade_line', 'upgrade_line_admin', 'tip_sub_columns', 'tip_tracks', 'tip_entry_requirements'], show_column_rules: false } as unknown as User
  const asMember = (over: Partial<BoardFull> = {}) => setBoard({ current_user_role: 'member', members: [{ id: 1, user: fakeUser, role: 'member', is_moderator: false, joined_at: '' }], ...over })
  const item = () => screen.queryByRole('menuitemcheckbox', { name: /Show column rules/ })

  beforeEach(() => {
    vi.clearAllMocks()
    mockDismiss.mockResolvedValue(undefined)
    mockSearchParams = new URLSearchParams()
    localStorage.clear()
    sessionStorage.clear()
    env.status = 'connected'
    env.stale = false
    env.phone = true
  })

  it('a member on a phone gets the switch in the board menu, and it saves on the account', async () => {
    asMember()
    // Held in flight: the harness passes no onUserUpdated, so a settled save would fall back to the prop's value.
    mockPrefs.mockImplementationOnce(() => new Promise(() => {}))
    render(<BoardView currentUser={seenAll} />)
    await userEvent.click(boardActionsButton())
    const sw = item()
    expect(sw).toHaveAttribute('aria-checked', 'false')
    await userEvent.click(sw!)
    expect(mockPrefs).toHaveBeenCalledWith({ show_column_rules: true })
    await userEvent.click(boardActionsButton())
    await waitFor(() => expect(item()).toHaveAttribute('aria-checked', 'true'))
  })

  it('reads on and cannot change while the board locks column rules on', async () => {
    asMember({ always_show_column_rules: true })
    render(<BoardView currentUser={seenAll} />)
    await userEvent.click(boardActionsButton())
    expect(item()).toHaveAttribute('aria-checked', 'true')
    expect(item()).toHaveAttribute('aria-disabled', 'true')
    expect(item()).toHaveAccessibleDescription(/This board always shows column rules/)
  })

  it('is not in the board menu for an admin, or on a desktop (View holds it there)', async () => {
    setBoard()
    const { unmount } = render(<BoardView currentUser={seenAll} onRenameBoard={vi.fn()} />)
    await userEvent.click(boardActionsButton())
    expect(item()).toBeNull()
    unmount()
    env.phone = false
    asMember()
    render(<BoardView currentUser={seenAll} />)
    await userEvent.click(boardActionsButton())
    expect(item()).toBeNull()
  })

  // #3534: the switch only changes the Board tab's column headers, so other tabs do not offer it. The test harness
  // draws no header slot on a phone's Summary or Analytics, so the ⌘K store (same gate as the menu item) is the probe.
  const Probe = () => <span data-testid="rules-probe">{useColumnRulesSwitchSnapshot() ? 'published' : 'none'}</span>
  it('publishes the switch to the palette on the Board tab', async () => {
    asMember()
    render(<><BoardView currentUser={seenAll} /><Probe /></>)
    await waitFor(() => expect(screen.getByTestId('rules-probe')).toHaveTextContent('published'))
  })

  it.each(['summary', 'analytics'])('does not publish the switch to the palette on the %s tab', async (tab) => {
    asMember()
    mockSearchParams = new URLSearchParams(`view=${tab}`)
    render(<><BoardView currentUser={seenAll} /><Probe /></>)
    await screen.findByTestId('view-tab-strip')
    expect(screen.getByTestId('rules-probe')).toHaveTextContent('none')
  })

  // The real page puts Board actions in the header slot, on every tab; the slot is what draws it on a phone's Summary
  // and Analytics. Another item must be listed, so an empty menu cannot pass.
  it.each(['summary', 'analytics'])('opens Board actions on the %s tab without Show column rules (#3534)', async (tab) => {
    asMember()
    mockSearchParams = new URLSearchParams(`view=${tab}`)
    const slot = document.createElement('div')
    document.body.append(slot)
    try {
      render(<BoardHeaderSlotContext.Provider value={slot}><BoardView currentUser={seenAll} /></BoardHeaderSlotContext.Provider>)
      await userEvent.click(await screen.findByRole('button', { name: /Board actions/ }))
      expect(document.querySelectorAll('[role^=menuitem]').length).toBeGreaterThan(0)
      expect(item()).toBeNull()
    } finally { slot.remove() }
  })

  it('is the first item in the menu on the Board tab, and stays tab-local in the public demo (#3534)', async () => {
    asMember()
    const slot = document.createElement('div')
    document.body.append(slot)
    try {
      render(<BoardHeaderSlotContext.Provider value={slot}><BoardView currentUser={seenAll} /></BoardHeaderSlotContext.Provider>, { wrapper: flagsWrapper({ demo_mode: true }) })
      await userEvent.click(boardActionsButton())
      expect(document.querySelector('[role^=menuitem]')).toBe(item())
      await userEvent.click(item()!)
      expect(mockPrefs).not.toHaveBeenCalled()
      await userEvent.click(boardActionsButton())
      await waitFor(() => expect(item()).toHaveAttribute('aria-checked', 'true'))
    } finally { slot.remove() }
  })

  it('is not in the board menu in Matrix mode, which draws no column headers', async () => {
    asMember({ cards_can_have_children: true })
    mockSearchParams = new URLSearchParams('layout=matrix')
    render(<BoardView currentUser={seenAll} />)
    await userEvent.click(boardActionsButton())
    expect(screen.getAllByRole('menuitem').length).toBeGreaterThan(0)
    expect(item()).toBeNull()
  })
})
