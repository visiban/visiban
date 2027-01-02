/**
 * Board presets in the board view (#1146): the toolbar picker, `?preset=` links,
 * the board default, Modified / Reset / Undo, and the `classic` id resolving to
 * the redesigned board (#2279).
 *
 * Unlike the other BoardView suites this one renders the real grid (SwimlaneRow,
 * BoardCell, CardItem), because "classic shows the redesigned board" is about what
 * the card face renders, and a double that only echoes props could not see it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ToastProvider } from '../contexts/ToastContext'
import React from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import BoardView from '../components/Board/BoardView'
import type { BoardFull, Card, User, CustomFieldDefinition } from '../types'
import type { BoardContextType } from '../contexts/BoardContext'
import type { CollisionDetection } from '@dnd-kit/core'

const DENSITY_KEY = 'board:1:card-density-override'
const OVERLAY_KEY = 'board:1:grid-overlay'
const MARKER_KEY = 'board:1:preset'

let mockSearchParams = new URLSearchParams()
// Every URL the board was given, so a test can read the latest `?preset=`.
const urlHistory: URLSearchParams[] = []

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
vi.mock('../contexts/BoardContext', () => ({
  useBoardContext: () => mockBoardContextValue,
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
// Fixtures — fixed dates and a pinned clock, so the card face is deterministic.
// ---------------------------------------------------------------------------

const NOW = new Date('2026-06-15T12:00:00Z')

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

const CARDS: Card[] = [
  makeCard(1, { assignee: fakeUser, weight: 5, attachment_count: 2, checklist_total: 3, checklist_done: 1, due_date: '2026-07-30', priority: 'high' }),
  makeCard(2, { due_date: '2026-06-16', labels: [{ id: 1, uid: 'labeluid0001', name: 'Bug', color: '#ef4444' }, { id: 2, uid: 'labeluid0002', name: 'UI', color: '#3b82f6' }, { id: 3, uid: 'labeluid0003', name: 'Ops', color: '#10b981' }] }),
  makeCard(3, { column: 11, description: 'Has a description', priority: 'low' }),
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

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * The board grid's markup: everything the cards and cells render, no toolbar.
 * React `useId` values depend on how many components mounted before in the test
 * process, so they are normalized; nothing else is.
 */
function gridHtml(): string {
  // Attribute order follows when an attribute was first set (a title that appears after the
  // density settles lands last), so normalize it: only the attribute values matter here.
  const root = screen.getByRole('region', { name: 'Board' }).cloneNode(true) as HTMLElement
  for (const el of [root, ...Array.from(root.querySelectorAll('*'))]) {
    const attrs = Array.from(el.attributes).map((a) => [a.name, a.value] as const).sort(([a], [b]) => a.localeCompare(b))
    for (const [n] of attrs) el.removeAttribute(n)
    for (const [n, v] of attrs) el.setAttribute(n, v)
  }
  return root.innerHTML.replace(/_r_[0-9a-z]+_/g, '_r_ID_')
}

function renderBoard(board: BoardFull = makeBoard(), search = '', currentUser: User | null = null) {
  mockSearchParams = new URLSearchParams(search)
  mockBoardContextValue = context(board)
  return render(<ToastProvider><BoardView currentUser={currentUser} /></ToastProvider>)
}

// The Preset picker lives in the View menu (#2269): open it on first use.
function openViewMenu() {
  if (!screen.queryByTestId('view-menu-panel')) {
    fireEvent.click(screen.getByRole('button', { name: 'View' }))
  }
}

function presetTrigger(): HTMLElement {
  openViewMenu()
  return screen.getByRole('button', { name: /(^|, )Preset$/ })
}

function latestPresetParam(): string | null {
  const last = urlHistory[urlHistory.length - 1]
  return last ? last.get('preset') : mockSearchParams.get('preset')
}

async function choosePreset(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(presetTrigger())
  await user.click(screen.getByRole('menuitemradio', { name: (accessibleName) => accessibleName.startsWith(name) }))
}

