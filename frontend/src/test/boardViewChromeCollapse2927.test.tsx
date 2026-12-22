/**
 * BoardView wiring for the collapsing tabs row (#2927): the Board menu that stands in for tier 1, its callbacks,
 * and the keyboard paths (⌘\ and `.`) that expand a collapsed row first. The collapse hook itself is covered by
 * useBoardChromeCollapse.test.ts; here it is a controllable double.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import React from 'react'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ADD_CARD_EVENT } from '../utils/addCardEvent'
import BoardView from '../components/Board/BoardView'
import type { BoardFull, User } from '../types'
import type { BoardContextType } from '../contexts/BoardContext'
import type { CollisionDetection } from '@dnd-kit/core'

let mockSearchParams = new URLSearchParams()
const mockSetSearchParams = vi.fn()

// The latest DndContext onDragStart, so a test can start a drag (mouse or keyboard: both reach BoardView this way).
const dnd = vi.hoisted(() => ({ onDragStart: null as null | ((e: { active: { id: string } }) => void) }))
vi.mock('@dnd-kit/core', () => ({
  DndContext: ({ children, onDragStart }: { children: React.ReactNode; onDragStart: (e: { active: { id: string } }) => void }) => {
    dnd.onDragStart = onDragStart
    return <div>{children}</div>
  },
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

const env = vi.hoisted(() => ({ status: 'connected', stale: false, phone: false }))
vi.mock('../hooks/useBoardSocket', () => ({
  useBoardSocket: () => ({ connected: env.status === 'connected', status: env.status, lastEventAt: null, reconnectAttempt: 0 }),
}))
vi.mock('../hooks/useIsStale', () => ({ useIsStale: () => env.stale }))
vi.mock('../hooks/useBoardLastEvent', () => ({ useBoardLastEventAt: () => null, useIsBoardSocketStale: () => env.stale }))
vi.mock('../hooks/useIsPhoneViewport', () => ({ useIsPhoneViewport: () => env.phone }))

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
  default: () => <div data-testid="analytics-view">Analytics</div>,
}))
// SwimlaneRow double: one cell per column, exposing the same data attributes as BoardCell and
// recording the add-card request the header sends (#2317). A collapsed lane renders no cells.
// `lateCells.on` makes a lane mount its cells one commit after it expands, to exercise the
// requestAnimationFrame fallback in BoardView's pending add-card effect.
const lateCells = vi.hoisted(() => ({ on: false }))
vi.mock('../components/Board/SwimlaneRow', () => ({
  default: function SwimlaneRowDouble({ swimlane, columns, collapsed }: { swimlane: { id: number; name: string }; columns: { id: number }[]; collapsed: boolean }) {
    // While collapsed, arm the delay; on expand the effect below flips it one commit after the
    // parent's effect has already looked for the cells.
    const [ready, setReady] = React.useState(true)
    React.useEffect(() => { setReady(!collapsed || !lateCells.on) }, [collapsed])
    return (
    <div data-testid={`swim-${swimlane.id}`}>
      {!collapsed && ready && columns.map((c) => (
        <div
          key={c.id}
          data-board-cell
          data-column-id={c.id}
          data-swimlane-id={swimlane.id}
          data-testid={`cell-${swimlane.id}-${c.id}`}
          ref={(el) => {
            if (el && !(el as HTMLElement & { _wired?: boolean })._wired) {
              (el as HTMLElement & { _wired?: boolean })._wired = true
              el.addEventListener(ADD_CARD_EVENT, () => el.setAttribute('data-adding', 'true'))
            }
          }}
        />
      ))}
    </div>
    )
  },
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
// A test double that stamps data-tooltip; `realTooltip.on` swaps in the real component for the focus test (#3041).
const realTooltip = vi.hoisted(() => ({ on: false }))
vi.mock('../components/Common/Tooltip', async () => {
  const { default: RealTooltip } = await vi.importActual<typeof import('../components/Common/Tooltip')>('../components/Common/Tooltip')
  return {
    /* eslint-disable-next-line @typescript-eslint/no-explicit-any -- test double for Tooltip's loosely-typed children prop, see Tooltip.tsx */
    default: (props: { content: string; children: React.ReactElement<any>; disabled?: boolean }) =>
      realTooltip.on ? <RealTooltip {...props} /> : React.cloneElement(props.children, { 'data-tooltip': props.content }),
  }
})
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


