/**
 * BoardView against a REAL router (#2763): every URL write from a callback that outlives a render (the Full
 * history menu item, the palette's window-event listeners, the keydown handler's view and `e` keys) must build
 * its URL from the CURRENT search params, not the ones of the render that created it. Mock setup mirrors
 * boardViewCardPeek.test.tsx, minus the react-router-dom mock.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import BoardView from '../components/Board/BoardView'
import type { BoardFull, Card, User } from '../types'
import type { BoardContextType } from '../contexts/BoardContext'
import type { CollisionDetection } from '@dnd-kit/core'
import { getLensConnection } from '../api/gitLens'
import { useAdvancedFiltersBoardId } from '../utils/columnRulesSwitchStore'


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
  // The Activity drawer loads saved moves on first open (#2596).
  getBoardMovements: vi.fn().mockResolvedValue({ results: [], count: 0, offset: 0, page_size: 50 }),
  getBoardEvents: vi.fn().mockResolvedValue({ results: [], next_cursor: null }),
  exportBoardJson: vi.fn(),
}))

vi.mock('../components/Board/ChildrenModeView', () => ({ default: () => <div data-testid="children-mode-view" /> }))
vi.mock('../components/Board/DimensionMatrixView', () => ({ default: () => <div data-testid="matrix-view" /> }))
vi.mock('../components/Board/RelationsView', () => ({ default: () => <div data-testid="relations-view" /> }))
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
    <div data-testid={`swim-${swimlane.id}`} data-current={String(currentCardId)} data-menu={onOpenCardMenu ? '1' : '0'}>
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
vi.mock('../api/gitLens', () => ({ getLensConnection: vi.fn() }))
vi.mock('../components/Board/Lens/LensView', () => ({
  default: () => <div data-testid="lens-view">Lens</div>,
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

const probe: { nav: ReturnType<typeof useNavigate>; loc: ReturnType<typeof useLocation> } = {
  nav: () => {}, loc: { pathname: '', search: '', hash: '', state: null, key: '' },
}
function Probe() {
  const navigate = useNavigate()
  const location = useLocation()
  // Effect, not render: keeps the latest router handles reachable from the test body.
  React.useEffect(() => { probe.nav = navigate; probe.loc = location })
  return null
}

function mount(url: string, props: React.ComponentProps<typeof BoardView> = {}) {
  render(<MemoryRouter initialEntries={[url]}><Probe /><BoardView {...props} /></MemoryRouter>)
}

// Open the deep-linked card, close it, then move the URL on, so it differs from every earlier render's.
async function openCloseAndNavigate(next: string) {
  expect(await screen.findByTestId('card-detail')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Close Detail' }))
  act(() => { void probe.nav(next, { replace: true }) })
}

describe('BoardView history entry points keep the current URL state (#2763)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [makeCard(301, 10, 20)] }) })
  })

  it('Full history in the ⋮ menu keeps the current params and does not reopen a closed deep-linked card', async () => {
    mount('/boards/1?card=301')
    // The deep link opens the card and strips ?card= ...
    expect(await screen.findByTestId('card-detail')).toBeInTheDocument()
    expect(new URLSearchParams(probe.loc.search).has('card')).toBe(false)
    // ... the user closes it and focuses a lane, so the URL now differs from the first render's.
    fireEvent.click(screen.getByRole('button', { name: 'Close Detail' }))
    act(() => { void probe.nav('/boards/1?focus=5', { replace: true }) })
    fireEvent.click(screen.getByRole('button', { name: 'Board actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Full history/ }))
    const p = new URLSearchParams(probe.loc.search)
    expect(p.get('view')).toBe('history')
    expect(p.get('focus')).toBe('5')
    expect(p.has('card')).toBe(false)
    expect(screen.queryByTestId('card-detail')).not.toBeInTheDocument()
  })

  it('the visiban:show-history event (command palette) keeps the current params too', async () => {
    mount('/boards/1?card=301')
    expect(await screen.findByTestId('card-detail')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Close Detail' }))
    act(() => { void probe.nav('/boards/1?focus=5', { replace: true }) })
    act(() => { window.dispatchEvent(new CustomEvent('visiban:show-history')) })
    const p = new URLSearchParams(probe.loc.search)
    expect(p.get('view')).toBe('history')
    expect(p.get('focus')).toBe('5')
    expect(p.has('card')).toBe(false)
  })

  it.each([
    ['h', 'history'],
    ['s', 'summary'],
    ['a', 'analytics'],
  ])('pressing %s keeps the current params and does not reopen a closed deep-linked card', async (key, view) => {
    mount('/boards/1?card=301')
    await openCloseAndNavigate('/boards/1?focus=5')
    act(() => { fireEvent.keyDown(document, { key }) })
    const p = new URLSearchParams(probe.loc.search)
    expect(p.get('view')).toBe(view)
    expect(p.get('focus')).toBe('5')
    expect(p.has('card')).toBe(false)
    expect(screen.queryByTestId('card-detail')).not.toBeInTheDocument()
  })

  it('pressing b after the URL changed keeps the current params', async () => {
    mount('/boards/1?card=301')
    await openCloseAndNavigate('/boards/1?view=summary&focus=5')
    act(() => { fireEvent.keyDown(document, { key: 'b' }) })
    const p = new URLSearchParams(probe.loc.search)
    expect(p.get('view')).toBe('board')
    expect(p.get('focus')).toBe('5')
    expect(p.has('card')).toBe(false)
    expect(screen.queryByTestId('card-detail')).not.toBeInTheDocument()
  })

  it('pressing e while a lane is focused exits focus from the current params', async () => {
    mount('/boards/1?card=301')
    await openCloseAndNavigate('/boards/1?focus=20&scope=all')
    act(() => { fireEvent.keyDown(document, { key: 'e' }) })
    const p = new URLSearchParams(probe.loc.search)
    expect(p.has('focus')).toBe(false)
    expect(p.get('scope')).toBe('all')
    expect(p.has('card')).toBe(false)
    expect(screen.queryByTestId('card-detail')).not.toBeInTheDocument()
  })

  it('the visiban:filter-my-cards event keeps the current params', async () => {
    mount('/boards/1?card=301', { currentUser: fakeUser })
    await openCloseAndNavigate('/boards/1?focus=5')
    act(() => { window.dispatchEvent(new CustomEvent('visiban:filter-my-cards')) })
    const p = new URLSearchParams(probe.loc.search)
    expect(p.get('f_assignees')).toBe('1')
    expect(p.get('focus')).toBe('5')
    expect(p.has('card')).toBe(false)
    expect(screen.queryByTestId('card-detail')).not.toBeInTheDocument()
  })

  it('visiban:open-card from the Lens switches to Board from the current params', async () => {
    vi.mocked(getLensConnection).mockResolvedValue({ id: 1, provider: 'gitlab', repo_slug: 'acme/widgets' } as never)
    mount('/boards/1?card=301', { currentUser: { ...fakeUser, git_lens_enabled: true } as User })
    await openCloseAndNavigate('/boards/1?view=lens&focus=5')
    expect(await screen.findByTestId('lens-view')).toBeInTheDocument()
    act(() => { window.dispatchEvent(new CustomEvent('visiban:open-card', { detail: { cardId: 301 } })) })
    const p = new URLSearchParams(probe.loc.search)
    expect(p.get('view')).toBe('board')
    expect(p.get('focus')).toBe('5')
    expect(p.has('card')).toBe(false)
    expect(screen.getByTestId('card-detail')).toHaveTextContent('Card 301')
  })

  it('the Activity toolbar button carries the history tour anchor (#2763)', () => {
    mount('/boards/1')
    expect(screen.getByRole('button', { name: 'Activity' })).toHaveAttribute('data-tour-step', 'history')
  })
})

// #3543: ⌘K "Filter: assigned to me" acts only where the filter bar is drawn (the Board tab; Cards, Matrix and Relations).
function FilterBarProbe() {
  return <output data-testid="filter-bar-board">{useAdvancedFiltersBoardId() ?? 'none'}</output>
}

describe('BoardView filter-my-cards only where the filter bar is drawn (#3543)', () => {
  const dimension = { id: 7, uid: 'cfu7', name: 'Review', field_type: 'dropdown', is_dimension: true, choices: [], position: 0 }
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    vi.mocked(getLensConnection).mockResolvedValue(null as never)
    mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [makeCard(301, 10, 20)], cards_can_have_children: true, custom_field_definitions: [dimension] as never }) })
  })

  const mountProbed = (url: string, currentUser: User = fakeUser) =>
    render(<MemoryRouter initialEntries={[url]}><Probe /><FilterBarProbe /><BoardView currentUser={currentUser} /></MemoryRouter>)
  const offeredOn = () => screen.getByTestId('filter-bar-board').textContent
  const choose = () => act(() => { window.dispatchEvent(new CustomEvent('visiban:filter-my-cards')) })
  const params = () => new URLSearchParams(probe.loc.search)

  it.each([
    ['Summary', '/boards/1?view=summary', 'summary-view'],
    ['Analytics', '/boards/1?view=analytics', 'analytics-view'],
    ['History', '/boards/1?view=history', 'movement-history-view'],
    ['Children', '/boards/1?show=children', 'children-mode-view'],
    ['Lens', '/boards/1', 'lens-view'],
  ])('%s: not offered, the event changes nothing, and no filter bar is open on return', async (name, url, stub) => {
    if (name === 'Lens') vi.mocked(getLensConnection).mockResolvedValue({ id: 1, provider: 'gitlab', repo_slug: 'acme/widgets' } as never)
    mountProbed(url, { ...fakeUser, git_lens_enabled: true } as User)
    expect(await screen.findByTestId(stub)).toBeInTheDocument()
    expect(offeredOn()).toBe('none')
    choose()
    expect(params().has('f_assignees')).toBe(false)
    act(() => { void probe.nav('/boards/1?view=board') })
    expect(await screen.findByTestId('col-10')).toBeInTheDocument()
    expect(offeredOn()).toBe('1')
    expect(screen.queryByTestId('filter-bar')).toBeNull()
  })

  it.each([
    ['Cards', '/boards/1', 'col-10'],
    ['Matrix', '/boards/1?layout=matrix', 'matrix-view'],
    ['Relations', '/boards/1?layout=relations', 'relations-view'],
  ])('%s mode: offered, and the filter applies with the bar open at once', async (_name, url, stub) => {
    mountProbed(url)
    expect(await screen.findByTestId(stub)).toBeInTheDocument()
    expect(offeredOn()).toBe('1')
    choose()
    expect(params().get('f_assignees')).toBe('1')
    expect(screen.getByTestId('filter-bar')).toBeInTheDocument()
  })

  it('withdraws the offer when the board view unmounts', async () => {
    function Shell({ on }: { on: boolean }) {
      return <MemoryRouter><FilterBarProbe />{on && <BoardView currentUser={fakeUser} />}</MemoryRouter>
    }
    const view = render(<Shell on />)
    expect(offeredOn()).toBe('1')
    view.rerender(<Shell on={false} />)
    expect(offeredOn()).toBe('none')
  })
})