async function chooseOverlay(user: ReturnType<typeof userEvent.setup>, name: string) {
  openViewMenu()
  await user.click(screen.getByRole('button', { name: /, Overlay$/ }))
  await user.click(screen.getByRole('menuitem', { name }))
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

// #3285: the Matrix layout is offered only on a board with a dimension field.
const MATRIX_DIM_3285 = { id: 7, uid: 'cfu7', name: 'Security review', field_type: 'dropdown', is_dimension: true, choices: ['Passed'], position: 0, show_on_card: false, is_required: false, help_text: '', choice_colors: {}, created_at: '2026-01-01T00:00:00Z' }

describe('BoardView — board presets (#1146)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true })
    vi.setSystemTime(NOW)
    localStorage.clear()
    urlHistory.length = 0
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  describe('the classic id resolves to the redesigned board (#2279)', () => {
    // There is no Classic rendering: the id stays accepted in links and Board.default_preset,
    // and the board it names is the same grid a board with no preset renders. The per-density
    // visual baseline is the Playwright screenshot spec (e2e/board-redesign.spec.ts).
    for (const card_density of ['comfortable', 'standard', 'dense'] as const) {
      it(`a ?preset=classic link on a ${card_density} board renders the same grid as no preset`, () => {
        const { unmount } = renderBoard(makeBoard({ card_density }))
        const baseline = gridHtml()
        unmount()

        // A member who had personal settings opens a link naming classic.
        localStorage.setItem(DENSITY_KEY, card_density === 'dense' ? 'comfortable' : 'dense')
        localStorage.setItem(OVERLAY_KEY, 'card-count')
        renderBoard(makeBoard({ card_density }), 'preset=classic')
        expect(gridHtml()).toBe(baseline)
      })
    }

    it('a link naming classic loads without error and shows the redesigned card face', () => {
      renderBoard(makeBoard({ card_density: 'standard' }), 'preset=classic')
      expect(presetTrigger()).toHaveAccessibleName('Classic, Preset')
      const badge = screen.getAllByTitle('Due 2026-06-16')[0]
      expect(badge.textContent).toBe('Due tomorrow')
      expect(badge.textContent).not.toContain('⏱')
      expect(badge.querySelector('svg[data-testid="urgency-glyph-due-soon-flag"]')).not.toBeNull()
    })

    it('a board whose default preset is classic loads and shows the redesigned card face', () => {
      renderBoard(makeBoard({ card_density: 'standard', default_preset: 'classic' }))
      expect(presetTrigger()).toHaveAccessibleName('Classic, Preset')
      expect(screen.getAllByTitle('Due 2026-06-16')[0].querySelector('svg[data-testid="urgency-glyph-due-soon-flag"]')).not.toBeNull()
    })

    // #2271: the swimlane band shows the first two lane fields at every density and
    // folds the rest behind "Show N more" (#2658: a board with no tiers set derives them), for every preset (the redesign replaces the grid for every
    // preset, so the old #1417 density-following chip cap no longer exists).
    describe('swimlane band fields (#2271)', () => {
      const defs = Array.from({ length: 6 }, (_, i) => ({
        id: i + 1, uid: `sfuid00000${i + 1}`, name: `Pin${i + 1}`, field_type: 'text' as const, choices: [], position: i,
        show_on_row: true, threshold_direction: '' as const, threshold_warn: null, threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, is_admin_only: false, is_required: false, help_text: '',
        number_prefix: '', number_suffix: '', number_decimals: null, number_style: 'plain' as const, choice_colors: {}, created_at: '2026-01-01',
      }))
      const pinnedBoard = (card_density: 'comfortable' | 'standard' | 'dense') => {
        const base = makeBoard({ card_density })
        return makeBoard({
          card_density,
          swimlane_custom_field_definitions: defs,
          swimlanes: [{ ...base.swimlanes[0], custom_field_values: defs.map((d) => ({ field_definition: d.id, value: `val${d.id}` })) }],
        })
      }
      it.each(['comfortable', 'standard', 'dense'] as const)('Classic %s shows Band fields inline on the lane band (#2940)', (card_density) => {
        renderBoard(pinnedBoard(card_density), 'preset=classic')
        expect(within(screen.getByTestId('swimlane-band-fields')).queryAllByText(/^val\d$/)).toHaveLength(2)
      })
    })

    // #1122: threshold marks render under every preset, classic included, so a mark's
    // meaning never depends on the viewer's preset.
    it('renders custom-field threshold marks under classic (#1122)', () => {
      const spend: CustomFieldDefinition = {
        id: 77, uid: 'cfuid077', name: 'Spend', field_type: 'number', choices: [], position: 0,
        show_on_card: true, is_required: false, help_text: '', number_prefix: '', number_suffix: '',
        number_decimals: null, number_style: 'plain' as const, choice_colors: {}, threshold_direction: 'above', threshold_warn: 5,
        threshold_alert: 8, threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, created_at: '',
      }
      const marked = makeCard(901, { custom_field_values: [{ field_definition: 77, value: '9' }] })
      renderBoard(makeBoard({ custom_field_definitions: [spend], cards: [marked] }), 'preset=classic')
      const chip = document.querySelector('[data-threshold-level="alert"]')
      expect(chip).not.toBeNull()
      expect(chip!.querySelector('svg[data-threshold-mark="alert"]')).not.toBeNull()
    })

    it('is sensitive: Default renders a different grid on a comfortable board', () => {
      const { unmount } = renderBoard()
      const baseline = gridHtml()
      unmount()
      renderBoard(makeBoard(), 'preset=default')
      expect(gridHtml()).not.toBe(baseline)
    })

    it('the urgency face is the redesigned one under Default and under no preset', () => {
      const badge = () => screen.getAllByTitle('Due 2026-06-16')[0]
      for (const search of ['', 'preset=default']) {
        const { unmount } = renderBoard(makeBoard({ card_density: 'standard' }), search)
        expect(badge().textContent, search || 'no preset').toBe('Due tomorrow')
        expect(badge().className).toContain('text-fg-secondary')
        expect(badge().querySelector('svg[data-testid="urgency-glyph-due-soon-flag"]')).not.toBeNull()
        unmount()
        localStorage.clear()
      }
    })

    it('a board with no default and no link writes nothing and shows the trigger at rest', () => {
      renderBoard()
      expect(presetTrigger()).toHaveAccessibleName('Preset')
      expect(presetTrigger()).toHaveTextContent(/^Preset$/)
      expect(localStorage.getItem(DENSITY_KEY)).toBeNull()
      expect(localStorage.getItem(OVERLAY_KEY)).toBeNull()
    })
  })

  describe('picker', () => {
    it('lists Classic and Default with their summaries, and tags the board default', async () => {
      const user = userEvent.setup()
      renderBoard(makeBoard({ default_preset: 'default' }))
      await user.click(presetTrigger())
      const items = screen.getAllByRole('menuitemradio').map((i) => i.textContent)
      expect(items).toEqual([
        'ClassicBoard density · No overlay',
        'DefaultBoard default · Standard density · No overlay',
      ])
      // The active preset is exposed to assistive tech, not color-only.
      expect(screen.getByRole('menuitemradio', { name: /^Default/ })).toHaveAttribute('aria-checked', 'true')
      expect(screen.getByRole('menuitemradio', { name: /^Classic/ })).toHaveAttribute('aria-checked', 'false')
    })

    it('offers the notice Undo as a menu action, for keyboard users', async () => {
      const user = userEvent.setup()
      renderBoard()
      await choosePreset(user, 'Default')
      await user.click(presetTrigger())
      await user.click(screen.getByRole('menuitem', { name: 'Undo: Applied \u201cDefault\u201d' }))
      expect(localStorage.getItem(DENSITY_KEY)).toBeNull()
      expect(presetTrigger()).toHaveAccessibleName('Preset')
      expect(screen.queryByTestId('preset-notice')).not.toBeInTheDocument()
      // Gone from the menu once the notice is.
      await user.click(presetTrigger())
      expect(screen.queryByRole('menuitem', { name: /^Undo/ })).not.toBeInTheDocument()
    })

    it('returns focus to the picker after Undo or dismiss in the notice', async () => {
      const user = userEvent.setup()
      renderBoard()
      await choosePreset(user, 'Default')
      await user.click(within(screen.getByTestId('preset-notice')).getByRole('button', { name: 'Undo' }))
      // The picker lives in the View menu (#2269), so focus returns to its button.
      expect(screen.getByRole('button', { name: 'View' })).toHaveFocus()
      await choosePreset(user, 'Classic')
      await user.click(screen.getByRole('button', { name: 'Dismiss notification' }))
      expect(screen.getByRole('button', { name: 'View' })).toHaveFocus()
    })

    it('returns focus to the View button on phones, where View is its own labeled button (#2344, #3126)', async () => {
      const user = userEvent.setup()
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: vi.fn((q: string) => ({ matches: /max-width: (599|639)px/.test(q), addEventListener: vi.fn(), removeEventListener: vi.fn() })),
      })
      try {
        renderBoard()
        await choosePreset(user, 'Default')
        await user.click(within(screen.getByTestId('preset-notice')).getByRole('button', { name: 'Undo' }))
        expect(screen.getByTestId('view-menu-trigger')).toHaveFocus()
        await choosePreset(user, 'Classic')
        await user.click(screen.getByRole('button', { name: 'Dismiss notification' }))
        expect(screen.getByTestId('view-menu-trigger')).toHaveFocus()
      } finally {
        Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: undefined })
      }
    })

    it('describes the menu with what changed', async () => {
      const user = userEvent.setup()
      renderBoard()
      await choosePreset(user, 'Default')
      await chooseOverlay(user, 'Card count')
      await user.click(presetTrigger())
      expect(screen.getByRole('menu')).toHaveAccessibleDescription(/Modified from \u201cDefault\u201d.*Overlay: Card count/)
    })

    it('applying a preset writes the per-user keys, sets ?preset=, and offers Undo', async () => {
      const user = userEvent.setup()
      renderBoard()
      await choosePreset(user, 'Default')
      expect(localStorage.getItem(DENSITY_KEY)).toBe('standard')
      expect(localStorage.getItem(OVERLAY_KEY)).toBe('none')
      expect(latestPresetParam()).toBe('default')
      expect(presetTrigger()).toHaveAccessibleName('Default, Preset')
      const notice = screen.getByTestId('preset-notice')
      expect(notice).toHaveTextContent('Applied “Default”')

      await user.click(within(notice).getByRole('button', { name: 'Undo' }))
      expect(localStorage.getItem(DENSITY_KEY)).toBeNull()
      expect(localStorage.getItem(OVERLAY_KEY)).toBeNull()
      expect(latestPresetParam()).toBeNull()
      expect(presetTrigger()).toHaveAccessibleName('Preset')
      expect(screen.queryByTestId('preset-notice')).not.toBeInTheDocument()
    })

    it('choosing the active, unmodified preset again does nothing', async () => {
      const user = userEvent.setup()
      renderBoard(makeBoard({ default_preset: 'default' }))
      await choosePreset(user, 'Default')
      expect(screen.queryByTestId('preset-notice')).not.toBeInTheDocument()
      expect(localStorage.getItem(DENSITY_KEY)).toBeNull()
      // #2124: no state change, but the choice is acknowledged and announced.
      expect(screen.getByTestId('preset-already-active')).toHaveTextContent('\u201cDefault\u201d is already applied')
      expect(screen.getByTestId('toast-announcer-polite')).toHaveTextContent('is already applied')
    })

    it('the trigger carries the full preset name as its title, and none at rest (#2124)', async () => {
      const user = userEvent.setup()
      renderBoard()
      expect(presetTrigger()).not.toHaveAttribute('title')
      await choosePreset(user, 'Classic')
      expect(presetTrigger()).toHaveAttribute('title', 'Classic')
    })

    it('the notice can be dismissed', async () => {
      const user = userEvent.setup()
      renderBoard()
      await choosePreset(user, 'Classic')
      await user.click(screen.getByRole('button', { name: 'Dismiss notification' }))
      expect(screen.queryByTestId('preset-notice')).not.toBeInTheDocument()
    })
  })

  describe('Modified and Reset', () => {
    it('marks the preset Modified, lists what changed, and Reset restores it', async () => {
      const user = userEvent.setup()
      renderBoard()
      await choosePreset(user, 'Default')
      await chooseOverlay(user, 'Card count')

      expect(presetTrigger()).toHaveAccessibleName('Default, modified, Preset')
      expect(screen.getByTestId('preset-modified-tag')).toHaveTextContent('Modified')
      // The link no longer describes the board, so it is dropped.
      expect(latestPresetParam()).toBeNull()

      await user.click(presetTrigger())
      expect(screen.getByText('Modified from “Default”')).toBeInTheDocument()
      expect(screen.getByText('Overlay: Card count (preset: No overlay)')).toBeInTheDocument()
      await user.click(screen.getByRole('menuitem', { name: 'Reset to “Default”' }))

      expect(localStorage.getItem(OVERLAY_KEY)).toBe('none')
      expect(presetTrigger()).toHaveAccessibleName('Default, Preset')
      expect(screen.queryByTestId('preset-modified-tag')).not.toBeInTheDocument()
      expect(screen.getByTestId('preset-notice')).toHaveTextContent('Reset to “Default”')
      expect(latestPresetParam()).toBe('default')

      // Undo brings the modification back.
      await user.click(screen.getByRole('button', { name: 'Undo' }))
      expect(localStorage.getItem(OVERLAY_KEY)).toBe('card-count')
      expect(presetTrigger()).toHaveAccessibleName('Default, modified, Preset')
    })

    it('choosing the modified preset again resets it', async () => {
      const user = userEvent.setup()
      renderBoard()
      await choosePreset(user, 'Classic')
      await chooseOverlay(user, 'Card count')
      await choosePreset(user, 'Classic')
      expect(localStorage.getItem(OVERLAY_KEY)).toBe('none')
      expect(screen.getByTestId('preset-notice')).toHaveTextContent('Reset to “Classic”')
      // A modified preset is reset, not "already applied".
      expect(screen.queryByTestId('preset-already-active')).not.toBeInTheDocument()
    })

    it('the Reset menu item is keyboard reachable with the arrow keys', async () => {
      const user = userEvent.setup()
      renderBoard()
      await choosePreset(user, 'Default')
      await chooseOverlay(user, 'Card count')
      presetTrigger().focus()
      await user.keyboard('{Enter}')
      await user.keyboard('{ArrowDown}')
      expect(screen.getByRole('menuitem', { name: 'Reset to “Default”' })).toHaveFocus()
      await user.keyboard('{End}')
      expect(screen.getByRole('menuitemradio', { name: /^Default/ })).toHaveFocus()
      await user.keyboard('{Home}')
      expect(screen.getByRole('menuitem', { name: 'Reset to “Default”' })).toHaveFocus()
    })
  })

  describe('upgrade from 1.2: a member\'s own settings are not a preset', () => {
    async function densitySource(): Promise<unknown> {
      act(() => { window.dispatchEvent(new Event('visiban:open-settings')) })
      return JSON.parse((await screen.findByTestId('settings-modal')).getAttribute('data-density-source') ?? 'null')
    }

    it('own density and overlay that match Default are not reported as Default', async () => {
      localStorage.setItem(DENSITY_KEY, 'standard')
      localStorage.setItem(OVERLAY_KEY, 'none')
      renderBoard()
      expect(presetTrigger()).toHaveAccessibleName('Preset')
      expect(await densitySource()).toBeNull()
      expect(localStorage.getItem(MARKER_KEY)).toBeNull()
    })

    it('a stored none overlay is not reported as Classic', () => {
      localStorage.setItem(OVERLAY_KEY, 'none')
      renderBoard()
      expect(presetTrigger()).toHaveAccessibleName('Preset')
    })

    it('own settings that match no preset leave the trigger at rest, and nothing is written', () => {
      localStorage.setItem(DENSITY_KEY, 'dense')
      localStorage.setItem(OVERLAY_KEY, 'card-count')
      renderBoard()
      expect(presetTrigger()).toHaveAccessibleName('Preset')
      expect(localStorage.getItem(DENSITY_KEY)).toBe('dense')
      expect(localStorage.getItem(OVERLAY_KEY)).toBe('card-count')
    })

    it('own density equal to the board default preset is the member\'s, not set by the preset', async () => {
      localStorage.setItem(DENSITY_KEY, 'standard')
      renderBoard(makeBoard({ default_preset: 'default' }))
      expect(presetTrigger()).toHaveAccessibleName('Default, Preset')
      expect(await densitySource()).toBeNull()
    })

    it('a board default preset with no member key is named as the density source', async () => {
      renderBoard(makeBoard({ default_preset: 'default' }))
      expect(await densitySource()).toEqual({ presetName: 'Default', via: 'board-default' })
    })

    it('a preset the member applied is named as the writer of their key', async () => {
      const user = userEvent.setup()
      renderBoard()
      await choosePreset(user, 'Default')
      expect(await densitySource()).toEqual({ presetName: 'Default', via: 'own-key', offChangesDensity: true, offFallsBackTo: 'board' })
    })

    it('ignores a stale marker', () => {
      localStorage.setItem(MARKER_KEY, 'standup')
      renderBoard()
      expect(presetTrigger()).toHaveAccessibleName('Preset')
    })
  })

  describe('command palette commands', () => {
    function command(detail: unknown) {
      act(() => { window.dispatchEvent(new CustomEvent('visiban:preset-command', { detail })) })
    }

    it('applies a preset through the picker path, with the Undo notice', () => {
      renderBoard()
      command({ kind: 'apply', presetId: 'default' })
      expect(presetTrigger()).toHaveAccessibleName('Default, Preset')
      expect(screen.getByTestId('preset-notice')).toHaveTextContent('Applied \u201cDefault\u201d')
      expect(localStorage.getItem(DENSITY_KEY)).toBe('standard')
    })

    it('resets a modified preset, and ignores a reset with nothing to reset', async () => {
      const user = userEvent.setup()
      renderBoard()
      command({ kind: 'reset' })
      expect(screen.queryByTestId('preset-notice')).not.toBeInTheDocument()
      command({ kind: 'apply', presetId: 'classic' })
      await chooseOverlay(user, 'Card count')
      command({ kind: 'reset' })
      expect(localStorage.getItem(OVERLAY_KEY)).toBe('none')
      expect(screen.getByTestId('preset-notice')).toHaveTextContent('Reset to \u201cClassic\u201d')
    })

    it('ignores re-applying the active unmodified preset and unknown ids', () => {
      renderBoard(makeBoard({ default_preset: 'default' }))
      // An unknown id first: it must raise nothing at all.
      command({ kind: 'apply', presetId: 'standup' })
      expect(screen.queryByTestId('preset-already-active')).not.toBeInTheDocument()
      command({ kind: 'apply', presetId: 'default' })
      expect(screen.queryByTestId('preset-notice')).not.toBeInTheDocument()
      expect(screen.getByTestId('preset-already-active')).toHaveTextContent('\u201cDefault\u201d is already applied')
    })
  })

  describe('state never crosses boards', () => {
    it('switching boards under a mounted BoardView drops the preset, the notice and its Undo', async () => {
      const user = userEvent.setup()
      const view = renderBoard()
      await choosePreset(user, 'Default')
      // Modifying drops ?preset= (a real navigation to another board drops it
      // too; the router double here keeps params across the switch).
      await chooseOverlay(user, 'Card count')
      expect(latestPresetParam()).toBeNull()
      expect(screen.getByTestId('preset-notice')).toBeInTheDocument()
      expect(localStorage.getItem(MARKER_KEY)).toBe('default')
      // App keys BoardView by board id (app.test.tsx); this proves the hook is safe
      // even if a board switch ever reuses the mounted instance.
      act(() => { mockBoardContextValue = context(makeBoard({ id: 2, uid: 'boarduid0002' })) })
      view.rerender(<ToastProvider><BoardView /></ToastProvider>)
      expect(presetTrigger()).toHaveAccessibleName('Preset')
      expect(screen.queryByTestId('preset-notice')).not.toBeInTheDocument()
      await user.click(presetTrigger())
      expect(screen.queryByRole('menuitem', { name: /^Undo/ })).not.toBeInTheDocument()
      expect(localStorage.getItem('board:2:preset')).toBeNull()
      expect(localStorage.getItem('board:2:card-density-override')).toBeNull()
      expect(localStorage.getItem('board:2:grid-overlay')).toBeNull()
      // Board 1's state is left as the member set it.
      expect(localStorage.getItem(MARKER_KEY)).toBe('default')
    })

    it("reads board 2's own marker after the switch", () => {
      localStorage.setItem('board:2:preset', 'classic')
      const view = renderBoard()
      act(() => { mockBoardContextValue = context(makeBoard({ id: 2, uid: 'boarduid0002' })) })
      view.rerender(<ToastProvider><BoardView /></ToastProvider>)
      expect(presetTrigger()).toHaveAccessibleName(/^Classic, Preset/)
    })
  })

  describe('the active preset is resolved from current inputs', () => {
    it('a member who chose the board default follows a later change of board default, like a reload', async () => {
      const user = userEvent.setup()
      const view = renderBoard(makeBoard({ default_preset: 'default' }))
      await choosePreset(user, 'Classic')
      await choosePreset(user, 'Default')
      expect(localStorage.getItem(MARKER_KEY)).toBeNull()
      act(() => { mockBoardContextValue = context(makeBoard({ default_preset: 'classic' })) })
      view.rerender(<ToastProvider><BoardView /></ToastProvider>)
      expect(presetTrigger()).toHaveAccessibleName('Classic, Preset')
      view.unmount()
      renderBoard(makeBoard({ default_preset: 'classic' }))
      expect(presetTrigger()).toHaveAccessibleName('Classic, Preset')
    })

    it('an explicit choice survives a change of board default', async () => {
      const user = userEvent.setup()
      const view = renderBoard(makeBoard({ default_preset: 'default' }))
      await choosePreset(user, 'Classic')
      act(() => { mockBoardContextValue = context(makeBoard({ default_preset: 'classic' })) })
      view.rerender(<ToastProvider><BoardView /></ToastProvider>)
      expect(presetTrigger()).toHaveAccessibleName('Classic, Preset')
      act(() => { mockBoardContextValue = context(makeBoard({ default_preset: null })) })
      view.rerender(<ToastProvider><BoardView /></ToastProvider>)
      expect(presetTrigger()).toHaveAccessibleName('Classic, Preset')
    })
  })

  describe('reloading with ?preset=', () => {
    it('raises no notice when the link changes nothing (picked, then reloaded)', async () => {
      const user = userEvent.setup()
      const first = renderBoard()
      await choosePreset(user, 'Default')
      expect(latestPresetParam()).toBe('default')
      first.unmount()
      renderBoard(makeBoard(), 'preset=default')
      expect(presetTrigger()).toHaveAccessibleName('Default, Preset')
      expect(screen.queryByTestId('preset-notice')).not.toBeInTheDocument()
    })

    it('raises no notice for a board-default link on a member following the board default', () => {
      renderBoard(makeBoard({ default_preset: 'default' }), 'preset=default')
      expect(screen.queryByTestId('preset-notice')).not.toBeInTheDocument()
    })

    it('still drops the param once the preset is then modified', async () => {
      const user = userEvent.setup()
      localStorage.setItem(DENSITY_KEY, 'standard')
      localStorage.setItem(OVERLAY_KEY, 'none')
      localStorage.setItem(MARKER_KEY, 'default')
      renderBoard(makeBoard(), 'preset=default')
      await chooseOverlay(user, 'Card count')
      expect(latestPresetParam()).toBeNull()
    })
  })

  describe('the notice shows in every view', () => {
    function command(detail: unknown) {
      act(() => { window.dispatchEvent(new CustomEvent('visiban:preset-command', { detail })) })
    }

    for (const view of ['summary', 'history', 'analytics'] as const) {
      it(`a ⌘K apply in the ${view} view shows the notice with Undo`, async () => {
        const user = userEvent.setup()
        renderBoard(makeBoard(), `view=${view}`)
        command({ kind: 'apply', presetId: 'default' })
        const notice = screen.getByTestId('preset-notice')
        expect(notice).toHaveTextContent('Applied \u201cDefault\u201d')
        await user.click(within(notice).getByRole('button', { name: 'Undo' }))
        expect(localStorage.getItem(DENSITY_KEY)).toBeNull()
      })
    }

    it('a ⌘K apply in the lens view shows the notice', async () => {
      // No ?view=: with a lens configured the board lands on it (#1063).
      renderBoard(makeBoard(), '', { ...fakeUser, git_lens_enabled: true } as User)
      expect(await screen.findByTestId('lens-view')).toBeInTheDocument()
      command({ kind: 'apply', presetId: 'classic' })
      expect(screen.getByTestId('preset-notice')).toHaveTextContent('Applied \u201cClassic\u201d')
    })

    it('a ?preset= link opened on the summary view shows the notice', () => {
      localStorage.setItem(DENSITY_KEY, 'dense')
      renderBoard(makeBoard(), 'view=summary&preset=default')
      expect(screen.getByTestId('preset-notice')).toHaveTextContent('from the link')
    })
  })

  describe('precedence: ?preset= > member > board default', () => {
    it('a board default applies to a member with no keys, without writing any', () => {
      renderBoard(makeBoard({ default_preset: 'default' }))
      expect(presetTrigger()).toHaveAccessibleName('Default, Preset')
      expect(localStorage.getItem(DENSITY_KEY)).toBeNull()
    })

    it('a board default renders exactly what applying that preset renders', () => {
      const { unmount } = renderBoard(makeBoard(), 'preset=default')
      const applied = gridHtml()
      unmount()
      localStorage.clear()
      renderBoard(makeBoard({ default_preset: 'default' }))
      expect(gridHtml()).toBe(applied)
    })

    it("a member's own density beats the board default, which then reads as modified", () => {
      localStorage.setItem(DENSITY_KEY, 'dense')
      // The baseline carries the same board default preset: only the density is
      // compared here.
      const { unmount } = renderBoard(makeBoard({ card_density: 'dense', default_preset: 'default' }))
      const dense = gridHtml()
      unmount()
      renderBoard(makeBoard({ card_density: 'comfortable', default_preset: 'default' }))
      expect(gridHtml()).toBe(dense)
      expect(presetTrigger()).toHaveAccessibleName('Default, modified, Preset')
    })

    it('a ?preset= link raises the Undo notice, and Undo restores the member settings and drops the link', async () => {
      const user = userEvent.setup()
      localStorage.setItem(DENSITY_KEY, 'dense')
      localStorage.setItem(OVERLAY_KEY, 'card-count')
      renderBoard(makeBoard(), 'preset=default')
      const notice = screen.getByTestId('preset-notice')
      expect(notice).toHaveTextContent('Applied \u201cDefault\u201d from the link')
      expect(localStorage.getItem(DENSITY_KEY)).toBe('standard')
      await user.click(within(notice).getByRole('button', { name: 'Undo' }))
      expect(localStorage.getItem(DENSITY_KEY)).toBe('dense')
      expect(localStorage.getItem(OVERLAY_KEY)).toBe('card-count')
      expect(localStorage.getItem(MARKER_KEY)).toBeNull()
      expect(latestPresetParam()).toBeNull()
      expect(presetTrigger()).toHaveAccessibleName('Preset')
    })

    it('a ?preset= link beats both the member keys and the board default', () => {
      localStorage.setItem(DENSITY_KEY, 'dense')
      localStorage.setItem(OVERLAY_KEY, 'card-count')
      renderBoard(makeBoard({ default_preset: 'default' }), 'preset=classic')
      expect(presetTrigger()).toHaveAccessibleName('Classic, Preset')
      // Classic over a Standard board default pins the board's own density.
      expect(localStorage.getItem(DENSITY_KEY)).toBe('comfortable')
      expect(localStorage.getItem(OVERLAY_KEY)).toBe('none')
    })

    it('names the preset a member applied in an earlier visit', async () => {
      const user = userEvent.setup()
      const { unmount } = renderBoard()
      await choosePreset(user, 'Default')
      expect(localStorage.getItem(MARKER_KEY)).toBe('default')
      unmount()
      renderBoard()
      expect(presetTrigger()).toHaveAccessibleName('Default, Preset')
    })

    it('ignores an unknown ?preset= value', () => {
      renderBoard(makeBoard(), 'preset=standup')
      expect(presetTrigger()).toHaveAccessibleName('Preset')
      expect(localStorage.getItem(DENSITY_KEY)).toBeNull()
      expect(localStorage.getItem(OVERLAY_KEY)).toBeNull()
    })

    it('follows a board default changed by another admin while open', () => {
      const view = renderBoard()
      expect(presetTrigger()).toHaveAccessibleName('Preset')
      act(() => {
        mockBoardContextValue = context(makeBoard({ default_preset: 'default' }))
      })
      view.rerender(<ToastProvider><BoardView /></ToastProvider>)
      expect(presetTrigger()).toHaveAccessibleName('Default, Preset')
    })
  })
})

