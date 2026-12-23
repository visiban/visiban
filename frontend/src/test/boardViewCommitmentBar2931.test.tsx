/**
 * BoardView wiring for the commitment point's edge bar (#2931): the index of the separator
 * left of the commitment column, resolved from the FULL column list, drawn on the header
 * separator and handed to every lane. Unset, stale, done and hidden draw nothing.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import BoardView from '../components/Board/BoardView'
import type { BoardFull, Card, Column, User } from '../types'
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
const COLUMNS: Column[] = [col(10, 0), col(11, 1), col(12, 2), col(13, 3, { is_done: true })]
const LANES = makeBoard().swimlanes.concat([{ ...makeBoard().swimlanes[0], id: 21, uid: 'laneuid00002', name: 'Customer B', position: 1 }])

function renderBoard(overrides: Partial<BoardFull>) {
  mockBoardContextValue = defaultContext({ board: makeBoard({ columns: COLUMNS, swimlanes: LANES, ...overrides }) })
  return render(<BoardView />)
}

/** Which header separators carry the bar, by their position among the header row's separators. */
function headerBarIndexes(): number[] {
  const seps = Array.from(screen.getByTestId('board-header-row').querySelectorAll('[data-testid="column-separator"]'))
  return seps.flatMap((sep, i) => (sep.querySelector('[data-testid="commitment-bar"]') ? [i] : []))
}

function laneIndexes(): string[] {
  return LANES.map((l) => screen.getByTestId(`swim-${l.id}`).getAttribute('data-commitment-sep')!)
}

describe('BoardView — commitment bar wiring (#2931)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSearchParams = new URLSearchParams()
    localStorage.clear()
  })

  it('draws nothing when no commitment point is set', () => {
    renderBoard({ commitment_column_uid: null })
    expect(screen.queryAllByTestId('commitment-bar')).toHaveLength(0)
    expect(laneIndexes()).toEqual(['none', 'none'])
  })

  it('marks the separator left of the commitment column, in the header and every lane', () => {
    renderBoard({ commitment_column_uid: 'coluid000012' })
    // Separator 2 is the one before column index 2 (separator 0 is the outer gutter).
    expect(headerBarIndexes()).toEqual([2])
    expect(laneIndexes()).toEqual(['2', '2'])
  })

  it('marks the first column in the outer gutter separator, index 0', () => {
    renderBoard({ commitment_column_uid: 'coluid000010' })
    expect(headerBarIndexes()).toEqual([0])
    expect(laneIndexes()).toEqual(['0', '0'])
  })

  it('a stored uid that matches no column (deleted) draws nothing', () => {
    renderBoard({ commitment_column_uid: 'coluid999999' })
    expect(screen.queryAllByTestId('commitment-bar')).toHaveLength(0)
    expect(laneIndexes()).toEqual(['none', 'none'])
  })

  it('a done column draws nothing', () => {
    renderBoard({ commitment_column_uid: 'coluid000013' })
    expect(screen.queryAllByTestId('commitment-bar')).toHaveLength(0)
    expect(laneIndexes()).toEqual(['none', 'none'])
  })

  it('a commitment column the viewer hid draws nothing', () => {
    localStorage.setItem('board:1:view-prefs', JSON.stringify({ hiddenColumnIds: [11] }))
    renderBoard({ commitment_column_uid: 'coluid000011' })
    expect(screen.queryAllByTestId('commitment-bar')).toHaveLength(0)
    expect(laneIndexes()).toEqual(['none', 'none'])
  })

  it('a collapsed commitment column keeps its bar on the stub separator', () => {
    localStorage.setItem('board:1:view-prefs', JSON.stringify({ collapsedColumnIds: [11] }))
    renderBoard({ commitment_column_uid: 'coluid000011' })
    expect(headerBarIndexes()).toEqual([1])
    expect(laneIndexes()).toEqual(['1', '1'])
  })

  it('another column hidden before it does not shift the index (full column list)', () => {
    localStorage.setItem('board:1:view-prefs', JSON.stringify({ hiddenColumnIds: [10] }))
    renderBoard({ commitment_column_uid: 'coluid000012' })
    expect(headerBarIndexes()).toEqual([2])
    expect(laneIndexes()).toEqual(['2', '2'])
  })
})

