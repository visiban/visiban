/**
 * #3495: filters are still active when the person returns to Cards view from Children or Matrix view.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import BoardView from '../components/Board/BoardView'
import type { BoardFull, Column, User } from '../types'
import type { BoardContextType } from '../contexts/BoardContext'
import type { CollisionDetection } from '@dnd-kit/core'

let mockSearchParams = new URLSearchParams()
/** Navigates the mounted board, as a link would. */
let navigateTo: (search: string) => void = () => {}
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
  default: ({ swimlane, filteredCardIds, childrenAction }: { swimlane: { id: number }; filteredCardIds: Set<number> | null; childrenAction?: { onOpen: () => void } }) => (
    <div data-testid={`swim-${swimlane.id}`} data-filtered={filteredCardIds ? [...filteredCardIds].sort((x, y) => x - y).join(',') : 'none'}>
      {childrenAction && <button type="button" onClick={childrenAction.onOpen}>Open children lane</button>}
    </div>
  ),
}))
// FilterPanel double: exposes the open request BoardView sends it (the "Matching any" chip's path).
vi.mock('../components/Board/FilterPanel', async (orig) => ({
  ...(await orig<typeof import('../components/Board/FilterPanel')>()),
  default: ({ request }: { request: { target: string; rowId: string } | null }) => (
    <div data-testid="filter-panel" data-request={request ? `${request.target}:${request.rowId}` : ''} />
  ),
}))
vi.mock('../components/Board/ChildrenModeView', () => ({ default: () => <div data-testid="children-mode-stub" /> }))
vi.mock('../components/Board/DimensionMatrixView', () => ({ default: () => <div data-testid="matrix-stub" /> }))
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
// Off by default: with a count, Matrix view draws a view line of its own.
const panelCount = vi.hoisted(() => ({ n: 0 }))
vi.mock('../components/Board/FilterBar', () => ({
  default: () => <div data-testid="filter-bar">FilterBar</div>,
  EMPTY_FILTER: { search: '', assigneeIds: [], labelIds: [], priorities: [], dueDate: null, customFields: {}, visibleCustomFieldFilterIds: [] },
  countActiveFilters: () => panelCount.n,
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

const DIMENSION = [{ id: 7, uid: 'cfu7', name: 'Review', field_type: 'dropdown', is_dimension: true, choices: [], position: 0 }] as never
const press = (key: string) => act(() => { fireEvent.keyDown(document.body, { key }) })

describe('BoardView — filters survive a trip through Children and Matrix views (#3495)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSearchParams = new URLSearchParams()
    localStorage.clear()
    sessionStorage.clear()
    panelCount.n = 0
    // A panel filter every card passes, so the quick filters decide the set.
    localStorage.setItem('board:1:filters', JSON.stringify({ priorities: ['medium'] }))
  })

  /** Panel filter, the Stale quick filter and one column's stale quick filter, all on. */
  async function setUp() {
    mockSearchParams = new URLSearchParams('show=stale')
    const user = userEvent.setup()
    renderBoard({ cards_can_have_children: true, custom_field_definitions: DIMENSION })
    expect(shownSet()).toBe('1,2,4')
    await user.click(countButton('Col 10'))
    expect(shownSet()).toBe('1,2')
    return user
  }
  const expectAllStillOn = async ({ viewMenuOpen = false } = {}) => {
    await waitFor(() => expect(screen.getByTestId('swim-20')).toBeInTheDocument())
    expect(shownSet()).toBe('1,2')
    expect(screen.getByTestId('column-stale-chip')).toHaveTextContent('Stale in Col 10')
    // One Escape closes one layer (#3652): with the View menu still open, the first closes only the menu.
    if (viewMenuOpen) {
      expect(screen.getByRole('group', { name: 'Show as' })).toBeInTheDocument()
      fireEvent.keyDown(document.body, { key: 'Escape' })
      expect(screen.queryByRole('group', { name: 'Show as' })).toBeNull()
      expect(shownSet()).toBe('1,2')
    }
    // Clearing the column chip leaves the quick filter that was on underneath it.
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(shownSet()).toBe('1,2,4')
  }

  it('M through Children and Matrix and back to Cards keeps every filter', async () => {
    await setUp()
    press('m')
    expect(await screen.findByTestId('children-mode-stub')).toBeInTheDocument()
    expect(screen.queryByTestId('column-stale-chip')).toBeNull()
    press('m')
    expect(await screen.findByTestId('matrix-stub')).toBeInTheDocument()
    press('m')
    await expectAllStillOn()
  })

  it.each([
    ['Children', 'children-mode-stub'],
    ['Matrix', 'matrix-stub'],
  ])('Show as: Cards to %s and back keeps every filter', async (name, stub) => {
    const user = await setUp()
    await user.click(screen.getByRole('button', { name: /^View/ }))
    const showAs = () => within(screen.getByRole('group', { name: 'Show as' }))
    await user.click(showAs().getByRole('button', { name }))
    expect(await screen.findByTestId(stub)).toBeInTheDocument()
    await user.click(showAs().getByRole('button', { name: 'Cards' }))
    await expectAllStillOn({ viewMenuOpen: true })
  })

  // The column chip is not drawn in Matrix view, so a Clear there must not drop it unseen.
  it('Clear in Matrix view leaves the column stale filter', async () => {
    panelCount.n = 1
    const user = await setUp()
    press('m')
    press('m')
    expect(await screen.findByTestId('matrix-stub')).toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: 'Clear filters' }))
    press('m')
    expect(await screen.findByTestId('column-stale-chip')).toHaveTextContent('Stale in Col 10')
  })

  it('pressing Cards while in Cards view keeps the quick filters', async () => {
    const user = await setUp()
    await user.click(screen.getByRole('button', { name: /^View/ }))
    await user.click(within(screen.getByRole('group', { name: 'Show as' })).getByRole('button', { name: 'Cards' }))
    await expectAllStillOn({ viewMenuOpen: true })
  })

  it('a link into Children view, as on the card sheet, keeps the quick filters', async () => {
    await setUp()
    act(() => navigateTo('show=children&lane=20'))
    expect(await screen.findByTestId('children-ignored-filters')).toHaveTextContent('quick filters (Stale)')
    press('m')
    press('m')
    await expectAllStillOn()
  })

  it('does not bring back quick filters after Cards view was opened without them', async () => {
    const user = await setUp()
    press('m')
    press('m')
    expect(await screen.findByTestId('matrix-stub')).toBeInTheDocument()
    // A link to the plain board: Cards view, no quick filters in its address.
    act(() => navigateTo(''))
    await waitFor(() => expect(screen.getByTestId('swim-20')).toBeInTheDocument())
    act(() => navigateTo('show=children'))
    expect(await screen.findByTestId('children-ignored-filters')).not.toHaveTextContent('quick filters')
    await user.click(screen.getByRole('button', { name: /^View/ }))
    await user.click(within(screen.getByRole('group', { name: 'Show as' })).getByRole('button', { name: 'Cards' }))
    await waitFor(() => expect(screen.getByTestId('swim-20')).toBeInTheDocument())
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(shownSet()).not.toBe('1,2,4')
  })

  it('Show as names what each view leaves out before switching, and describes its button', async () => {
    const user = await setUp()
    await user.click(screen.getByRole('button', { name: /^View/ }))
    expect(screen.getByTestId('show-as-ignored-children')).toHaveTextContent("Won't apply: priority, quick filters, stale cards in Col 10.")
    expect(screen.getByTestId('show-as-ignored-matrix')).toHaveTextContent("Won't apply: quick filters, stale cards in Col 10.")
    expect(screen.queryByTestId('show-as-ignored-cards')).toBeNull()
    const showAs = within(screen.getByRole('group', { name: 'Show as' }))
    expect(showAs.getByRole('button', { name: 'Children' })).toHaveAccessibleDescription("Won't apply: priority, quick filters, stale cards in Col 10.")
    expect(showAs.getByRole('button', { name: 'Cards' })).not.toHaveAttribute('aria-describedby')
  })

  it('says nothing with no filter on', async () => {
    localStorage.clear()
    const user = userEvent.setup()
    renderBoard({ cards_can_have_children: true, custom_field_definitions: DIMENSION })
    await user.click(screen.getByRole('button', { name: /^View/ }))
    expect(screen.queryByTestId('show-as-ignored-children')).toBeNull()
    expect(screen.queryByTestId('show-as-ignored-matrix')).toBeNull()
    press('m')
    expect(await screen.findByTestId('children-mode-stub')).toBeInTheDocument()
    expect(screen.queryByTestId('children-ignored-filters')).toBeNull()
    expect(screen.getByTestId('children-view-announcement')).toHaveTextContent('')
  })

  it.each(['M', 'the lane action'])('entering Children view by %s shows the note and announces it', async (way) => {
    const user = await setUp()
    if (way === 'M') press('m')
    else await user.click(screen.getByRole('button', { name: 'Open children lane' }))
    const text = 'Filters not applied in Children view: priority, quick filters (Stale), stale cards in Col 10. They apply again in Cards view.'
    expect(await screen.findByTestId('children-ignored-filters')).toHaveTextContent(text)
    await waitFor(() => expect(screen.getByTestId('children-view-announcement')).toHaveTextContent(text))
    press('m')
    await waitFor(() => expect(screen.getByTestId('children-view-announcement').textContent).toBe(''))
  })

  it('the Children lane action keeps every filter', async () => {
    const user = await setUp()
    await user.click(screen.getByRole('button', { name: 'Open children lane' }))
    expect(await screen.findByTestId('children-mode-stub')).toBeInTheDocument()
    press('m')
    press('m')
    await expectAllStillOn()
  })
})
