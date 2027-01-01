/**
 * BoardView wiring for #3174's quiet defaults: the column stale count's quick filter (the set the grid
 * draws, its "N shown" counts, its chip, Escape, a deleted column, held over Children and Matrix), and
 * the ⌘K bridge (the published Show column rules snapshot, the toggle and the Advanced-filters events).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import BoardView from '../components/Board/BoardView'
import type { BoardFull, Column, User } from '../types'
import { updateQuietDefaultsPrefs } from '../api/auth'
import { getLensConnection } from '../api/gitLens'
import { serializeLaneFilterParam, withLaneItems } from '../utils/laneFilter'
import { OPEN_ADVANCED_FILTERS_EVENT, TOGGLE_COLUMN_RULES_EVENT, useAdvancedFiltersBoardId, useColumnRulesSwitchSnapshot } from '../utils/columnRulesSwitchStore'
import type { BoardContextType } from '../contexts/BoardContext'
import type { CollisionDetection } from '@dnd-kit/core'

let mockSearchParams = new URLSearchParams()
const mockSetSearchParams = vi.fn()
/** Navigates the mounted board, as a Show as choice or a link would. */
let navigateTo: (search: string) => void = () => {}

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
    navigateTo = (search) => setParams(new URLSearchParams(search))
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
// SwimlaneRow double: exposes the card set BoardView hands the grid ("none" when nothing filters).
vi.mock('../components/Board/SwimlaneRow', () => ({
  default: ({ swimlane, filteredCardIds, collapsed, onToggleCollapse }: { swimlane: { id: number }; filteredCardIds: Set<number> | null; collapsed: boolean; onToggleCollapse: () => void }) => (
    <div data-testid={`swim-${swimlane.id}`} data-collapsed={String(collapsed)} data-filtered={filteredCardIds ? [...filteredCardIds].sort((x, y) => x - y).join(',') : 'none'}>
      <button onClick={onToggleCollapse}>{`Toggle lane ${swimlane.id}`}</button>
      {/* One cell per lane, so the reveal of a column filter's first match (#3652) has a card to find. */}
      <div data-board-cell>{!collapsed && filteredCardIds && [...filteredCardIds].map((id) => <div key={id} data-card-id={id} />)}</div>
    </div>
  ),
}))
// FilterPanel double: exposes the open request BoardView sends it (the "Matching any" chip's path). A test that
// needs the real panel (#3537, the request is dropped once served) sets `panel.real`.
const panel = vi.hoisted(() => ({ real: false }))
vi.mock('../components/Board/FilterPanel', async (orig) => {
  const actual = await orig<typeof import('../components/Board/FilterPanel')>()
  const Real = actual.default
  return {
    ...actual,
    default: (props: React.ComponentProps<typeof Real>) => panel.real ? <Real {...props} /> : (
      <div data-testid="filter-panel" data-request={props.request ? `${props.request.target}:${props.request.rowId}` : ''} />
    ),
  }
})
const phone = vi.hoisted(() => ({ on: false }))
vi.mock('../hooks/useIsPhoneViewport', () => ({
  useIsPhoneViewport: () => phone.on,
  useIsStackedRail: () => false,
}))
vi.mock('../api/gitLens', () => ({ getLensConnection: vi.fn().mockResolvedValue(null) }))
vi.mock('../components/Board/Lens/LensView', () => ({ default: () => <div data-testid="lens-view" /> }))
vi.mock('../components/Board/Lens/LensToolbar', () => ({ default: () => null }))
vi.mock('../components/Board/ChildrenModeView', () => ({ default: () => <div data-testid="children-mode-stub" /> }))
vi.mock('../components/Board/DimensionMatrixView', () => ({
  default: ({ ignoredFilters }: { ignoredFilters?: string[] }) => <div data-testid="matrix-stub">{ignoredFilters?.join(', ')}</div>,
}))
vi.mock('../components/Board/RelationsView', () => ({
  default: ({ ignoredNote }: { ignoredNote: string | null }) => <div data-testid="relations-stub">{ignoredNote}</div>,
}))
vi.mock('../api/auth', async (orig) => ({
  ...(await orig<typeof import('../api/auth')>()),
  updateQuietDefaultsPrefs: vi.fn(),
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


const memberUser: User = { ...fakeUser, id: 2, username: 'sam', display_name: 'Sam Lee', show_column_rules: null }

const col = (id: number, position: number, extra: Partial<Column> = {}): Column => ({
  id, uid: `coluid0000${id}`, name: `Col ${id}`, position, color: '#3B82F6', wip_limit: null, weight_limit: null,
  allow_card_creation: true, is_done: false, policy: null, ...extra,
})
// #3289: the Show column rules switch needs a column with a rule of its own.
const COLUMNS: Column[] = [col(10, 0, { staleness_threshold_days: 14, staleness_source: 'column' }), col(11, 1)]
const card = (id: number, column: number, stale: boolean) => ({
  id, title: `C${id}`, column, swimlane: 20, position: id, labels: [], custom_field_values: [], weight: 1, priority: 'medium',
  due_date: null, is_stale: stale, last_moved_at: '2026-01-01T00:00:00Z', column_entered_at: '2026-01-01T00:00:00Z', created_at: '2026-01-01T00:00:00Z',
}) as unknown as BoardFull['cards'][number]
// Col 10 holds two stale cards and a fresh one; Col 11 holds one stale card.
const CARDS = [card(1, 10, true), card(2, 10, true), card(3, 10, false), card(4, 11, true)]

function renderBoard(overrides: Partial<BoardFull> = {}) {
  mockBoardContextValue = defaultContext({ board: makeBoard({ columns: COLUMNS, cards: CARDS, ...overrides }) })
  return render(<BoardView />)
}

const countButton = (columnName: string) => screen.getByRole('button', { name: (name) => name.endsWith(` in ${columnName}. Show them`) })
const shownSet = () => screen.getByTestId('swim-20').getAttribute('data-filtered')

describe('BoardView — column stale quick filter (#3174)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSearchParams = new URLSearchParams()
    localStorage.clear()
    sessionStorage.clear()
  })

  it('selecting a column\'s count shows that column\'s stale cards, with a chip, and the counts read what is on screen', async () => {
    const user = userEvent.setup()
    renderBoard()
    expect(shownSet()).toBe('none')
    expect(countButton('Col 10')).toHaveAccessibleName('2 stale cards in Col 10. Show them')
    expect(countButton('Col 11')).toHaveAccessibleName('1 stale card in Col 11. Show them')
    await user.click(countButton('Col 10'))
    expect(shownSet()).toBe('1,2')
    expect(screen.getByTestId('column-stale-chip')).toHaveTextContent('Stale in Col 10')
    // Col 10 shows both of its stale cards; Col 11's one is off screen while the quick filter is on.
    expect(countButton('Col 10')).toHaveAccessibleName('2 stale cards in Col 10. Show them')
    expect(countButton('Col 11')).toHaveAccessibleName('1 stale card, 0 shown in Col 11. Show them')
  })

  it('counts the cards the quick filter brings back from behind another filter as shown', async () => {
    // No card is overdue, so the Overdue chip hides every card.
    mockSearchParams = new URLSearchParams('show=overdue')
    const user = userEvent.setup()
    renderBoard()
    expect(shownSet()).toBe('')
    expect(countButton('Col 10')).toHaveAccessibleName('2 stale cards, 0 shown in Col 10. Show them')
    await user.click(countButton('Col 10'))
    expect(shownSet()).toBe('1,2')
    expect(countButton('Col 10')).toHaveAccessibleName('2 stale cards in Col 10. Show them')
    expect(countButton('Col 11')).toHaveAccessibleName('1 stale card, 0 shown in Col 11. Show them')
  })

  it('Escape and the chip\'s x each clear the quick filter', async () => {
    const user = userEvent.setup()
    renderBoard()
    await user.click(countButton('Col 10'))
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByTestId('column-stale-chip')).toBeNull()
    expect(shownSet()).toBe('none')
    await user.click(countButton('Col 11'))
    expect(shownSet()).toBe('4')
    await user.click(screen.getByRole('button', { name: 'Clear filter: stale cards in Col 11' }))
    expect(screen.queryByTestId('column-stale-chip')).toBeNull()
    expect(shownSet()).toBe('none')
  })

  it('shows a hidden lane while it holds a stale match, and hides it again on clear (#3652)', async () => {
    localStorage.setItem('board:1:view-prefs', JSON.stringify({ hiddenSwimlaneIds: [21] }))
    const lane = makeBoard().swimlanes[0]
    const user = userEvent.setup()
    renderBoard({
      swimlanes: [lane, { ...lane, id: 21, uid: 'laneuid00021', name: 'Customer B', position: 1 }],
      cards: CARDS.map((c) => (c.id === 1 ? { ...c, swimlane: 21 } : c)),
    })
    expect(screen.queryByTestId('swim-21')).toBeNull()
    await user.click(countButton('Col 10'))
    expect(screen.getByTestId('swim-21')).toHaveAttribute('data-filtered', '1,2')
    await user.click(screen.getByRole('button', { name: 'Clear filter: stale cards in Col 10' }))
    expect(screen.queryByTestId('swim-21')).toBeNull()
  })

  it('drops the quick filter when its column no longer exists, and does not bring it back', async () => {
    const user = userEvent.setup()
    const view = renderBoard()
    await user.click(countButton('Col 10'))
    expect(shownSet()).toBe('1,2')
    // Someone deletes Col 10: the chip goes with it, so the filter must not hold the board on an empty set.
    mockBoardContextValue = defaultContext({ board: makeBoard({ columns: [COLUMNS[1]], cards: [CARDS[3]] }) })
    view.rerender(<BoardView />)
    expect(screen.queryByTestId('column-stale-chip')).toBeNull()
    expect(shownSet()).toBe('none')
    expect(countButton('Col 11')).toHaveAccessibleName('1 stale card in Col 11. Show them')
    // The id is forgotten, not parked: the same id coming back does not re-apply the filter.
    mockBoardContextValue = defaultContext({ board: makeBoard({ columns: COLUMNS, cards: CARDS }) })
    view.rerender(<BoardView />)
    expect(screen.queryByTestId('column-stale-chip')).toBeNull()
    expect(shownSet()).toBe('none')
  })

  it.each([
    ['Matrix', 'layout=matrix', 'matrix-stub'],
    ['Children', 'show=children', 'children-mode-stub'],
  ])('switching to %s holds the quick filter, which returns with Cards (#3495)', async (_name, search, stub) => {
    const user = userEvent.setup()
    renderBoard({ cards_can_have_children: true, custom_field_definitions: [{ id: 7, uid: 'cfu7', name: 'Review', field_type: 'dropdown', is_dimension: true, choices: [], position: 0 }] as never })
    await user.click(countButton('Col 10'))
    expect(screen.getByTestId('column-stale-chip')).toBeInTheDocument()
    act(() => navigateTo(search))
    expect(await screen.findByTestId(stub)).toBeInTheDocument()
    expect(screen.queryByTestId('column-stale-chip')).toBeNull()
    act(() => navigateTo(''))
    await waitFor(() => expect(screen.getByTestId('swim-20')).toBeInTheDocument())
    expect(screen.getByTestId('column-stale-chip')).toBeInTheDocument()
    expect(shownSet()).toBe('1,2')
  })
})

