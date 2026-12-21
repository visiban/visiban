/**
 * Wiring of the #1219 board motion on the real grid (SwimlaneRow, BoardCell, CardItem): a drop settles
 * the moved card in its target cell, card drags have no fly-back, and collapsing a column fades it.
 * The hooks themselves are unit-tested in useMotion.test.tsx.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { ToastProvider } from '../contexts/ToastContext'
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import BoardView from '../components/Board/BoardView'
import type { BoardFull, Card, User } from '../types'
import type { BoardContextType } from '../contexts/BoardContext'
import type { CollisionDetection, DragEndEvent, DragStartEvent } from '@dnd-kit/core'

const dnd = vi.hoisted(() => ({
  onDragStart: undefined as undefined | ((e: unknown) => void),
  onDragEnd: undefined as undefined | ((e: unknown) => void),
  dropAnimation: undefined as unknown,
}))

let mockSearchParams = new URLSearchParams()
// Every URL the board was given, so a test can read the latest `?preset=`.
const urlHistory: URLSearchParams[] = []

vi.mock('@dnd-kit/core', () => ({
  DndContext: ({ children, onDragStart, onDragEnd }: { children: React.ReactNode; onDragStart?: (e: DragStartEvent) => void; onDragEnd?: (e: DragEndEvent) => void }) => {
    dnd.onDragStart = onDragStart as (e: unknown) => void
    dnd.onDragEnd = onDragEnd as (e: unknown) => void
    return <div>{children}</div>
  },
  DragOverlay: ({ children, dropAnimation }: { children: React.ReactNode; dropAnimation?: unknown }) => {
    dnd.dropAnimation = dropAnimation
    return <div>{children}</div>
  },
  MouseSensor: class { static activators = [] },
  TouchSensor: class {},
  KeyboardSensor: class {},
  closestCenter: vi.fn((_args: Parameters<CollisionDetection>[0]) => []),
  useSensor: () => ({}),
  useSensors: () => [],
  useDroppable: () => ({ setNodeRef: () => {}, isOver: false }),
  useDraggable: () => ({ setNodeRef: () => {}, attributes: {}, listeners: {}, transform: null, isDragging: false }),
}))

vi.mock('@dnd-kit/sortable', () => ({
  SortableContext: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  horizontalListSortingStrategy: {},
  verticalListSortingStrategy: {},
  rectSortingStrategy: {},
  arrayMove: vi.fn(),
  useSortable: () => ({ setNodeRef: () => {}, attributes: {}, listeners: {}, transform: null, transition: undefined, isDragging: false }),
}))

vi.mock('react-router-dom', () => ({
  useLocation: () => ({ pathname: '/', search: '', hash: '', state: null, key: 'default' }),
  useSearchParams: () => {
    const [params, setParams] = React.useState<URLSearchParams>(() => new URLSearchParams(mockSearchParams))
    const setter = (next: URLSearchParams | Record<string, string> | ((prev: URLSearchParams) => URLSearchParams)) => {
      setParams((current) => {
        const resolved = typeof next === 'function'
          ? next(new URLSearchParams(current))
          : next instanceof URLSearchParams
            ? next
            : new URLSearchParams(next as Record<string, string>)
        const copy = new URLSearchParams(resolved)
        urlHistory.push(copy)
        return copy
      })
    }
    return [params, setter] as const
  },
  useNavigate: () => vi.fn(),
  MemoryRouter: ({ children }: { children: React.ReactNode }) => children,
}))

vi.mock('../hooks/useBoardSocket', () => ({
  useBoardSocket: () => ({ connected: true, status: 'connected', lastEventAt: null, reconnectAttempt: 0 }),
}))
vi.mock('../hooks/useBoardPan', () => ({ useBoardPan: () => {} }))

let mockBoardContextValue: BoardContextType
const listeners = new Set<() => void>()
vi.mock('../contexts/BoardContext', () => ({
  useBoardContext: () => React.useSyncExternalStore(
    (l) => { listeners.add(l); return () => listeners.delete(l) },
    () => mockBoardContextValue,
  ),
}))

vi.mock('../api/boards', () => ({
  exportBoardCsv: vi.fn(),
  exportBoardJson: vi.fn(),
  updateSwimlane: vi.fn(),
}))
vi.mock('../api/cards', () => ({ createCard: vi.fn(), updateCard: vi.fn() }))
vi.mock('../components/Board/DimensionMatrixView', () => ({
  default: ({ filters, ignoredFilters = [], onSetDimensionFilter, onClearFilters }: {
    filters?: { laneIds?: number[] | null; labelIds?: number[] }
    ignoredFilters?: string[]
    onSetDimensionFilter?: (id: number, next: { resolutions: string[]; unassigned: boolean; stale: boolean }, msg?: string) => void
    onClearFilters?: (n: number) => void
  }) => (
    <div>
      <p data-testid="matrix-ignored">{ignoredFilters.join(',')}</p>
      <p data-testid="matrix-lanes">{JSON.stringify(filters?.laneIds ?? null)}</p>
      <p data-testid="matrix-labels">{JSON.stringify(filters?.labelIds ?? [])}</p>
      <button type="button" onClick={() => onSetDimensionFilter?.(7, { resolutions: [], unassigned: false, stale: false }, 'Security review: open removed')}>mock chip remove</button>
      <button type="button" onClick={() => onClearFilters?.(2)}>mock clear filters</button>
    </div>
  ),
}))
vi.mock('../components/Board/SummaryView', () => ({ default: () => <div /> }))
vi.mock('../components/Board/AnalyticsView', () => ({ default: () => <div /> }))
vi.mock('../components/Card/CardDetail', () => ({ default: () => <div data-testid="card-detail" /> }))
vi.mock('../components/Card/CardSummary', () => ({ default: () => <div data-testid="card-summary" /> }))
vi.mock('../components/Board/AddColumnModal', () => ({ default: () => <div /> }))
vi.mock('../components/Swimlane/AddSwimlaneModal', () => ({ default: () => <div /> }))
vi.mock('../components/Board/BoardSettingsModal', () => ({
  default: ({ densityPresetSource }: { densityPresetSource?: unknown }) => (
    <div data-testid="settings-modal" data-density-source={JSON.stringify(densityPresetSource ?? null)} />
  ),
}))
// The latest props BoardView gave the bar, so a test can drive its onChange (#2742).
const barProps = vi.hoisted(() => ({ current: null as null | { filters: Record<string, unknown>; onChange: (f: Record<string, unknown>) => void } }))
vi.mock('../components/Board/FilterBar', () => ({
  default: (props: { filters: Record<string, unknown>; onChange: (f: Record<string, unknown>) => void }) => { barProps.current = props; return <div data-testid="filter-bar" /> },
  EMPTY_FILTER: { search: '', assigneeIds: [], labelIds: [], priorities: [], dueDate: null, customFields: {}, visibleCustomFieldFilterIds: [] },
  countActiveFilters: (f: { dueDate?: unknown; dueRange?: unknown }) => (f.dueDate ? 1 : 0) + (f.dueRange ? 1 : 0),
  isCustomFieldFilterActive: () => false,
}))
vi.mock('../components/Board/KeyboardShortcutsOverlay', () => ({ default: () => <div /> }))
vi.mock('../components/Common/Tooltip', () => ({
  /* eslint-disable-next-line @typescript-eslint/no-explicit-any -- test double for Tooltip's loosely-typed children prop, see Tooltip.tsx */
  default: ({ children }: { content: string; children: React.ReactElement<any> }) => children,
}))
vi.mock('../components/Board/BulkActionToolbar', () => ({ default: () => <div /> }))
vi.mock('../components/Board/ArchivedCardsPanel', () => ({ default: () => <div /> }))
vi.mock('../hooks/useSavedFilters', () => ({
  useSavedFilters: () => ({ savedFilters: [], loading: false, loaded: true, saveFilter: vi.fn(), removeFilter: vi.fn(), hydrateFilter: vi.fn() }),
}))
vi.mock('../components/Board/MovementHistoryView', () => ({ default: () => <div /> }))
vi.mock('../api/gitLens', () => ({ getLensConnection: vi.fn(() => Promise.resolve({ id: 1, provider: 'gitlab', repo_slug: 'acme/widgets' })) }))
vi.mock('../components/Board/Lens/LensView', () => ({ default: () => <div data-testid="lens-view" /> }))
vi.mock('../components/Board/Lens/LensToolbar', () => ({ default: () => <div /> }))