describe('BoardView — reorder and the Analytics column name (#2931)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSearchParams = new URLSearchParams()
    localStorage.clear()
  })

  it('the bar follows the commitment column when the columns are reordered', () => {
    mockBoardContextValue = defaultContext({ board: makeBoard({ columns: COLUMNS, swimlanes: LANES, commitment_column_uid: 'coluid000012' }) })
    const { rerender } = render(<BoardView />)
    expect(headerBarIndexes()).toEqual([2])
    // Column 12 moves to the front: the same uid now sits at index 0.
    const reordered = [COLUMNS[2], COLUMNS[0], COLUMNS[1], COLUMNS[3]].map((c, position) => ({ ...c, position }))
    mockBoardContextValue = defaultContext({ board: makeBoard({ columns: reordered, swimlanes: LANES, commitment_column_uid: 'coluid000012' }) })
    rerender(<BoardView />)
    expect(headerBarIndexes()).toEqual([0])
    expect(laneIndexes()).toEqual(['0', '0'])
  })

  it.each([
    ['a live commitment column', 'coluid000011', 'Col 11'],
    ['a deleted one', 'coluid999999', 'none'],
    ['a done column', 'coluid000013', 'none'],
    ['no point set', null, 'none'],
  ])('the Analytics tab gets the column name for %s', async (_label, uid, expected) => {
    mockSearchParams = new URLSearchParams('view=analytics')
    renderBoard({ commitment_column_uid: uid })
    expect(await screen.findByTestId('analytics-view')).toHaveAttribute('data-commitment-name', expected)
  })
})

const card = (id: number, column: number, extra: Partial<Card> = {}): Card => ({
  id, uid: `carduid0000${id}`, column, swimlane: 20, title: `Card ${id}`,
  description: '', priority: 'medium', assignee: null, labels: [], due_date: null, weight: 1, position: id,
  created_by: { id: 1, username: 'user1', display_name: 'User 1', avatar_url: '' },
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', last_moved_at: null,
  attachment_count: 0, checklist_total: 0, checklist_done: 0, is_stale: false, archived_at: null, version: 1,
  ...extra,
} as Card)
// Col 10 (before), 11 (the point), 12 (past it), 13 (done).
const CARDS = [card(1, 10), card(2, 11), card(3, 11), card(4, 12), card(5, 13)]
const GLYPH = 'About the commitment point'

