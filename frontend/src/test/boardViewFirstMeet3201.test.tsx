/** BoardView wiring for first-meet tips (#3201): role mapping, focus return, step-move retire, phone slot. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import userEvent from '@testing-library/user-event'
import { render, screen, act, fireEvent, waitFor, within, cleanup } from '@testing-library/react'
import BoardView from '../components/Board/BoardView'
import { useFocusTrap } from '../hooks/useFocusTrap'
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

const mockDismiss = vi.fn((_k?: string) => Promise.resolve())
const mockPrefs = vi.fn((_p?: unknown) => Promise.resolve({ show_column_rules: true, advanced_filters_open: true }))
vi.mock('../api/auth', async (orig) => ({ ...(await orig<object>()), dismissNotice: (k: string) => mockDismiss(k), updateQuietDefaultsPrefs: (p: unknown) => mockPrefs(p) }))
const mockMoveCards = vi.fn()
vi.mock('../utils/cardActions', async (orig) => ({ ...(await orig<object>()), moveCardsToColumn: (...a: unknown[]) => mockMoveCards(...a) }))
const phone = { on: false }
vi.mock('../hooks/useIsPhoneViewport', () => ({ useIsPhoneViewport: () => phone.on }))
vi.mock('../api/boards', () => ({
  startBoardPreview: vi.fn(async () => ({
    subject: null, subject_kind: 'default', effective_role: 'member', can_move_others: false, can_assign: false,
    show_column_rules: false, deciding_layer: 'site_default', advanced_open: null,
  })),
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
  default: ({ swimlane, commitmentSepIndex, onToggleCardSelection }: { swimlane: { id: number }; commitmentSepIndex?: number | null; onToggleCardSelection?: (id: number) => void }) => (
    <div data-testid={`swim-${swimlane.id}`} data-commitment-sep={commitmentSepIndex === null || commitmentSepIndex === undefined ? 'none' : String(commitmentSepIndex)}>
      <button onClick={() => onToggleCardSelection?.(500)}>Select 500</button>
    </div>
  ),
}))
vi.mock('../components/Card/CardItem', () => ({
  default: ({ card }: { card: { title: string } }) => <div>{card.title}</div>,
}))
vi.mock('../components/Card/CardDetail', () => ({
  default: ({ card, onClose, onMoveCard, onForceMoveCard, onUpdated, childCardsPointer }: { childCardsPointer?: { isAdmin: boolean; onSetUp: () => void; onDismiss: () => void }; card: Record<string, unknown> & { title: string }; onClose: () => void; onMoveCard?: (...a: number[]) => Promise<unknown>; onForceMoveCard?: (...a: number[]) => Promise<unknown>; onUpdated?: (c: unknown) => void }) => (
    <div data-testid="card-detail">{card.title}<button onClick={onClose}>Close Detail</button>
      <button data-card-checklist-toggle>Checklist</button>
      {childCardsPointer && (
        <div data-testid="pointer" data-admin={String(childCardsPointer.isAdmin)}>
          <button onClick={childCardsPointer.onSetUp}>Set up child cards</button>
          <button onClick={childCardsPointer.onDismiss}>Dismiss child cards tip</button>
        </div>
      )}
      <button onClick={() => { void onMoveCard?.(500, 13, 20, 0) }}>Entry Move</button>
      <button onClick={() => { void onForceMoveCard?.(500, 13, 20, 0) }}>Forced Entry Move</button>
      <button onClick={() => onUpdated?.({ ...card, custom_field_values: [{ field_definition: 9, value: 2 }] })}>Set Track</button>
      <button onClick={() => onUpdated?.({ ...card, title: 'Renamed' })}>Rename</button>
      <button onClick={() => { void onMoveCard?.(500, 11, 20, 0, 0) }}>Step Move</button>
      <button onClick={() => { void onMoveCard?.(500, 11, 20, 3) }}>Reorder No Step</button>
    </div>
  ),
}))
vi.mock('../components/Board/DimensionMatrixView', () => ({ default: () => <div data-testid="matrix-view" /> }))
vi.mock('../components/Board/ChildrenModeView', () => ({ default: () => <div data-testid="children-view" /> }))
vi.mock('../components/Board/AddColumnModal', () => ({
  default: () => <div data-testid="add-column-modal" />,
}))
vi.mock('../components/Swimlane/AddSwimlaneModal', () => ({
  default: () => <div data-testid="add-swimlane-modal" />,
}))
// Exposes the deep-link props "Change in board settings" sets (#2931), and returns focus on close as the real
// modal does: ModalWrapper's own focus trap, given BoardView's `restoreFocusTo` (#3492).
vi.mock('../components/Board/BoardSettingsModal', () => ({
  default: function SettingsDouble({ initialTab, initialSetting, onClose, restoreFocusTo }: { initialTab?: string; initialSetting?: string; onClose: () => void; restoreFocusTo?: () => HTMLElement | null }) {
    const ref = React.useRef<HTMLDivElement>(null)
    useFocusTrap(ref, true, restoreFocusTo)
    return (
      <div ref={ref} data-testid="settings-modal" data-initial-tab={initialTab ?? ''} data-initial-setting={initialSetting ?? ''}>
        <button onClick={onClose}>Close settings</button>
      </div>
    )
  },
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
  default: ({ onStepMove, onEntryMove, onCardsUpdated }: { onStepMove?: () => void; onEntryMove?: () => void; onCardsUpdated?: (cards: unknown[]) => void }) => (
    <>
      <button data-testid="bulk-step" onClick={onStepMove}>step</button>
      <button onClick={onEntryMove}>Bulk Entry Move</button>
      <button onClick={() => onCardsUpdated?.([{ id: 500, column: 12, custom_field_values: [{ field_definition: 9, value: 2 }] }])}>Bulk Set Track</button>
    </>
  ),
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
    cards_can_have_children_blocked: false,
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



const SUBS = [{ id: 1, uid: 's1', position: 0, name: 'Ready' }, { id: 2, uid: 's2', position: 1, name: 'Doing' }]
const TRACKS = [{ id: 1, field_id: 9, field_uid: 'f9', name: 'Design', position: 0 }, { id: 2, field_id: 8, field_uid: 'f8', name: 'Legal', position: 1 }]
const col = (id: number, position: number, extra: Partial<Column> = {}): Column => ({
  id, uid: `coluid0000${id}`, name: `Col ${id}`, position, color: '#3B82F6', wip_limit: null, weight_limit: null,
  allow_card_creation: true, is_done: false, policy: null, ...extra,
})
const COLUMNS: Column[] = [col(10, 0), col(11, 1, { name: 'Review', sub_columns: SUBS }), col(12, 2, { name: 'Build', tracks: TRACKS })]
const CARD = { id: 500, column: 11, swimlane: 20, gates_passed: 0, title: 'A card' } as unknown as Card

// #3127's "Moved here" notes come before tips in the one decision, so these tip tests start with both spent
// (movedHereNotes3127 / boardViewMovedHereNotes3127 cover the order between them).
const member = (extra: Partial<User> = {}) => ({ ...fakeUser, dismissed_notices: ['moved_board_actions', 'moved_view'], show_column_rules: null, ...extra }) as unknown as User

function renderBoard(role: BoardFull['current_user_role'], opts: { user?: User | null; onUserUpdated?: (u: User) => void; cards?: Card[] } = {}) {
  mockBoardContextValue = defaultContext({ board: makeBoard({ columns: COLUMNS, current_user_role: role, cards: opts.cards ?? [CARD] }) })
  return render(<BoardView currentUser={opts.user === undefined ? member() : opts.user} onUserUpdated={opts.onUserUpdated} />)
}

describe('BoardView — first-meet tips wiring (#3201)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSearchParams = new URLSearchParams()
    localStorage.clear()
    sessionStorage.clear()
    phone.on = false
  })

  it('maps the board role: members and collaborators get the tip; admins and viewers get none', () => {
    for (const [role, shown] of [['member', true], ['collaborator', true], ['viewer', false], ['admin', false], ['site_admin', false]] as const) {
      const { unmount } = renderBoard(role)
      expect(screen.queryAllByTestId('first-meet-tip').length, role).toBe(shown ? 1 : 0)
      unmount()
      sessionStorage.clear()
    }
  })

  it('dismissing stores it on the account and returns focus to the column name', async () => {
    renderBoard('member')
    const tip = screen.getByTestId('first-meet-tip')
    fireEvent.keyDown(tip, { key: 'Escape' })
    await waitFor(() => expect(mockDismiss).toHaveBeenCalledWith('tip_sub_columns'))
    expect(document.activeElement).toBe(screen.getAllByTestId('column-name').find((el) => el.textContent === 'Review'))
  })

  it('a card-menu move between a stage\'s steps retires the sub-columns tip; a move to another column does not', async () => {
    // One card moves through onMoveCard (#3664); its bulk twin is the next test.
    renderBoard('member')
    await act(async () => { window.dispatchEvent(new CustomEvent('visiban:card-action', { detail: { cardIds: [500], action: 'move', value: 'stop:11:1' } })) })
    await waitFor(() => expect(mockDismiss).toHaveBeenCalledWith('tip_sub_columns'))
    mockDismiss.mockClear()
    await act(async () => { window.dispatchEvent(new CustomEvent('visiban:card-action', { detail: { cardIds: [500], action: 'move', value: 12 } })) })
    expect(mockDismiss).not.toHaveBeenCalled()
    expect(mockMoveCards).not.toHaveBeenCalled()
  })

  it('a card-menu move of several cards between a stage\'s steps retires it too', async () => {
    const other = { ...CARD, id: 501 } as Card
    renderBoard('member', { cards: [CARD, other] })
    mockMoveCards.mockResolvedValueOnce({ done: [CARD, other].map((c) => ({ ...c, gates_passed: 1 })), held: [], failureMessage: null })
    await act(async () => { window.dispatchEvent(new CustomEvent('visiban:card-action', { detail: { cardIds: [500, 501], action: 'move', value: 'stop:11:1' } })) })
    await waitFor(() => expect(mockDismiss).toHaveBeenCalledWith('tip_sub_columns'))
  })

  it('a move between a stage\'s steps through onMoveCard retires the tip; a same-column reorder without a step does not', async () => {
    mockSearchParams = new URLSearchParams('card=500')
    renderBoard('member', { cards: [{ ...CARD, gates_passed: 1 } as Card] })
    // Find the lazy card sheet outside act: inside it React holds the chunk's resolution until act exits (#3374).
    const reorder = await screen.findByText('Reorder No Step')
    await act(async () => { fireEvent.click(reorder) })
    expect(mockDismiss).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(screen.getByText('Step Move')) })
    await waitFor(() => expect(mockDismiss).toHaveBeenCalledWith('tip_sub_columns'))
  })

  it('on a phone only the shown column\'s tip can claim the visit', async () => {
    phone.on = true
    renderBoard('member')
    // Column 10 (first) shows: it has no concept, so no tip, and the sub-columns tip does not claim the slot.
    expect(screen.queryByTestId('first-meet-tip')).toBeNull()
    expect(Object.keys(sessionStorage).filter((k) => sessionStorage.getItem(k)?.includes('tip_sub_columns'))).toEqual([])
  })

  it('on a phone the tip renders under the shown column when that column has the concept', () => {
    phone.on = true
    mockBoardContextValue = defaultContext({ board: makeBoard({ columns: [{ ...COLUMNS[1], position: 0 }, { ...COLUMNS[0], position: 1 }], current_user_role: 'member', cards: [CARD] }) })
    render(<BoardView currentUser={member()} />)
    expect(screen.getByTestId('first-meet-tip').textContent).toContain('Review has steps inside it')
  })

  it('on a phone dismissing the tip returns focus to the shown column\'s tab', async () => {
    phone.on = true
    mockBoardContextValue = defaultContext({ board: makeBoard({ columns: [{ ...COLUMNS[1], position: 0 }, { ...COLUMNS[0], position: 1 }], current_user_role: 'member', cards: [CARD] }) })
    render(<BoardView currentUser={member()} />)
    fireEvent.keyDown(screen.getByTestId('first-meet-tip'), { key: 'Escape' })
    await waitFor(() => expect(mockDismiss).toHaveBeenCalledWith('tip_sub_columns'))
    expect(document.activeElement).toBe(document.querySelector('[role="tab"][data-phone-column="11"]'))
  })
})

describe('BoardView — using tracks or entry requirements retires their tip (#3201)', () => {
  const ENTRY = col(13, 3, { name: 'Ship', entry_enforcement: 'block', entry_requirements: [{ uid: 'r1', field_uid: 'f9', field_set_uid: null, operator: 'gt', operand: '1', position: 0 }] } as Partial<Column>)
  const open = (cardOver: Partial<Card>) => {
    mockSearchParams = new URLSearchParams('card=500')
    mockBoardContextValue = defaultContext({ board: makeBoard({ columns: [...COLUMNS, ENTRY], current_user_role: 'member', cards: [{ ...CARD, ...cardOver } as Card] }) })
    return render(<BoardView currentUser={member()} />)
  }
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    sessionStorage.clear()
    phone.on = false
  })

  it('setting a track on a card in a stage with tracks retires the tracks tip; another edit does not', async () => {
    open({ column: 12, custom_field_values: [] } as Partial<Card>)
    await act(async () => { fireEvent.click(await screen.findByText('Rename')) })
    expect(mockDismiss).not.toHaveBeenCalledWith('tip_tracks')
    await act(async () => { fireEvent.click(screen.getByText('Set Track')) })
    await waitFor(() => expect(mockDismiss).toHaveBeenCalledWith('tip_tracks'))
  })

  it('moving a card into a column with entry requirements retires that tip', async () => {
    open({ column: 10 })
    await act(async () => { fireEvent.click(await screen.findByText('Entry Move')) })
    await waitFor(() => expect(mockDismiss).toHaveBeenCalledWith('tip_entry_requirements'))
  })

  it.each([[[500]], [[500, 501]]])('a card-menu move into a column with entry requirements retires it too (cards %j)', async (cardIds) => {
    const cards = cardIds.map((id) => ({ ...CARD, id, column: 10 }) as Card)
    mockBoardContextValue = defaultContext({ board: makeBoard({ columns: [...COLUMNS, ENTRY], current_user_role: 'member', cards }) })
    render(<BoardView currentUser={member()} />)
    mockMoveCards.mockResolvedValueOnce({ done: cards.map((c) => ({ ...c, column: 13 })), held: [], failureMessage: null })
    await act(async () => { window.dispatchEvent(new CustomEvent('visiban:card-action', { detail: { cardIds, action: 'move', value: 13 } })) })
    await waitFor(() => expect(mockDismiss).toHaveBeenCalledWith('tip_entry_requirements'))
  })
})

describe('BoardView — the other update and move paths retire the tips too (#3201)', () => {
  const ENTRY = col(13, 3, { name: 'Ship', entry_enforcement: 'block', entry_requirements: [{ uid: 'r1', field_uid: 'f9', field_set_uid: null, operator: 'gt', operand: '1', position: 0 }] } as Partial<Column>)
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    sessionStorage.clear()
    phone.on = false
  })

  it('a bulk edit that sets a track value retires the tracks tip', async () => {
    mockBoardContextValue = defaultContext({ board: makeBoard({ columns: [...COLUMNS, ENTRY], current_user_role: 'member', cards: [{ ...CARD, column: 12, custom_field_values: [] } as Card] }) })
    render(<BoardView currentUser={member()} />)
    await act(async () => { fireEvent.click(await screen.findByText('Select 500')) })
    await act(async () => { fireEvent.click(await screen.findByText('Bulk Set Track')) })
    await waitFor(() => expect(mockDismiss).toHaveBeenCalledWith('tip_tracks'))
  })

  it('a selection-toolbar move into a column with entry requirements retires that tip', async () => {
    mockBoardContextValue = defaultContext({ board: makeBoard({ columns: [...COLUMNS, ENTRY], current_user_role: 'member', cards: [{ ...CARD, column: 10 } as Card] }) })
    render(<BoardView currentUser={member()} />)
    await act(async () => { fireEvent.click(await screen.findByText('Select 500')) })
    await act(async () => { fireEvent.click(await screen.findByText('Bulk Entry Move')) })
    await waitFor(() => expect(mockDismiss).toHaveBeenCalledWith('tip_entry_requirements'))
  })

  it('a forced move into a column with entry requirements retires that tip', async () => {
    mockSearchParams = new URLSearchParams('card=500')
    const forceMoveCardTo = vi.fn().mockResolvedValue({ ok: true })
    mockBoardContextValue = defaultContext({ forceMoveCardTo, board: makeBoard({ columns: [...COLUMNS, ENTRY], current_user_role: 'member', cards: [{ ...CARD, column: 10 } as Card] }) })
    render(<BoardView currentUser={member()} />)
    await act(async () => { fireEvent.click(await screen.findByText('Forced Entry Move')) })
    await waitFor(() => expect(mockDismiss).toHaveBeenCalledWith('tip_entry_requirements'))
  })
})

describe('BoardView — the admin upgrade line links (#3201)', () => {
  const STALE = col(14, 4, { name: 'Wait', staleness_source: 'column' } as Partial<Column>)
  beforeEach(() => {
    vi.clearAllMocks()
    mockSearchParams = new URLSearchParams()
    localStorage.clear()
    sessionStorage.clear()
    phone.on = false
    mockBoardContextValue = defaultContext({ board: makeBoard({ columns: [col(10, 0), STALE], current_user_role: 'admin', cards: [] }) })
  })
  const admin = () => ({ ...fakeUser, dismissed_notices: ['moved_board_actions', 'moved_view'] }) as unknown as User

  it('Board settings opens Rules & limits and retires the line', async () => {
    render(<BoardView currentUser={admin()} />)
    const line = screen.getByTestId('upgrade-line')
    expect(line).toHaveTextContent('Members now see column rules only when they apply. Preview as a member, or lock them on in Board settings.')
    await act(async () => { fireEvent.click(within(line).getByRole('button', { name: 'Board settings' })) })
    expect(screen.getByTestId('settings-modal')).toHaveAttribute('data-initial-tab', 'rules')
    await waitFor(() => expect(mockDismiss).toHaveBeenCalledWith('upgrade_line_admin'))
  })

  it('Preview as a member opens the picker and retires the line', async () => {
    render(<BoardView currentUser={admin()} />)
    await act(async () => { fireEvent.click(within(screen.getByTestId('upgrade-line')).getByRole('button', { name: 'Preview as a member' })) })
    await waitFor(() => expect(mockDismiss).toHaveBeenCalledWith('upgrade_line_admin'))
    expect(screen.getByRole('dialog', { name: /Preview as/ })).toBeInTheDocument()
  })
})

// #3317: the one-time "Card marks" note on the View trigger, wired through BoardView's `compactMarksOnScreen`.
describe('BoardView — compact marks note wiring (#3317)', () => {
  const PAST = new Date(Date.now() - 5 * 86_400_000).toISOString().slice(0, 10)
  const OVERDUE = { ...CARD, id: 501, title: 'Late card', due_date: PAST } as unknown as Card
  const viewer = () => member({ dismissed_notices: ['moved_board_actions', 'moved_view', 'upgrade_line', 'upgrade_line_admin'] } as Partial<User>)
  beforeEach(() => {
    vi.clearAllMocks()
    mockSearchParams = new URLSearchParams()
    localStorage.clear()
    sessionStorage.clear()
    phone.on = false
  })

  it('Compact cards with a mark: the note shows on the View trigger, says the owner\'s words and is retired on the account once', async () => {
    localStorage.setItem('user:prefs:card-layout', 'compact')
    renderBoard('viewer', { user: viewer(), cards: [OVERDUE] })
    const note = await screen.findByTestId('moved-here-tip_compact_marks')
    expect(note).toHaveAttribute('role', 'status')
    expect(note).toHaveTextContent('Card marks')
    expect(note).toHaveTextContent('a filled flag is overdue, an outlined flag is due soon, bars are stale, and ⇄ means the card needs a new owner.')
    await waitFor(() => expect(mockDismiss).toHaveBeenCalledWith('tip_compact_marks'))
    expect(mockDismiss).toHaveBeenCalledTimes(1)
  })

  it('no note on Expanded cards, or on Compact cards without a mark', () => {
    renderBoard('viewer', { user: viewer(), cards: [OVERDUE] })
    expect(screen.queryByTestId('moved-here-tip_compact_marks')).toBeNull()
    cleanup()
    localStorage.setItem('user:prefs:card-layout', 'compact')
    renderBoard('viewer', { user: viewer(), cards: [CARD] })
    expect(screen.queryByTestId('moved-here-tip_compact_marks')).toBeNull()
    expect(mockDismiss).not.toHaveBeenCalledWith('tip_compact_marks')
  })

  it('on a phone Compact cards are drawn too, so the note shows and retires the tip (#3331)', async () => {
    phone.on = true
    localStorage.setItem('user:prefs:card-layout', 'compact')
    // Column 10 is the one the phone shows first.
    renderBoard('viewer', { user: viewer(), cards: [{ ...OVERDUE, column: 10 } as Card] })
    const note = await screen.findByTestId('moved-here-tip_compact_marks')
    expect(note).toHaveTextContent('Card marks')
    await waitFor(() => expect(mockDismiss).toHaveBeenCalledWith('tip_compact_marks'))
  })

  it('on a phone a mark in a column that is not shown does not spend the note', async () => {
    phone.on = true
    localStorage.setItem('user:prefs:card-layout', 'compact')
    renderBoard('viewer', { user: viewer(), cards: [{ ...OVERDUE, column: 11 } as Card] })
    await act(async () => { await Promise.resolve() })
    expect(screen.queryByTestId('moved-here-tip_compact_marks')).toBeNull()
    expect(mockDismiss).not.toHaveBeenCalledWith('tip_compact_marks')
  })

  it('on a phone with Expanded cards no note shows', async () => {
    phone.on = true
    renderBoard('viewer', { user: viewer(), cards: [OVERDUE] })
    await act(async () => { await Promise.resolve() })
    expect(screen.queryByTestId('moved-here-tip_compact_marks')).toBeNull()
    expect(mockDismiss).not.toHaveBeenCalledWith('tip_compact_marks')
  })
})

// #3492: who gets the card sheet's child cards pointer, and what its two controls do.
describe('BoardView — child cards pointer (#3492)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSearchParams = new URLSearchParams('card=500')
    localStorage.clear()
    sessionStorage.clear()
    phone.on = false
  })

  const open = async (boardOver: Partial<BoardFull> = {}, user: User | null = member()) => {
    mockBoardContextValue = defaultContext({ board: makeBoard({ columns: COLUMNS, cards: [CARD], ...boardOver }) })
    const view = render(<BoardView currentUser={user} />)
    await screen.findByTestId('card-detail')
    return view
  }

  it('passes the admin flag by role and nothing to those who cannot edit cards', async () => {
    for (const [role, admin] of [['admin', 'true'], ['site_admin', 'true'], ['member', 'false'], ['collaborator', null], ['viewer', null]] as const) {
      const { unmount } = await open({ current_user_role: role })
      expect(screen.queryByTestId('pointer')?.getAttribute('data-admin') ?? null, role).toBe(admin)
      unmount()
    }
  })

  it.each([
    ['child cards are on', { cards_can_have_children: true }, member()],
    ['the flag is absent', { cards_can_have_children: undefined }, member()],
    ['there is no user', {}, null],
    ['the role is absent', { current_user_role: undefined }, member()],
    ['the server sends no dismissed_notices', {}, member({ dismissed_notices: undefined })],
    ['it was dismissed before', {}, member({ dismissed_notices: ['tip_child_cards'] })],
    // #3502: the server refuses for a reason the cards do not show: archived child cards, or another board's default.
    ['the server says the switch would be refused', { cards_can_have_children_blocked: true }, member()],
    ['the server says so to an admin', { cards_can_have_children_blocked: true, current_user_role: 'admin' }, member()],
    ['an older server does not say', { cards_can_have_children_blocked: undefined }, member()],
    // Turning the switch on is refused while any card here is a child of another board's card.
    ['a card on this board is a child', { cards: [CARD, { ...CARD, id: 501, parent: { id: 9, hidden: true } } as unknown as Card] }, member()],
  ])('hides it when %s', async (_why, boardOver, user) => {
    await open(boardOver as Partial<BoardFull>, user)
    expect(screen.queryByTestId('pointer')).toBeNull()
  })

  it('hides it while an admin previews the board as a member', async () => {
    const user = userEvent.setup()
    await open({ current_user_role: 'admin' }, member())
    expect(screen.getByTestId('pointer')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Board actions' }))
    await user.click(screen.getByRole('menuitem', { name: /Preview as a member/ }))
    await user.click(await screen.findByRole('button', { name: /A member with default settings/ }))
    expect(await screen.findByText(/Previewing as a member with default settings/)).toBeInTheDocument()
    expect(screen.queryByTestId('pointer')).toBeNull()
  })

  it('opens Board settings on the switch, and Dismiss retires it once and at once', async () => {
    await open({ current_user_role: 'admin' })
    fireEvent.click(screen.getByRole('button', { name: 'Set up child cards' }))
    const modal = await screen.findByTestId('settings-modal')
    expect(modal).toHaveAttribute('data-initial-tab', 'rules')
    expect(modal).toHaveAttribute('data-initial-setting', 'Cards on this board can have children')
    expect(mockDismiss).not.toHaveBeenCalledWith('tip_child_cards')
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss child cards tip' }))
    expect(screen.queryByTestId('pointer')).toBeNull()
    expect(mockDismiss.mock.calls.filter(([k]) => k === 'tip_child_cards')).toHaveLength(1)
  })

  it('closing Settings focuses the checklist heading when turning the switch on removed the pointer', async () => {
    const user = userEvent.setup()
    const view = await open({ current_user_role: 'admin' })
    await user.click(screen.getByRole('button', { name: 'Set up child cards' }))
    await screen.findByTestId('settings-modal')
    // The save lands: the board says the switch is on, so the pointer that opened Settings is gone.
    mockBoardContextValue = { ...mockBoardContextValue, board: { ...mockBoardContextValue.board!, cards_can_have_children: true } }
    view.rerender(<BoardView currentUser={member()} />)
    expect(screen.queryByTestId('pointer')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Close settings' }))
    expect(screen.queryByTestId('settings-modal')).toBeNull()
    expect(screen.getByRole('button', { name: 'Checklist' })).toHaveFocus()
  })

  it('closing Settings with the switch still off returns focus to the pointer link', async () => {
    const user = userEvent.setup()
    await open({ current_user_role: 'admin' })
    await user.click(screen.getByRole('button', { name: 'Set up child cards' }))
    await user.click(await screen.findByRole('button', { name: 'Close settings' }))
    expect(screen.getByRole('button', { name: 'Set up child cards' })).toHaveFocus()
  })
})

// #3494: the dimensions and child cards tips anchor only where a card draws the concept.
describe('BoardView — dimensions and child cards tips wiring (#3494)', () => {
  const DIMENSION = { id: 9, uid: 'f9', name: 'Security review', field_type: 'dropdown', choices: [], position: 0, show_on_card: true, is_dimension: true }
  const show = (over: Partial<Card>, boardOver: Partial<BoardFull> = {}) => {
    const cardOver = { custom_field_values: [], ...over }
    mockBoardContextValue = defaultContext({ board: makeBoard({ columns: [col(10, 0)], current_user_role: 'member', custom_field_definitions: [DIMENSION] as never, cards: [{ ...CARD, column: 10, ...cardOver } as Card], ...boardOver }) })
    return render(<BoardView currentUser={member()} />)
  }
  beforeEach(() => {
    vi.clearAllMocks()
    mockSearchParams = new URLSearchParams()
    localStorage.clear()
    sessionStorage.clear()
    phone.on = false
  })

  it('a pinned dimension chip brings the dimensions tip', () => {
    show({})
    expect(screen.getByTestId('first-meet-tip')).toHaveTextContent('Cards here show Security review')
  })

  it('a card with children and no pinned dimension brings the child cards tip', () => {
    show({ children_rollup: { visible: true, total: 2, done: 1, doing: 0, todo: 1, blocked: 0, last_moved_at: null } }, { custom_field_definitions: [] })
    expect(screen.getByTestId('first-meet-tip')).toHaveTextContent('have child cards on another board')
  })

  it('compact cards draw neither, so there is no tip', () => {
    localStorage.setItem('user:prefs:card-layout', 'compact')
    show({ children_rollup: { visible: true, total: 2, done: 1, doing: 0, todo: 1, blocked: 0, last_moved_at: null } })
    expect(screen.queryByTestId('first-meet-tip')).toBeNull()
  })

  it('a hidden rollup brings no child cards tip: the viewer gets no done count or Children list', () => {
    show({ children_rollup: { visible: false, total: 2 } }, { custom_field_definitions: [] })
    expect(screen.queryByTestId('first-meet-tip')).toBeNull()
  })

  it('cards in a collapsed swimlane are not drawn, so they bring no tip', () => {
    const lane = { ...makeBoard().swimlanes[0], is_collapsed: true }
    show({ children_rollup: { visible: true, total: 2, done: 1, doing: 0, todo: 1, blocked: 0, last_moved_at: null } }, { swimlanes: [lane] })
    expect(screen.queryByTestId('first-meet-tip')).toBeNull()
  })

  it('cards in a swimlane hidden through View are not drawn, so they bring no tip', () => {
    localStorage.setItem('board:1:view-prefs', JSON.stringify({ hiddenSwimlaneIds: [20] }))
    show({ children_rollup: { visible: true, total: 2, done: 1, doing: 0, todo: 1, blocked: 0, last_moved_at: null } })
    expect(screen.queryByTestId('first-meet-tip')).toBeNull()
  })
})

// #3494: a tip that is not drawn must not be recorded as the visit's message, which would block every other one.
describe('BoardView — no first-meet message is claimed for a tip or note that is not drawn (#3494)', () => {
  const DIMENSION = { id: 9, uid: 'f9', name: 'Security review', field_type: 'dropdown', choices: [], position: 0, show_on_card: true, is_dimension: true }
  const claimed = () => Object.keys(sessionStorage).filter((k) => sessionStorage.getItem(k)?.includes('tip_'))
  const show = (cardOver: Partial<Card>, boardOver: Partial<BoardFull> = {}, columns: Column[] = [col(10, 0)]) => {
    mockBoardContextValue = defaultContext({ board: makeBoard({ columns, current_user_role: 'member', custom_field_definitions: [DIMENSION] as never, cards: [{ ...CARD, column: 10, custom_field_values: [], ...cardOver } as Card], ...boardOver }) })
    return render(<BoardView currentUser={member()} />)
  }
  beforeEach(() => {
    vi.clearAllMocks()
    mockSearchParams = new URLSearchParams()
    localStorage.clear()
    sessionStorage.clear()
    phone.on = false
  })

  const LAYOUTS: [string, string, Partial<BoardFull>][] = [
    ['Matrix', 'layout=matrix', {}],
    ['Children', 'show=children', { cards_can_have_children: true }],
  ]
  const CONCEPTS: [string, Column[], Partial<Card>][] = [
    ['sub-columns', [col(10, 0, { sub_columns: SUBS })], {}],
    ['tracks', [col(10, 0, { tracks: TRACKS })], {}],
    ['dimensions', [col(10, 0)], {}],
    ['child cards', [col(10, 0)], { children_rollup: { visible: true, total: 2, done: 1, doing: 0, todo: 1, blocked: 0, last_moved_at: null } }],
  ]
  for (const [layout, params, boardOver] of LAYOUTS) {
    it.each(CONCEPTS)(`${layout}: the %s tip does not claim the visit`, (_name, columns, cardOver) => {
      mockSearchParams = new URLSearchParams(params)
      show(cardOver, boardOver, columns)
      expect(claimed()).toEqual([])
    })

    it(`${layout}: the Compact marks note does not claim the visit`, () => {
      mockSearchParams = new URLSearchParams(params)
      localStorage.setItem('user:prefs:card-layout', 'compact')
      show({ is_stale: true }, boardOver)
      expect(claimed()).toEqual([])
    })
  }

  it('the same board in Cards view does claim it (control for the cases above)', () => {
    show({}, {}, [col(10, 0, { sub_columns: SUBS })])
    expect(claimed()).toHaveLength(1)
  })

  it('Dense cards draw no chips and no child count, so there is no tip', () => {
    localStorage.setItem('board:1:card-density-override', 'dense')
    show({ children_rollup: { visible: true, total: 2, done: 1, doing: 0, todo: 1, blocked: 0, last_moved_at: null } })
    expect(screen.queryByTestId('first-meet-tip')).toBeNull()
  })

  it('the board\'s dimensions section switched off brings no dimensions tip', () => {
    show({}, { card_sections: { dimensions: false } as never })
    expect(screen.queryByTestId('first-meet-tip')).toBeNull()
  })

  it('a card filtered out of the board brings no tip', () => {
    mockSearchParams = new URLSearchParams('f_blocked=1')
    show({ children_rollup: { visible: true, total: 2, done: 1, doing: 0, todo: 1, blocked: 0, last_moved_at: null } })
    expect(screen.queryByTestId('first-meet-tip')).toBeNull()
  })

  it('changing a check on a card retires the dimensions tip; another edit does not', async () => {
    mockSearchParams = new URLSearchParams('card=500')
    show({})
    await act(async () => { fireEvent.click(await screen.findByText('Rename')) })
    expect(mockDismiss).not.toHaveBeenCalledWith('tip_dimensions')
    await act(async () => { fireEvent.click(screen.getByText('Set Track')) })
    await waitFor(() => expect(mockDismiss).toHaveBeenCalledWith('tip_dimensions'))
  })
})
