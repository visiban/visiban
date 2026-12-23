/**
 * #2234: BoardView's `card.bulk_updated` handler. A blocker of more than 100
 * cards on one board, archived, restored or deleted, sends that board ONE
 * `{card_ids: [], reload: true}` frame instead of a `card.updated` per blocked
 * card; the board reloads silently and an open card's detail re-reads, as a
 * `card.updated` for it would have made it.
 *
 * The mock setup below is copied from boardChildrenBulkEvent2500.test.tsx.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, act, screen } from '@testing-library/react'
import BoardView from '../components/Board/BoardView'
import type { BoardEvent } from '../hooks/useBoardSocket'
import type { BoardFull, Card, User } from '../types'
import type { BoardContextType } from '../contexts/BoardContext'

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
vi.mock('../components/Board/SummaryView', () => ({ default: () => <div /> }))
vi.mock('../components/Board/AnalyticsView', () => ({ default: () => <div /> }))
vi.mock('../components/Board/ColumnHeader', () => ({
  default: ({ column }: { column: { name: string } }) => <div>{column.name}</div>,
}))
vi.mock('../components/Board/SwimlaneRow', () => ({
  default: ({ swimlane, collapsed, onFocus, childrenAction, onExitFocus: _onExitFocus, compact: _compact }: { swimlane: { id: number; name: string }; collapsed?: boolean; onFocus?: (id: number) => void; childrenAction?: { onOpen: () => void }; onExitFocus?: () => void; compact?: boolean }) => (
    <div data-testid={`lane-${swimlane.id}`} data-collapsed={String(!!collapsed)}>
      {swimlane.name}
      <button type="button" data-testid={`lane-focus-${swimlane.id}`} onClick={() => onFocus?.(swimlane.id)} />
      <button type="button" data-testid={`lane-children-${swimlane.id}`} onClick={() => childrenAction?.onOpen()} />
    </div>
  ),
}))
vi.mock('../components/Card/CardItem', () => ({ default: () => <div /> }))
vi.mock('../components/Card/CardDetail', () => ({
  default: ({ refreshSignal, childrenRefreshSignal }: { refreshSignal?: number; childrenRefreshSignal?: number }) => (
    <div data-testid="card-detail" data-refresh-signal={refreshSignal ?? 0} data-children-refresh-signal={childrenRefreshSignal ?? 0} />
  ),
}))
const settingsDeleteHooks: { deleting?: () => void; failed?: () => void } = {}
vi.mock('../components/Board/AddColumnModal', () => ({ default: () => <div /> }))
vi.mock('../components/Swimlane/AddSwimlaneModal', () => ({ default: () => <div /> }))
vi.mock('../components/Board/BoardSettingsModal', () => ({
  default: ({ inviteReloadSignal, shareLinkIssuedAt, webhookChange, webhookReconnectSignal, onBoardDeleting, onBoardDeleteFailed }: { inviteReloadSignal?: number; shareLinkIssuedAt?: string | null; webhookChange?: { id: number; seq: number } | null; webhookReconnectSignal?: number; onBoardDeleting?: () => void; onBoardDeleteFailed?: () => void }) => (
    <div
      data-testid="settings-modal"
      data-on-deleting={String(!!onBoardDeleting)}
      ref={() => { settingsDeleteHooks.deleting = onBoardDeleting; settingsDeleteHooks.failed = onBoardDeleteFailed }}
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
  useCardSearch: () => ({ searchMatchIds: null, isSearching: false, truncation: null }),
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

describe('BoardView — card.bulk_updated (#2234)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const board = () => makeBoard({ cards: [makeCard({ id: 7 }), makeCard({ id: 8, uid: 'crd008' })] })

  it('reloads the board silently, once per frame, and applies no single card', async () => {
    const ctx = makeContext({ board: board() })
    mockBoardContextValue = ctx
    render(<BoardView />)
    await act(async () => {})
    act(() => { getOnEvent.dispatch({ event: 'card.bulk_updated', data: { card_ids: [], reload: true } }) })
    expect(ctx.silentReload).toHaveBeenCalledTimes(1)
    expect(ctx.updateCard).not.toHaveBeenCalled()
    expect(ctx.reload).not.toHaveBeenCalled()
  })

  it('treats any frame of the event as a reload, whatever its payload', async () => {
    const ctx = makeContext({ board: board() })
    mockBoardContextValue = ctx
    render(<BoardView />)
    await act(async () => {})
    act(() => { getOnEvent.dispatch({ event: 'card.bulk_updated', data: {} }) })
    act(() => { getOnEvent.dispatch({ event: 'card.bulk_updated', data: { card_ids: [7] } }) })
    expect(ctx.silentReload).toHaveBeenCalledTimes(2)
  })

  it("re-reads the open card's detail, and nothing when no card is open", async () => {
    mockBoardContextValue = makeContext({ board: board() })
    render(<BoardView />)
    await act(async () => {})
    act(() => { getOnEvent.dispatch({ event: 'card.bulk_updated', data: { card_ids: [], reload: true } }) })
    expect(screen.queryByTestId('card-detail')).toBeNull()
    act(() => { window.dispatchEvent(new CustomEvent('visiban:open-card', { detail: { cardId: 7 } })) })
    await screen.findByTestId('card-detail')
    const signal = () => screen.getByTestId('card-detail').getAttribute('data-refresh-signal')
    expect(signal()).toBe('0')
    await act(async () => { getOnEvent.dispatch({ event: 'card.bulk_updated', data: { card_ids: [], reload: true } }) })
    expect(signal()).toBe('1')
  })
})
