/**
 * BoardView's J / K next / previous lane wiring (#2928). Mock setup mirrors boardViewArrivalWiring2922.test.tsx;
 * scrolling is a browser matter (e2e/lane-jump-2928.spec.ts), here we check focus, announcement and guards.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, act, fireEvent, waitFor, within } from '@testing-library/react'
import BoardView from '../components/Board/BoardView'
import type { BoardFull, Card, User } from '../types'
import type { BoardContextType } from '../contexts/BoardContext'
import type { CollisionDetection } from '@dnd-kit/core'



let mockSearchParams = new URLSearchParams()
const mockSetSearchParams = vi.fn()

vi.mock('@dnd-kit/core', () => ({
  DndContext: ({ children, sensors }: { children: React.ReactNode; sensors?: unknown[] }) => <div data-testid="dnd" data-sensors={sensors?.length ?? 0}>{children}</div>,
  DragOverlay: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  MouseSensor: class { static activators = [] },
  TouchSensor: class {},
  KeyboardSensor: class {},
  closestCenter: vi.fn((_args: Parameters<CollisionDetection>[0]) => []),
  useSensor: () => ({}),
  useSensors: (...a: unknown[]) => a,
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

vi.mock('../hooks/useBoardSocket', () => ({
  useBoardSocket: (_id: unknown, _onEvent: (e: unknown) => void) => { return { connected: true, status: 'connected', lastEventAt: null, reconnectAttempt: 0 } },
}))

vi.mock('../hooks/useBoardPan', () => ({
  useBoardPan: () => {},
}))

let mockBoardContextValue: BoardContextType
vi.mock('../contexts/BoardContext', () => ({
  useBoardContext: () => mockBoardContextValue,
}))

vi.mock('../api/boards', () => ({
  exportBoardCsv: vi.fn(),
  // The Activity drawer loads saved moves on first open (#2596).
  getBoardMovements: vi.fn().mockResolvedValue({ results: [], count: 0, offset: 0, page_size: 50 }),
  getBoardEvents: vi.fn().mockResolvedValue({ results: [], next_cursor: null }),
  exportBoardJson: vi.fn(),
}))

vi.mock('../components/Board/SummaryView', () => ({
  default: () => <div data-testid="summary-view">Summary</div>,
}))
vi.mock('../components/Board/AnalyticsView', () => ({
  default: () => <div data-testid="analytics-view">Analytics</div>,
}))
vi.mock('../components/Board/ColumnHeader', () => ({
  default: ({ column }: { column: { id: number; name: string } }) => (
    <div data-testid={`col-${column.id}`}>{column.name}</div>
  ),
}))
vi.mock('../components/Board/SwimlaneRow', () => ({
  default: ({ swimlane, cards, onCardClick, currentCardId, onOpenCardMenu }: { swimlane: { id: number }; cards: Array<{ id: number; title: string }>; onCardClick: (c: unknown, opts?: { peek?: boolean }) => void; currentCardId: number | null; onOpenCardMenu?: unknown }) => (
    <div data-testid={`swim-${swimlane.id}`} data-lane-row={swimlane.id} data-swimlane-id={swimlane.id} data-current={String(currentCardId)} data-menu={onOpenCardMenu ? '1' : '0'}>
      <h3 tabIndex={-1} data-lane-jump-target={swimlane.id}>lane {swimlane.id}</h3>
      {cards.map((c) => <button key={c.id} data-card-id={c.id} onClick={(e) => onCardClick(c, e.shiftKey ? { peek: true } : undefined)}>{`open ${c.title}`}</button>)}
    </div>
  ),
}))
vi.mock('../api/cards', async (orig) => ({
  ...(await orig<typeof import('../api/cards')>()),
  getCardStageHistory: vi.fn().mockResolvedValue({ segments: [], blocked_spans: [] }),
  // The peek history's sub-column moves (#2365).
  getCardTimeline: vi.fn().mockResolvedValue({ count: 0, next: null, previous: null, results: [] }),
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
vi.mock('../components/Common/Tooltip', () => ({
  /* eslint-disable-next-line @typescript-eslint/no-explicit-any -- test double for Tooltip's loosely-typed children prop, see Tooltip.tsx */
  default: ({ content, children }: { content: string; children: React.ReactElement<any> }) =>
    React.cloneElement(children, { 'data-tooltip': content }),
}))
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

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeCard(id: number, column: number, swimlane: number): Card {
  return {
    id, uid: `carduid0000${id}`, column, swimlane, title: `Card ${id}`, description: '',
    priority: 'medium', assignee: null, labels: [], due_date: null, weight: 1,
    position: 0, created_by: fakeUser, created_at: '', updated_at: '', last_moved_at: null,
    attachment_count: 0, checklist_total: 0, checklist_done: 0, is_stale: false,
    archived_at: null, version: 1, custom_field_values: [], blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
  }
}