const LANES = [
  { id: 20, uid: 'laneuid00001', name: 'Web App', contact_email: '', notes: '', position: 0, color: '#3B82F6', is_collapsed: false, created_at: '2026-01-01', wip_limit: null, weight_limit: null, limit_enforcement: null, limit_column_ids: null, health_status: null, effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null },
  { id: 21, uid: 'laneuid00002', name: 'Mobile', contact_email: '', notes: '', position: 1, color: '#10B981', is_collapsed: false, created_at: '2026-01-01', wip_limit: null, weight_limit: null, limit_enforcement: null, limit_column_ids: null, health_status: null, effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null },
]

function setBoard(swimlanes: BoardFull['swimlanes'], overrides: Partial<BoardFull> = {}) {
  mockBoardContextValue = defaultContext({ board: makeBoard({ swimlanes, ...overrides }) })
}

const chrome = vi.hoisted(() => ({
  collapsed: false,
  expand: vi.fn(),
  // The options BoardView passed on its latest render, so the wiring (what freezes, what forces the row open) is asserted.
  last: null as null | { frozen: boolean; forceExpanded: boolean; resetKey: unknown },
}))
vi.mock('../hooks/useBoardChromeCollapse', () => ({
  useBoardChromeCollapse: (opts: { frozen: boolean; forceExpanded: boolean; resetKey: unknown }) => {
    chrome.last = opts
    return { collapsed: chrome.collapsed, expand: chrome.expand }
  },
}))

