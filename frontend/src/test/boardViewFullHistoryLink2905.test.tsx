/**
 * BoardView's wiring of the card sheet's ways out to the board (#2905), in both hosts (the board and the Analytics
 * view): "Turn back on" opens Board settings on the Cards tab, and "Open the board's full history" closes the sheet and
 * switches to the `?view=history` view (the same entry as the H key), not the Recent activity drawer.
 * Mock setup mirrors boardViewArrivalWiring2922.test.tsx.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { registerDescriptionDraftGuard } from '../components/Card/descriptionDraftGuard'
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
  useBoardSocket: () => { return { connected: true, status: 'connected', lastEventAt: null, reconnectAttempt: 0 } },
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

// All activity (#446) opens a card over History, as Analytics does over itself.
vi.mock('../components/Board/BoardTimelineView', () => ({
  default: ({ onOpenCard, cardOpen }: { onOpenCard: (id: number) => void; cardOpen: boolean }) => (
    <div data-testid="timeline-view" data-card-open={String(cardOpen)}>
      <button onClick={() => onOpenCard(1)}>open from History</button>
      <button onClick={() => onOpenCard(999)}>open a card that is gone</button>
    </div>
  ),
}))

vi.mock('../components/Board/SummaryView', () => ({
  default: () => <div data-testid="summary-view">Summary</div>,
}))
vi.mock('../components/Board/AnalyticsView', () => ({
  default: ({ onOpenCard }: { onOpenCard?: (id: number) => void }) => <button data-testid="analytics-view" onClick={() => onOpenCard?.(1)}>open from Analytics</button>,
}))
vi.mock('../components/Board/ColumnHeader', () => ({
  default: ({ column }: { column: { id: number; name: string } }) => (
    <div data-testid={`col-${column.id}`}>{column.name}</div>
  ),
}))
vi.mock('../components/Board/SwimlaneRow', () => ({
  default: ({ swimlane, cards, onCardClick, currentCardId, onOpenCardMenu }: { swimlane: { id: number }; cards: Array<{ id: number; title: string }>; onCardClick: (c: unknown, opts?: { peek?: boolean }) => void; currentCardId: number | null; onOpenCardMenu?: unknown }) => (
    <div data-testid={`swim-${swimlane.id}`} data-current={String(currentCardId)} data-menu={onOpenCardMenu ? '1' : '0'}>
      {cards.map((c) => <button key={c.id} data-card-id={c.id} onClick={(e) => onCardClick(c, e.shiftKey ? { peek: true } : undefined)}>{`open ${c.title}`}</button>)}
    </div>
  ),
}))
vi.mock('../api/cards', async (orig) => ({
  ...(await orig<typeof import('../api/cards')>()),
  getCardMovements: vi.fn().mockResolvedValue([]),
  getCardStageHistory: vi.fn().mockResolvedValue({ segments: [], blocked_spans: [] }),
  // The peek history's sub-column moves (#2365).
  getCardTimeline: vi.fn().mockResolvedValue({ count: 0, next: null, previous: null, results: [] }),
}))
vi.mock('../components/Card/CardItem', () => ({
  default: ({ card }: { card: { title: string } }) => <div>{card.title}</div>,
}))
vi.mock('../components/Card/CardDetail', () => ({
  default: ({ card, onOpenBoardHistory, onOpenCardSections }: { card: { title: string }; onOpenBoardHistory?: () => void; onOpenCardSections?: () => void }) => (
    <div data-testid="card-detail">{card.title}
      {onOpenBoardHistory && <button onClick={onOpenBoardHistory}>Open the board's full history</button>}
      {onOpenCardSections && <button onClick={onOpenCardSections}>Turn back on</button>}
    </div>
  ),
}))
vi.mock('../components/Board/AddColumnModal', () => ({
  default: () => <div data-testid="add-column-modal" />,
}))
vi.mock('../components/Swimlane/AddSwimlaneModal', () => ({
  default: () => <div data-testid="add-swimlane-modal" />,
}))
vi.mock('../components/Board/BoardSettingsModal', () => ({
  default: ({ initialTab }: { initialTab?: string }) => <div data-testid="settings-modal" data-tab={initialTab} />,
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


describe('BoardView full-history link from the card sheet (#2905)', () => {
  beforeEach(() => {
    mockSearchParams = new URLSearchParams()
    mockSetSearchParams.mockClear()
    mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [makeCard(1, 10, 20)] }) })
  })

  it('closes the sheet and opens the history view, not the Recent activity drawer', async () => {
    render(<BoardView currentUser={fakeUser} />)
    fireEvent.click(screen.getByText('open Card 1'))
    expect((await screen.findByTestId('card-detail'))).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: "Open the board's full history" }))
    expect(screen.getByTestId('movement-history-view')).toBeInTheDocument()
    expect(screen.queryByTestId('card-detail')).toBeNull()
    const set = mockSetSearchParams.mock.calls.map(([next]) => (typeof next === 'function' ? next(new URLSearchParams()) : next) as URLSearchParams)
    expect(set.some((p) => p.get('view') === 'history')).toBe(true)
    expect(screen.queryByText(/most recent activities/)).toBeNull()
  })

  // Every host of the sheet: a card opened on the board, from the Analytics view and from History.
  describe.each([
    ['the board', '', 'open Card 1'],
    ['Analytics', 'view=analytics', 'open from Analytics'],
    ['History', 'view=history&history=all', 'open from History'],
  ])('a card opened from %s', (_host, query, opener) => {
    const openCard = async () => {
      mockSearchParams = new URLSearchParams(query)
      render(<BoardView currentUser={fakeUser} />)
      // AnalyticsView is loaded lazily.
      fireEvent.click(await screen.findByText(opener))
      expect(screen.getByTestId('card-detail')).toBeInTheDocument()
    }

    it('"Turn back on" opens Board settings on the Cards tab', async () => {
      await openCard()
      fireEvent.click(screen.getByRole('button', { name: 'Turn back on' }))
      expect((await screen.findByTestId('settings-modal'))).toHaveAttribute('data-tab', 'cards')
    })

    it('someone who is not a board admin gets no "Turn back on"', async () => {
      mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [makeCard(1, 10, 20)], current_user_role: 'member' }) })
      await openCard()
      expect(screen.queryByRole('button', { name: 'Turn back on' })).toBeNull()
    })

    it('the full-history link closes the sheet and opens the history view', async () => {
      await openCard()
      fireEvent.click(screen.getByRole('button', { name: "Open the board's full history" }))
      expect(screen.getByTestId(query.includes('history=all') ? 'timeline-view' : 'movement-history-view')).toBeInTheDocument()
      expect(screen.queryByTestId('card-detail')).toBeNull()
    })
  })

  describe('History (#446)', () => {
    it('tells the list whether its card is open, and ignores a card that is not on the board', () => {
      mockSearchParams = new URLSearchParams('view=history&history=all')
      render(<BoardView currentUser={fakeUser} />)
      fireEvent.click(screen.getByText('open a card that is gone'))
      expect(screen.queryByTestId('card-detail')).toBeNull()
      expect(screen.getByTestId('timeline-view')).toHaveAttribute('data-card-open', 'false')
      fireEvent.click(screen.getByText('open from History'))
      expect(screen.getByTestId('timeline-view')).toHaveAttribute('data-card-open', 'true')
      fireEvent.click(screen.getByRole('button', { name: "Open the board's full history" }))
      expect(screen.getByTestId('timeline-view')).toHaveAttribute('data-card-open', 'false')
    })

    it('does not draw a sheet that was open on the board when the palette opens History', () => {
      render(<BoardView currentUser={fakeUser} />)
      fireEvent.click(screen.getByText('open Card 1'))
      expect(screen.getByTestId('card-detail')).toBeInTheDocument()
      act(() => { window.dispatchEvent(new CustomEvent('visiban:show-history')) })
      expect(screen.getByTestId('movement-history-view')).toBeInTheDocument()
      expect(screen.queryByTestId('card-detail')).toBeNull()
    })

    it('draws a card the palette opens while History is showing', () => {
      mockSearchParams = new URLSearchParams('view=history')
      render(<BoardView currentUser={fakeUser} />)
      act(() => { window.dispatchEvent(new CustomEvent('visiban:open-card', { detail: { cardId: 1 } })) })
      expect(screen.getByTestId('card-detail')).toBeInTheDocument()
    })

    it('leaving History drops its list choice and keeps the quick filters', () => {
      mockSearchParams = new URLSearchParams('view=history&history=all&show=stale')
      render(<BoardView currentUser={fakeUser} />)
      fireEvent.click(screen.getByRole('button', { name: 'Summary' }))
      const last = mockSetSearchParams.mock.calls.at(-1)![0] as (p: URLSearchParams) => URLSearchParams
      expect(last(new URLSearchParams('view=history&history=all&show=stale')).toString()).toBe('view=summary&show=stale')
    })
  })

  it('holds the link while a description draft is unsaved, then opens history on Discard', () => {
    render(<BoardView currentUser={fakeUser} />)
    fireEvent.click(screen.getByText('open Card 1'))
    let proceed: (() => void) | null = null
    const unregister = registerDescriptionDraftGuard((p) => { proceed = p; return true }, () => true)
    try {
      fireEvent.click(screen.getByRole('button', { name: "Open the board's full history" }))
      // Without the descriptionDraftBlocks(openHistory) guard the sheet would close here.
      expect(proceed).not.toBeNull()
      expect(screen.getByTestId('card-detail')).toBeInTheDocument()
      expect(screen.queryByTestId('movement-history-view')).toBeNull()
      act(() => { proceed!() })
      expect(screen.getByTestId('movement-history-view')).toBeInTheDocument()
      expect(screen.queryByTestId('card-detail')).toBeNull()
    } finally {
      unregister()
    }
  })
})
