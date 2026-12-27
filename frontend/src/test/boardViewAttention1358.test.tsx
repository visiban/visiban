/**
 * BoardView's wiring of the "Needs attention" strip (#1358): off until View turns it on, on the Board tab
 * only, inside the toolbar, and its two ways out. The strip itself is in attentionStrip1358.test.tsx.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import BoardView from '../components/Board/BoardView'
import { getFlowAttention } from '../api/flowMetrics'
import { resetAttentionQueueCache } from '../hooks/useAttentionQueue'
import type { BoardFull, Card, FlowAttention, User } from '../types'
import type { BoardContextType } from '../contexts/BoardContext'
import type { CollisionDetection } from '@dnd-kit/core'

let mockSearchParams = new URLSearchParams()
const mockSetSearchParams = vi.fn()

vi.mock('@dnd-kit/core', () => ({
  DndContext: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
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

vi.mock('../hooks/useBoardSocket', () => ({
  useBoardSocket: () => ({ connected: true, status: 'connected', lastEventAt: null, reconnectAttempt: 0 }),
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
  exportBoardJson: vi.fn(),
}))

vi.mock('../components/Board/SummaryView', () => ({
  default: () => <div data-testid="summary-view">Summary</div>,
}))
vi.mock('../components/Board/AnalyticsView', () => ({
  // Exposes the commitment column name BoardView hands the Analytics tab (#2931).
  default: ({ commitmentColumnName }: { commitmentColumnName?: string | null }) => (
    <div data-testid="analytics-view" data-commitment-name={commitmentColumnName ?? 'none'}>Analytics</div>
  ),
}))
// SwimlaneRow double: exposes the commitment separator index BoardView hands each lane (#2931).
vi.mock('../components/Board/SwimlaneRow', () => ({
  default: ({ swimlane, commitmentSepIndex }: { swimlane: { id: number }; commitmentSepIndex?: number | null }) => (
    <div data-testid={`swim-${swimlane.id}`} data-commitment-sep={commitmentSepIndex === null || commitmentSepIndex === undefined ? 'none' : String(commitmentSepIndex)} />
  ),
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
// Exposes the deep-link props "Change in board settings" sets (#2931).
vi.mock('../components/Board/BoardSettingsModal', () => ({
  default: ({ initialTab, initialSetting }: { initialTab?: string; initialSetting?: string }) => (
    <div data-testid="settings-modal" data-initial-tab={initialTab ?? ''} data-initial-setting={initialSetting ?? ''} />
  ),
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

vi.mock('../components/Board/DimensionMatrixView', () => ({ default: () => <div data-testid="matrix-stub" /> }))
vi.mock('../components/Board/ChildrenModeView', () => ({ default: () => <div data-testid="children-stub" /> }))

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


vi.mock('../api/flowMetrics', () => ({ getFlowAttention: vi.fn() }))

const DIM = { id: 7, uid: 'cfu7', name: 'Review', field_type: 'dropdown', is_dimension: true, choices: [], position: 0 } as unknown as BoardFull['custom_field_definitions'][number]

const listed = { id: 5, uid: 'carduid00005', title: 'Renew the contract', column: 10, swimlane: 20, blocker_count: 0, blocked_at: null, archived_at: null, custom_field_values: [], labels: [], assignee: null, priority: 'medium', position: 0 } as unknown as Card
const answer = {
  definition: 'd', stalled_threshold_days: 7, cycle_time_percentiles: { p50: null, p85: null, p95: null }, items_total: 1, cards: [],
  items: [{ card_uid: listed.uid, column_uid: 'coluid000001', swimlane_id: 20, age_days: null, unmoved_days: 9, column_age_days: 9, stale_threshold_days: 7, reasons: ['stalled'], block_reason: null }],
} as FlowAttention

describe('BoardView — Needs attention strip (#1358)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSearchParams = new URLSearchParams()
    localStorage.clear()
    resetAttentionQueueCache()
    vi.mocked(getFlowAttention).mockResolvedValue(answer)
    mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [listed] }) })
  })
  const strip = () => screen.queryByRole('group', { name: 'Needs attention' })

  it('asks for nothing until View turns it on, then shows inside the toolbar', async () => {
    render(<BoardView currentUser={fakeUser} />)
    expect(strip()).not.toBeInTheDocument()
    expect(getFlowAttention).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('view-menu-trigger'))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show what needs attention' }))
    expect(screen.getByRole('navigation', { name: 'Board toolbar' })).toContainElement(strip())
    expect(await screen.findByTestId('attention-item')).toHaveTextContent('Renew the contract 9 days in To Do, stale after 7 days')
    expect(localStorage.getItem('board:1:attention-strip')).toBe('on')
  })

  it.each([
    ['layout=matrix', 'matrix-stub'],
    ['show=children', 'children-stub'],
  ])('offers no strip and sends nothing in ?%s', async (query, stub) => {
    localStorage.setItem('board:1:attention-strip', 'on')
    mockSearchParams = new URLSearchParams(query)
    mockBoardContextValue = defaultContext({
      board: makeBoard({ cards: [listed], custom_field_definitions: [DIM], cards_can_have_children: true }),
    })
    render(<BoardView currentUser={fakeUser} />)
    expect(await screen.findByTestId(stub)).toBeInTheDocument()
    expect(strip()).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('view-menu-trigger'))
    expect(screen.queryByRole('checkbox', { name: 'Show what needs attention' })).not.toBeInTheDocument()
    expect(getFlowAttention).not.toHaveBeenCalled()
  })

  it('opens a card, and goes to Analytics, where it is not shown', async () => {
    localStorage.setItem('board:1:attention-strip', 'on')
    render(<BoardView currentUser={fakeUser} />)
    fireEvent.click(await screen.findByTestId('attention-item'))
    expect(await screen.findByTestId('card-detail')).toHaveTextContent('Renew the contract')
    fireEvent.click(screen.getByText('Close Detail'))
    fireEvent.click(screen.getByTestId('attention-all'))
    fireEvent.click(screen.getByRole('button', { name: 'Open in Analytics' }))
    expect(await screen.findByTestId('analytics-view')).toBeInTheDocument()
    expect(strip()).not.toBeInTheDocument()
    // The strip is gone, so focus goes to the Analytics tab, not <body>, one frame later. Waiting for a frame of
    // our own, queued after it, beats polling: a failed poll formats this whole tree and outlasts the timeout.
    await act(() => new Promise<void>((resolve) => { window.requestAnimationFrame(() => resolve()) }))
    expect(document.activeElement?.getAttribute('aria-current')).toBe('page')
    expect(document.activeElement?.textContent).toBe('Analytics')
  })
})