describe('BoardView — Show chips (#2272)', () => {
  // Card 1 overdue, 2 due soon, 3 stale, 4 on track, 5 stale but in the done column.
  const chipBoard = () => makeBoard({
    columns: [
      ...makeBoard().columns,
      { ...makeBoard().columns[1], id: 12, uid: 'coluid000003', name: 'Done', position: 2, is_done: true },
    ],
    cards: [
      makeCard(1, { title: 'Overdue one', due_date: '2026-06-10' }),
      makeCard(2, { title: 'Soon one', due_date: '2026-06-16' }),
      makeCard(3, { title: 'Stale one', is_stale: true }),
      makeCard(4, { title: 'Calm one' }),
      makeCard(5, { title: 'Finished one', is_stale: true, column: 12 }),
    ],
  })
  const chip = (name: RegExp) => screen.getByRole('button', { name })

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true })
    vi.setSystemTime(NOW)
    localStorage.clear()
    urlHistory.length = 0
  })
  afterEach(() => { vi.useRealTimers() })

  it('#2926 — the toolbar shows Overdue, Stale and Due soon (no All cards chip, no caption) with whole-board counts and the totals', () => {
    renderBoard(chipBoard())
    const group = screen.getByRole('group', { name: 'Quick filters' })
    expect(within(group).getAllByRole('button').map((b) => b.getAttribute('data-show-chip'))).toEqual(['overdue', 'stale', 'due_soon'])
    expect(screen.queryByRole('button', { name: /^All cards/ })).not.toBeInTheDocument()
    expect(within(group).queryByText('Show')).not.toBeInTheDocument()
    expect(chip(/^Overdue, 1 card$/)).toHaveAttribute('aria-pressed', 'false')
    // Stale ignores a done column, like the card face.
    expect(chip(/^Stale, 1 card$/)).toBeInTheDocument()
    expect(chip(/^Due soon, 1 card$/)).toBeInTheDocument()
    // No chip on: the whole-board count, and no Clear.
    expect(screen.getByTestId('board-count')).toHaveTextContent('5 cards · 1 lane')
    expect(screen.queryByTestId('show-chips-clear')).not.toBeInTheDocument()
  })

  it('#2926 — with a Filter on but no chip, the count still reads the whole board and there is no Clear', () => {
    renderBoard(chipBoard(), 'f_priorities=high')
    expect(screen.getByTestId('board-count')).toHaveTextContent('5 cards · 1 lane')
    expect(screen.queryByTestId('show-chips-clear')).not.toBeInTheDocument()
  })

  it('#2926 — a chip shows "Showing X of N" (X drawn after chip and Filters), Clear resets the chip only and refocuses it', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    renderBoard(
      makeBoard({
        cards: [
          makeCard(1, { title: 'Overdue high', due_date: '2026-06-10', priority: 'high' }),
          makeCard(2, { title: 'Overdue medium', due_date: '2026-06-10', priority: 'medium' }),
          makeCard(3, { title: 'Calm high', priority: 'high' }),
        ],
      }),
      'f_priorities=high',
    )
    await user.click(chip(/^Overdue/))
    expect(screen.getByTestId('board-count')).toHaveTextContent('Showing 1 of 3')
    expect(screen.getByTestId('show-chip-status')).toHaveTextContent('Showing 1 of 3 cards, overdue')
    const clear = screen.getByRole('button', { name: 'Clear quick filters, show all 3 cards' })
    await user.click(clear)
    expect(urlHistory[urlHistory.length - 1].has('show')).toBe(false)
    // The Filters panel is untouched.
    expect(urlHistory[urlHistory.length - 1].get('f_priorities')).toBe('high')
    expect(screen.getByTestId('board-count')).toHaveTextContent('3 cards · 1 lane')
    expect(screen.getByTestId('show-chip-status')).toHaveTextContent('Showing all 3 cards')
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    expect(chip(/^Overdue/)).toHaveFocus()
  })

  it('#2926 — a chip that matches nothing reads "Showing 0 of N" with Clear', () => {
    renderBoard(makeBoard({ cards: [makeCard(1, { title: 'Calm one' })] }), 'show=overdue')
    expect(screen.getByTestId('board-count')).toHaveTextContent('Showing 0 of 1')
    expect(screen.getByTestId('show-chips-clear')).toBeInTheDocument()
  })

  const twoLanes = () => {
    const base = makeBoard()
    return makeBoard({
      swimlanes: [base.swimlanes[0], { ...base.swimlanes[0], id: 21, uid: 'laneuid00002', name: 'Customer B', position: 1 }],
      cards: [
        makeCard(1, { title: 'Overdue shown', due_date: '2026-06-10' }),
        makeCard(2, { title: 'Overdue hidden lane', due_date: '2026-06-10', swimlane: 21 }),
        makeCard(3, { title: 'Calm shown' }),
      ],
    })
  }

  it('#2926 — X of "Showing X of N" skips cards in lanes the lane rules hide', () => {
    const rule = encodeURIComponent('1.[{"f":"name","o":"is","v":"Customer A"}]')
    renderBoard(twoLanes(), `show=overdue&f_lanes=${rule}`)
    expect(screen.queryByText('Overdue hidden lane')).not.toBeInTheDocument()
    // Two overdue cards on the board, one of them in the hidden lane: 1 drawn of 3.
    expect(screen.getByTestId('board-count')).toHaveTextContent('Showing 1 of 3')
  })

  it('#2926 — X skips cards in a lane hidden through View, but still counts a collapsed lane', () => {
    const board = twoLanes()
    localStorage.setItem(`board:${board.id}:view-prefs`, JSON.stringify({ hiddenSwimlaneIds: [21] }))
    renderBoard(board, 'show=overdue')
    expect(screen.getByTestId('board-count')).toHaveTextContent('Showing 1 of 3')
    localStorage.setItem(`board:${board.id}:view-prefs`, JSON.stringify({ collapsedSwimlaneIds: [21] }))
    cleanup()
    renderBoard(board, 'show=overdue')
    expect(screen.getByTestId('board-count')).toHaveTextContent('Showing 2 of 3')
  })

  // #2926 round 2 (owner default): a column hidden through View still draws its count in each lane, so
  // its cards are counted in X, the same rule as a collapsed lane (a number is still drawn).
  it('#2926 — X still counts the cards of a column hidden through View', () => {
    const board = twoLanes()
    localStorage.setItem(`board:${board.id}:view-prefs`, JSON.stringify({ hiddenColumnIds: [10] }))
    renderBoard(board, 'show=overdue')
    // Both overdue cards sit in column 10, which View hides: still 2 drawn of 3.
    expect(screen.queryByText('Overdue shown')).not.toBeInTheDocument()
    expect(screen.getByTestId('board-count')).toHaveTextContent('Showing 2 of 3')
  })

  it('ANDs with an active Filter-panel filter: only cards matching both stay', () => {
    // Two overdue cards, only one high priority; a high-priority card that is not overdue.
    renderBoard(
      makeBoard({
        cards: [
          makeCard(1, { title: 'Overdue high', due_date: '2026-06-10', priority: 'high' }),
          makeCard(2, { title: 'Overdue medium', due_date: '2026-06-10', priority: 'medium' }),
          makeCard(3, { title: 'Calm high', priority: 'high' }),
        ],
      }),
      'show=overdue&f_priorities=high',
    )
    expect(screen.getByText('Overdue high')).toBeInTheDocument()
    expect(screen.queryByText('Overdue medium')).not.toBeInTheDocument()
    expect(screen.queryByText('Calm high')).not.toBeInTheDocument()
  })

  it('the Overdue filter drops a card once its column is switched to done (memo reads board.columns)', () => {
    const board = makeBoard({ cards: [makeCard(1, { title: 'Overdue one', due_date: '2026-06-10' })] })
    const view = renderBoard(board, 'f_due=overdue')
    expect(screen.getByText('Overdue one')).toBeInTheDocument()
    const doneBoard = { ...board, columns: board.columns.map((c) => (c.id === board.cards[0].column ? { ...c, is_done: true } : c)) }
    act(() => { mockBoardContextValue = context(doneBoard) })
    view.rerender(<ToastProvider><BoardView /></ToastProvider>)
    expect(screen.queryByText('Overdue one')).not.toBeInTheDocument()
  })

  it('#2742 — f_due_from / f_due_to in the URL apply the Custom range on load', () => {
    const board = makeBoard({ cards: [
      makeCard(1, { title: 'In range', due_date: '2026-06-15' }),
      makeCard(2, { title: 'After range', due_date: '2026-07-15' }),
      makeCard(3, { title: 'No date', due_date: null }),
    ] })
    renderBoard(board, 'f_due_from=2026-06-01&f_due_to=2026-06-30')
    expect(screen.getByText('In range')).toBeInTheDocument()
    expect(screen.queryByText('After range')).not.toBeInTheDocument()
    expect(screen.queryByText('No date')).not.toBeInTheDocument()
  })

  it('#2742 — a link naming a preset and a range applies only the preset', () => {
    const board = makeBoard({ cards: [makeCard(1, { title: 'Overdue one', due_date: '2026-06-10' }), makeCard(2, { title: 'Later', due_date: '2026-09-10' })] })
    renderBoard(board, 'f_due=overdue&f_due_from=2026-09-01')
    expect(screen.getByText('Overdue one')).toBeInTheDocument()
    expect(screen.queryByText('Later')).not.toBeInTheDocument()
  })

  it('the toolbar chips carry their glyphs: alert-circle in danger, hourglass in warning (#3123)', () => {
    renderBoard(chipBoard())
    expect(chip(/^Overdue/).querySelector('svg[data-chip-glyph="overdue"]')).toHaveClass('text-danger')
    expect(chip(/^Stale/).querySelector('svg[data-chip-glyph="stale"]')).toHaveClass('text-warning')
  })

  it('choosing a chip hides non-matching cards and writes ?show= to the URL; clicking it again turns it off (#2926)', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    renderBoard(chipBoard())
    await user.click(chip(/^Overdue/))
    expect(urlHistory[urlHistory.length - 1].get('show')).toBe('overdue')
    expect(chip(/^Overdue/)).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('Overdue one')).toBeInTheDocument()
    expect(screen.queryByText('Soon one')).not.toBeInTheDocument()
    expect(screen.queryByText('Stale one')).not.toBeInTheDocument()
    // Counts keep showing the whole board.
    expect(chip(/^Stale, 1 card$/)).toBeInTheDocument()
    expect(screen.getByTestId('board-count')).toHaveTextContent('Showing 1 of 5')

    await user.click(chip(/^Overdue/))
    expect(urlHistory[urlHistory.length - 1].has('show')).toBe(false)
    expect(chip(/^Overdue/)).toHaveAttribute('aria-pressed', 'false')
    expect(chip(/^Overdue/)).toHaveFocus()
    expect(screen.getByText('Soon one')).toBeInTheDocument()
  })

  it('reads ?show= on load and the active chip is marked by weight and border, not color alone', () => {
    renderBoard(chipBoard(), 'show=stale')
    expect(chip(/^Stale/)).toHaveAttribute('aria-pressed', 'true')
    expect(chip(/^Stale/).className).toContain('font-semibold')
    expect(chip(/^Stale/).className).toContain('border-info')
    expect(screen.getByText('Stale one')).toBeInTheDocument()
    expect(screen.queryByText('Overdue one')).not.toBeInTheDocument()
  })

  it('ignores an unknown ?show= value', () => {
    renderBoard(chipBoard(), 'show=bogus')
    for (const name of [/^Overdue/, /^Stale/, /^Due soon/]) expect(chip(name)).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByText('Calm one')).toBeInTheDocument()
  })

  it('a chip is a quick view: it is not written to storage', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    renderBoard(chipBoard())
    await user.click(chip(/^Due soon/))
    expect(Object.keys(localStorage).some((k) => /filters/.test(k) && /due_soon/.test(localStorage.getItem(k) ?? ''))).toBe(false)
  })

  it('says so when only the chip empties the board, and does not count chip-hidden cards as filtered out', () => {
    renderBoard(makeBoard({ cards: [makeCard(1, { title: 'Calm one' })] }), 'show=overdue')
    expect(screen.getByText('No cards are overdue')).toBeInTheDocument()
  })
})