describe('BoardView — commitment glyph button wiring (#2931)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSearchParams = new URLSearchParams()
    localStorage.clear()
  })

  it('only the commitment column header carries the glyph button', () => {
    renderBoard({ commitment_column_uid: 'coluid000011', cards: CARDS })
    expect(screen.getAllByRole('button', { name: GLYPH })).toHaveLength(1)
    expect(screen.getByRole('button', { name: /^Col 11 ?, commitment point\. Cycle time and age start here\.$/ })).toBeInTheDocument()
  })

  it.each([
    ['unset', null],
    ['stale (deleted)', 'coluid999999'],
    ['a done column', 'coluid000013'],
  ])('draws no glyph button when the point is %s', (_label, uid) => {
    renderBoard({ commitment_column_uid: uid, cards: CARDS })
    expect(screen.queryByRole('button', { name: GLYPH })).not.toBeInTheDocument()
    expect(screen.queryByText(/commitment point\. Cycle time/)).not.toBeInTheDocument()
  })

  it('draws no glyph button when the viewer hid the commitment column', () => {
    localStorage.setItem('board:1:view-prefs', JSON.stringify({ hiddenColumnIds: [11] }))
    renderBoard({ commitment_column_uid: 'coluid000011', cards: CARDS })
    expect(screen.queryByRole('button', { name: GLYPH })).not.toBeInTheDocument()
  })

  it('the popover counts cards at or past the point and not done, from the unfiltered board', async () => {
    const user = userEvent.setup()
    renderBoard({ commitment_column_uid: 'coluid000011', cards: CARDS })
    await user.click(screen.getByRole('button', { name: GLYPH }))
    const dialog = screen.getByRole('dialog', { name: 'Commitment point' })
    // Cards 2, 3 (at the point) and 4 (past it); not 1 (before) or 5 (done).
    expect(within(dialog).getByText('3 cards are in progress past it.')).toBeInTheDocument()
    expect(within(dialog).getByText(/when a card reaches/).textContent).toContain('Col 11')
  })

  it('an admin\'s "Change in board settings" opens Rules & limits with the select highlighted', async () => {
    const user = userEvent.setup()
    renderBoard({ commitment_column_uid: 'coluid000011', cards: CARDS })
    await user.click(screen.getByRole('button', { name: GLYPH }))
    await user.click(screen.getByRole('button', { name: 'Change in board settings' }))
    const modal = (await screen.findByTestId('settings-modal'))
    expect(modal).toHaveAttribute('data-initial-tab', 'rules')
    expect(modal).toHaveAttribute('data-initial-setting', 'Cycle time starts at')
  })

  it('a viewer gets the popover without "Change in board settings"', async () => {
    const user = userEvent.setup()
    renderBoard({ commitment_column_uid: 'coluid000011', cards: CARDS, current_user_role: 'viewer', members: [{ id: 1, user: fakeUser, role: 'viewer', is_moderator: false, joined_at: '' }] })
    await user.click(screen.getByRole('button', { name: GLYPH }))
    const dialog = screen.getByRole('dialog', { name: 'Commitment point' })
    expect(within(dialog).queryByRole('button', { name: 'Change in board settings' })).not.toBeInTheDocument()
  })
})

describe('BoardView — toolbar in-progress segment (#2952)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSearchParams = new URLSearchParams()
    localStorage.clear()
  })

  const segment = () => screen.queryByTestId('board-in-progress')

  it('the toolbar count status and the popover show the SAME number, from one board', async () => {
    const user = userEvent.setup()
    renderBoard({ commitment_column_uid: 'coluid000011', cards: CARDS })
    expect(segment()).toHaveTextContent('3 in progress')
    await user.click(screen.getByRole('button', { name: GLYPH }))
    expect(within(screen.getByRole('dialog', { name: 'Commitment point' })).getByText('3 cards are in progress past it.')).toBeInTheDocument()
  })

  it('reads "0 in progress" (a real value) when a point is set and nothing is past it', () => {
    renderBoard({ commitment_column_uid: 'coluid000011', cards: [card(1, 10), card(5, 13)] })
    expect(segment()).toHaveTextContent('0 in progress')
  })

  it.each([
    ['unset', null],
    ['stale (deleted)', 'coluid999999'],
    ['a done column', 'coluid000013'],
  ])('is absent when the point is %s', (_label, uid) => {
    renderBoard({ commitment_column_uid: uid, cards: CARDS })
    expect(segment()).not.toBeInTheDocument()
  })

  it('counts from the full board, not from columns the viewer hid', () => {
    localStorage.setItem('board:1:view-prefs', JSON.stringify({ hiddenColumnIds: [12] }))
    renderBoard({ commitment_column_uid: 'coluid000011', cards: CARDS })
    expect(segment()).toHaveTextContent('3 in progress')
  })

  it('the glyph is aria-hidden and the segment is plain text, not a button', () => {
    renderBoard({ commitment_column_uid: 'coluid000011', cards: CARDS })
    const el = segment()!
    expect(el.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
    expect(el.closest('button')).toBeNull()
    expect(el.querySelector('button')).toBeNull()
    // The " · " separator is hidden too, so what is read is exactly "3 in progress".
    const sep = Array.from(el.querySelectorAll('span')).find((s) => s.textContent === ' · ')
    expect(sep).toHaveAttribute('aria-hidden', 'true')
    const audible = Array.from(el.childNodes)
      .filter((n) => !(n instanceof Element && (n.getAttribute('aria-hidden') === 'true')))
      .map((n) => n.textContent).join('').trim()
    expect(audible).toBe('3 in progress')
  })
})
