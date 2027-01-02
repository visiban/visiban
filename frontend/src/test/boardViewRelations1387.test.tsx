/**
 * BoardView's side of Relations view (#1387): when it is offered, `?layout=relations`, what the toolbar and the keys
 * do while it is shown, the remembered choice, and when it reads again. The harness is boardViewMatrixOffer3285's.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { OPEN_ADVANCED_FILTERS_EVENT } from '../utils/columnRulesSwitchStore'

const advancedFiltersBoard = vi.hoisted(() => ({ current: 0 as number | null }))
vi.mock('../utils/columnRulesSwitchStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/columnRulesSwitchStore')>()),
  publishAdvancedFiltersBoard: (id: number | null) => { advancedFiltersBoard.current = id },
}))
const mockDismiss = vi.hoisted(() => vi.fn())
const mockPrefs = vi.hoisted(() => vi.fn())
vi.mock('../api/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/auth')>()),
  dismissNotice: (...a: unknown[]) => mockDismiss(...a),
  updateQuietDefaultsPrefs: (...a: unknown[]) => mockPrefs(...a),
}))
const matrixRefresh = vi.hoisted(() => ({ keys: [] as number[] }))
vi.mock('../components/Board/DimensionMatrixView', () => ({
  default: function MatrixStub({ refreshKey }: { refreshKey: number }) {
    matrixRefresh.keys.push(refreshKey)
    return <div data-testid="matrix-stub" />
  },
}))
const relationsProps = vi.hoisted(() => ({ current: null as null | import('react').ComponentProps<typeof import('../components/Board/RelationsView').default> }))
vi.mock('../components/Board/RelationsView', () => ({
  default: function RelationsStub(props: NonNullable<typeof relationsProps.current>) {
    relationsProps.current = props
    // Stands for the view's own loaded relations: it survives a re-render, and only a remount drops it.
    const [loadedFor] = React.useState(props.board.id)
    return <div data-testid="relations-stub" data-loaded-for={loadedFor}>{props.ignoredNote}</div>
  },
}))
// The Lens tab, reduced to whether its own filter row is open.
vi.mock('../api/gitLens', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/gitLens')>()),
  getLensConnection: vi.fn(async () => ({ id: 1 })),
}))
vi.mock('../components/Board/Lens/LensView', () => ({
  default: (props: { showFilters: boolean }) => <div data-testid="lens-stub" data-filters={String(props.showFilters)} />,
}))
vi.mock('../components/Board/Lens/LensToolbar', () => ({ default: () => null }))
vi.mock('../components/Board/ChildrenModeView', () => ({ default: () => <div data-testid="children-stub" /> }))
const replay = vi.hoisted(() => ({ resync: () => {} }))
vi.mock('../hooks/useFirstOpenReplay', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../hooks/useFirstOpenReplay')>()
  return {
    ...actual,
    useFirstOpenReplay: (opts: Parameters<typeof actual.useFirstOpenReplay>[0]) => {
      replay.resync = opts.resync
      return actual.useFirstOpenReplay(opts)
    },
  }
})
import React from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ADD_CARD_EVENT } from '../utils/addCardEvent'
import { registerDescriptionDraftGuard } from '../components/Card/descriptionDraftGuard'
import { serializeLaneFilterParam, withLaneItems } from '../utils/laneFilter'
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

const socket = vi.hoisted(() => ({ onEvent: (_e: unknown) => {}, onReconnected: () => {} }))
const env = vi.hoisted(() => ({ status: 'connected', stale: false, phone: false }))
vi.mock('../hooks/useBoardSocket', () => ({
  useBoardSocket: (_id: number, onEvent: (e: unknown) => void, opts: { onReconnected: () => void }) => {
    socket.onEvent = onEvent
    socket.onReconnected = opts.onReconnected
    return { connected: true, status: env.status, lastEventAt: null, reconnectAttempt: 0 }
  },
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
  default: ({ card, onClose, onShowRelations }: { card: { title: string }; onClose: () => void; onShowRelations?: () => void }) => (
    <div data-testid="card-detail">{card.title}<button onClick={onClose}>Close Detail</button><button onClick={onShowRelations}>Show in Relations view</button></div>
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
  default: ({ hiddenCount, hiddenLaneCount }: { hiddenCount: number; hiddenLaneCount: number }) => <div data-testid="filter-bar" data-hidden={`${hiddenCount}:${hiddenLaneCount}`}>FilterBar</div>,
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

const BLOCKED = { id: 91, title: 'Usage export', column: 10, swimlane: 20, position: 0, blocker_count: 1, blocked_at: null, labels: [], archived_at: null } as unknown as BoardFull['cards'][number]
const FREE = { ...BLOCKED, id: 90, title: 'SSO rollout', blocker_count: 0 }
const RELATIONS_OFF = { card_sections: { relations: false } } as Partial<BoardFull>
const show = () => render(<BoardView currentUser={fakeUser} />)
const shown = () => screen.queryByTestId('relations-stub') !== null
const pressM = () => fireEvent.keyDown(document.body, { key: 'm' })

describe('BoardView and Relations view (#1387)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSearchParams = new URLSearchParams()
    localStorage.clear()
    sessionStorage.clear()
    env.status = 'connected'
    env.stale = false
    env.phone = false
    realOverlay.on = false
    relationsProps.current = null
  })
  afterEach(() => vi.useRealTimers())

  it('is offered while a card is blocked by another, last in Show as, and M reaches it', async () => {
    setBoard({ cards: [FREE, BLOCKED], custom_field_definitions: [DIM] })
    show()
    await openView()
    expect(within(showAs()!).getAllByRole('button').map((b) => b.textContent)).toEqual(['Cards', 'Matrix', 'Relations'])
    await userEvent.keyboard('{Escape}')
    pressM()
    expect(screen.getByTestId('matrix-stub')).toBeInTheDocument()
    pressM()
    expect(shown()).toBe(true)
    pressM()
    expect(shown()).toBe(false)
  })

  it.each([['no blocked card', { cards: [FREE] }], ['the Relations card section off', { cards: [BLOCKED], ...RELATIONS_OFF }]])('is not offered with %s', async (_name, over) => {
    setBoard(over as Partial<BoardFull>)
    show()
    await openView()
    expect(showAs()).toBeNull()
    pressM()
    expect(shown()).toBe(false)
  })

  it('opens from the link on a board with no blocked card, and stays offered while open', async () => {
    mockSearchParams = new URLSearchParams('layout=relations')
    setBoard({ cards: [FREE] })
    show()
    expect(shown()).toBe(true)
    await openView()
    expect(within(showAs()!).getAllByRole('button').map((b) => b.textContent)).toEqual(['Cards', 'Relations'])
  })

  it('ignores the link with the Relations card section off, and keeps the remembered choice', () => {
    localStorage.setItem('board:1:show-mode', 'relations')
    mockSearchParams = new URLSearchParams('layout=relations')
    setBoard({ cards: [BLOCKED], ...RELATIONS_OFF })
    show()
    expect(shown()).toBe(false)
    expect(localStorage.getItem('board:1:show-mode')).toBe('relations')
  })

  it('restores the remembered choice as the board opens', () => {
    localStorage.setItem('board:1:show-mode', 'relations')
    setBoard({ cards: [BLOCKED] })
    show()
    expect(shown()).toBe(true)
  })

  it('falls back to Cards when it is not offered, and a card blocked later does not switch the view', () => {
    localStorage.setItem('board:1:show-mode', 'relations')
    setBoard({ cards: [FREE] })
    const view = show()
    expect(shown()).toBe(false)
    setBoard({ cards: [FREE, BLOCKED] })
    view.rerender(<BoardView currentUser={fakeUser} />)
    expect(shown()).toBe(false)
    expect(localStorage.getItem('board:1:show-mode')).toBe('relations')
  })

  it('remembers the choice, and clears a quick filter and lane from the link while holding the filter', async () => {
    mockSearchParams = new URLSearchParams('show=stale')
    setBoard({ cards: [BLOCKED] })
    show()
    pressM()
    expect(shown()).toBe(true)
    expect(localStorage.getItem('board:1:show-mode')).toBe('relations')
    expect(relationsProps.current!.ignoredNote).toBe('Filters not applied in Relations view: quick filters (Stale). They apply again in Cards view.')
    await openView()
    expect(screen.getByTestId('show-as-ignored-relations')).toHaveTextContent("Won't apply: quick filters.")
    fireEvent.click(within(showAs()!).getByRole('button', { name: 'Cards' }))
    expect(shown()).toBe(false)
    expect(localStorage.getItem('board:1:show-mode')).toBeNull()
    const written = mockSetSearchParams.mock.lastCall![0] as (p: URLSearchParams) => URLSearchParams
    expect(written(new URLSearchParams('layout=relations')).toString()).toBe('show=stale')
  })

  it.each([false, true])('hides the grid controls but not Filters, and View holds only Show as (phone: %s)', async (phone) => {
    env.phone = phone
    mockSearchParams = new URLSearchParams('layout=relations&focus=20')
    setBoard({ cards: [BLOCKED] })
    show()
    expect(relationsProps.current!.phone).toBe(phone)
    expect(screen.getByRole('button', { name: /^Filters/ })).toBeInTheDocument()
    expect(screen.queryByTestId('lanes-menu-trigger')).toBeNull()
    expect(screen.queryByText('Focused on:')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /^View/ }))
    expect(showAs()).not.toBeNull()
    expect(screen.queryByText('Card density')).toBeNull()
    expect(screen.queryByText('Preset')).toBeNull()
  })

  it('E, C, J and K do nothing', () => {
    mockSearchParams = new URLSearchParams('layout=relations')
    setBoard({ cards: [BLOCKED] })
    show()
    const before = mockSetSearchParams.mock.calls.length
    for (const key of ['e', 'c', 'j', 'k']) expect(fireEvent.keyDown(document.body, { key })).toBe(true)
    expect(screen.queryByTestId('filter-bar')).toBeNull()
    expect(mockSetSearchParams.mock.calls.length).toBe(before)
  })

  it.each(['f', '/'])('%s opens the filter bar (#3550)', (key) => {
    mockSearchParams = new URLSearchParams('layout=relations')
    setBoard({ cards: [BLOCKED] })
    show()
    fireEvent.keyDown(document.body, { key })
    expect(screen.getByTestId('filter-bar')).toBeInTheDocument()
    expect(shown()).toBe(true)
  })

  describe('filters (#3550)', () => {
    const LANES = [20, 21].map((id) => ({ ...makeBoard().swimlanes[0], id, uid: `laneuid000${id}`, name: `Lane ${id}` }))
    const CARDS = [BLOCKED, FREE, { ...FREE, id: 92, title: 'Audit log', swimlane: 21 }]
    const LANE_20 = serializeLaneFilterParam(withLaneItems(undefined, [{ kind: 'rule', id: 1, join: 'and', field: 'lane', op: 'is', value: '20' }]))!
    const matches = (params: Record<string, string>) => {
      mockSearchParams = new URLSearchParams({ layout: 'relations', ...params })
      setBoard({ cards: CARDS, swimlanes: LANES })
      show()
      const ids = relationsProps.current!.matchIds
      return ids && [...ids].sort()
    }

    it('passes null with no filter on', () => expect(matches({})).toBeNull())

    it('passes the cards a Filter panel row matches', () => {
      expect(matches({ f_blocked: '1' })).toEqual([91])
      expect(relationsProps.current!.ignoredNote).toBeNull()
    })

    it('passes the cards of the lanes a lane filter keeps, and no second empty state', () => {
      expect(matches({ f_lanes: LANE_20 })).toEqual([90, 91])
      expect(screen.queryByText('No lanes match your lane filters.')).toBeNull()
    })

    it('does not let a focused lane escape the lane filter (Relations view hides Focus)', () => {
      expect(matches({ f_lanes: LANE_20, focus: '21' })).toEqual([90, 91])
    })

    it('does not call cards or lanes hidden in the filter bar, as Cards view does', () => {
      matches({ f_lanes: LANE_20, f_blocked: '1' })
      fireEvent.keyDown(document.body, { key: 'f' })
      expect(screen.getByTestId('filter-bar')).toHaveAttribute('data-hidden', '0:0')
      pressM()
      expect(screen.getByTestId('filter-bar')).toHaveAttribute('data-hidden', '2:1')
    })

    it('needs both when both are on', () => expect(matches({ f_lanes: LANE_20, f_blocked: '1' })).toEqual([91]))

    it('does not apply a quick filter, and says so', () => {
      expect(matches({ show: 'stale' })).toBeNull()
      expect(relationsProps.current!.ignoredNote).toBe('Filters not applied in Relations view: quick filters (Stale). They apply again in Cards view.')
    })

    it('Clear filters drops the lane rules too, and lands on Filters', async () => {
      matches({ f_lanes: LANE_20, f_blocked: '1' })
      act(() => relationsProps.current!.onClearFilters())
      await waitFor(() => expect(relationsProps.current!.matchIds).toBeNull())
      await waitFor(() => expect(screen.getByRole('button', { name: /^Filters/ })).toHaveFocus())
    })
  })

  it.each([
    // No ?view=: a board with a Lens connection lands on the Lens once it loads (#1063).
    ['Relations', 'layout=relations', {}],
    ['Children', 'show=children', { cards_can_have_children: true }],
  ])('F opens the Lens filters while %s is the board view', async (_name, query, over) => {
    mockSearchParams = new URLSearchParams(query)
    setBoard({ cards: [BLOCKED], ...over })
    render(<BoardView currentUser={{ ...fakeUser, git_lens_enabled: true }} />)
    expect(await screen.findByTestId('lens-stub')).toHaveAttribute('data-filters', 'false')
    fireEvent.keyDown(document.body, { key: 'f' })
    expect(screen.getByTestId('lens-stub')).toHaveAttribute('data-filters', 'true')
  })

  it('Escape leaves the lane focus in the link alone', () => {
    mockSearchParams = new URLSearchParams('layout=relations&focus=20')
    setBoard({ cards: [BLOCKED] })
    show()
    const before = mockSetSearchParams.mock.calls.length
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(mockSetSearchParams.mock.calls.length).toBe(before)
  })

  it('shows no "Moved here" note where Show as holds only Cards and Relations', () => {
    setBoard({ cards: [BLOCKED] })
    render(<BoardView currentUser={{ ...fakeUser, dismissed_notices: ['upgrade_line', 'upgrade_line_admin', 'moved_board_actions'] } as User} />)
    expect(screen.queryByTestId('moved-here-moved_view')).toBeNull()
  })

  it('does not keep the previous board\'s relations after switching boards', () => {
    mockSearchParams = new URLSearchParams('layout=relations')
    setBoard({ cards: [BLOCKED] })
    const view = show()
    expect(screen.getByTestId('relations-stub')).toHaveAttribute('data-loaded-for', '1')
    setBoard({ id: 2, cards: [BLOCKED] })
    view.rerender(<BoardView currentUser={fakeUser} />)
    expect(screen.getByTestId('relations-stub')).toHaveAttribute('data-loaded-for', '2')
  })

  it('draws the Filters panel, so the palette offers Open Advanced filters and the event opens it (#3537, #3550)', () => {
    mockSearchParams = new URLSearchParams('layout=relations')
    setBoard({ cards: [BLOCKED] })
    show()
    expect(shown()).toBe(true)
    expect(advancedFiltersBoard.current).toBe(1)
    act(() => { window.dispatchEvent(new Event(OPEN_ADVANCED_FILTERS_EVENT)) })
    expect(screen.getByTestId('filter-bar')).toBeInTheDocument()
  })

  it('opens a card, and goes back to Cards', async () => {
    mockSearchParams = new URLSearchParams('layout=relations')
    setBoard({ cards: [BLOCKED] })
    show()
    act(() => relationsProps.current!.onOpenCard(12345))
    expect(screen.queryByTestId('card-detail')).toBeNull()
    act(() => relationsProps.current!.onOpenCard(91))
    expect(await screen.findByTestId('card-detail')).toHaveTextContent('Usage export')
    act(() => relationsProps.current!.onBackToCards())
    expect(shown()).toBe(false)
  })

  describe('a card\'s "Show in Relations view" (#3551)', () => {
    const openCard = (cardId: number) => act(() => { window.dispatchEvent(new CustomEvent('visiban:open-card', { detail: { cardId } })) })
    const press = () => fireEvent.click(screen.getByRole('button', { name: 'Show in Relations view' }))

    it.each([
      ['Cards view, on a board with no blocked card', 'show=stale&lane=20', 'view=board&layout=relations'],
      ['Children view', 'layout=children&lane=20', 'layout=relations&view=board'],
      ['Analytics', 'view=analytics', 'view=board&layout=relations'],
      ['History', 'view=history', 'view=board&layout=relations'],
    ])('opens the view at the card in one replacing update, from %s', async (_from, query, after) => {
      mockSearchParams = new URLSearchParams(query)
      setBoard({ cards: [FREE], cards_can_have_children: true })
      show()
      openCard(90)
      await screen.findByTestId('card-detail')
      const before = mockSetSearchParams.mock.calls.length
      press()
      const calls = mockSetSearchParams.mock.calls.slice(before)
      expect(calls).toHaveLength(1)
      expect(calls[0][1]).toEqual({ replace: true })
      expect((calls[0][0] as (p: URLSearchParams) => URLSearchParams)(new URLSearchParams(query)).toString()).toBe(after)
      expect(await screen.findByTestId('relations-stub')).toBeInTheDocument()
      expect(screen.queryByTestId('card-detail')).toBeNull()
      expect(relationsProps.current!.focusRequest).toMatchObject({ cardId: 90 })
      expect(localStorage.getItem('board:1:show-mode')).toBe('relations')
    })

    it('makes a new request each time, and drops it when a filter changes or the view closes', async () => {
      mockSearchParams = new URLSearchParams('layout=relations&f_blocked=1')
      setBoard({ cards: [BLOCKED, FREE] })
      show()
      expect(relationsProps.current!.focusRequest).toBeNull()
      const ask = async () => {
        openCard(90)
        await screen.findByTestId('card-detail')
        press()
        return relationsProps.current!.focusRequest!.nonce
      }
      const first = await ask()
      expect(await ask()).toBeGreaterThan(first)
      act(() => relationsProps.current!.onClearFilters())
      await waitFor(() => expect(relationsProps.current!.focusRequest).toBeNull())
      expect(await ask()).toBeGreaterThan(first + 1)
      pressM()
      expect(shown()).toBe(false)
      pressM()
      await waitFor(() => expect(shown()).toBe(true))
      expect(relationsProps.current!.focusRequest).toBeNull()
    })

    it('waits for Discard when the card holds an unsaved draft', async () => {
      setBoard({ cards: [BLOCKED] })
      show()
      openCard(91)
      await screen.findByTestId('card-detail')
      let discard = () => {}
      const unregister = registerDescriptionDraftGuard((proceed) => { discard = proceed; return true }, () => true)
      press()
      expect(screen.getByTestId('card-detail')).toBeInTheDocument()
      expect(shown()).toBe(false)
      unregister()
      act(() => discard())
      expect(await screen.findByTestId('relations-stub')).toBeInTheDocument()
      expect(screen.queryByTestId('card-detail')).toBeNull()
    })
  })

  it.each([['admin', true], ['viewer', false]] as const)('tells a %s whether they can add relations', (role, can) => {
    mockSearchParams = new URLSearchParams('layout=relations')
    setBoard({ current_user_role: role, members: [{ id: 1, user: fakeUser, role, is_moderator: false, joined_at: '' }] })
    show()
    expect(relationsProps.current!.canAddRelations).toBe(can)
  })

  it('lists its keys in the shortcuts overlay', async () => {
    realOverlay.on = true
    setBoard({ cards: [BLOCKED] })
    show()
    act(() => { window.dispatchEvent(new CustomEvent('visiban:show-board-shortcuts', { cancelable: true })) })
    expect(await screen.findByText('Switch Show as (Cards, Relations)')).toBeInTheDocument()
    expect(screen.getByText('Move between cards on the map')).toBeInTheDocument()
  })

  describe('reads again', () => {
    const tick = () => relationsProps.current!.refreshKey
    const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
    const send = (event: string, data: object = {}) => act(() => socket.onEvent({ event, data }))
    beforeEach(() => {
      vi.useFakeTimers()
      mockSearchParams = new URLSearchParams('layout=relations')
      setBoard({ cards: [FREE, BLOCKED] })
      show()
    })

    it.each(['card.updated', 'card.archived', 'card.unarchived', 'card.deleted'])('after %s', async (event) => {
      send(event, { ...FREE, card_id: 90 })
      await wait(3000)
      expect(tick()).toBe(1)
    })

    it('not after a move or a new card', async () => {
      send('card.moved', { card: FREE, movement: null })
      send('card.created', { ...FREE, id: 77 })
      await wait(3000)
      expect(tick()).toBe(0)
    })

    it('after a reconnect', async () => {
      act(() => socket.onReconnected())
      await wait(3000)
      expect(tick()).toBe(1)
    })

    it('after a first-open replay falls back to a re-read', async () => {
      act(() => replay.resync())
      await wait(3000)
      expect(tick()).toBe(1)
    })

    it('at most every two seconds under steady traffic, which never postpones it', async () => {
      for (let i = 0; i < 40; i++) { send('card.updated', FREE); await wait(250) }
      expect(tick()).toBeGreaterThanOrEqual(4)
      expect(tick()).toBeLessThanOrEqual(6)
    })

    it('not in a hidden tab, then once when it is shown', async () => {
      const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
      send('card.updated', FREE)
      await wait(5000)
      expect(tick()).toBe(0)
      hidden.mockReturnValue(false)
      act(() => { document.dispatchEvent(new Event('visibilitychange')) })
      await wait(3000)
      expect(tick()).toBe(1)
      hidden.mockRestore()
    })
  })
})

/** The Matrix side of the same re-read: a missed frame is never replayed, so a reconnect asks again (#3552). */
describe('Matrix view reads again (#3552)', () => {
  const tick = () => matrixRefresh.keys.at(-1)
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  const open = () => {
    mockSearchParams = new URLSearchParams('layout=matrix')
    setBoard({ cards: [FREE, BLOCKED], custom_field_definitions: [DIM] })
    show()
  }
  beforeEach(() => { vi.useFakeTimers(); localStorage.clear(); matrixRefresh.keys = [] })
  afterEach(() => { vi.useRealTimers() })

  it('once after a reconnect, in the view already on screen', async () => {
    open()
    const shown = screen.getByTestId('matrix-stub')
    act(() => socket.onReconnected())
    await wait(3000)
    expect(tick()).toBe(1)
    expect(screen.getByTestId('matrix-stub')).toBe(shown)
  })

  it('once after a first-open replay falls back to a re-read', async () => {
    open()
    act(() => replay.resync())
    await wait(3000)
    expect(tick()).toBe(1)
  })

  it('once for a reconnect and the frames that come with it', async () => {
    open()
    act(() => { socket.onReconnected(); socket.onEvent({ event: 'card.updated', data: FREE }) })
    await wait(3000)
    expect(tick()).toBe(1)
  })

  it('not on its own when nothing dropped', async () => {
    open()
    await wait(5000)
    expect(tick()).toBe(0)
  })
})