describe('Due date Custom range in the board view (#2742, #2697)', () => {
  const lastParams = () => urlHistory[urlHistory.length - 1]
  beforeEach(() => { urlHistory.length = 0; barProps.current = null })

  it('writes f_due_from / f_due_to to the URL when a range is set and removes them when it is cleared', async () => {
    renderBoard()
    fireEvent.keyDown(document.body, { key: 'f' })
    expect(await screen.findByTestId('filter-bar')).toBeInTheDocument()
    act(() => { barProps.current!.onChange({ ...barProps.current!.filters, dueRange: { from: '2026-03-01', to: '2026-03-31' } }) })
    expect(lastParams().get('f_due_from')).toBe('2026-03-01')
    expect(lastParams().get('f_due_to')).toBe('2026-03-31')
    act(() => { barProps.current!.onChange({ ...barProps.current!.filters, dueRange: { from: '2026-03-01' } }) })
    expect(lastParams().get('f_due_from')).toBe('2026-03-01')
    expect(lastParams().has('f_due_to')).toBe(false)
    act(() => { barProps.current!.onChange({ ...barProps.current!.filters, dueRange: undefined }) })
    expect(lastParams().has('f_due_from')).toBe(false)
    expect(lastParams().has('f_due_to')).toBe(false)
  })

  it('the matrix applies an active Custom due range, so its note does not name it (#3075)', () => {
    renderBoard(makeBoard({ custom_field_definitions: [MATRIX_DIM_3285] as never }), '?layout=matrix&f_due_from=2026-03-01&f_due_to=2026-03-31')
    expect(screen.queryByTestId('matrix-ignored')?.textContent ?? '').not.toContain('due date')
  })

  // The contact email rule is admin-only: the grid drops it for a member, so the matrix must not count it either.
  it.each([['member', 'null'], ['admin', '[20]']] as const)('the matrix reads the lane rules the grid applies, for a %s (#3075)', (role, lanes) => {
    const dim = MATRIX_DIM_3285
    const rule = encodeURIComponent('1.[{"f":"contact_email","o":"not_contains","v":"zzz"}]')
    renderBoard(makeBoard({ current_user_role: role, custom_field_definitions: [dim] as never }), `?layout=matrix&f_lanes=${rule}`)
    expect(screen.getByTestId('matrix-lanes')).toHaveTextContent(lanes)
    expect(screen.getByTestId('matrix-ignored')).not.toHaveTextContent('lane filter')
  })

  it('the matrix is not sent a label the board no longer has (#3075)', () => {
    renderBoard(makeBoard({ custom_field_definitions: [MATRIX_DIM_3285] as never }), '?layout=matrix&f_labels=999')
    expect(screen.getByTestId('matrix-labels')).toHaveTextContent('[]')
  })

  it('the matrix applies Match any, so its note does not name it (#3075)', () => {
    renderBoard(makeBoard({ custom_field_definitions: [MATRIX_DIM_3285] as never }), '?layout=matrix&f_assignees=1&f_labels=2&f_join=or')
    expect(screen.queryByTestId('matrix-ignored')?.textContent ?? '').not.toContain('match any')
  })

  it('a matrix chip removal and the matrix Clear filters raise the Filter bar\'s one Undo toast (#2746, #2696)', async () => {
    renderBoard(makeBoard({ custom_field_definitions: [MATRIX_DIM_3285] as never }), '?layout=matrix&f_assignees=1')
    fireEvent.click(screen.getByRole('button', { name: 'mock chip remove' }))
    expect(await screen.findByText('Security review: open removed')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'mock clear filters' }))
    expect(await screen.findByText('2 filters cleared')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument()
  })

  it('the matrix says nothing about Match any for one filter or for And (#1309)', () => {
    renderBoard(makeBoard({ custom_field_definitions: [MATRIX_DIM_3285] as never }), '?layout=matrix&f_assignees=1&f_join=or')
    expect(screen.getByTestId('matrix-ignored')).not.toHaveTextContent('match any')
  })

  it('reads f_join=or from the URL on mount, and writes it back only while Or is set (#1309)', async () => {
    renderBoard(makeBoard(), '?f_assignees=1&f_labels=2&f_join=or')
    fireEvent.keyDown(document.body, { key: 'f' })
    expect(await screen.findByTestId('filter-bar')).toBeInTheDocument()
    expect(barProps.current!.filters.cardJoin).toBe('or')
    act(() => { barProps.current!.onChange({ ...barProps.current!.filters, search: 'x' }) })
    expect(lastParams().get('f_join')).toBe('or')
    act(() => { const { cardJoin: _drop, ...rest } = barProps.current!.filters; barProps.current!.onChange(rest) })
    expect(lastParams().has('f_join')).toBe(false)
  })

  it('reads f_label_join=or from the URL on mount, and writes it back only while Any is set (#3048)', async () => {
    renderBoard(makeBoard(), '?f_labels=2&f_label_join=or')
    fireEvent.keyDown(document.body, { key: 'f' })
    expect(await screen.findByTestId('filter-bar')).toBeInTheDocument()
    expect(barProps.current!.filters.labelJoin).toBe('or')
    act(() => { barProps.current!.onChange({ ...barProps.current!.filters, labelIds: [2], search: 'x' }) })
    expect(lastParams().get('f_label_join')).toBe('or')
    act(() => { const { labelJoin: _drop, ...rest } = barProps.current!.filters; barProps.current!.onChange(rest) })
    expect(lastParams().has('f_label_join')).toBe(false)
  })

  it('on a phone the result count ends the Your view line under the toolbar while a filter is active (#2711)', () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn((q: string) => ({ matches: /max-width: (599|639)px/.test(q), addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    })
    try {
      renderBoard(makeBoard(), '?f_due_from=2026-03-01')
      expect(screen.getByTestId('your-view-reasons')).toHaveTextContent('1 filter · 2 of 3 cards')
      expect(screen.getByTestId('lane-order-status-host')).toContainElement(screen.getByTestId('your-view'))
      expect(screen.queryByTestId('filters-result-count')).not.toBeInTheDocument()
    } finally {
      Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: undefined })
    }
  })
})

