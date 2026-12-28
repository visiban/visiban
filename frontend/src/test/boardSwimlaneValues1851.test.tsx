/**
 * #1851: BoardView's swimlane values. Card events carry no values, so a socket event re-reads them;
 * a failed read is one board-level notice with Retry; a filter (search text included) reads the
 * shown cards and says so once per session; a filter too large to send leaves follow-the-filter
 * values off. The mock setup below is copied from boardChildrenBulkEvent2500.test.tsx.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, act, screen, within, fireEvent, waitFor } from '@testing-library/react'
import BoardView from '../components/Board/BoardView'
import SwimlaneValues, { type BandComputedValues } from '../components/Board/SwimlaneValues'
import type { ComputedValueDefinition, ComputedValueResult } from '../types'
import type { BoardEvent } from '../hooks/useBoardSocket'
import type { BoardFull, Card, User } from '../types'

const { cv, searchState } = vi.hoisted(() => ({
  cv: { list: vi.fn(), results: vi.fn() },
  searchState: { ids: null as Set<number> | null, settled: '', pending: false },
}))
vi.mock('../api/computedValues', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/computedValues')>()),
  listComputedValues: cv.list,
  getComputedValueResults: cv.results,
}))
import type { BoardContextType } from '../contexts/BoardContext'
import { ToastProvider } from '../contexts/ToastContext'

// ---------------------------------------------------------------------------
// Capture onEvent from useBoardSocket so tests can dispatch events
// ---------------------------------------------------------------------------

const { getOnEvent } = vi.hoisted(() => {
  let _onEvent: ((e: BoardEvent) => void) | null = null
  let _onReconnected: (() => void) | undefined
  let _onFirstConnected: (() => void) | undefined
  return {
    getOnEvent: {
      capture: (cb: (e: BoardEvent) => void, onReconnected?: () => void, onFirstConnected?: () => void) => {
        _onEvent = cb
        _onReconnected = onReconnected
        _onFirstConnected = onFirstConnected
      },
      dispatch: (e: BoardEvent) => _onEvent?.(e),
      reconnect: () => _onReconnected?.(),
      firstConnect: () => _onFirstConnected?.(),
    },
  }
})

let mockSearchParams = new URLSearchParams()
const socketState = vi.hoisted(() => ({ status: 'connected' }))
const phone = vi.hoisted(() => ({ on: false }))
vi.mock('../hooks/useIsPhoneViewport', () => ({ useIsPhoneViewport: () => phone.on }))
vi.mock('../hooks/useBoardSocket', () => ({
  useBoardSocket: (_boardId: number, onEvent: (e: BoardEvent) => void, options?: { onReconnected?: () => void; onFirstConnected?: () => void }) => {
    getOnEvent.capture(onEvent, options?.onReconnected, options?.onFirstConnected)
    return { connected: true, status: socketState.status, lastEventAt: null, reconnectAttempt: 0 }
  },
}))

// ---------------------------------------------------------------------------
// Standard test infrastructure mocks (same as boardView.test.tsx)
// ---------------------------------------------------------------------------

vi.mock('@dnd-kit/core', () => ({
  DndContext: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DragOverlay: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  MouseSensor: class { static activators = [] },
  TouchSensor: class {},
  KeyboardSensor: class {},
  closestCenter: vi.fn(),
  useSensor: () => ({}),
  useSensors: () => [],
  pointerWithin: () => [],
  useDraggable: () => ({ setNodeRef: () => {}, listeners: undefined, attributes: {}, isDragging: false, transform: null }),
  useDroppable: () => ({ setNodeRef: () => {}, isOver: false }),
}))
vi.mock('@dnd-kit/sortable', () => ({
  SortableContext: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  horizontalListSortingStrategy: {},
  verticalListSortingStrategy: {},
  arrayMove: vi.fn(),
  useSortable: () => ({ setNodeRef: () => {}, attributes: {}, listeners: {}, transform: null, transition: undefined, isDragging: false }),
}))
const { mockLocationState, liveParams } = vi.hoisted(() => ({
  mockLocationState: { current: null as unknown },
  // Opt-in (#2370 audit): when `on`, setSearchParams really updates `mockSearchParams` and re-renders, so a test
  // can walk Cards -> Focus -> Children -> back. Off, the setter is a no-op as every other test here expects.
  liveParams: { on: false, version: 0, listeners: new Set<() => void>() },
}))
vi.mock('react-router-dom', async () => {
  const React = await import('react')
  const subscribe = (l: () => void) => { liveParams.listeners.add(l); return () => { liveParams.listeners.delete(l) } }
  const set = (next: URLSearchParams | ((p: URLSearchParams) => URLSearchParams)) => {
    mockSearchParams = typeof next === 'function' ? next(new URLSearchParams(mockSearchParams)) : new URLSearchParams(next)
    liveParams.version += 1
    liveParams.listeners.forEach((l) => l())
  }
  return {
  // BoardView reads navigation state for the board-invite joined notice (#1444).
  useLocation: () => ({ pathname: '/', search: '', hash: '', state: mockLocationState.current, key: 'default' }),
  useSearchParams: () => {
    React.useSyncExternalStore(subscribe, () => liveParams.version)
    return [mockSearchParams, liveParams.on ? set : vi.fn()]
  },
  useNavigate: () => vi.fn(),
  useInRouterContext: () => false,
  Link: ({ to, children, ...rest }: { to: string; children?: React.ReactNode }) => <a href={to} {...rest}>{children}</a>,
  }
})
vi.mock('../api/boards', () => ({
  exportBoardCsv: vi.fn(),
  exportBoardJson: vi.fn(),
  // The Matrix layout (#1924) reads its own endpoint; it never answers here, so the matrix stays on its skeleton.
  getDimensionMatrix: vi.fn(() => new Promise(() => {})),
}))
// Renders its `before` slot so the Summary widgets (#2664) mount; the swimlane table itself is not under test here.
vi.mock('../components/Board/SummaryView', () => ({ default: ({ before }: { before?: import('react').ReactNode }) => <div>{before}</div> }))
vi.mock('../components/Board/AnalyticsView', () => ({ default: () => <div /> }))
vi.mock('../components/Board/ColumnHeader', () => ({
  default: ({ column, onShowColumnStale }: { column: { id: number; name: string }; onShowColumnStale?: (id: number) => void }) => (
    <div>{column.name}<button type="button" data-testid={`stale-${column.id}`} onClick={() => onShowColumnStale?.(column.id)} /></div>
  ),
}))
vi.mock('../components/Board/SwimlaneRow', () => ({
  default: ({ swimlane, collapsed, bandSlots, computedValues }: { swimlane: { id: number; name: string }; collapsed?: boolean; bandSlots?: number; computedValues?: BandComputedValues | null }) => (
    <div data-testid={`lane-${swimlane.id}`} data-collapsed={String(!!collapsed)} data-band-slots={bandSlots}>
      {swimlane.name}
      {computedValues && <SwimlaneValues boardId={1} laneId={swimlane.id} laneName={swimlane.name} values={computedValues} />}
    </div>
  ),
}))
vi.mock('../components/Card/CardItem', () => ({ default: () => <div /> }))
vi.mock('../components/Card/CardDetail', () => ({
  default: ({ refreshSignal, childrenRefreshSignal }: { refreshSignal?: number; childrenRefreshSignal?: number }) => (
    <div data-testid="card-detail" data-refresh-signal={refreshSignal ?? 0} data-children-refresh-signal={childrenRefreshSignal ?? 0} />
  ),
}))
const settingsDeleteHooks: { deleting?: () => void; failed?: () => void; selfRemove?: (id: number) => (() => void) | void } = {}
vi.mock('../components/Board/AddColumnModal', () => ({ default: () => <div /> }))
vi.mock('../components/Swimlane/AddSwimlaneModal', () => ({ default: () => <div /> }))
vi.mock('../components/Board/BoardSettingsModal', () => ({
  default: ({ inviteReloadSignal, shareLinkIssuedAt, webhookChange, webhookReconnectSignal, onBoardDeleting, onBoardDeleteFailed, onSummaryWidgetSelfRemove }: { inviteReloadSignal?: number; shareLinkIssuedAt?: string | null; webhookChange?: { id: number; seq: number } | null; webhookReconnectSignal?: number; onBoardDeleting?: () => void; onBoardDeleteFailed?: () => void; onSummaryWidgetSelfRemove?: (id: number) => (() => void) | void }) => (
    <div
      data-testid="settings-modal"
      data-on-deleting={String(!!onBoardDeleting)}
      ref={() => { settingsDeleteHooks.deleting = onBoardDeleting; settingsDeleteHooks.failed = onBoardDeleteFailed; settingsDeleteHooks.selfRemove = onSummaryWidgetSelfRemove }}
      data-invite-signal={inviteReloadSignal ?? 0}
      data-share-issued-at={shareLinkIssuedAt ?? ''}
      data-webhook-change={webhookChange ? `${webhookChange.id}:${webhookChange.seq}` : ''}
      data-webhook-reconnect={String(webhookReconnectSignal ?? '')}
    />
  ),
}))
vi.mock('../components/Board/FilterBar', () => ({
  default: () => <div />,
  EMPTY_FILTER: { search: '', assigneeIds: [], labelIds: [], priorities: [], dueDate: null, customFields: {}, visibleCustomFieldFilterIds: [] },
  countActiveFilters: () => 0,
  isCustomFieldFilterActive: () => false,
}))
vi.mock('../components/Board/KeyboardShortcutsOverlay', () => ({ default: () => <div /> }))
vi.mock('../components/Board/BulkActionToolbar', () => ({ default: () => <div /> }))
vi.mock('../api/cards', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/cards')>()),
  archiveCard: vi.fn(() => Promise.resolve()),
  deleteCard: vi.fn(() => Promise.resolve()),
  getCardParentState: vi.fn(() => new Promise(() => {})),
  getCardChildrenRollup: vi.fn(() => new Promise(() => {})),
}))
const archivedPanel = vi.hoisted(() => ({ restore: undefined as ((card: unknown) => void) | undefined }))
vi.mock('../components/Board/ArchivedCardsPanel', () => ({
  default: ({ onUnarchived }: { onUnarchived?: (card: unknown) => void }) => { archivedPanel.restore = onUnarchived; return <div /> },
}))
// Hoisted spies so saved_filter.* socket tests can assert on the hook's
// refreshFilters / onSavedFilterEvicted callbacks (#1054).
const { mockRefreshFilters, mockOnSavedFilterEvicted } = vi.hoisted(() => ({
  mockRefreshFilters: vi.fn(),
  mockOnSavedFilterEvicted: vi.fn(),
}))
vi.mock('../hooks/useSavedFilters', () => ({
  useSavedFilters: () => ({
    savedFilters: [],
    loading: false,
    loaded: true,
    saveFilter: vi.fn(),
    removeFilter: vi.fn(),
    hydrateFilter: vi.fn(),
    refreshFilters: mockRefreshFilters,
    onSavedFilterEvicted: mockOnSavedFilterEvicted,
  }),
}))
vi.mock('../hooks/useCardSearch', () => ({
  useCardSearch: () => ({ searchMatchIds: searchState.ids, isSearching: false, truncation: null, settledQuery: searchState.settled, pending: searchState.pending }),
}))

// Board context mock — lets tests control what useBoardContext returns.
let mockBoardContextValue: BoardContextType
vi.mock('../contexts/BoardContext', () => ({
  useBoardContext: () => mockBoardContextValue,
}))

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const fakeUser: User = {
  id: 1, username: 'alice', email: 'a@example.com', first_name: 'Alice',
  last_name: 'Smith', avatar_url: '', display_name: 'Alice Smith',
  is_site_admin: false, must_change_password: false, must_change_username: false,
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
      { id: 10, uid: 'col001', name: 'To Do', position: 0, color: '#3B82F6', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null },
      { id: 11, uid: 'col002', name: 'Done', position: 1, color: '#10B981', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null },
    ],
    swimlanes: [
      { id: 20, uid: 'lane001', name: 'Customer A', contact_email: '', notes: '', position: 0, color: '#6B7280', is_collapsed: false, created_at: '2026-01-01', wip_limit: null, weight_limit: null, limit_enforcement: null, limit_column_ids: null, health_status: null, effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null },
    ],
    cards: [],
    labels: [{ id: 100, uid: 'lbl001', name: 'Bug', color: '#EF4444' }],
    members: [{ id: 1, user: fakeUser, role: 'admin', is_moderator: false, joined_at: '' }],
    staleness_threshold_days: 7,
    stale_warning_pct: 50,
    allowed_priorities: ['low', 'medium', 'high', 'urgent'],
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

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 1, uid: 'crd001', column: 10, swimlane: 20, title: 'Test Card', description: '',
    priority: 'medium', assignee: null, labels: [], due_date: null, weight: 1,
    position: 0, created_by: fakeUser, created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z', last_moved_at: null,
    attachment_count: 0, checklist_total: 0, checklist_done: 0, is_stale: false, archived_at: null,
    version: 1, custom_field_values: [], blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    ...overrides,
  }
}

function makeContext(overrides: Partial<BoardContextType> = {}): BoardContextType {
  return {
    board: makeBoard(),
    loading: false,
    error: null,
    reload: vi.fn(),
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
    silentReload: vi.fn(),
    ...overrides,
  }
}


// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

const seatsField = { id: 5, uid: 'cf5', name: 'Seats', field_type: 'number', number_prefix: '', number_suffix: '', number_decimals: 0 } as unknown as BoardFull['custom_field_definitions'][number]

function def(id: number, overrides: Partial<ComputedValueDefinition> = {}): ComputedValueDefinition {
  return {
    id, uid: `cv${id}`, label: 'Seats total', aggregate: 'sum', field: 5, card_scope: 'all', scope_label: null,
    scope_column_ids: [], filter_mode: 'follow', placement: 'swimlane', group_by: 'swimlane', group_field: null, show_on_share_link: false, version: 'v1', position: id,
    ...overrides,
  } as ComputedValueDefinition
}

const lanes = (value: number | null): ComputedValueResult[] => [
  { id: 1, uid: 'cv1', version: 'v1', shown_only: false, group_by: 'swimlane' as const, groups: [], lanes: [{ swimlane_id: 20, value, cards: 2, without_number: 0 }] },
]

const twoCards = () => makeBoard({
  custom_field_definitions: [seatsField],
  cards: [makeCard({ id: 1 }), makeCard({ id: 2, uid: 'crd002' })],
})

describe('BoardView — swimlane values (#1851)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sessionStorage.clear()
    localStorage.clear()
    searchState.ids = null
    searchState.settled = ''
    searchState.pending = false
    phone.on = false
    cv.list.mockResolvedValue([def(1)])
    cv.results.mockResolvedValue(lanes(870))
  })
  afterEach(() => { searchState.ids = null; searchState.settled = ''; searchState.pending = false })

  it('reads the values on load, with no settings open, and shows them on the band', async () => {
    mockBoardContextValue = makeContext({ board: twoCards() })
    render(<BoardView />)
    await waitFor(() => expect(within(screen.getByTestId('lane-20')).getByTestId('swimlane-value')).toHaveTextContent('Seats total 870'))
    expect(cv.list).toHaveBeenCalledWith(1)
    expect(cv.results).toHaveBeenCalledWith(1, undefined, "swimlane")
    // Lane fields yield first: one band slot per visible value comes off K (never below two).
    expect(screen.getByTestId('lane-20')).toHaveAttribute('data-band-slots', '2')
  })

  it('never renders a Summary widget on a band (#2664)', async () => {
    cv.list.mockResolvedValue([def(2, { label: 'By column', placement: 'summary', group_by: 'column' })])
    mockBoardContextValue = makeContext({ board: twoCards() })
    render(<BoardView />)
    await waitFor(() => expect(cv.list).toHaveBeenCalledWith(1))
    expect(within(screen.getByTestId('lane-20')).queryByTestId('swimlane-value')).not.toBeInTheDocument()
    // No band values: nothing to read, and no band slot given up.
    expect(cv.results).not.toHaveBeenCalled()
    expect(screen.getByTestId('lane-20')).toHaveAttribute('data-band-slots', '2')
  })

  it('shows only the swimlane values when Summary widgets share the list (#2664)', async () => {
    cv.list.mockResolvedValue([def(1), def(2, { label: 'By column', placement: 'summary', group_by: 'column' })])
    mockBoardContextValue = makeContext({ board: twoCards() })
    render(<BoardView />)
    await waitFor(() => expect(within(screen.getByTestId('lane-20')).getByTestId('swimlane-value')).toHaveTextContent('Seats total 870'))
    expect(within(screen.getByTestId('lane-20')).getAllByTestId('swimlane-value')).toHaveLength(1)
    expect(cv.results).toHaveBeenCalledWith(1, undefined, "swimlane")
  })

  describe('Summary widgets (#2664)', () => {
    const widget = () => def(2, { label: 'By column', placement: 'summary', group_by: 'column' })
    const widgetResult: ComputedValueResult[] = [
      { id: 2, uid: 'cv2', version: 'v1', shown_only: false, group_by: 'column', lanes: [], groups: [{ kind: 'column', id: 10, choice: null, value: 42, cards: 2, without_number: 0 }] },
    ]
    afterEach(() => { mockSearchParams = new URLSearchParams() })

    it('reads the summary placement only on the Summary tab and renders the table', async () => {
      cv.list.mockResolvedValue([def(1), widget()])
      cv.results.mockImplementation((_b: number, _f: unknown, placement: string) => Promise.resolve(placement === 'summary' ? widgetResult : lanes(870)))
      mockSearchParams = new URLSearchParams('view=summary')
      mockBoardContextValue = makeContext({ board: twoCards() })
      render(<BoardView />)
      const table = await screen.findByRole('table', { name: /By column/ })
      await waitFor(() => expect(within(table).getAllByRole('row').map((r) => r.textContent)).toContain('To Do422'))
      expect(cv.results).toHaveBeenCalledWith(1, undefined, 'summary')
      expect(screen.getByRole('button', { name: 'Edit widgets' })).toBeInTheDocument()
    })

    it('shows the filter notice with counts; Clear filter lands focus on the heading', async () => {
      cv.list.mockResolvedValue([widget()])
      cv.results.mockResolvedValue(widgetResult)
      searchState.ids = new Set([1])
      searchState.settled = 'x'
      mockSearchParams = new URLSearchParams('view=summary')
      mockBoardContextValue = makeContext({ board: twoCards() })
      render(<BoardView />)
      expect(await screen.findByTestId('summary-filter-notice')).toHaveTextContent('Board filter on: 1 of 2 cards shown.')
      await waitFor(() => expect(cv.results).toHaveBeenCalledWith(1, { cards: [1] }, 'summary'))
      fireEvent.click(screen.getByRole('button', { name: 'Clear filter' }))
      await waitFor(() => expect(screen.getByRole('heading', { level: 2, name: 'Summary widgets' })).toHaveFocus())
    })

    it('names a widget a socket event removed, even the last one', async () => {
      cv.list.mockResolvedValue([widget()])
      cv.results.mockResolvedValue(widgetResult)
      mockSearchParams = new URLSearchParams('view=summary')
      mockBoardContextValue = makeContext({ board: twoCards() })
      render(<BoardView />)
      await screen.findByRole('table', { name: /By column/ })
      act(() => { getOnEvent.dispatch({ event: 'computed_value.deleted', data: { id: 2 } } as unknown as BoardEvent) })
      await waitFor(() => expect(screen.getByTestId('summary-widgets-status')).toHaveTextContent('By column was removed. An admin removed it, or deleted a field it used.'))
      expect(screen.queryByRole('table', { name: /By column/ })).not.toBeInTheDocument()
    })
    // Switch tabs the way the URL does: BoardView derives `view` from the search params.
    const goTo = (view: string) => act(() => {
      mockSearchParams = new URLSearchParams(view === 'board' ? '' : `view=${view}`)
      liveParams.version += 1
      liveParams.listeners.forEach((l) => l())
    })
    const removedLine = () => screen.queryByText(/was removed\. An admin removed it/)

    it('does not name a widget this tab removed in Board settings, and names it again once that delete failed', async () => {
      cv.list.mockResolvedValue([widget(), def(3, { label: 'By lane', placement: 'summary', group_by: 'swimlane' })])
      cv.results.mockResolvedValue(widgetResult)
      mockSearchParams = new URLSearchParams('view=summary')
      mockBoardContextValue = makeContext({ board: twoCards() })
      render(<BoardView />)
      await screen.findByRole('table', { name: /By column/ })
      fireEvent.click(screen.getByRole('button', { name: 'Edit widgets' }))
      await waitFor(() => expect(settingsDeleteHooks.selfRemove).toBeTypeOf('function'))
      // The settings section registers the id before its delete; the socket echo is then silent.
      act(() => { settingsDeleteHooks.selfRemove!(2) })
      act(() => { getOnEvent.dispatch({ event: 'computed_value.deleted', data: { id: 2 } } as unknown as BoardEvent) })
      await waitFor(() => expect(screen.queryByRole('table', { name: /By column/ })).not.toBeInTheDocument())
      expect(removedLine()).not.toBeInTheDocument()
      // A failed delete forgets the id: a later removal of it by someone else is named.
      const forget = settingsDeleteHooks.selfRemove!(3)
      act(() => { if (forget) forget() })
      act(() => { getOnEvent.dispatch({ event: 'computed_value.deleted', data: { id: 3 } } as unknown as BoardEvent) })
      await waitFor(() => expect(screen.getByTestId('summary-widgets-status')).toHaveTextContent('By lane was removed.'))
    })

    it('shows the Undo toast on Summary after Clear filter', async () => {
      cv.list.mockResolvedValue([widget()])
      cv.results.mockResolvedValue(widgetResult)
      searchState.ids = new Set([1])
      searchState.settled = 'x'
      mockSearchParams = new URLSearchParams('view=summary')
      mockBoardContextValue = makeContext({ board: twoCards() })
      render(<ToastProvider><BoardView /></ToastProvider>)
      await screen.findByTestId('summary-filter-notice')
      fireEvent.click(screen.getByRole('button', { name: 'Clear filter' }))
      expect(await screen.findByRole('button', { name: 'Undo' })).toBeInTheDocument()
      expect(screen.getAllByText(/filters? cleared/).length).toBeGreaterThan(0)
    })

    it('does not name a removal from another tab when Summary opens later', async () => {
      cv.list.mockResolvedValue([widget(), def(3, { label: 'By lane', placement: 'summary', group_by: 'swimlane' })])
      cv.results.mockResolvedValue(lanes(870))
      mockBoardContextValue = makeContext({ board: twoCards() })
      render(<BoardView />)
      await waitFor(() => expect(cv.list).toHaveBeenCalled())
      await waitFor(() => expect(screen.getByTestId('lane-20')).toBeInTheDocument())
      act(() => { getOnEvent.dispatch({ event: 'computed_value.deleted', data: { id: 2 } } as unknown as BoardEvent) })
      cv.results.mockResolvedValue(widgetResult)
      goTo('summary')
      await screen.findByRole('heading', { level: 2, name: 'Summary widgets' })
      expect(removedLine()).not.toBeInTheDocument()
    })

    it('names a removal once: leaving Summary and coming back does not name it again', async () => {
      cv.list.mockResolvedValue([widget(), def(3, { label: 'By lane', placement: 'summary', group_by: 'swimlane' })])
      cv.results.mockResolvedValue(widgetResult)
      mockSearchParams = new URLSearchParams('view=summary')
      mockBoardContextValue = makeContext({ board: twoCards() })
      render(<BoardView />)
      await screen.findByRole('table', { name: /By column/ })
      act(() => { getOnEvent.dispatch({ event: 'computed_value.deleted', data: { id: 2 } } as unknown as BoardEvent) })
      await waitFor(() => expect(removedLine()).toBeInTheDocument())
      goTo('board')
      await waitFor(() => expect(screen.queryByRole('heading', { level: 2, name: 'Summary widgets' })).not.toBeInTheDocument())
      goTo('summary')
      await screen.findByRole('heading', { level: 2, name: 'Summary widgets' })
      expect(removedLine()).not.toBeInTheDocument()
    })

    it('shows placeholders, not the old numbers, when Summary opens again, and underlines nothing', async () => {
      cv.list.mockResolvedValue([widget()])
      cv.results.mockResolvedValueOnce(widgetResult)
      mockSearchParams = new URLSearchParams('view=summary')
      mockBoardContextValue = makeContext({ board: twoCards() })
      render(<BoardView />)
      const table = await screen.findByRole('table', { name: /By column/ })
      await waitFor(() => expect(within(table).getAllByRole('row').map((r) => r.textContent)).toContain('To Do422'))
      goTo('board')
      await waitFor(() => expect(screen.queryByRole('heading', { level: 2, name: 'Summary widgets' })).not.toBeInTheDocument())
      let resolve: (v: ComputedValueResult[]) => void = () => {}
      cv.results.mockImplementation(() => new Promise((r) => { resolve = r }))
      goTo('summary')
      const again = await screen.findByRole('table', { name: /By column/ })
      expect(again).toHaveAttribute('aria-busy', 'true')
      expect(again.textContent).not.toContain('42')
      await waitFor(() => expect(cv.results.mock.calls.filter((c) => c[2] === 'summary')).toHaveLength(2))
      await act(async () => { resolve([{ ...widgetResult[0], groups: [{ ...widgetResult[0].groups[0], value: 50 }] }]) })
      await waitFor(() => expect(within(again).getAllByRole('row').map((r) => r.textContent)).toContain('To Do502'))
      expect(again.querySelector('.decoration-primary-emphasis')).toBeNull()
    })

    it('makes no band read while Summary is open, and one when the Board tab opens again', async () => {
      cv.list.mockResolvedValue([def(1), widget()])
      cv.results.mockImplementation((_b: number, _f: unknown, placement: string) => Promise.resolve(placement === 'summary' ? widgetResult : lanes(870)))
      mockSearchParams = new URLSearchParams('view=summary')
      mockBoardContextValue = makeContext({ board: twoCards() })
      render(<BoardView />)
      const table = await screen.findByRole('table', { name: /By column/ })
      // The table shows placeholders until the read lands; wait for the number, so the event below is a second read.
      await waitFor(() => expect(within(table).getAllByRole('row').map((r) => r.textContent)).toContain('To Do422'))
      // A card event re-reads Summary's numbers only.
      act(() => { getOnEvent.dispatch({ event: 'card.updated', data: makeCard({ id: 2, uid: 'crd002' }) as unknown as Record<string, unknown> } as unknown as BoardEvent) })
      await waitFor(() => expect(cv.results.mock.calls.filter((c) => c[2] === 'summary').length).toBeGreaterThanOrEqual(2))
      // At most two computed-value reads per Summary refresh: the definitions once, and Summary's results.
      expect(cv.list).toHaveBeenCalledTimes(1)
      expect(cv.results.mock.calls.filter((c) => c[2] === 'swimlane')).toHaveLength(0)
      goTo('board')
      await waitFor(() => expect(within(screen.getByTestId('lane-20')).getByTestId('swimlane-value')).toHaveTextContent('Seats total 870'))
      expect(cv.results.mock.calls.filter((c) => c[2] === 'swimlane')).toHaveLength(1)
      const summaryReads = cv.results.mock.calls.filter((c) => c[2] === 'summary').length
      await new Promise((r) => setTimeout(r, 300))
      expect(cv.results.mock.calls.filter((c) => c[2] === 'summary')).toHaveLength(summaryReads)
    })
  })

  describe('lane fields yield first on a wide board', () => {
    // jsdom lays nothing out, so clientWidth is 0 and K sits at its floor of two, where taking a slot
    // per value changes nothing. At 1960px the board fits six band slots (bandSlotsFor).
    let restore: PropertyDescriptor | undefined
    beforeEach(() => {
      restore = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
      Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
        configurable: true,
        get(this: HTMLElement) { return this.hasAttribute('data-board-scroll') ? 1960 : 0 },
      })
    })
    afterEach(() => { if (restore) Object.defineProperty(HTMLElement.prototype, 'clientWidth', restore) })

    it('gives the lane fields all six slots when the board has no values', async () => {
      cv.list.mockResolvedValue([])
      mockBoardContextValue = makeContext({ board: twoCards() })
      render(<BoardView />)
      await waitFor(() => expect(cv.list).toHaveBeenCalled())
      await waitFor(() => expect(screen.getByTestId('lane-20')).toHaveAttribute('data-band-slots', '6'))
    })

    it('takes one slot from the lane fields for each visible value', async () => {
      mockBoardContextValue = makeContext({ board: twoCards() })
      render(<BoardView />)
      await waitFor(() => expect(within(screen.getByTestId('lane-20')).getByTestId('swimlane-value')).toHaveTextContent('870'))
      expect(screen.getByTestId('lane-20')).toHaveAttribute('data-band-slots', '5')
    })
  })

  it('re-reads the values when a card event arrives, and underlines the changed number', async () => {
    mockBoardContextValue = makeContext({ board: twoCards() })
    render(<BoardView />)
    await waitFor(() => expect(screen.getByTestId('swimlane-value')).toHaveTextContent('870'))
    const before = cv.results.mock.calls.length
    cv.results.mockResolvedValue(lanes(900))
    act(() => { getOnEvent.dispatch({ event: 'card.updated', data: makeCard({ id: 2, uid: 'crd002' }) as unknown as Record<string, unknown> }) })
    await waitFor(() => expect(screen.getByTestId('swimlane-value')).toHaveTextContent('Seats total 900'))
    expect(cv.results.mock.calls.length).toBe(before + 1)
    expect(screen.getByTestId('swimlane-value-number')).toHaveAttribute('data-changed', 'true')
  })

  it('applies each of the four computed_value events to the band', async () => {
    mockBoardContextValue = makeContext({ board: twoCards() })
    render(<BoardView />)
    const value = () => within(screen.getByTestId('lane-20')).queryByTestId('swimlane-value')
    await waitFor(() => expect(value()).toHaveTextContent('Seats total 870'))
    act(() => { getOnEvent.dispatch({ event: 'computed_value.updated', data: def(1, { label: 'Seats sum' }) as unknown as Record<string, unknown> }) })
    await waitFor(() => expect(value()).toHaveTextContent('Seats sum 870'))
    act(() => { getOnEvent.dispatch({ event: 'computed_value.reordered', data: { computed_values: [def(1, { label: 'Seats again' })] } }) })
    await waitFor(() => expect(value()).toHaveTextContent('Seats again 870'))
    act(() => { getOnEvent.dispatch({ event: 'computed_value.deleted', data: { id: 1, uid: 'cv1' } }) })
    await waitFor(() => expect(value()).toBeNull())
    act(() => { getOnEvent.dispatch({ event: 'computed_value.created', data: def(1) as unknown as Record<string, unknown> }) })
    await waitFor(() => expect(value()).toHaveTextContent('Seats total 870'))
  })

  it('does not re-read on an event that cannot change a value', async () => {
    mockBoardContextValue = makeContext({ board: twoCards() })
    render(<BoardView />)
    await waitFor(() => expect(screen.getByTestId('swimlane-value')).toHaveTextContent('870'))
    const before = cv.results.mock.calls.length
    act(() => { getOnEvent.dispatch({ event: 'saved_filter.created', data: { id: 1 } }) })
    await act(async () => { await new Promise((r) => setTimeout(r, 400)) })
    expect(cv.results.mock.calls.length).toBe(before)
  })

  it('shows one board-level notice with Retry when the values fail, and no values or dashes on the band', async () => {
    cv.results.mockRejectedValueOnce(new Error('500'))
    mockBoardContextValue = makeContext({ board: twoCards() })
    render(<BoardView />)
    const notice = await screen.findByTestId('swimlane-values-failed')
    expect(notice).toHaveTextContent("Swimlane values didn't load. Cards and counts are up to date.")
    expect(screen.queryByTestId('swimlane-value')).toBeNull()
    // The notice sits in one live region that is mounted before it has anything to say.
    expect(notice.parentElement).toHaveAttribute('role', 'status')
    // A second failure keeps the notice, with Retry ready again.
    cv.results.mockRejectedValueOnce(new Error('500'))
    fireEvent.click(within(notice).getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(cv.results).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(within(screen.getByTestId('swimlane-values-failed')).getByRole('button', { name: 'Retry' })).not.toHaveAttribute('aria-busy'))
    let land: (v: ComputedValueResult[]) => void = () => {}
    cv.results.mockImplementationOnce(() => new Promise((r) => { land = r }))
    const retry = within(screen.getByTestId('swimlane-values-failed')).getByRole('button', { name: 'Retry' })
    retry.focus()
    fireEvent.click(retry)
    // Busy until the read lands: the button never unmounts under its own click.
    expect(retry).toHaveAttribute('aria-busy', 'true')
    expect(retry).toHaveTextContent('Retrying…')
    expect(retry).toHaveFocus()
    await waitFor(() => expect(cv.results).toHaveBeenCalledTimes(3))
    await act(async () => { land(lanes(870)) })
    await waitFor(() => expect(screen.getByTestId('swimlane-value')).toHaveTextContent('870'))
    expect(screen.queryByTestId('swimlane-values-failed')).toBeNull()
    expect(screen.getByTestId('swimlane-values-notice')).toHaveAttribute('role', 'status')
    // Focus moves to the named board region, never to <body>.
    expect(screen.getByRole('region', { name: 'Board' })).toHaveFocus()
  })

  it('on a phone, says once that values count shown cards, and drops them when the filter matches no card', async () => {
    phone.on = true
    searchState.ids = new Set([1])
    mockBoardContextValue = makeContext({ board: twoCards() })
    const first = render(<BoardView />)
    await waitFor(() => expect(screen.getAllByTestId('phone-lane-values').length).toBeGreaterThan(0))
    const notes = screen.getAllByTestId('swimlane-values-filter-note')
    expect(notes).toHaveLength(1)
    expect(notes[0]).toHaveAttribute('role', 'status')
    await waitFor(() => expect(notes[0]).toHaveTextContent('Swimlane values now count shown cards only, marked “of shown”.'))
    first.unmount()
    searchState.ids = new Set()
    render(<BoardView />)
    await waitFor(() => expect(cv.results).toHaveBeenCalledWith(1, { cards: [] }, "swimlane"))
    await act(async () => { await new Promise((r) => setTimeout(r, 50)) })
    expect(screen.queryByTestId('phone-lane-values')).toBeNull()
  })

  it.each([
    ['narrowing to a phone', false],
    ['widening from a phone', true],
  ])('keeps focus on Retry when %s swaps the notice (#3590)', async (_name, startsOnPhone) => {
    phone.on = startsOnPhone
    cv.results.mockRejectedValueOnce(new Error('500'))
    mockBoardContextValue = makeContext({ board: twoCards() })
    const view = render(<BoardView />)
    const retry = within(await screen.findByTestId('swimlane-values-failed')).getByRole('button', { name: 'Retry' })
    retry.focus()
    phone.on = !startsOnPhone
    view.rerender(<BoardView />)
    const next = within(screen.getByTestId('swimlane-values-failed')).getByRole('button', { name: 'Retry' })
    expect(next).not.toBe(retry)
    expect(next).toHaveFocus()
  })

  it('does not take focus to Retry across 600px when it was elsewhere (#3590)', async () => {
    cv.results.mockRejectedValueOnce(new Error('500'))
    mockBoardContextValue = makeContext({ board: twoCards() })
    const view = render(<BoardView />)
    await screen.findByTestId('swimlane-values-failed')
    for (const on of [true, false]) {
      phone.on = on
      view.rerender(<BoardView />)
      expect(within(screen.getByTestId('swimlane-values-failed')).getByRole('button', { name: 'Retry' })).not.toHaveFocus()
      expect(document.body).toHaveFocus()
    }
  })

  it('shows the notice when the definitions fail, and Retry reads them again', async () => {
    cv.list.mockRejectedValueOnce(new Error('500'))
    mockBoardContextValue = makeContext({ board: twoCards() })
    render(<BoardView />)
    const notice = await screen.findByTestId('swimlane-values-failed')
    fireEvent.click(within(notice).getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(screen.getByTestId('swimlane-value')).toHaveTextContent('870'))
  })

  it('counts shown cards while search text hides some, marks them of shown, and says so once per session', async () => {
    searchState.ids = new Set([1])
    mockBoardContextValue = makeContext({ board: twoCards() })
    const first = render(<BoardView />)
    await waitFor(() => expect(cv.results).toHaveBeenCalledWith(1, { cards: [1] }, "swimlane"))
    await waitFor(() => expect(screen.getByTestId('swimlane-value')).toHaveTextContent('Seats total 870 of shown'))
    expect(screen.getAllByTestId('swimlane-values-filter-note')[0]).toHaveTextContent('Swimlane values now count shown cards only, marked “of shown”.')
    first.unmount()
    render(<BoardView />)
    await waitFor(() => expect(screen.getByTestId('swimlane-value')).toHaveTextContent('of shown'))
    for (const note of screen.getAllByTestId('swimlane-values-filter-note')) expect(note).toHaveTextContent('')
  })

  it('shows no number while a new search is in flight, then reads once with its matches and does not underline them', async () => {
    searchState.ids = new Set([1])
    searchState.settled = 'acme'
    mockBoardContextValue = makeContext({ board: twoCards() })
    const view = render(<BoardView />)
    await waitFor(() => expect(screen.getByTestId('swimlane-value')).toHaveTextContent('Seats total 870 of shown'))
    // A new query is typed: its matches are not back, so the ids on hand are the previous query's.
    cv.results.mockClear()
    cv.results.mockResolvedValue(lanes(12))
    searchState.pending = true
    view.rerender(<BoardView />)
    expect(screen.queryByTestId('swimlane-value-number')).toBeNull()
    expect(screen.getByTestId('swimlane-value-placeholder')).toBeInTheDocument()
    await act(async () => { await new Promise((r) => setTimeout(r, 400)) })
    expect(cv.results).not.toHaveBeenCalled()
    expect(screen.queryByTestId('swimlane-value-number')).toBeNull()
    // The matches land: one read with them, and a filter change is not a card change.
    searchState.pending = false
    searchState.settled = 'acme corp'
    searchState.ids = new Set([2])
    view.rerender(<BoardView />)
    await waitFor(() => expect(screen.getByTestId('swimlane-value-number')).toHaveTextContent('12'))
    expect(cv.results).toHaveBeenCalledTimes(1)
    expect(cv.results).toHaveBeenCalledWith(1, { cards: [2] }, "swimlane")
    expect(screen.getByTestId('swimlane-value-number')).not.toHaveAttribute('data-changed')
    expect(screen.getByTestId('swimlane-value')).toHaveTextContent('Seats total 12 of shown')
  })

  it('leaves follow-the-filter values off, in words, when the filtered read is impossible', async () => {
    cv.list.mockResolvedValue([def(1), def(2, { label: 'Largest', aggregate: 'max', filter_mode: 'whole_lane' })])
    cv.results.mockResolvedValue([
      ...lanes(870),
      { id: 2, uid: 'cv2', version: 'v1', shown_only: false, group_by: 'swimlane' as const, groups: [], lanes: [{ swimlane_id: 20, value: 40, cards: 2, without_number: 0 }] },
    ])
    const cards = Array.from({ length: 2004 }, (_, i) => makeCard({ id: i + 1, uid: `c${i + 1}` }))
    searchState.ids = new Set(cards.slice(0, 1002).map((c) => c.id))
    mockBoardContextValue = makeContext({ board: makeBoard({ custom_field_definitions: [seatsField], cards }) })
    render(<BoardView />)
    expect(await screen.findByTestId('swimlane-values-unfiltered')).toHaveTextContent('too many cards to count only the shown ones')
    await waitFor(() => expect(screen.getByTestId('swimlane-value')).toHaveTextContent('Largest 40 whole lane'))
    expect(screen.getAllByTestId('swimlane-value')).toHaveLength(1)
    expect(cv.results).toHaveBeenCalledWith(1, undefined, "swimlane")
    expect(cv.results).not.toHaveBeenCalledWith(1, expect.objectContaining({ cards: expect.anything() }), "swimlane")
  })

  it('shows read-only members the same values', async () => {
    mockBoardContextValue = makeContext({ board: { ...twoCards(), current_user_role: 'viewer' } })
    render(<BoardView />)
    await waitFor(() => expect(screen.getByTestId('swimlane-value')).toHaveTextContent('Seats total 870'))
  })
})

// #3486: the sort reads the server's number, which arrives after the frame that changed it.
describe('BoardView — a re-read that re-sorts lanes waits while the viewer is typing (#3486)', () => {
  afterEach(() => { vi.useRealTimers(); mockSearchParams = new URLSearchParams(); document.body.querySelectorAll('input[data-busy]').forEach((n) => n.remove()) })

  it('holds the new order after a frame that renders nothing', async () => {
    vi.clearAllMocks()
    const counts = (a: number, b: number): ComputedValueResult[] => [{ ...lanes(0)[0], lanes: [a, b].map((value, i) => ({ swimlane_id: 20 + i, value, cards: value, without_number: 0 })) }]
    cv.list.mockResolvedValue([def(1, { aggregate: 'count', field: null, label: 'Cards' })])
    cv.results.mockResolvedValue(counts(1, 5))
    mockSearchParams = new URLSearchParams('lsort=card_count')
    const base = makeBoard()
    const lane = base.swimlanes[0]
    mockBoardContextValue = makeContext({ board: makeBoard({ swimlanes: [{ ...lane, id: 20, name: 'A', position: 0 }, { ...lane, id: 21, name: 'B', position: 1 }] }) })
    const order = () => screen.getAllByTestId(/^lane-\d+$/).map((el) => el.getAttribute('data-testid'))
    vi.useFakeTimers()
    render(<BoardView />)
    const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(300) })
    await settle(); await settle()
    const before = order()
    expect(before).toEqual(['lane-21', 'lane-20'])
    const input = document.body.appendChild(document.createElement('input'))
    input.dataset.busy = ''
    input.focus()
    cv.results.mockResolvedValue(counts(9, 5))
    act(() => { getOnEvent.dispatch({ event: 'card.parent_changed', data: { card_ids: [] } }) })
    await settle()
    expect(cv.results.mock.calls.length).toBeGreaterThan(1)
    expect(order()).toEqual(before)
    input.blur()
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    expect(order()).toEqual([...before].reverse())
  })

  it("applies the viewer's own stale-column switch at once, typing or not", async () => {
    vi.clearAllMocks()
    const counts = (a: number, b: number): ComputedValueResult[] => [{ ...lanes(0)[0], lanes: [a, b].map((value, i) => ({ swimlane_id: 20 + i, value, cards: value, without_number: 0 })) }]
    cv.list.mockResolvedValue([def(1, { aggregate: 'count', field: null, label: 'Cards' })])
    cv.results.mockResolvedValue(counts(1, 5))
    mockSearchParams = new URLSearchParams('lsort=card_count')
    const base = makeBoard()
    const [lane, column] = [base.swimlanes[0], base.columns[0]]
    mockBoardContextValue = makeContext({ board: makeBoard({
      swimlanes: [{ ...lane, id: 20, name: 'A', position: 0 }, { ...lane, id: 21, name: 'B', position: 1 }],
      columns: [{ ...column, id: 10, name: 'One' }, { ...column, id: 11, name: 'Two', position: 1 }],
      cards: [makeCard({ id: 1, column: 10, is_stale: true }), makeCard({ id: 2, uid: 'crd002', column: 11, is_stale: true })],
    }) })
    const order = () => screen.getAllByTestId(/^lane-\d+$/).map((el) => el.getAttribute('data-testid'))
    vi.useFakeTimers()
    render(<BoardView />)
    const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(300) })
    await settle(); await settle()
    fireEvent.click(screen.getByTestId('stale-10'))
    await settle()
    expect(order()).toEqual(['lane-21', 'lane-20'])
    const input = document.body.appendChild(document.createElement('input'))
    input.dataset.busy = ''
    input.focus()
    cv.results.mockResolvedValue(counts(9, 5))
    fireEvent.click(screen.getByTestId('stale-11'))
    await settle()
    expect(order()).toEqual(['lane-20', 'lane-21'])
  })

  // No socket frame and no data change follows these (the context is a stub), so only the action's own
  // re-read can use up its mark before a teammate's change arrives.
  it.each(['archive', 'delete', 'restore'])("holds a teammate's re-sort after the viewer's own %s that changed nothing here", async (action) => {
    vi.clearAllMocks()
    const counts = (a: number, b: number): ComputedValueResult[] => [{ ...lanes(0)[0], lanes: [a, b].map((value, i) => ({ swimlane_id: 20 + i, value, cards: value, without_number: 0 })) }]
    cv.list.mockResolvedValue([def(1, { aggregate: 'count', field: null, label: 'Cards' })])
    cv.results.mockResolvedValue(counts(1, 5))
    mockSearchParams = new URLSearchParams('lsort=card_count')
    const base = makeBoard()
    const lane = base.swimlanes[0]
    const card = makeCard({ id: 1 })
    mockBoardContextValue = makeContext({ board: makeBoard({ swimlanes: [{ ...lane, id: 20, name: 'A', position: 0 }, { ...lane, id: 21, name: 'B', position: 1 }], cards: [card] }) })
    const order = () => screen.getAllByTestId(/^lane-\d+$/).map((el) => el.getAttribute('data-testid'))
    vi.useFakeTimers()
    render(<ToastProvider><BoardView /></ToastProvider>)
    const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(300) })
    await settle(); await settle()
    const before = order()
    const reads = cv.results.mock.calls.length
    if (action === 'restore') {
      fireEvent.keyDown(document, { key: 'y' })
      act(() => { archivedPanel.restore!(card) })
    } else {
      act(() => { window.dispatchEvent(new CustomEvent('visiban:card-action', { detail: { cardIds: [1], action } })) })
      if (action === 'delete') fireEvent.click(within(screen.getByRole('dialog', { name: 'Delete this card?' })).getByRole('button', { name: 'Delete' }))
    }
    // The response lands and renders on its own, so the re-read below is requested after the mark is set.
    await act(async () => {})
    await settle(); await settle()
    expect(cv.results.mock.calls.length).toBeGreaterThan(reads)
    const input = document.body.appendChild(document.createElement('input'))
    input.dataset.busy = ''
    input.focus()
    cv.results.mockResolvedValue(counts(9, 5))
    act(() => { getOnEvent.dispatch({ event: 'card.parent_changed', data: { card_ids: [] } }) })
    await settle()
    expect(order()).toEqual(before)
  })
})

// #3508: the order must not change under the viewer because a read failed, or because the socket came back.
describe('BoardView — lanes sorted by a server value keep their order (#3508)', () => {
  afterEach(() => { vi.useRealTimers(); mockSearchParams = new URLSearchParams(); document.body.querySelectorAll('input[data-busy]').forEach((n) => n.remove()) })
  const counts = (a: number, b: number): ComputedValueResult[] => [{ ...lanes(0)[0], lanes: [a, b].map((value, i) => ({ swimlane_id: 20 + i, value, cards: value, without_number: 0 })) }]
  const countDef = () => def(1, { aggregate: 'count', field: null, label: 'Cards' })
  const order = () => screen.getAllByTestId(/^lane-\d+$/).map((el) => el.getAttribute('data-testid'))
  const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(300) })
  // The loaded cards alone would put lane 20 first; the server's counts put lane 21 first.
  const open = async (context: Partial<BoardContextType> = {}) => {
    vi.clearAllMocks()
    cv.list.mockResolvedValue([countDef()])
    cv.results.mockResolvedValue(counts(1, 5))
    mockSearchParams = new URLSearchParams('lsort=card_count')
    const lane = makeBoard().swimlanes[0]
    mockBoardContextValue = makeContext({ ...context, board: makeBoard({ swimlanes: [{ ...lane, id: 20, name: 'A', position: 0 }, { ...lane, id: 21, name: 'B', position: 1 }], cards: [makeCard({ id: 1 })] }) })
    vi.useFakeTimers()
    render(<BoardView />)
    await settle(); await settle()
    expect(order()).toEqual(['lane-21', 'lane-20'])
    const input = document.body.appendChild(document.createElement('input'))
    input.dataset.busy = ''
    input.focus()
  }

  it('a failed values re-read keeps sorting by the last good numbers', async () => {
    await open()
    cv.results.mockRejectedValue(new Error('500'))
    act(() => { getOnEvent.dispatch({ event: 'card.parent_changed', data: { card_ids: [] } }) })
    await settle(); await settle()
    expect(screen.getByTestId('swimlane-values-failed')).toBeInTheDocument()
    expect(order()).toEqual(['lane-21', 'lane-20'])
  })

  it('a failed definitions re-read after a reconnect keeps the order too', async () => {
    await open()
    cv.list.mockRejectedValue(new Error('500'))
    act(() => { getOnEvent.reconnect() })
    await settle(); await settle()
    expect(screen.getByTestId('swimlane-values-failed')).toBeInTheDocument()
    expect(order()).toEqual(['lane-21', 'lane-20'])
  })

  it('holds the new order when the definitions re-read lands between the board reload and the values read', async () => {
    let boardLands = () => {}
    await open({ silentReload: vi.fn(() => new Promise<void>((r) => { boardLands = r })) })
    let definitionsLand = () => {}
    cv.list.mockImplementation(() => new Promise((r) => { definitionsLand = () => r([countDef()]) }))
    cv.results.mockResolvedValue(counts(9, 5))
    act(() => { getOnEvent.reconnect() })
    await act(async () => { boardLands() })
    await act(async () => { await vi.advanceTimersByTimeAsync(50) })
    const reads = cv.results.mock.calls.length
    await act(async () => { definitionsLand() })
    await settle(); await settle()
    expect(cv.results.mock.calls.length).toBeGreaterThan(reads)
    expect(order()).toEqual(['lane-21', 'lane-20'])
  })

  // During a drag the board reload waits (`useDeferredResync`), so nothing else marks the reconnect as someone else's.
  it('holds the new order when the reconnect starts no board reload yet', async () => {
    await open()
    cv.list.mockImplementation(() => new Promise(() => {}))
    cv.results.mockResolvedValue(counts(9, 5))
    act(() => { getOnEvent.reconnect() })
    await settle(); await settle()
    expect(order()).toEqual(['lane-21', 'lane-20'])
  })
})

// #2705: a phone used to draw the lanes in board order whatever the sort said.
describe('BoardView — the phone board follows the lane sort (#2705)', () => {
  beforeEach(() => { vi.clearAllMocks(); phone.on = true; searchState.ids = null; cv.list.mockResolvedValue([]) })
  afterEach(() => { phone.on = false; mockSearchParams = new URLSearchParams() })

  const open = async (query: string) => {
    mockSearchParams = new URLSearchParams(query)
    const lane = makeBoard().swimlanes[0]
    const swimlanes = ['Beta', 'Gamma', 'Alpha'].map((name, i) => ({ ...lane, id: 20 + i, uid: `lane00${i}`, name, position: i }))
    mockBoardContextValue = makeContext({ board: makeBoard({ swimlanes }) })
    render(<BoardView />)
    const drawn = (await screen.findAllByTestId('phone-lane')).map((el) => el.getAttribute('aria-label'))
    fireEvent.click(screen.getByRole('button', { name: 'Lane actions for Beta' }))
    return drawn
  }

  it('draws the sorted lanes, and does not offer to move one', async () => {
    expect(await open('lsort=name')).toEqual(['Alpha', 'Beta', 'Gamma'])
    expect(screen.getByRole('button', { name: 'Edit swimlane Beta' })).toBeInTheDocument()
    expect(screen.queryByTestId('phone-lane-earlier')).toBeNull()
    expect(screen.queryByTestId('phone-lane-later')).toBeNull()
  })

  it('draws the board order with no sort, where an admin can move a lane', async () => {
    expect(await open('')).toEqual(['Beta', 'Gamma', 'Alpha'])
    expect(screen.getByRole('button', { name: 'Move swimlane Beta later' })).toBeEnabled()
  })
})