const lane = (id: number, name: string, position: number) => ({ ...makeBoard().swimlanes[0], id, uid: `laneuid0000${id}`, name, position })
const twoLanes = () => makeBoard({ swimlanes: [lane(20, 'Customer A', 0), lane(21, 'Customer B', 1)], cards: [makeCard(1, 10, 20)] })
const status = () => screen.getByTestId('bulk-lane-status')
const key = (k: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(document.body, { key: k, ...init })
const settle = () => act(() => new Promise<void>((r) => requestAnimationFrame(() => r())))
const target = (id: number) => document.querySelector<HTMLElement>(`[data-lane-jump-target="${id}"]`)!

describe('BoardView J / K lane stepping (#2928)', () => {
  beforeEach(() => {
    mockSearchParams = new URLSearchParams()
    mockBoardContextValue = defaultContext({ board: twoLanes() })
  })

  it('j goes to the next lane, k back, and j at the last lane announces the end', async () => {
    render(<BoardView currentUser={fakeUser} />)
    target(20).focus()
    key('j')
    await waitFor(() => expect(target(21)).toHaveFocus())
    expect(status()).toHaveTextContent('Lane Customer B, 2 of 2')
    key('k')
    await waitFor(() => expect(target(20)).toHaveFocus())
    expect(status()).toHaveTextContent('Lane Customer A, 1 of 2')
    key('j')
    await waitFor(() => expect(target(21)).toHaveFocus())
    key('j')
    await waitFor(() => expect(status()).toHaveTextContent('Already at the last lane, Customer B'))
    expect(target(21)).toHaveFocus()
  })

  // #3554 — the hook reads the spacer's own top as the content's height, so nothing may follow it.
  it('ends the grid with the hidden last-lane spacer, and only on the grid', () => {
    const { unmount } = render(<BoardView currentUser={fakeUser} />)
    const space = screen.getByTestId('board-end-space')
    expect(screen.getByTestId('board-grid').lastElementChild).toBe(space)
    expect(space).toHaveAttribute('aria-hidden', 'true')
    unmount()
    mockSearchParams = new URLSearchParams('show=children')
    mockBoardContextValue = defaultContext({ board: { ...twoLanes(), cards_can_have_children: true } })
    render(<BoardView currentUser={fakeUser} />)
    expect(screen.queryByTestId('board-end-space')).toBeNull()
  })

  it('does nothing under ?show=children', async () => {
    mockSearchParams = new URLSearchParams('show=children')
    mockBoardContextValue = defaultContext({ board: twoLanes() })
    render(<BoardView currentUser={fakeUser} />)
    key('j')
    await settle()
    expect(status()).toBeEmptyDOMElement()
  })

  it('does nothing while typing in an input', async () => {
    render(<BoardView currentUser={fakeUser} />)
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    fireEvent.keyDown(input, { key: 'j' })
    await settle()
    expect(status()).toBeEmptyDOMElement()
    input.remove()
  })

  it.each([['ctrlKey'], ['metaKey'], ['altKey']])('does nothing with %s held', async (mod) => {
    render(<BoardView currentUser={fakeUser} />)
    target(20).focus()
    key('j', { [mod]: true })
    await settle()
    expect(status()).toBeEmptyDOMElement()
  })

  it('steps and lists lanes in the sorted order, not board position, under a lane sort', async () => {
    // useLiveAnnouncer sets its text 50ms after the call, so the status is awaited, not read on the focus tick.
    // Board positions are Zeta, Alpha, Mid; ?lsort=name draws Alpha, Mid, Zeta.
    mockSearchParams = new URLSearchParams('lsort=name')
    mockBoardContextValue = defaultContext({
      board: makeBoard({ swimlanes: [lane(20, 'Zeta', 0), lane(21, 'Alpha', 1), lane(22, 'Mid', 2)], cards: [makeCard(1, 10, 20)] }),
    })
    render(<BoardView currentUser={fakeUser} />)
    expect(Array.from(document.querySelectorAll('[data-lane-jump-target]')).map((el) => el.getAttribute('data-lane-jump-target'))).toEqual(['21', '22', '20'])
    target(21).focus()
    key('j')
    await waitFor(() => expect(target(22)).toHaveFocus())
    await waitFor(() => expect(status()).toHaveTextContent('Lane Mid, 2 of 3'))
    key('j')
    await waitFor(() => expect(target(20)).toHaveFocus())
    await waitFor(() => expect(status()).toHaveTextContent('Lane Zeta, 3 of 3'))
    key('k')
    await waitFor(() => expect(target(22)).toHaveFocus())
    // #3124: Go to lane lives in the Lanes menu.
    fireEvent.click(screen.getByTestId('lanes-menu-trigger'))
    const options = within(screen.getByRole('listbox', { name: 'Lanes' })).getAllByRole('option')
    expect(options.map((o) => o.textContent)).toEqual([expect.stringMatching(/^Alpha/), expect.stringMatching(/^Mid/), expect.stringMatching(/^Zeta/)])
  })

  it('does nothing on a one-lane board', async () => {
    mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [makeCard(1, 10, 20)] }) })
    render(<BoardView currentUser={fakeUser} />)
    key('j')
    await settle()
    expect(status()).toBeEmptyDOMElement()
    expect(screen.queryByTestId('lane-jump-trigger')).not.toBeInTheDocument()
  })
})
