// #2711: "Your view" on the real BoardView with a real router: placement, clear and undo, links, focus.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import React from 'react'
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import BoardView from '../components/Board/BoardView'
import { LinkedViewAnnouncer } from '../components/Board/YourViewIndicator'
import type { BoardFull, Card, User } from '../types'
import type { BoardContextType } from '../contexts/BoardContext'
import type { CollisionDetection } from '@dnd-kit/core'
import { ToastProvider } from '../contexts/ToastContext'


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

vi.mock('../components/Board/SummaryView', () => ({
  default: ({ onOpenSwimlane }: { onOpenSwimlane: (id: number) => void }) => <button onClick={() => onOpenSwimlane(20)}>summary row</button>,
}))
vi.mock('../components/Board/AnalyticsView', () => ({
  default: ({ onGoToBoard }: { onGoToBoard: (slice: object) => void }) => (
    <button onClick={() => onGoToBoard({ swimlaneId: 20, labelId: 5, parentId: 77 })}>open on board</button>
  ),
}))
vi.mock('../components/Board/ChildrenModeView', () => ({ default: () => <div data-testid="children-mode-stub" /> }))
vi.mock('../components/Board/DimensionMatrixView', () => ({ default: () => <div data-testid="matrix-stub" /> }))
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
vi.mock('../components/Board/FilterBar', async (orig) => ({
  ...(await orig<typeof import('../components/Board/FilterBar')>()),
  default: () => <div data-testid="filter-bar">FilterBar</div>,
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

function mount(url: string | { pathname: string; search: string; key?: string; state?: unknown }, props: React.ComponentProps<typeof BoardView> = {}) {
  render(<MemoryRouter initialEntries={[url]}><ToastProvider><Probe /><BoardView {...props} /></ToastProvider></MemoryRouter>)
}


const lane = (id: number, name: string) => ({ ...makeBoard().swimlanes[0], id, uid: `laneuid000${id}`, name, position: id })
const LABELS = [{ id: 5, name: 'Bug', color: '#EF4444' }, { id: 9, name: 'Ops', color: '#22C55E' }] as BoardFull['labels']
const twoLanes = { swimlanes: [lane(20, 'Zeta'), lane(21, 'Alpha')], labels: LABELS, cards: [makeCard(301, 10, 20), makeCard(302, 10, 21)] }
const useBoard = (o: Partial<BoardFull> = {}) => { mockBoardContextValue = defaultContext({ board: makeBoard({ ...twoLanes, ...o }) }) }
const params = () => new URLSearchParams(probe.loc.search)
const indicator = () => screen.queryByTestId('your-view')
/** An address with a key of its own: a move inside the app, or a reload after a change. */
const inApp = (search: string, state: unknown = null) => ({ pathname: '/boards/1', search, key: 'k1', state })

describe('Your view on the board (#2711)', () => {
  beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); useBoard() })
  afterEach(() => { Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: undefined }) })

  it('is absent on the shared board, and for lane settings that are not a view', () => {
    mount('/boards/1?f_hide_unmatched=1')
    expect(indicator()).toBeNull()
    expect(screen.getByTestId('lane-order-status-host')).toBeEmptyDOMElement()
  })

  it('sits under the toolbar row, and Clear drops sort, filters and quick filters in one write that Undo restores', async () => {
    mount(inApp('?view=board&lsort=name&lsort_pins=21&f_labels=5&show=overdue&f_hide_unmatched=1'))
    const host = screen.getByTestId('lane-order-status-host')
    expect(within(host).getByRole('group', { name: 'Your view' })).toHaveTextContent('sorted by Name, A to Z +1 · 1 filter · Overdue')
    expect(screen.getByTestId('board-controls')).not.toContainElement(indicator())
    const clear = screen.getByRole('button', { name: 'Clear sort and filters' })
    act(() => { clear.focus(); clear.click() })
    await waitFor(() => expect(indicator()).toBeNull())
    expect(probe.loc.search).toBe('?view=board&f_hide_unmatched=1')
    await waitFor(() => expect(document.querySelector('[data-filters-trigger]')).toHaveFocus())
    expect(await screen.findByText('Sort and filters cleared')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(indicator()).toHaveTextContent('sorted by Name, A to Z +1 · 1 filter · Overdue'))
    expect(Object.fromEntries(params())).toEqual({ view: 'board', lsort: 'name', lsort_pins: '21', f_labels: '5', show: 'overdue', f_hide_unmatched: '1' })
    expect(await screen.findByText('View restored')).toBeInTheDocument()
  })

  it('returns focus to the Lanes trigger when the sort was the only reason', async () => {
    mount(inApp('?lsort=name'))
    const clear = screen.getByRole('button', { name: 'Clear sort' })
    act(() => { clear.focus(); clear.click() })
    await waitFor(() => expect(screen.getByTestId('lanes-menu-trigger')).toHaveFocus())
    expect(params().has('lsort')).toBe(false)
  })

  it('a quick filter turned on after Clear ends the undo run', async () => {
    mount(inApp('?lsort=name'))
    fireEvent.click(screen.getByRole('button', { name: 'Clear sort' }))
    expect(await screen.findByRole('button', { name: 'Undo' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^Overdue/ }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull())
    expect(params().get('show')).toBe('overdue')
  })

  it('Show all cards clears filters and quick filters in one write, keeps the sort, and Undo restores both', async () => {
    mount(inApp('?lsort=name&f_labels=9&show=overdue'))
    fireEvent.click(screen.getByRole('button', { name: 'Show all cards' }))
    await waitFor(() => expect(probe.loc.search).toBe('?lsort=name'))
    expect(indicator()).toHaveTextContent('Your view:sorted by Name, A to Z')
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(Object.fromEntries(params())).toEqual({ lsort: 'name', f_labels: '9', show: 'overdue' }))
    expect(await screen.findByText('Filters restored')).toBeInTheDocument()
  })

  it('shows on a board with one lane, which has no lane order to carry it', () => {
    useBoard({ swimlanes: [lane(20, 'Only')] })
    mount(inApp('?f_labels=5'))
    expect(screen.getByTestId('lane-order-status-host')).toContainElement(indicator())
  })

  it('shows in Matrix without the quick filters it does not draw, and never in Children mode', () => {
    const o = { cards_can_have_children: true, custom_field_definitions: [{ id: 7, uid: 'cfu7', name: 'Review', field_type: 'dropdown', is_dimension: true, choices: [], position: 0 }] as never }
    useBoard(o)
    mount(inApp('?layout=matrix&f_labels=5&show=overdue'))
    expect(screen.getByTestId('matrix-stub')).toBeInTheDocument()
    expect(screen.getByTestId('your-view-reasons').textContent).toBe('1 filter')
  })

  it('is absent in Children mode', () => {
    useBoard({ cards_can_have_children: true })
    mount(inApp('?show=children&f_labels=5&lsort=name'))
    expect(screen.getByTestId('children-mode-stub')).toBeInTheDocument()
    expect(indicator()).toBeNull()
  })

  it('shows nothing for a deleted label or a sort this board cannot use', async () => {
    mount('/boards/1?f_labels=999&lsort=f:77')
    expect(await screen.findByText(/You can't use the field this link sorts by/)).toBeInTheDocument()
    expect(indicator()).toBeNull()
  })

  it('says a link opened it, announces that once, and drops the wording at the first change', async () => {
    mount('/boards/1?lsort=name')
    expect(screen.getByRole('group', { name: 'Opened from a link' })).toHaveTextContent('sorted by Name, A to Z')
    const live = screen.getByTestId('linked-view-announcement')
    expect(live).toBeEmptyDOMElement()
    await waitFor(() => expect(live).toHaveTextContent('Opened from a link. Your view differs from the shared board: sorted by Name, A to Z.'))
    fireEvent.click(screen.getByRole('button', { name: /^Overdue/ }))
    await waitFor(() => expect(screen.getByRole('group', { name: 'Your view' })).toHaveTextContent('sorted by Name, A to Z · Overdue'))
  })

  it('a move inside the app is not a link', () => {
    mount(inApp('?lsort=name', null))
    expect(screen.getByRole('group', { name: 'Your view' })).toBeInTheDocument()
  })

  it('filters kept in this browser are not a link', () => {
    localStorage.setItem('board:1:filters', JSON.stringify({ search: '', assigneeIds: [], labelIds: [5], priorities: [], dueDate: null, customFields: {}, visibleCustomFieldFilterIds: [] }))
    mount('/boards/1')
    expect(screen.getByRole('group', { name: 'Your view' })).toHaveTextContent('1 filter')
  })
})

