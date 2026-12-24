/**
 * BoardView wiring for the one-time "Moved here" notes (#3127), now first-meet messages decided by #3201's
 * `useFirstMeetMessage`: what opening Board actions or View spends, that a note is never spent unseen, Esc order,
 * the tour hold-back, the phone flag on the View note, and that a column tip never shows with a note.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const mockDismiss = vi.hoisted(() => vi.fn())
const mockPrefs = vi.hoisted(() => vi.fn())
vi.mock('../api/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/auth')>()),
  dismissNotice: (...a: unknown[]) => mockDismiss(...a),
  updateQuietDefaultsPrefs: (...a: unknown[]) => mockPrefs(...a),
}))
vi.mock('../components/Board/DimensionMatrixView', () => ({ default: () => <div data-testid="matrix-stub" /> }))
import React from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useColumnRulesSwitchSnapshot } from '../utils/columnRulesSwitchStore'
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
// The stub by default; `realOverlay.on` swaps in the real overlay to test what BoardView passes it (#3288).
const realOverlay = vi.hoisted(() => ({ on: false }))
vi.mock('../components/Board/KeyboardShortcutsOverlay', async () => {
  const { default: Real } = await vi.importActual<typeof import('../components/Board/KeyboardShortcutsOverlay')>('../components/Board/KeyboardShortcutsOverlay')
  return {
    default: (props: React.ComponentProps<typeof Real>) => realOverlay.on
      ? <Real {...props} />
      : <div data-testid="shortcuts-overlay"><button onClick={props.onClose}>Close Shortcuts</button></div>,
  }
})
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
      { id: 10, uid: 'coluid000001', name: 'To Do', position: 0, color: '#3B82F6', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null },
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
    custom_field_definitions: [],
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

const DIM = { id: 7, uid: 'cfu7', name: 'Review', field_type: 'dropdown', is_dimension: true, choices: [], position: 0 } as unknown as BoardFull['custom_field_definitions'][number]
const showAs = () => screen.queryByTestId('show-mode')
const openView = () => userEvent.click(screen.getByRole('button', { name: 'View' }))

describe('BoardView offers Matrix only with a dimension field (#3285)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSearchParams = new URLSearchParams()
    localStorage.clear()
    sessionStorage.clear()
    env.status = 'connected'
    env.stale = false
    env.phone = false
  })

  it.each(['admin', 'member'] as const)('a %s on a board with no dimension has no Show as, and M does nothing', async (role) => {
    setBoard({ current_user_role: role, members: [{ id: 1, user: fakeUser, role, is_moderator: false, joined_at: '' }] })
    render(<BoardView currentUser={fakeUser} />)
    await openView()
    expect(showAs()).toBeNull()
    await userEvent.keyboard('{Escape}')
    fireEvent.keyDown(document.body, { key: 'm' })
    expect(screen.queryByTestId('matrix-stub')).toBeNull()
    expect(screen.queryByRole('radio', { name: /Matrix/ })).toBeNull()
  })

  it('an admin on a phone board with no dimension has no Show as either', async () => {
    env.phone = true
    setBoard({ current_user_role: 'admin' })
    render(<BoardView currentUser={fakeUser} />)
    await openView()
    expect(showAs()).toBeNull()
  })

  it('Show as stays when Children mode is offered, without Matrix', async () => {
    setBoard({ cards_can_have_children: true })
    render(<BoardView currentUser={fakeUser} />)
    await openView()
    expect(showAs()).not.toBeNull()
    expect(showAs()).toHaveTextContent('Children')
    expect(showAs()).not.toHaveTextContent('Matrix')
  })

  it('offers Matrix once the board has a dimension field', async () => {
    setBoard({ custom_field_definitions: [DIM] })
    render(<BoardView currentUser={fakeUser} />)
    await openView()
    expect(showAs()).toHaveTextContent('Matrix')
  })

  it('falls back to Cards on a board with no dimension and keeps the stored choice', async () => {
    localStorage.setItem('board:1:show-mode', 'matrix')
    mockSearchParams = new URLSearchParams('layout=matrix')
    setBoard()
    render(<BoardView currentUser={fakeUser} />)
    await act(async () => {})
    expect(screen.queryByTestId('matrix-stub')).toBeNull()
    expect(screen.getByTestId('swim-20')).toBeInTheDocument()
    expect(localStorage.getItem('board:1:show-mode')).toBe('matrix')
  })
})

describe('View > Show column rules appears only once a column has a rule (#3289)', () => {
  const member = { current_user_role: 'member' as const, members: [{ id: 1, user: fakeUser, role: 'member' as const, is_moderator: false, joined_at: '' }] }
  const ruled = (extra: Record<string, unknown>) => ({ ...makeBoard().columns[0], ...extra }) as unknown as BoardFull['columns'][number]
  beforeEach(() => {
    vi.clearAllMocks()
    mockSearchParams = new URLSearchParams()
    localStorage.clear()
    sessionStorage.clear()
    env.status = 'connected'
    env.stale = false
    env.phone = false
  })

  it('is hidden from a member on a board whose columns have no rule, and the stored choice is untouched', async () => {
    setBoard(member)
    const onUserUpdated = vi.fn()
    render(<BoardView currentUser={{ ...fakeUser, show_column_rules: true } as User} onUserUpdated={onUserUpdated} />)
    await openView()
    expect(screen.queryByTestId('view-menu-show-column-rules')).toBeNull()
    // Nothing was written to the account either.
    expect(mockPrefs).not.toHaveBeenCalled()
    expect(onUserUpdated).not.toHaveBeenCalled()
  })

  it('is hidden from the phone Board actions menu and the palette snapshot is null too', async () => {
    env.phone = true
    setBoard(member)
    const Probe = () => <span data-testid="snap">{String(useColumnRulesSwitchSnapshot())}</span>
    render(<><Probe /><BoardView currentUser={fakeUser} /></>)
    await userEvent.click(screen.getByRole('button', { name: 'Board actions' }))
    expect(screen.getByRole('menu', { name: 'Board actions' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Show column rules' })).toBeNull()
    expect(screen.getByTestId('snap')).toHaveTextContent('null')
  })

  it.each([
    ['a stale threshold', { staleness_source: 'column' }],
    ['never stale', { staleness_source: 'never' }],
    ['entry requirements', { entry_enforcement: 'warn', entry_requirements: [{ id: 1 }] }],
  ])('is offered to a member once a column has %s', async (_n, extra) => {
    setBoard({ ...member, columns: [ruled(extra)] })
    render(<BoardView currentUser={fakeUser} />)
    await openView()
    expect(screen.getByTestId('view-menu-show-column-rules')).toBeInTheDocument()
  })
})

describe('BoardView tells the shortcuts overlay what the board offers (#3288)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSearchParams = new URLSearchParams()
    localStorage.clear()
    sessionStorage.clear()
    env.status = 'connected'
    env.stale = false
    env.phone = false
    realOverlay.on = true
  })
  afterEach(() => { realOverlay.on = false })

  it('lists Matrix view and not Children view on a board with a dimension field and no children', async () => {
    setBoard({ custom_field_definitions: [DIM], cards_can_have_children: false })
    render(<BoardView currentUser={fakeUser} />)
    // The shell's one `?` handler asks BoardView to open the overlay with this event.
    act(() => { window.dispatchEvent(new CustomEvent('visiban:show-board-shortcuts', { cancelable: true })) })
    expect(await screen.findByRole('heading', { name: 'Matrix view' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Children view' })).toBeNull()
  })
})