// #3652: Col 10 needs a number on 'Amount'. Cards 1 and 3 have none; card 2 does. Card 4 is in Col 11.
const AMOUNT = { id: 1, uid: 'amt', name: 'Amount', field_type: 'number', field_set: null, choices: [], position: 0 } as never
const RULE = { entry_enforcement: 'block', entry_requirements: [{ uid: 'r1', field_uid: 'amt', field_set_uid: null, operator: 'gt', operand: '5', position: 0 }] } as Partial<Column>
const ENTRY_COLUMNS: Column[] = [col(10, 0, { ...RULE, staleness_threshold_days: 14, staleness_source: 'column' }), col(11, 1)]
const filled = (c: ReturnType<typeof card>, value: string) => ({ ...c, custom_field_values: [{ field_definition: 1, value }] }) as typeof c
const ENTRY_CARDS = [card(1, 10, true), filled(card(2, 10, true), '10'), card(3, 10, false), card(4, 11, true)]
const entryBoard = (cards = ENTRY_CARDS, columns = ENTRY_COLUMNS) => makeBoard({ columns, cards, custom_field_definitions: [AMOUNT] })
const marker = (n = '2 cards in Col 10 don\'t meet entry requirements. Show them') => screen.getByRole('button', { name: n })

function renderEntry(board = entryBoard()) {
  mockBoardContextValue = defaultContext({ board })
  return render(<BoardView />)
}

