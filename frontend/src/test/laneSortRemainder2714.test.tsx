/**
 * BoardView's lane sort remainder wiring (#2714): the no-value group label, and the band slot's position, meter
 * and hidden-field value. Mock setup mirrors boardViewLaneJump2928.test.tsx.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, within } from '@testing-library/react'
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
  default: ({ swimlane, sortBand, collapsed, cards }: { swimlane: { id: number; name: string; wip_limit: number | null }; sortBand?: unknown; collapsed: boolean; cards: { swimlane: number }[] }) => {
    // A real band reports what it draws: here Seats (11), the lane's real collapsed state, and a WIP
    // line only on an expanded lane that is over its limit (a calm or collapsed one draws none).
    const used = cards.filter((c) => c.swimlane === swimlane.id).length
    const wipShown = !collapsed && swimlane.wip_limit !== null && used > swimlane.wip_limit
    return (
      <div data-testid={`swim-${swimlane.id}`} data-lane-row={swimlane.id}>
        <h3>{swimlane.name}</h3>
        {typeof sortBand === 'function' ? (sortBand as (b: unknown) => React.ReactNode)({ fieldIds: new Set([11]), wipShown, collapsed, valueKeysShown: new Set<string>(), healthWordShown: !collapsed }) : (sortBand as React.ReactNode)}
      </div>
    )
  },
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

const laneWith = (id: number, name: string, position: number, extra: Record<string, unknown> = {}) => ({ ...lane(id, name, position), custom_field_values: [], ...extra })
const field = (id: number, name: string, field_type: string) => ({ id, uid: `fielduid000${id}`, name, field_type, choices: [], is_admin_only: false, position: id, tier: 'band' })
const withValue = (fieldId: number, value: string) => ({ custom_field_values: [{ field_definition: fieldId, value }] })

function setup(lsort: string, lanes: ReturnType<typeof laneWith>[], defs = [field(12, 'Tier', 'text'), field(11, 'Seats', 'number')], cards = [makeCard(1, 10, 20)]) {
  mockSearchParams = new URLSearchParams(lsort)
  mockBoardContextValue = defaultContext({
    board: makeBoard({ swimlanes: lanes as unknown as BoardFull['swimlanes'], swimlane_custom_field_definitions: defs as unknown as BoardFull['swimlane_custom_field_definitions'], cards }),
  })
  return render(<BoardView currentUser={fakeUser} />)
}

// Collapsed lanes persist in view prefs per board; a lane collapsed by one test must not leak into the next.
beforeEach(() => { localStorage.clear() })

describe('BoardView no-value group label (#2714)', () => {
  const lanes = () => [
    laneWith(20, 'Alpha', 0), laneWith(21, 'Bravo', 1, withValue(12, 'Gold')), laneWith(22, 'Charlie', 2), laneWith(23, 'Delta', 3, withValue(12, 'Silver')),
  ]

  it('labels the lanes with no value, with their count, above the first of them, shown last', () => {
    setup('lsort=f:12', lanes())
    const label = screen.getByTestId('lane-no-value-divider')
    expect(label).toHaveTextContent('No tier (2) · shown last')
    const order = Array.from(document.querySelectorAll('[data-testid="lane-no-value-divider"], [data-lane-row]')).map((el) => el.getAttribute('data-lane-row') ?? 'divider')
    expect(order).toEqual(['21', '23', 'divider', '20', '22'])
  })

  it('says "shown first" and sits above the no-value lanes when they lead, below pinned lanes', () => {
    setup('lsort=f:12&lsort_empty=first&lsort_pins=23', lanes())
    expect(screen.getByTestId('lane-no-value-divider')).toHaveTextContent('No tier (2) · shown first')
    const order = Array.from(document.querySelectorAll('[data-testid="lane-no-value-divider"], [data-lane-row]')).map((el) => el.getAttribute('data-lane-row') ?? 'divider')
    expect(order).toEqual(['23', 'divider', '20', '22', '21'])
  })

  it('does not count a pinned lane that has no value', () => {
    setup('lsort=f:12&lsort_pins=20', lanes())
    expect(screen.getByTestId('lane-no-value-divider')).toHaveTextContent('No tier (1) · shown last')
  })

  it('draws no label when every lane has a value, for a key that always has one, or with no sort', () => {
    setup('lsort=f:12', [laneWith(20, 'A', 0, withValue(12, 'x')), laneWith(21, 'B', 1, withValue(12, 'y'))])
    expect(screen.queryByTestId('lane-no-value-divider')).toBeNull()
  })

  it('draws no label for Name or without a sort', () => {
    const { unmount } = setup('lsort=name', lanes())
    expect(screen.queryByTestId('lane-no-value-divider')).toBeNull()
    unmount()
    setup('', lanes())
    expect(screen.queryByTestId('lane-no-value-divider')).toBeNull()
  })
})

describe('BoardView band slot while sorted (#2714)', () => {
  it('shows a collapsed band its place in this view, not its board position', () => {
    setup('lsort=name', [laneWith(20, 'Zeta', 0, { is_collapsed: true }), laneWith(21, 'Alpha', 1, { is_collapsed: true }), laneWith(22, 'Mid', 2, { is_collapsed: true })])
    const positions = screen.getAllByTestId('lane-sort-position').map((el) => el.textContent)
    expect(positions).toEqual(['1Lane 1 of 3 in this view', '2Lane 2 of 3 in this view', '3Lane 3 of 3 in this view'])
    const alpha = screen.getByTestId('swim-21')
    expect(alpha).toHaveTextContent('Lane 1 of 3 in this view')
  })

  it('puts the place and the WIP meter on the collapsed band only, never on an expanded one', () => {
    setup('lsort=wip', [laneWith(20, 'A', 0, { wip_limit: 4, is_collapsed: true }), laneWith(21, 'B', 1, { wip_limit: 4 })])
    const collapsed = screen.getByTestId('swim-20')
    const expanded = screen.getByTestId('swim-21')
    expect(within(collapsed).getByTestId('lane-sort-position')).toHaveTextContent('Lane 1 of 2 in this view')
    expect(within(collapsed).getByRole('meter', { name: 'WIP in A' })).toBeInTheDocument()
    expect(within(expanded).queryByTestId('lane-sort-position')).toBeNull()
    expect(within(expanded).queryByRole('meter')).toBeNull()
    expect(screen.getAllByTestId('lane-sort-position')).toHaveLength(1)
  })

  it('shows a lane field the band does not draw once, and nothing for one it does', () => {
    setup('lsort=f:12', [laneWith(20, 'A', 0, withValue(12, 'Gold'))])
    expect(screen.getByTestId('lane-sort-value')).toHaveTextContent('Tier: Gold')
  })

  it('shows nothing for a lane field the band already draws', () => {
    setup('lsort=f:11', [laneWith(20, 'A', 0, withValue(11, '40'))])
    expect(screen.queryByTestId('lane-sort-value')).toBeNull()
  })

  it('shows a WIP meter and the calm WIP text on a collapsed band sorted by WIP usage', () => {
    setup('lsort=wip', [laneWith(20, 'A', 0, { wip_limit: 4, is_collapsed: true })])
    const meter = screen.getByRole('meter', { name: 'WIP in A' })
    expect(meter).toHaveAttribute('aria-valuetext', '1 of limit 4')
    expect(screen.getByTestId('lane-sort-value')).toHaveTextContent('WIP 1 / 4')
    expect(screen.getByTestId('lane-sort-value')).not.toHaveTextContent('over limit')
  })

  it('says "over limit" to assistive tech only when the lane is over', () => {
    setup('lsort=wip', [laneWith(20, 'A', 0, { wip_limit: 1, is_collapsed: true })], undefined, [makeCard(1, 10, 20), makeCard(2, 10, 20)])
    expect(screen.getByRole('meter', { name: 'WIP in A' })).toHaveAttribute('aria-valuetext', '2 of limit 1, over limit')
    const over = within(screen.getByTestId('lane-sort-value')).getByText(', over limit')
    expect(over).toHaveClass('sr-only')
  })
})