describe('BoardView — chrome header variant and tab order (#2926)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true })
    vi.setSystemTime(NOW)
    localStorage.clear()
    urlHistory.length = 0
  })
  afterEach(() => {
    vi.useRealTimers()
    Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: undefined })
  })

  const scroller = () => document.querySelector('[data-board-scroll]') as HTMLElement
  const withSubColumns = () => {
    const base = makeBoard()
    return makeBoard({ columns: base.columns.map((c, i) => (i === 0 ? { ...c, sub_columns: [
      { id: 1, uid: 'subuid000001', position: 0, name: 'Doing' },
      { id: 2, uid: 'subuid000002', position: 1, name: 'Review' },
    ] } : c)) })
  }

  it('the header row is the one-line variant without a split column and the sub-line variant with one', () => {
    const { unmount } = renderBoard(makeBoard())
    expect(scroller()).toHaveAttribute('data-header-variant', 'one-line')
    unmount()
    renderBoard(withSubColumns())
    expect(scroller()).toHaveAttribute('data-header-variant', 'sub-line')
  })

  // #3174: a stale count in a header with no sub-column line takes a second line, so the row is 56px for it; a
  // stale card in the split column alone keeps the count on that header's first line and the row its sub-line height.
  it('the header row grows to the stale-line variant while an unsplit column holds a stale card', () => {
    const base = makeBoard()
    const stale = (board: ReturnType<typeof makeBoard>, columnIndex: number) => ({
      ...board,
      cards: [...board.cards, { ...board.cards[0], id: 9301, uid: 'staleuid3174', column: board.columns[columnIndex].id, is_stale: true, archived_at: null }],
    })
    const { unmount } = renderBoard(stale(base, 0))
    expect(scroller()).toHaveAttribute('data-header-variant', 'stale-line')
    expect(scroller().className).toContain('[--board-header-h:56px]')
    unmount()
    renderBoard(stale(withSubColumns(), 0))
    expect(scroller()).toHaveAttribute('data-header-variant', 'sub-line')
  })

  // #3659: a mark in any open column puts a 44px line in the touch header, so the coarse row grows by 44px. The
  // fine-pointer height never follows it.
  it('the coarse header row grows for a touch line only while an open column has a mark', () => {
    const pill = (board: ReturnType<typeof makeBoard>) => ({ ...board, columns: board.columns.map((c, i) => (i === 1 ? { ...c, staleness_source: 'never' as const } : c)) })
    const plain = renderBoard(makeBoard())
    expect(scroller()).not.toHaveAttribute('data-header-touch-line')
    expect(scroller().className).not.toContain('--board-header-fold:')
    expect(scroller().className).toContain('[@media(pointer:coarse)]:[--board-header-h:60px]')
    plain.unmount()
    const split = renderBoard(withSubColumns())
    expect(scroller().className).toContain('[@media(pointer:coarse)]:[--board-header-h:80px]')
    split.unmount()
    const marked = renderBoard(pill(makeBoard()))
    expect(scroller()).toHaveAttribute('data-header-touch-line', 'true')
    expect(scroller().className).toContain('[--board-header-h:36px] [@media(pointer:coarse)]:[--board-header-h:104px]')
    // On a phone held sideways the line folds away: the height every reader uses stays what it was without one.
    expect(scroller().className).toContain('phone-land:![--board-header-h:60px] phone-land:[--board-header-fold:49px]')
    marked.unmount()
    renderBoard(pill(withSubColumns()))
    expect(scroller().className).toContain('[--board-header-h:56px] [@media(pointer:coarse)]:[--board-header-h:124px]')
    expect(scroller().className).toContain('phone-land:![--board-header-h:80px] phone-land:[--board-header-fold:49px]')
  })

  const wideMatches = (wide: boolean) => Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((q: string) => ({ matches: q.includes('min-width: 1280px') ? wide : false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  })
  const tabStops = () => Array.from(screen.getByTestId('board-controls').querySelectorAll<HTMLElement>('button, a[href], input, select, [tabindex]'))
    .filter((el) => el.tabIndex >= 0 && !el.hasAttribute('disabled'))

  // #3123: one row, DOM order = drawn order = tab order, at every width (no breakpoint moves anything any more): the
  // tabs, the quick filters, Filters, the Lanes menu (#3124: Go to lane, sort and Collapse all live in it), View (#3125: Cards / Children / Matrix moved into View › Show as, so no mode switch follows it), the count's
  // Clear. With no page header (BoardView alone) Live, Activity and Board actions end the row.
  it.each([[true], [false]])('tab order inside the toolbar row follows the drawn order (wide=%s)', (wide) => {
    wideMatches(wide)
    const base = makeBoard()
    renderBoard(makeBoard({ swimlanes: [base.swimlanes[0], { ...base.swimlanes[0], id: 21, uid: 'laneuid00002', name: 'Customer B', position: 1 }] }), 'show=overdue')
    const names = tabStops().map((el) => (el.getAttribute('aria-label') ?? el.textContent ?? '').trim())
    // A view tab's textContent is its bare label: the bold width is reserved by a CSS pseudo-element (#3257).
    const key = names.map((n) => (/^(Board|Summary|Analytics)$/.test(n) ? 'tab' : /^Cards$|^Matrix$/.test(n) ? 'mode' : /^Lanes/.test(n) ? 'lanes' : /^Go to lane/.test(n) ? 'jump' : /^(Overdue|Stale|Due soon)\d/.test(n) ? 'chip' : /^Clear quick/.test(n) ? 'clear' : /^Collapse all/.test(n) ? 'collapse' : /^Filters/.test(n) ? 'filters' : /^View/.test(n) ? 'view' : /^Activity/.test(n) ? 'activity' : n === 'Board actions' ? 'actions' : /^Live/.test(n) ? 'live' : n))
    expect(key).toEqual(['tab', 'tab', 'tab', 'chip', 'chip', 'chip', 'filters', 'lanes', 'view', 'clear', 'live', 'activity', 'actions'])
  })
})