describe('BoardView — column unmet-entry quick filter (#3652)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSearchParams = new URLSearchParams()
    localStorage.clear()
    sessionStorage.clear()
  })

  it('shows only that column\'s unmet cards, hidden ones included, with a chip and "Your view"; clears by chip, Escape and a second select', async () => {
    mockSearchParams = new URLSearchParams('show=overdue')
    const user = userEvent.setup()
    renderEntry()
    expect(shownSet()).toBe('')
    await user.click(marker())
    expect(shownSet()).toBe('1,3')
    expect(screen.getByTestId('column-entry-chip')).toHaveTextContent('Unmet entry in Col 10')
    expect(marker()).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('your-view-reasons')).toHaveTextContent('Unmet entry in Col 10')
    await user.click(screen.getByRole('button', { name: 'Clear filter: unmet entry in Col 10' }))
    expect(shownSet()).toBe('')
    await user.click(marker())
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByTestId('column-entry-chip')).toBeNull()
    await user.click(marker())
    await user.click(marker())
    expect(screen.queryByTestId('column-entry-chip')).toBeNull()
  })

  it('"Your view" clear also clears the column filter', async () => {
    const user = userEvent.setup()
    renderEntry()
    await user.click(marker())
    await user.click(screen.getByTestId('your-view').querySelector('button')!)
    expect(screen.queryByTestId('column-entry-chip')).toBeNull()
  })

  it('keeps one column filter at a time, both ways', async () => {
    const user = userEvent.setup()
    renderEntry()
    await user.click(countButton('Col 10'))
    await user.click(marker())
    expect(screen.queryByTestId('column-stale-chip')).toBeNull()
    expect(shownSet()).toBe('1,3')
    await user.click(countButton('Col 10'))
    expect(screen.queryByTestId('column-entry-chip')).toBeNull()
    expect(shownSet()).toBe('1,2')
  })

  it('clears itself when the last unmet card is fixed, and stays cleared', async () => {
    const user = userEvent.setup()
    const view = renderEntry()
    await user.click(marker())
    mockBoardContextValue = defaultContext({ board: entryBoard(ENTRY_CARDS.map((c) => (c.column === 10 ? filled(c, '10') : c))) })
    view.rerender(<BoardView />)
    expect(screen.queryByTestId('column-entry-chip')).toBeNull()
    expect(shownSet()).toBe('none')
    mockBoardContextValue = defaultContext({ board: entryBoard() })
    view.rerender(<BoardView />)
    expect(screen.queryByTestId('column-entry-chip')).toBeNull()
  })

  it('goes with its column', async () => {
    const user = userEvent.setup()
    const view = renderEntry()
    await user.click(marker())
    mockBoardContextValue = defaultContext({ board: entryBoard([ENTRY_CARDS[3]], [ENTRY_COLUMNS[1]]) })
    view.rerender(<BoardView />)
    expect(screen.queryByTestId('column-entry-chip')).toBeNull()
    expect(shownSet()).toBe('none')
  })

  it.each([
    ['Matrix', 'layout=matrix', 'matrix-stub'],
    ['Children', 'show=children', 'children-mode-stub'],
  ])('is held over %s and returns with Cards', async (_name, search, stub) => {
    const user = userEvent.setup()
    renderEntry(makeBoard({ columns: ENTRY_COLUMNS, cards: ENTRY_CARDS, cards_can_have_children: true, custom_field_definitions: [AMOUNT, { id: 7, uid: 'cfu7', name: 'Review', field_type: 'dropdown', is_dimension: true, choices: [], position: 1 }] as never }))
    await user.click(marker())
    act(() => navigateTo(search))
    expect(await screen.findByTestId(stub)).toBeInTheDocument()
    expect(screen.queryByTestId('column-entry-chip')).toBeNull()
    act(() => navigateTo(''))
    await waitFor(() => expect(screen.getByTestId('swim-20')).toBeInTheDocument())
    expect(screen.getByTestId('column-entry-chip')).toBeInTheDocument()
    expect(shownSet()).toBe('1,3')
  })

  it.each([
    ['entry', () => marker()],
    ['stale', () => countButton('Col 10')],
  ])('the %s filter expands the first match\'s collapsed lane and scrolls the card into view', async (_kind, button) => {
    const scroll = vi.fn()
    Element.prototype.scrollIntoView = scroll
    try {
      // A lane the board stores as collapsed starts collapsed.
      const base = entryBoard()
      const user = userEvent.setup()
      renderEntry({ ...base, swimlanes: [{ ...base.swimlanes[0], is_collapsed: true }] })
      await waitFor(() => expect(screen.getByTestId('swim-20')).toHaveAttribute('data-collapsed', 'true'))
      await user.click(button())
      await waitFor(() => expect(screen.getByTestId('swim-20')).toHaveAttribute('data-collapsed', 'false'))
      expect(scroll).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' })
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
    }
  })

  it.each([
    ['Children', 'show=children', 'children-ignored-filters'],
    ['Matrix', 'layout=matrix', 'matrix-stub'],
    ['Relations', 'layout=relations', 'relations-stub'],
  ])('%s view says the unmet filter is not applied', async (_name, search, note) => {
    const user = userEvent.setup()
    renderEntry(makeBoard({ columns: ENTRY_COLUMNS, cards: ENTRY_CARDS, cards_can_have_children: true, custom_field_definitions: [AMOUNT, { id: 7, uid: 'cfu7', name: 'Review', field_type: 'dropdown', is_dimension: true, choices: [], position: 1 }] as never }))
    await user.click(marker())
    act(() => navigateTo(search))
    await waitFor(() => expect(screen.getByTestId(note)).toHaveTextContent('unmet entry in Col 10'))
  })

  // Every match (cards 1 and 3) sits in lane 21, which the board is not drawing open.
  const twoLaneBoard = () => {
    const base = entryBoard(ENTRY_CARDS.map((c) => (c.column === 10 && c.id !== 2 ? { ...c, swimlane: 21 } : c)))
    return { ...base, swimlanes: [base.swimlanes[0], { ...base.swimlanes[0], id: 21, uid: 'laneuid00021', name: 'Customer B', position: 1 }] }
  }
  const PREFS_KEY = 'board:1:view-prefs'
  const savedLanes = () => JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as { hiddenSwimlaneIds?: number[]; collapsedSwimlaneIds?: number[] }
  const lane21 = () => screen.queryByTestId('swim-21')

  it.each([
    ['View', () => localStorage.setItem(PREFS_KEY, JSON.stringify({ hiddenSwimlaneIds: [21] }))],
    ['the swimlane filter', () => { mockSearchParams = new URLSearchParams({ f_lanes: serializeLaneFilterParam(withLaneItems(undefined, [{ kind: 'rule', id: 1, join: 'and', field: 'lane', op: 'is', value: '20' }]))! }) }],
  ])('shows a lane hidden by %s while it holds a match, and hides it again on clear', async (_by, hide) => {
    hide()
    const user = userEvent.setup()
    renderEntry(twoLaneBoard())
    expect(lane21()).toBeNull()
    const before = savedLanes().hiddenSwimlaneIds
    await user.click(marker())
    expect(lane21()).toHaveAttribute('data-filtered', '1,3')
    await user.click(marker())
    expect(lane21()).toBeNull()
    expect(savedLanes().hiddenSwimlaneIds).toEqual(before)
  })

  it('under Focus opens the lane holding the matches, keeps focus, and closes it again on clear', async () => {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ collapsedSwimlaneIds: [21] }))
    mockSearchParams = new URLSearchParams('focus=20')
    const user = userEvent.setup()
    renderEntry(twoLaneBoard())
    expect(lane21()).toHaveAttribute('data-collapsed', 'true')
    await user.click(marker())
    expect(lane21()).toHaveAttribute('data-collapsed', 'false')
    expect(screen.getByRole('button', { name: /exit focus|all lanes/i })).toBeInTheDocument()
    expect(savedLanes().collapsedSwimlaneIds).toEqual([21])
    // The viewer can still close and reopen it, without touching the saved state.
    await user.click(screen.getByRole('button', { name: 'Toggle lane 21' }))
    expect(lane21()).toHaveAttribute('data-collapsed', 'true')
    await user.click(screen.getByRole('button', { name: 'Toggle lane 21' }))
    expect(lane21()).toHaveAttribute('data-collapsed', 'false')
    expect(savedLanes().collapsedSwimlaneIds).toEqual([21])
    await user.click(marker())
    expect(lane21()).toHaveAttribute('data-collapsed', 'true')
  })

  it('the column header "+" opens a collapsed lane', async () => {
    const base = entryBoard()
    const user = userEvent.setup()
    renderEntry({ ...base, swimlanes: [{ ...base.swimlanes[0], is_collapsed: true }] })
    await waitFor(() => expect(screen.getByTestId('swim-20')).toHaveAttribute('data-collapsed', 'true'))
    await user.click(screen.getByRole('button', { name: 'Add card to Col 10' }))
    expect(screen.getByTestId('swim-20')).toHaveAttribute('data-collapsed', 'false')
  })

})