describe('BoardView — collapsed tabs row (#2927)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSearchParams = new URLSearchParams()
    localStorage.clear()
    sessionStorage.clear()
    chrome.collapsed = true
    chrome.last = null
    env.status = 'connected'
    env.stale = false
    env.phone = false
    setBoard([LANES[0]])
  })
  afterEach(() => { chrome.collapsed = false })

  const openMenu = async () => {
    await userEvent.click(screen.getByRole('button', { name: 'Board menu' }))
    return screen.getByRole('menu')
  }

  it('shows Board ▾ in the toolbar end slot only while collapsed', () => {
    const { unmount } = render(<BoardView />)
    expect(screen.getByRole('button', { name: 'Board menu' })).toBeInTheDocument()
    unmount()
    chrome.collapsed = false
    render(<BoardView />)
    expect(screen.queryByRole('button', { name: 'Board menu' })).not.toBeInTheDocument()
  })

  it('collapsed, Board ▾ takes the tabs\' spot and holds only the tabs and Show board tabs; expanded, + Column ends the row (#3123)', async () => {
    const { unmount } = render(<BoardView />)
    const controls = screen.getByTestId('board-controls')
    // Board ▾ is the row's first control, where the tabs were.
    expect(controls.firstElementChild).toBe(screen.getByTestId('board-toolbar-board-menu'))
    // #975: the tour's first step spotlights the whole toolbar row, so Board ▾ carries no tour marker of its own.
    expect(screen.getByRole('navigation', { name: 'Board toolbar' })).toHaveAttribute('data-tour-step', 'toolbar')
    expect(screen.getByRole('button', { name: 'Add column' })).toBeInTheDocument()
    const menu = await openMenu()
    // No Add column item: + Column stays in the row. (With no page header in this test the board-wide items stay
    // in the menu as a fallback; on a board page they are in the header, see boardToolbarTiers2763.)
    expect(within(menu).queryByRole('menuitem', { name: 'Add column' })).toBeNull()
    expect(within(menu).getByRole('menuitem', { name: 'Show board tabs' })).toBeInTheDocument()
    unmount()
    chrome.collapsed = false
    render(<BoardView />)
    const row = screen.getByTestId('board-controls')
    expect(row.firstElementChild).toBe(screen.getByTestId('board-toolbar'))
    const buttons = within(row).getAllByRole('button')
    const add = screen.getByRole('button', { name: 'Add column' })
    // #3123: a stroke-plus icon, not a text "+", so the visible text is just "Column".
    expect(within(add).getByTestId('add-column-plus').tagName.toLowerCase()).toBe('svg')
    expect(add.textContent).toBe('Column')
    // + Column is the row's last control before the board-wide controls (no page header in this test).
    expect(buttons.indexOf(add)).toBeGreaterThan(buttons.indexOf(within(row).getByRole('button', { name: 'View' })))
    expect(buttons.indexOf(add)).toBeLessThan(buttons.indexOf(within(row).getByRole('button', { name: 'Activity' })))
  })

  it('+ Column is wrapped in the shared Tooltip and carries no native title (#3041)', () => {
    chrome.collapsed = false
    render(<BoardView />)
    const add = screen.getByTestId('toolbar-add-column')
    expect(add).toHaveAttribute('data-tooltip', 'Add column')
    expect(add).not.toHaveAttribute('title')
    expect(add).toHaveAttribute('aria-label', 'Add column')
  })

  it('keyboard focus on + Column shows the real shared tooltip "Add column" (#3041)', async () => {
    chrome.collapsed = false
    realTooltip.on = true
    try {
      render(<BoardView />)
      const add = screen.getByTestId('toolbar-add-column')
      act(() => { add.focus() })
      const tip = await screen.findByRole('tooltip')
      expect(tip).toHaveTextContent('Add column')
      expect(add).toHaveAttribute('aria-describedby', tip.id)
    } finally { realTooltip.on = false }
  })

  it('an admin gets a visible "+ Add swimlane" after the last lane that opens the dialog; a phone gets none here (#3026)', async () => {
    chrome.collapsed = false
    const { unmount } = render(<BoardView />)
    const btn = screen.getByTestId('add-swimlane-after-last')
    expect(btn).toHaveTextContent('Add swimlane')
    expect(btn).not.toHaveAttribute('tabindex', '-1')
    await userEvent.click(btn)
    expect(screen.getByTestId('add-swimlane-modal')).toBeInTheDocument()
    unmount()
    env.phone = true
    render(<BoardView />)
    expect(screen.queryByTestId('add-swimlane-after-last')).not.toBeInTheDocument()
  })

  it('Summary switches the tab and hands focus to the current tab a frame later', async () => {
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { cb(0); return 1 })
    render(<BoardView />)
    const menu = await openMenu()
    await userEvent.click(within(menu).getByRole('menuitemradio', { name: /Summary/ }).closest('[role]') as HTMLElement)
    expect(await screen.findByTestId('summary-view')).toBeInTheDocument()
    expect(raf).toHaveBeenCalled()
    raf.mockRestore()
  })

  it('Activity, Settings and Keyboard shortcuts open their surfaces', async () => {
    render(<BoardView />)
    let menu = await openMenu()
    await userEvent.click(within(menu).getByText('Settings'))
    expect(await screen.findByTestId('settings-modal')).toBeInTheDocument()
    menu = await openMenu()
    await userEvent.click(within(menu).getByText('Keyboard shortcuts'))
    expect(await screen.findByTestId('shortcuts-overlay')).toBeInTheDocument()
    await userEvent.click(screen.getByText('Close Shortcuts'))
    menu = await openMenu()
    await userEvent.click(within(menu).getByText('Activity'))
    expect(await screen.findByTestId('activity-drawer')).toBeInTheDocument()
  })

  describe('what is passed to the hook', () => {
    it('is not frozen or forced open on a connected, fresh Board tab on a desktop', () => {
      render(<BoardView />)
      expect(chrome.last).toMatchObject({ frozen: false, forceExpanded: false })
    })

    it.each([['reconnecting'], ['failed'], ['connecting']])('forces the row open while the socket is %s', (status) => {
      env.status = status
      render(<BoardView />)
      expect(chrome.last?.forceExpanded).toBe(true)
    })

    it('forces the row open while connected but stale', () => {
      env.stale = true
      render(<BoardView />)
      expect(chrome.last?.forceExpanded).toBe(true)
    })

    it('forces the row open on a phone', () => {
      env.phone = true
      render(<BoardView />)
      expect(chrome.last?.forceExpanded).toBe(true)
    })

    it('forces the row open on a non-Board tab', async () => {
      render(<BoardView />)
      const menu = await openMenu()
      await userEvent.click(within(menu).getByRole('menuitemradio', { name: /Summary/ }).closest('[role]') as HTMLElement)
      expect(chrome.last?.forceExpanded).toBe(true)
    })

    // The column and lane exist in makeBoard()'s board; a card id that matches no card leaves activeCard null.
    it.each([['a column', 'col:10'], ['a swimlane', 'swim:20']])('is frozen while %s is dragged', (_label, id) => {
      render(<BoardView />)
      expect(chrome.last?.frozen).toBe(false)
      act(() => dnd.onDragStart?.({ active: { id } }))
      expect(chrome.last?.frozen).toBe(true)
    })

    it('changes the reset key on a tab switch and on a board switch', async () => {
      const { rerender } = render(<BoardView />)
      const onBoard = chrome.last?.resetKey
      const menu = await openMenu()
      await userEvent.click(within(menu).getByRole('menuitemradio', { name: /Summary/ }).closest('[role]') as HTMLElement)
      await screen.findByTestId('summary-view')
      const onSummary = chrome.last?.resetKey
      expect(onSummary).not.toEqual(onBoard)
      setBoard([LANES[0]], { id: 2 })
      rerender(<BoardView />)
      expect(chrome.last?.resetKey).not.toEqual(onSummary)
    })

    it('forces the row open while the Activity drawer is open', async () => {
      render(<BoardView />)
      expect(chrome.last?.forceExpanded).toBe(false)
      const menu = await openMenu()
      await userEvent.click(within(menu).getByText('Activity'))
      await screen.findByTestId('activity-drawer')
      expect(chrome.last?.forceExpanded).toBe(true)
    })
  })

  it('announces a connection change from a live region that has no aria-hidden or inert ancestor, with one region', () => {
    const { rerender } = render(<BoardView />)
    env.status = 'failed'
    rerender(<BoardView />)
    const status = screen.getByText('Offline, real-time updates unavailable')
    expect(status).toHaveAttribute('role', 'status')
    expect(screen.getAllByRole('status', { hidden: true }).filter((el) => el.textContent === 'Offline, real-time updates unavailable')).toHaveLength(1)
    expect(status.closest('[aria-hidden="true"], [inert]')).toBeNull()
  })

  it('Show board tabs expands the row', async () => {
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { cb(0); return 1 })
    render(<BoardView />)
    const menu = await openMenu()
    await userEvent.click(within(menu).getByText('Show board tabs'))
    expect(chrome.expand).toHaveBeenCalledTimes(1)
    raf.mockRestore()
  })

  it('⌘\\ expands the collapsed row before toggling the drawer', () => {
    render(<BoardView />)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: '\\', metaKey: true, bubbles: true }))
    expect(chrome.expand).toHaveBeenCalledTimes(1)
  })

  it('`.` on a collapsed row opens Board actions at once, without expanding: ⋮ is never in the folded tabs (#3122)', async () => {
    render(<BoardView />)
    document.body.focus()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: '.', bubbles: true }))
    expect(chrome.expand).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.getByRole('menu', { name: 'Board actions' })).toBeInTheDocument())
  })

  it('`.` on an expanded row toggles the ⋯ menu at once, without expanding', async () => {
    chrome.collapsed = false
    render(<BoardView />)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: '.', bubbles: true }))
    expect(chrome.expand).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.getAllByRole('menu').length).toBeGreaterThan(0))
  })
})