// ---------------------------------------------------------------------------
// Fixtures — fixed dates.
// ---------------------------------------------------------------------------


const fakeUser: User = {
  id: 1, username: 'jdoe', email: 'j@example.com', first_name: 'Jane',
  last_name: 'Doe', avatar_url: '', display_name: 'Jane Doe',
  is_site_admin: false, must_change_password: false, must_change_username: false, has_usable_password: true,
  has_completed_tour: true,
}

function makeCard(id: number, overrides: Partial<Card> = {}): Card {
  return {
    id, uid: `carduid0000${id}`, column: 10, swimlane: 20, title: `Card ${id}`, description: '',
    priority: 'medium', assignee: null, labels: [], due_date: null, weight: 1,
    position: id, created_by: fakeUser, created_at: '2026-06-14T12:00:00Z', updated_at: '2026-06-14T12:00:00Z',
    last_moved_at: '2026-06-14T12:00:00Z',
    attachment_count: 0, checklist_total: 0, checklist_done: 0, is_stale: false,
    archived_at: null, version: 1, custom_field_values: [], blocker_count: 0, external_ref: null,
    is_blocked: false, blocked_at: null, blocked_reason: '',
    ...overrides,
  }
}

//           To Do (10)      Doing (11)
// Lane A:   1, 2, 3         5
// Lane B:   4               (empty)
const CARDS: Card[] = [
  makeCard(1), makeCard(2), makeCard(3),
  makeCard(4, { swimlane: 21 }),
  makeCard(5, { column: 11 }),
]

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
      { id: 11, uid: 'coluid000002', name: 'Doing', position: 1, color: '#10B981', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null },
    ],
    swimlanes: [
      { id: 20, uid: 'laneuid00001', name: 'Customer A', contact_email: '', notes: '', position: 0, color: '#6B7280', is_collapsed: false, created_at: '2026-01-01', wip_limit: null, weight_limit: null, limit_enforcement: null, limit_column_ids: null, health_status: null, effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null },
    ],
    cards: CARDS,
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