function SwitchProbe() {
  const snapshot = useColumnRulesSwitchSnapshot()
  return <output data-testid="switch-probe">{snapshot ? `${snapshot.boardId}:${snapshot.checked ? 'on' : 'off'}:${snapshot.locked ? 'locked' : 'free'}` : 'none'}</output>
}
const probe = () => screen.getByTestId('switch-probe').textContent
function FiltersProbe() {
  return <output data-testid="filters-probe">{useAdvancedFiltersBoardId() ?? 'none'}</output>
}
const filtersOffer = () => screen.getByTestId('filters-probe').textContent

function renderAs(role: 'admin' | 'member', overrides: Partial<BoardFull> = {}, onUserUpdated = vi.fn()) {
  const board = makeBoard({
    columns: COLUMNS, cards: CARDS, current_user_role: role,
    members: [{ id: 1, user: role === 'admin' ? fakeUser : memberUser, role, is_moderator: false, joined_at: '' }],
    ...overrides,
  })
  mockBoardContextValue = defaultContext({ board })
  const currentUser = role === 'admin' ? fakeUser : memberUser
  return { onUserUpdated, ...render(<><SwitchProbe /><FiltersProbe /><BoardView currentUser={currentUser} onUserUpdated={onUserUpdated} /></>) }
}