describe('LinkedViewAnnouncer (#2711)', () => {
  it('announces a second link-opened view once the text has gone empty in between', () => {
    vi.useFakeTimers()
    try {
      const { rerender } = render(<LinkedViewAnnouncer text="" />)
      const region = () => screen.getByTestId('linked-view-announcement')
      rerender(<LinkedViewAnnouncer text="Opened from a link: sorted by A" />)
      act(() => { vi.advanceTimersByTime(150) })
      expect(region()).toHaveTextContent('sorted by A')
      act(() => { vi.advanceTimersByTime(3500) })
      expect(region()).toHaveTextContent('')
      rerender(<LinkedViewAnnouncer text="Opened from a link: sorted by A" />)
      act(() => { vi.advanceTimersByTime(150) })
      expect(region()).toHaveTextContent('')
      rerender(<LinkedViewAnnouncer text="" />)
      rerender(<LinkedViewAnnouncer text="Opened from a link: sorted by B" />)
      act(() => { vi.advanceTimersByTime(150) })
      expect(region()).toHaveTextContent('sorted by B')
    } finally { vi.useRealTimers() }
  })
})

// #3590: the phone and desktop toolbars are different trees, and the status lines must live through the switch.
describe('the status lines under the toolbar when the window crosses 600px (#3590)', () => {
  let phone = false
  const listeners = new Set<() => void>()
  const isPhoneQuery = (q: string) => /^\(max-width: (599|639)px\)$/.test(q)
  const cross = (to: 'phone' | 'desktop') => act(() => { phone = to === 'phone'; [...listeners].forEach((l) => l()) })
  beforeEach(() => {
    vi.clearAllMocks(); localStorage.clear(); useBoard(); listeners.clear(); phone = false
    vi.stubGlobal('matchMedia', (q: string) => ({
      get matches() { return isPhoneQuery(q) && phone }, media: q,
      addEventListener: (_: string, l: () => void) => { listeners.add(l) }, removeEventListener: (_: string, l: () => void) => { listeners.delete(l) },
    }))
  })
  afterEach(() => { vi.unstubAllGlobals() })
  const lanesTrigger = () => screen.getByTestId('lanes-menu-trigger')

  it.each([
    ['Your view', '?lsort=name', undefined, 'Clear sort'],
    ['a notice', '?lsort=f:999', undefined, 'Dismiss'],
    ['Your view on a board with one lane', '?f_labels=5', { swimlanes: [lane(20, 'Only')] }, 'Clear filters'],
  ] as const)('keeps focus on the same button of %s, both ways', (_name, url, board, button) => {
    if (board) useBoard(board as unknown as Partial<BoardFull>)
    mount(inApp(url))
    const el = within(screen.getByTestId('lane-order-status-host')).getByRole('button', { name: button })
    act(() => { el.focus() })
    for (const to of ['phone', 'desktop'] as const) {
      cross(to)
      // The same node: nothing in the line was drawn again, so a live region in it says nothing again.
      expect(within(screen.getByTestId('lane-order-status-host')).getByRole('button', { name: button })).toBe(el)
      expect(el).toHaveFocus()
    }
  })

  it('moves focus to "N more" when narrowing collapses the line, and to the Lanes control when widening removes "N more"', () => {
    mount(inApp('?lsort=f:999&f_labels=5'))
    const lines = [...document.querySelectorAll<HTMLElement>('[data-status-line]')]
    expect(lines).toHaveLength(2)
    const older = lines.find((l) => l.className.includes('max-[599px]:sr-only'))!
    act(() => { older.querySelector('button')!.focus() })
    cross('phone')
    expect(screen.getByRole('button', { name: '1 more status message' })).toHaveFocus()
    cross('desktop')
    expect(lanesTrigger()).toHaveFocus()
  })

  // The media query hides the button before React hears of the new width, so Chrome often blurs it first.
  it('hands focus on, both ways, when the browser dropped it before the layout changed', () => {
    mount(inApp('?lsort=f:999&f_labels=5'))
    const older = document.querySelector<HTMLElement>('[data-status-line][class*="max-[599px]:sr-only"] button')!
    act(() => { older.focus() })
    act(() => { older.blur() }) // jsdom draws nothing, so getClientRects() is empty, as for a hidden button.
    expect(document.body).toHaveFocus()
    cross('phone')
    const more = screen.getByRole('button', { name: '1 more status message' })
    expect(more).toHaveFocus()
    act(() => { more.blur() })
    cross('desktop')
    expect(lanesTrigger()).toHaveFocus()
  })

  it('does not take focus back when the person left a button that is still drawn', () => {
    mount(inApp('?lsort=f:999&f_labels=5'))
    const older = document.querySelector<HTMLElement>('[data-status-line][class*="max-[599px]:sr-only"] button')!
    older.getClientRects = () => [new DOMRect(0, 0, 40, 24)] as unknown as DOMRectList
    act(() => { older.focus() })
    act(() => { older.blur() })
    cross('phone')
    expect(document.body).toHaveFocus()
  })

  it('leaves focus alone when it is not in a status line', () => {
    mount(inApp('?lsort=f:999&f_labels=5'))
    const outside = document.body.appendChild(document.createElement('button'))
    try {
      act(() => { outside.focus() })
      cross('phone')
      expect(outside).toHaveFocus()
      cross('desktop')
      expect(outside).toHaveFocus()
    } finally { outside.remove() }
  })

  it('closes the Lanes sheet and the order sheet in it, and returns focus to the Lanes control', async () => {
    phone = true
    mount(inApp('?lsort=name'))
    fireEvent.click(lanesTrigger())
    fireEvent.click(screen.getByRole('button', { name: /^Sort lanes by: / }))
    expect(screen.getByRole('dialog', { name: 'Lane order' })).toBeInTheDocument()
    cross('desktop')
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect(lanesTrigger()).toHaveFocus())
    expect(lanesTrigger()).toHaveAttribute('aria-expanded', 'false')
  })
})