function context(board: BoardFull): BoardContextType {
  const fn = () => vi.fn()
  return {
    board, loading: false, error: null, reload: fn(), silentReload: fn(),
    moveCard: fn(), forceMoveCard: fn(), forceMoveCardTo: fn(), moveError: null, clearMoveError: fn(),
    addCard: fn(), removeCard: fn(), archiveCard: fn(), archiveCardByUid: fn(), unarchiveCard: fn(),
    addColumn: fn(), removeColumn: fn(), addSwimlane: fn(), updateCard: fn(), updateColumn: fn(),
    addLabel: fn(), updateLabel: fn(), removeLabel: fn(), applyCustomFieldDefinitions: fn(), applyFieldSets: fn(),
    applySwimlaneFieldDefinitions: fn(), addMember: fn(), updateMember: fn(), removeMember: fn(),
    applyColumnOrder: fn(), applySwimlaneOrder: fn(), reorderColumns: fn(), reorderSwimlanes: fn(),
    updateSwimlane: fn(), removeSwimlane: fn(), updateBoardSettings: fn(), evictColumn: fn(),
    evictSwimlane: fn(), evictCardByUid: fn(), mergeBoardState: fn(), applyCardParents: fn(), applyCardChildrenRollups: fn(),
  }
}

const LANE_B = { id: 21, uid: 'laneuid00002', name: 'Customer B', contact_email: '', notes: '', position: 1, color: '#6B7280', is_collapsed: false, created_at: '2026-01-01', wip_limit: null, weight_limit: null, limit_enforcement: null, limit_column_ids: null, health_status: null, effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null }

function twoLaneBoard(overrides: Partial<BoardFull> = {}): BoardFull {
  const base = makeBoard()
  return { ...base, swimlanes: [...base.swimlanes, LANE_B], ...overrides }
}

function renderBoard(board: BoardFull = twoLaneBoard(), currentUser: User | null = fakeUser) {
  mockSearchParams = new URLSearchParams()
  mockBoardContextValue = context(board)
  const utils = render(<ToastProvider><BoardView currentUser={currentUser} /></ToastProvider>)
  // dnd-kit's attributes (role, tabIndex) are mocked away here; the real card roots are focusable.
  document.querySelectorAll<HTMLElement>('[data-card-id]').forEach((el) => { el.tabIndex = 0 })
  return utils
}

const drag = (id: number) => ({
  active: { id, data: { current: {} }, rect: { current: { translated: null, initial: null } } },
  over: { id: 'cell:11:20', data: { current: {} }, rect: { top: 0, left: 0, bottom: 10, right: 10, width: 10, height: 10 } },
  delta: { x: 120, y: 0 },
  activatorEvent: new MouseEvent('mousedown'),
})

describe('board motion wiring (#1219)', () => {
  const original = Element.prototype.animate
  const animated: Element[] = []
  const stubAnimate = () => {
    animated.length = 0
    Element.prototype.animate = vi.fn(function (this: Element) { animated.push(this); return {} as Animation })
  }
  afterEach(() => { Element.prototype.animate = original; cleanup(); localStorage.clear() })

  it('a dropped card settles in its target cell, with no fly-back', async () => {
    stubAnimate()
    renderBoard()
    mockBoardContextValue.moveCard = vi.fn((cardId: number, column: number, swimlane: number) => {
      const { board } = mockBoardContextValue
      const cards = board!.cards.map((c) => (c.id === cardId ? { ...c, column, swimlane } : c))
      mockBoardContextValue = { ...mockBoardContextValue, board: { ...board!, cards } }
      listeners.forEach((l) => l())
      return Promise.resolve({ ok: true as const })
    })
    act(() => { dnd.onDragStart!(drag(1)) })
    expect(dnd.dropAnimation).toBeNull()
    animated.length = 0
    await act(async () => { dnd.onDragEnd!(drag(1)) })
    expect(dnd.dropAnimation).toBeNull()
    const settled = animated.filter((el) => el.getAttribute('data-card-id') === '1')
    expect(settled).toHaveLength(1)
    expect(settled[0].closest('[data-board-cell]')?.getAttribute('data-column-id')).toBe('11')
  })

  it('collapsing a column fades its header and cells', () => {
    stubAnimate()
    renderBoard()
    expect(animated).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Collapse column Doing' }))
    expect(animated.some((el) => el.getAttribute('data-motion-column') === '11')).toBe(true)
    expect(animated.some((el) => el.getAttribute('data-motion-column') === '10')).toBe(false)
  })
})
