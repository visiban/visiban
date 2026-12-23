/**
 * The two-tier board toolbar (#2763): tier 1 (tabs, then Live, Activity, Export, Settings and ⋮) renders on EVERY
 * tab, so the Activity drawer, the Export and Settings modals and the shortcuts overlay it opens are mounted by
 * every tab, not only the Board branch. Mock setup copied from boardViewHistoryRealRouter2763.test.tsx.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import BoardView from '../components/Board/BoardView'
import { getLensConnection } from '../api/gitLens'
import { resetTour } from '../api/auth'
import type { BoardFull, Card, User } from '../types'
import type { BoardContextType } from '../contexts/BoardContext'
import type { CollisionDetection } from '@dnd-kit/core'

// #3122: Export and Settings live in Board actions ⋮ (the header row on a board page; the toolbar row here).
import { BoardHeaderSlotContext } from '../components/Board/boardHeaderSlot'
function clickBoardAction(name: RegExp) {
  fireEvent.click(screen.getByRole('button', { name: 'Board actions' }))
  fireEvent.click(screen.getByRole('menuitem', { name }))
}


const phone = vi.hoisted(() => ({ on: false }))
vi.mock('../hooks/useIsPhoneViewport', () => ({ useIsPhoneViewport: () => phone.on }))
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
  exportBoardJson: vi.fn(),
}))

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
vi.mock('../components/Board/BoardExportModal', () => ({
  default: ({ onClose }: { onClose: () => void }) => <div data-testid="export-modal"><button onClick={onClose}>Close Export</button></div>,
}))
vi.mock('../components/Board/BoardSettingsModal', () => ({
  default: ({ onShowChildCards }: { onShowChildCards: () => void }) => (
    <div data-testid="settings-modal"><button onClick={onShowChildCards}>Show child cards</button></div>
  ),
}))
vi.mock('../components/Board/FilterBar', () => ({
  default: () => <div data-testid="filter-bar">FilterBar</div>,
  EMPTY_FILTER: { search: '', assigneeIds: [], labelIds: [], priorities: [], dueDate: null, customFields: {}, visibleCustomFieldFilterIds: [] },
  countActiveFilters: () => 0,
  isCustomFieldFilterActive: () => false,
}))
vi.mock('../components/Board/KeyboardShortcutsOverlay', () => ({
  default: ({ onClose, onRestartTour }: { onClose: () => void; onRestartTour?: () => void }) => (
    <div data-testid="shortcuts-overlay"><button onClick={onClose}>Close Shortcuts</button><button onClick={onRestartTour}>Restart tour</button></div>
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
vi.mock('../api/auth', async (orig) => ({ ...(await orig<typeof import('../api/auth')>()), resetTour: vi.fn(() => Promise.resolve()) }))
vi.mock('../components/Board/Lens/LensView', () => ({
  default: () => <div data-testid="lens-view">Lens</div>,
}))
vi.mock('../components/Board/ChildrenModeView', () => ({
  default: () => <div data-testid="children-mode-stub">Children</div>,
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

const TABS = ['board', 'summary', 'analytics', 'history'] as const
const urlFor = (tab: (typeof TABS)[number]) => (tab === 'board' ? '/boards/1' : `/boards/1?view=${tab}`)

describe('tier 1 opens its drawer, modals and overlay from every tab (#2763)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    mockBoardContextValue = defaultContext({ board: makeBoard({ cards: [makeCard(301, 10, 20)] }) })
  })

  for (const tab of TABS) {
    it(`on ${tab}: Activity opens the drawer, and its Full history button opens the history view`, async () => {
      mount(urlFor(tab))
      fireEvent.click(screen.getByRole('button', { name: 'Activity' }))
      expect(await screen.findByTestId('activity-drawer')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: /Full history/ }))
      expect(new URLSearchParams(probe.loc.search).get('view')).toBe('history')
    })

    it(`on ${tab}: Export opens the export modal`, () => {
      mount(urlFor(tab))
      clickBoardAction(/^Export board/)
      expect(screen.getByTestId('export-modal')).toBeInTheDocument()
    })

    it(`on ${tab}: Settings opens board settings`, async () => {
      mount(urlFor(tab))
      clickBoardAction(/^Board settings/)
      expect((await screen.findByTestId('settings-modal'))).toBeInTheDocument()
    })

    it(`on ${tab}: ⋮ → Keyboard shortcuts opens the overlay`, () => {
      mount(urlFor(tab))
      fireEvent.click(screen.getByRole('button', { name: 'Board actions' }))
      fireEvent.click(screen.getByRole('menuitem', { name: /Keyboard shortcuts/ }))
      expect(screen.getByTestId('shortcuts-overlay')).toBeInTheDocument()
    })

    it(`on ${tab}: ⌘\\ toggles the drawer`, async () => {
      mount(urlFor(tab))
      fireEvent.keyDown(document, { key: '\\', metaKey: true })
      expect(await screen.findByTestId('activity-drawer')).toBeInTheDocument()
    })
  }

  it('in Children mode: Activity opens the drawer beside the Children view', async () => {
    mockBoardContextValue = defaultContext({ board: makeBoard({ cards_can_have_children: true }) })
    mount('/boards/1?show=children')
    expect(screen.getByTestId('children-mode-stub')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Activity' }))
    expect(await screen.findByTestId('activity-drawer')).toBeInTheDocument()
    expect(screen.getByTestId('children-mode-stub')).toBeInTheDocument()
  })

  it('on lens: tier 1 renders (tabs and board actions), tier 2 does not', async () => {
    vi.mocked(getLensConnection).mockResolvedValue({
      id: 1, provider: 'gitlab', repo_slug: 'a/b', column_dim: 'status', swimlane_dim: 'milestone', created_by: fakeUser, created_at: '', updated_at: '',
    })
    // No ?view=: a board with a lens connection opens on Lens.
    mount('/boards/1', { currentUser: { ...fakeUser, git_lens_enabled: true } })
    expect(await screen.findByTestId('lens-view')).toBeInTheDocument()
    const tierOne = screen.getByTestId('board-toolbar')
    expect(within(tierOne).getByRole('button', { name: 'Lens' })).toHaveAttribute('aria-current', 'page')
    for (const name of ['Activity', 'Board actions']) {
      expect(within(tierOne).getByRole('button', { name })).toBeInTheDocument()
    }
    expect(within(tierOne).queryByRole('button', { name: 'Export' })).toBeNull()
    expect(screen.queryByTestId('board-controls')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Activity' }))
    expect(await screen.findByTestId('activity-drawer')).toBeInTheDocument()
  })

  it('a viewer sees neither Export (export_min_role admin) nor Settings on any tab', () => {
    mockBoardContextValue = defaultContext({ board: makeBoard({ current_user_role: 'viewer', export_min_role: 'admin' }) })
    for (const tab of TABS) {
      const { unmount } = render(<MemoryRouter initialEntries={[urlFor(tab)]}><BoardView /></MemoryRouter>)
      expect(screen.getByRole('button', { name: 'Activity' })).toBeInTheDocument()
      // #3122: Export and Settings are Board actions menu items, so open it first.
      fireEvent.click(screen.getByRole('button', { name: 'Board actions' }))
      expect(screen.getByRole('menuitem', { name: /Keyboard shortcuts/ })).toBeInTheDocument()
      expect(screen.queryByRole('menuitem', { name: /^Export board/ })).not.toBeInTheDocument()
      expect(screen.queryByRole('menuitem', { name: /^Board settings/ })).not.toBeInTheDocument()
      unmount()
    }
  })
})

describe('leaving a tab from an overlay or drawer (#2763)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    mockBoardContextValue = defaultContext({ board: makeBoard() })
  })

  for (const tab of ['board', 'history'] as const) {
    it(`from ${tab}: the drawer's Full history button closes the drawer`, async () => {
      mount(urlFor(tab))
      fireEvent.click(screen.getByRole('button', { name: 'Activity' }))
      await screen.findByTestId('activity-drawer')
      fireEvent.click(screen.getByRole('button', { name: /Full history/ }))
      expect(screen.queryByTestId('activity-drawer')).toBeNull()
      expect(new URLSearchParams(probe.loc.search).get('view')).toBe('history')
    })
  }

  it('the H key closes the drawer on the way to Full history', async () => {
    mount('/boards/1')
    fireEvent.click(screen.getByRole('button', { name: 'Activity' }))
    await screen.findByTestId('activity-drawer')
    fireEvent.keyDown(document, { key: 'h' })
    expect(new URLSearchParams(probe.loc.search).get('view')).toBe('history')
    expect(screen.queryByTestId('activity-drawer')).toBeNull()
  })

  for (const tab of ['summary', 'analytics', 'history'] as const) {
    it(`from ${tab}: Settings' show-child-cards action switches to Board with the filter in one URL`, () => {
      mount(urlFor(tab))
      clickBoardAction(/^Board settings/)
      fireEvent.click(screen.getByRole('button', { name: 'Show child cards' }))
      const params = new URLSearchParams(probe.loc.search)
      expect(params.get('view')).toBe('board')
      expect(params.get('f_parent')).toBe('any')
    })

    it(`from ${tab}: Restart tour switches to Board, where the tour mounts`, async () => {
      mount(urlFor(tab), { currentUser: fakeUser })
      fireEvent.click(screen.getByRole('button', { name: 'Board actions' }))
      fireEvent.click(screen.getByRole('menuitem', { name: /Keyboard shortcuts/ }))
      fireEvent.click(screen.getByRole('button', { name: 'Restart tour' }))
      await waitFor(() => expect(new URLSearchParams(probe.loc.search).get('view')).toBe('board'))
      expect(resetTour).toHaveBeenCalled()
    })
  }
})

describe('the two tiers (#2763)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    mockBoardContextValue = defaultContext({ board: makeBoard() })
    phone.on = false
  })

  it('board-actions reads Live, Activity, then Board actions ⋮; with no page header it ends the toolbar row (#3122)', () => {
    mount('/boards/1')
    const actions = screen.getByTestId('board-actions')
    const names = [...actions.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') || b.textContent?.trim())
    const order = ['Activity', 'Board actions'].map((n) => names.findIndex((x) => x?.startsWith(n)))
    expect(order.every((i) => i >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(names.some((n) => n === 'Export' || n === 'Settings')).toBe(false)
    const status = actions.querySelector('[data-testid="connection-status"]')!
    expect(status).not.toBeNull()
    expect(status.compareDocumentPosition(screen.getByRole('button', { name: 'Activity' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByTestId('board-controls').contains(actions)).toBe(true)
  })

  it('on a board page the board-wide controls are portaled into the header slot, on every tab (#3122)', () => {
    for (const url of ['/boards/1', '/boards/1?view=summary']) {
      const slot = document.createElement('div')
      document.body.appendChild(slot)
      const { unmount } = render(<MemoryRouter initialEntries={[url]}><BoardHeaderSlotContext.Provider value={slot}><BoardView /></BoardHeaderSlotContext.Provider></MemoryRouter>)
      const actions = within(slot).getByTestId('board-actions')
      expect(within(actions).getByRole('button', { name: 'Activity' })).toBeInTheDocument()
      expect(within(actions).getByRole('button', { name: 'Board actions' })).toBeInTheDocument()
      expect(within(screen.getByRole('navigation', { name: 'Board toolbar' })).queryByTestId('board-actions')).toBeNull()
      unmount()
      slot.remove()
    }
  })

  it('on a phone the board-wide controls go to the header slot too, for its two-line header (#3126)', () => {
    phone.on = true
    const slot = document.createElement('div')
    document.body.appendChild(slot)
    render(<MemoryRouter initialEntries={['/boards/1']}><BoardHeaderSlotContext.Provider value={slot}><BoardView /></BoardHeaderSlotContext.Provider></MemoryRouter>)
    // #3126 supersedes #3122's phone rule: Live, Activity and ⋮ sit on the header's lines, not in the toolbar row.
    expect(within(slot).getByTestId('board-actions')).toBeInTheDocument()
    expect(within(screen.getByTestId('board-toolbar')).queryByTestId('board-actions')).toBeNull()
    slot.remove()
    phone.on = false
  })

  it('Activity is borderless; Filters and View stay bordered in the toolbar row', () => {
    mount('/boards/1')
    expect(screen.getByRole('button', { name: 'Activity' }).className).not.toMatch(/(^|\s)border(\s|$)/)
    // #3043: 44px on a coarse pointer at every width.
    expect(screen.getByRole('button', { name: 'Activity' }).className).toContain('[@media(pointer:coarse)]:min-h-11')
    expect(screen.getByRole('button', { name: 'Board actions' }).className).toContain('[@media(pointer:coarse)]:min-h-11')
    const tier2 = screen.getByTestId('board-controls')
    expect(within(tier2).getByRole('button', { name: /^Filters/ })).toBeInTheDocument()
    expect(within(tier2).getByRole('button', { name: 'View' })).toBeInTheDocument()
    expect(within(screen.getByTestId('board-toolbar')).queryByRole('button', { name: /^Filters/ })).toBeNull()
  })


  for (const tab of ['summary', 'analytics', 'history'] as const) {
    it(`tier 2 does not render on ${tab}, and tier 1 does`, () => {
      mount(`/boards/1?view=${tab}`)
      expect(screen.queryByTestId('board-controls')).toBeNull()
      expect(screen.getByTestId('board-actions')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /^Filters/ })).toBeNull()
    })
  }

  // Owner decision on #2763: on a phone Summary and Analytics draw no tier-1 buttons, as on main.
  for (const tab of ['summary', 'analytics'] as const) {
    it(`on a phone, ${tab} keeps the tab strip alone: no tier-1 buttons`, () => {
      phone.on = true
      mount(`/boards/1?view=${tab}`)
      expect(screen.getByTestId('board-toolbar')).toBeInTheDocument()
      expect(screen.queryByTestId('board-actions')).toBeNull()
      for (const name of ['Activity', 'Export', 'Settings', 'Board actions']) {
        expect(screen.queryByRole('button', { name })).toBeNull()
      }
    })
  }

  it('on a phone, history keeps tier 1', () => {
    phone.on = true
    mount('/boards/1?view=history')
    expect(screen.getByTestId('board-actions')).toBeInTheDocument()
  })
})

// #2907: a phone toolbar draws neither Export nor Settings (offline at 320px they left the tab strip 0px wide), so
// the ⋮ menu holds them; a desktop keeps the labeled buttons and the menu keeps only what the toolbar lacks.
describe('phone overflow menu holds what the toolbar does not show (#2907)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    mockBoardContextValue = defaultContext({ board: makeBoard() })
    phone.on = true
  })
  afterEach(() => { phone.on = false })

  const openMenu = () => fireEvent.click(screen.getByRole('button', { name: 'Board actions' }))

  it('an admin who can export gets Export board and Board settings in the menu, none in the toolbar', () => {
    mount('/boards/1')
    expect(within(screen.getByTestId('board-toolbar')).queryByRole('button', { name: 'Export' })).toBeNull()
    expect(within(screen.getByTestId('board-toolbar')).queryByRole('button', { name: 'Settings' })).toBeNull()
    openMenu()
    const names = screen.getAllByRole('menuitem').map((m) => m.textContent)
    expect(names.findIndex((n) => n?.startsWith('Export board'))).toBeGreaterThan(-1)
    expect(names.findIndex((n) => n?.startsWith('Board settings'))).toBeGreaterThan(-1)
    fireEvent.click(screen.getByRole('menuitem', { name: /Export board/ }))
    expect(screen.getByTestId('export-modal')).toBeInTheDocument()
  })

  it('Board settings from the menu opens board settings', () => {
    mount('/boards/1')
    openMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: /Board settings/ }))
    expect(screen.getByTestId('settings-modal')).toBeInTheDocument()
  })

  it('a viewer who cannot export gets neither item: the menu keeps Full history and shortcuts only', () => {
    mockBoardContextValue = defaultContext({ board: makeBoard({ current_user_role: 'viewer', export_min_role: 'admin' }) })
    mount('/boards/1')
    openMenu()
    expect(screen.queryByRole('menuitem', { name: /Export board/ })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: /Board settings/ })).toBeNull()
    expect(screen.getByRole('menuitem', { name: /Full history/ })).toBeInTheDocument()
  })

  it('a desktop draws no Export or Settings button; the menu holds them, as on a phone (#3122)', () => {
    phone.on = false
    mount('/boards/1')
    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Settings' })).toBeNull()
    openMenu()
    expect(screen.getByRole('menuitem', { name: /Export board/ })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: /Board settings/ })).toBeInTheDocument()
  })
})