// #1309: custom-field filters never travel in the URL, so a lone f_join=or must add Or to the filters
// kept in the browser instead of replacing them.
describe('f_join reload keeps the stored filters (#1309)', () => {
  const def = (id: number, name: string) => ({ id, uid: `cfu${id}`, name, field_type: 'text', choices: [], position: id, show_on_card: false, is_required: false, help_text: '', choice_colors: {}, created_at: '2026-01-01T00:00:00Z' })
  const boardWithFields = () => ({ ...makeBoard(), custom_field_definitions: [def(2, 'AE'), def(3, 'SA')] } as never as ReturnType<typeof makeBoard>)
  const store = (b: ReturnType<typeof makeBoard>, cardJoin: 'and' | 'or') =>
    localStorage.setItem(`board:${b.id}:filters`, JSON.stringify({ customFields: { 2: { kind: 'text', query: 'bob' }, 3: { kind: 'text', query: 'glenda' } }, cardJoin }))
  const open = async (b: ReturnType<typeof makeBoard>, search: string) => {
    renderBoard(b, search)
    fireEvent.keyDown(document.body, { key: 'f' })
    expect(await screen.findByTestId('filter-bar')).toBeInTheDocument()
    return barProps.current!.filters
  }

  it('control: stored filters with no URL params are kept', async () => {
    const b = boardWithFields()
    store(b, 'or')
    const f = await open(b, '')
    expect(Object.keys(f.customFields as object)).toEqual(['2', '3'])
    expect(f.cardJoin).toBe('or')
  })
  it('a lone ?f_join=or keeps the stored custom-field filters and sets Or', async () => {
    const b = boardWithFields()
    store(b, 'and')
    const f = await open(b, '?f_join=or')
    expect(Object.keys(f.customFields as object)).toEqual(['2', '3'])
    expect(f.cardJoin).toBe('or')
  })
  it('another f_* param keeps URL-wins and still applies Or from f_join', async () => {
    const b = boardWithFields()
    store(b, 'and')
    const f = await open(b, '?f_assignees=1&f_join=or')
    expect(f.customFields).toEqual({})
    expect(f.cardJoin).toBe('or')
  })
})