describe('BoardView — ⌘K bridge (#3174)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSearchParams = new URLSearchParams()
    localStorage.clear()
    sessionStorage.clear()
  })

  it('publishes a member\'s switch for the palette and withdraws it on unmount', () => {
    const view = renderAs('member')
    expect(probe()).toBe('1:off:free')
    view.unmount()
    render(<SwitchProbe />)
    expect(probe()).toBe('none')
  })

  it('publishes nothing for a board admin, and the toggle event does nothing', () => {
    renderAs('admin')
    expect(probe()).toBe('none')
    act(() => { window.dispatchEvent(new Event(TOGGLE_COLUMN_RULES_EVENT)) })
    expect(updateQuietDefaultsPrefs).not.toHaveBeenCalled()
  })

  it('the toggle event flips the member\'s switch on the account and republishes it', async () => {
    let resolve: (u: User) => void = () => {}
    vi.mocked(updateQuietDefaultsPrefs).mockReturnValue(new Promise<User>((r) => { resolve = r }))
    const { onUserUpdated } = renderAs('member')
    act(() => { window.dispatchEvent(new Event(TOGGLE_COLUMN_RULES_EVENT)) })
    expect(updateQuietDefaultsPrefs).toHaveBeenCalledWith({ show_column_rules: true })
    expect(probe()).toBe('1:on:free')
    await act(async () => { resolve({ ...memberUser, show_column_rules: true }) })
    expect(onUserUpdated).toHaveBeenCalledWith(expect.objectContaining({ id: memberUser.id, show_column_rules: true }))
  })

  // #3534: the switch only changes the pills of the Board tab's column grid, so off it the event changes nothing.
  it('the toggle event does nothing on the Summary tab, where no pills are drawn (#3534)', async () => {
    mockSearchParams = new URLSearchParams('view=summary')
    renderAs('member')
    await screen.findByTestId('view-tab-strip')
    expect(probe()).toBe('none')
    act(() => { window.dispatchEvent(new Event(TOGGLE_COLUMN_RULES_EVENT)) })
    expect(updateQuietDefaultsPrefs).not.toHaveBeenCalled()
  })

  it.each([
    ['Matrix', 'layout=matrix', 'matrix-stub'],
    ['Children', 'show=children', 'children-mode-stub'],
  ])('%s mode draws no column pills: no palette switch, and the View menu drops Show column rules (#3534)', async (_name, search, stub) => {
    const user = userEvent.setup()
    renderAs('member', { cards_can_have_children: true, custom_field_definitions: [{ id: 7, uid: 'cfu7', name: 'Review', field_type: 'dropdown', is_dimension: true, choices: [], position: 0 }] as never })
    await user.click(screen.getByRole('button', { name: 'View' }))
    expect(screen.getByRole('checkbox', { name: 'Show column rules' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    act(() => navigateTo(search))
    expect(await screen.findByTestId(stub)).toBeInTheDocument()
    expect(probe()).toBe('none')
    await user.click(screen.getByRole('button', { name: 'View' }))
    expect(screen.getByRole('dialog', { name: 'View options' })).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: 'Show column rules' })).toBeNull()
    act(() => { window.dispatchEvent(new Event(TOGGLE_COLUMN_RULES_EVENT)) })
    expect(updateQuietDefaultsPrefs).not.toHaveBeenCalled()
  })

  it('publishes the board lock, and the toggle event leaves a locked switch alone', () => {
    renderAs('member', { always_show_column_rules: true })
    expect(probe()).toBe('1:off:locked')
    act(() => { window.dispatchEvent(new Event(TOGGLE_COLUMN_RULES_EVENT)) })
    expect(updateQuietDefaultsPrefs).not.toHaveBeenCalled()
    expect(probe()).toBe('1:off:locked')
  })

  it('the Advanced-filters event shows the filter bar and asks the panel to open on And / Or', async () => {
    renderAs('member')
    expect(screen.queryByTestId('filter-bar')).toBeNull()
    expect(screen.getByTestId('filter-panel')).toHaveAttribute('data-request', '')
    act(() => { window.dispatchEvent(new Event(OPEN_ADVANCED_FILTERS_EVENT)) })
    expect(await screen.findByTestId('filter-bar')).toBeInTheDocument()
    expect(screen.getByTestId('filter-panel')).toHaveAttribute('data-request', 'join:join')
  })

  it.each([
    ['Summary', 'view=summary', 'summary-view'],
    ['Analytics', 'view=analytics', 'analytics-view'],
    ['Children', 'show=children', 'children-mode-stub'],
  ])('%s draws no Filters panel: not offered, the event is ignored, nothing opens later (#3537)', async (_name, search, stub) => {
    renderAs('member', { cards_can_have_children: true })
    expect(filtersOffer()).toBe('1')
    act(() => navigateTo(search))
    expect(await screen.findByTestId(stub)).toBeInTheDocument()
    expect(filtersOffer()).toBe('none')
    act(() => { window.dispatchEvent(new Event(OPEN_ADVANCED_FILTERS_EVENT)) })
    act(() => navigateTo(''))
    expect(await screen.findByTestId('filter-panel')).toHaveAttribute('data-request', '')
    expect(screen.queryByTestId('filter-bar')).toBeNull()
  })

  it('Matrix mode draws the Filters panel: offered, and the event opens it (#3537)', async () => {
    renderAs('member', { custom_field_definitions: [{ id: 7, uid: 'cfu7', name: 'Review', field_type: 'dropdown', is_dimension: true, choices: [], position: 0 }] as never })
    act(() => navigateTo('layout=matrix'))
    expect(await screen.findByTestId('matrix-stub')).toBeInTheDocument()
    expect(filtersOffer()).toBe('1')
    act(() => { window.dispatchEvent(new Event(OPEN_ADVANCED_FILTERS_EVENT)) })
    expect(await screen.findByTestId('filter-bar')).toBeInTheDocument()
    expect(screen.getByTestId('filter-panel')).toHaveAttribute('data-request', 'join:join')
  })

  it('a served request is not replayed to the panel after leaving the Board tab (#3537)', async () => {
    renderAs('member')
    act(() => { window.dispatchEvent(new Event(OPEN_ADVANCED_FILTERS_EVENT)) })
    expect(screen.getByTestId('filter-panel')).toHaveAttribute('data-request', 'join:join')
    act(() => navigateTo('view=summary'))
    expect(await screen.findByTestId('summary-view')).toBeInTheDocument()
    act(() => navigateTo(''))
    expect(await screen.findByTestId('filter-panel')).toHaveAttribute('data-request', '')
  })

  it('a served request does not reopen the panel when the window crosses 600px, and the next one still opens it (#3537)', async () => {
    panel.real = true
    try {
      const user = userEvent.setup()
      mockBoardContextValue = defaultContext({ board: makeBoard({ columns: COLUMNS, cards: CARDS, current_user_role: 'member' }) })
      const view = render(<BoardView currentUser={memberUser} />)
      const ask = () => act(() => { window.dispatchEvent(new Event(OPEN_ADVANCED_FILTERS_EVENT)) })
      const sheet = () => screen.queryByRole('dialog', { name: 'Filters' })
      ask()
      expect(await screen.findByRole('dialog', { name: 'Filters' })).toBeInTheDocument()
      await user.keyboard('{Escape}')
      expect(sheet()).toBeNull()
      // Focus still goes back to the Filters button after the request is dropped.
      expect(screen.getByRole('button', { name: /^Filters/ })).toHaveFocus()
      phone.on = true
      view.rerender(<BoardView currentUser={memberUser} />)
      expect(sheet()).toBeNull()
      phone.on = false
      view.rerender(<BoardView currentUser={memberUser} />)
      expect(sheet()).toBeNull()
      ask()
      expect(await screen.findByRole('dialog', { name: 'Filters' })).toBeInTheDocument()
    } finally {
      panel.real = false
      phone.on = false
    }
  })

  it.each([
    ['Summary', 'view=summary', 'summary-view', '/'],
    ['Summary', 'view=summary', 'summary-view', 'f'],
    ['Analytics', 'view=analytics', 'analytics-view', '/'],
    ['Analytics', 'view=analytics', 'analytics-view', 'f'],
    ['History', 'view=history', 'movement-history-view', '/'],
    ['History', 'view=history', 'movement-history-view', 'f'],
    ['Children mode', 'show=children', 'children-mode-stub', '/'],
    ['Children mode', 'show=children', 'children-mode-stub', 'f'],
  ])('%s: `%s` %s %s is left alone and no filter bar is open on return (#3537)', async (_name, search, stub, key) => {
    renderAs('member', { cards_can_have_children: true })
    act(() => navigateTo(search))
    expect(await screen.findByTestId(stub)).toBeInTheDocument()
    expect(fireEvent.keyDown(document.body, { key })).toBe(true)
    act(() => navigateTo(''))
    expect(await screen.findByTestId('filter-panel')).toBeInTheDocument()
    expect(screen.queryByTestId('filter-bar')).toBeNull()
  })

  // The Lens row is Lens's own state: `f` toggles it there (boardView.test), and neither key reaches the board's bar.
  it.each([['/', true], ['f', false]])('Lens: `%s` does not open the board filter bar (#3537)', async (key, leftAlone) => {
    vi.mocked(getLensConnection).mockResolvedValueOnce({ id: 1, provider: 'gitlab', repo_slug: 'acme/widgets' } as never)
    mockBoardContextValue = defaultContext({ board: makeBoard({ columns: COLUMNS, cards: CARDS }) })
    render(<BoardView currentUser={{ ...memberUser, git_lens_enabled: true }} />)
    // With a lens configured and no ?view=, the board lands on Lens.
    expect(await screen.findByTestId('lens-view')).toBeInTheDocument()
    expect(fireEvent.keyDown(document.body, { key })).toBe(leftAlone)
    act(() => navigateTo('view=board'))
    expect(await screen.findByTestId('filter-panel')).toBeInTheDocument()
    expect(screen.queryByTestId('filter-bar')).toBeNull()
  })

  it.each([['Cards', ''], ['Matrix', 'layout=matrix']])('%s mode: `/` and `f` still work the filter bar (#3537)', async (_name, search) => {
    renderAs('member', { custom_field_definitions: [{ id: 7, uid: 'cfu7', name: 'Review', field_type: 'dropdown', is_dimension: true, choices: [], position: 0 }] as never })
    act(() => navigateTo(search))
    expect(fireEvent.keyDown(document.body, { key: '/' })).toBe(false)
    expect(await screen.findByTestId('filter-bar')).toBeInTheDocument()
    expect(fireEvent.keyDown(document.body, { key: 'f' })).toBe(false)
    await waitFor(() => expect(screen.queryByTestId('filter-bar')).toBeNull())
  })
})
