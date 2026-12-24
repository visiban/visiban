/**
 * #2955 on the REAL BoardView: real dnd-kit, SwimlaneRow, BoardCell and CardItem, under a real
 * mouse drag of a card across an 8-lane x 10-column board (80 cells, the nightly-load-test shape).
 * boardGridRenderCount2955.test.tsx proves the bound on a harness that stands in for BoardView's
 * wiring; this mounts BoardView itself, so an unstable prop BoardView hands the rows (a per-render
 * array, handler or object that reaches BoardCell) shows up as every cell re-rendering again.
 *
 * jsdom lays nothing out, so every droppable measures the same box and closestCenter cannot tell
 * cells apart. The test steers dnd-kit's collision result instead (`steer`), while keeping
 * BoardView's own candidate filter: closestCenter still receives only the `cell:` containers
 * BoardView passes it, and the steered id must be among them.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ToastProvider } from '../contexts/ToastContext'
import React, { memo, type ReactNode } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import BoardView from '../components/Board/BoardView'
import type { BoardFull, Card, Column, Swimlane, User } from '../types'
import type { BoardContextType } from '../contexts/BoardContext'
import type { CollisionDetection } from '@dnd-kit/core'

const steer = vi.hoisted(() => ({ id: null as string | null, candidates: new Set<string>() }))
vi.mock('@dnd-kit/core', async (orig) => {
  const mod = await orig<typeof import('@dnd-kit/core')>()
  const closestCenter: CollisionDetection = ({ droppableContainers }) => {
    steer.candidates = new Set(droppableContainers.map((c) => String(c.id)))
    return steer.id && steer.candidates.has(steer.id) ? [{ id: steer.id }] : []
  }
  return { ...mod, closestCenter }
})

// Each BoardCell's own renders by `col:lane`, through the real memo compare (see
// boardGridRenderCount2955.test.tsx, which also asserts BoardCell has no custom compare).
const cellRenders = vi.hoisted(() => ({} as Record<string, number>))
vi.mock('../components/Board/BoardCell', async (orig) => {
  const mod = await orig<typeof import('../components/Board/BoardCell')>()
  const real = mod.default as unknown as { type: (p: Record<string, unknown>) => ReactNode }
  const Counting = memo(function Counting(p: Record<string, unknown>) {
    const key = `${(p.column as Column).id}:${(p.swimlane as Swimlane).id}`
    cellRenders[key] = (cellRenders[key] ?? 0) + 1
    return real.type(p)
  })
  return { ...mod, default: Counting }
})
// Each card face's own renders by card id (#3371). Counted inside the real CardItem, through a hook the face calls once
// per render, so nothing stands in for the component or its memo. The drag overlay's copy counts too.
const faceRenders = vi.hoisted(() => ({} as Record<string, number>))
vi.mock('../utils/arrivalCue', async (orig) => {
  const mod = await orig<typeof import('../utils/arrivalCue')>()
  return { ...mod, useArrivalCue: (id: number) => { faceRenders[id] = (faceRenders[id] ?? 0) + 1; return mod.useArrivalCue(id) } }
})
const clearCells = () => { for (const r of [cellRenders, faceRenders]) for (const k of Object.keys(r)) delete r[k] }

vi.mock('react-router-dom', () => ({
  useLocation: () => ({ pathname: '/', search: '', hash: '', state: null, key: 'default' }),
  useSearchParams: () => {
    const [params, setParams] = React.useState<URLSearchParams>(() => new URLSearchParams())
    return [params, setParams] as const
  },
  useNavigate: () => vi.fn(),
  MemoryRouter: ({ children }: { children: React.ReactNode }) => children,
}))
// `socket.real` runs the real hook over a stubbed WebSocket (#3375); set before a test's first render.
const socket = vi.hoisted(() => ({ real: false }))
vi.mock('../hooks/useBoardSocket', async (orig) => {
  const mod = await orig<typeof import('../hooks/useBoardSocket')>()
  return {
    useBoardSocket: (...args: Parameters<typeof mod.useBoardSocket>) =>
      socket.real ? mod.useBoardSocket(...args) : { connected: true, status: 'connected', reconnectAttempt: 0 },
  }
})
// BoardView calls this once per render.
const boardRenders = vi.hoisted(() => ({ n: 0 }))
vi.mock('../hooks/useBoardPan', () => ({ useBoardPan: () => { boardRenders.n += 1 } }))
let mockBoardContextValue: BoardContextType
vi.mock('../contexts/BoardContext', () => ({ useBoardContext: () => mockBoardContextValue }))
vi.mock('../api/boards', () => ({ exportBoardCsv: vi.fn(), exportBoardJson: vi.fn(), updateSwimlane: vi.fn() }))
vi.mock('../api/cards', () => ({ createCard: vi.fn(), updateCard: vi.fn() }))
vi.mock('../components/Board/SummaryView', () => ({ default: () => <div /> }))
vi.mock('../components/Board/AnalyticsView', () => ({ default: () => <div /> }))
vi.mock('../components/Card/CardDetail', () => ({ default: () => <div /> }))
vi.mock('../components/Card/CardSummary', () => ({ default: () => <div /> }))
vi.mock('../components/Board/AddColumnModal', () => ({ default: () => <div /> }))
vi.mock('../components/Swimlane/AddSwimlaneModal', () => ({ default: () => <div /> }))
vi.mock('../components/Board/BoardSettingsModal', () => ({ default: () => <div /> }))
vi.mock('../components/Board/KeyboardShortcutsOverlay', () => ({ default: () => <div /> }))
vi.mock('../components/Board/BulkActionToolbar', () => ({ default: () => <div /> }))
vi.mock('../components/Board/ArchivedCardsPanel', () => ({ default: () => <div /> }))
vi.mock('../hooks/useSavedFilters', () => ({
  useSavedFilters: () => ({ savedFilters: [], loading: false, loaded: true, saveFilter: vi.fn(), removeFilter: vi.fn(), hydrateFilter: vi.fn() }),
}))
vi.mock('../components/Board/MovementHistoryView', () => ({ default: () => <div /> }))
vi.mock('../api/gitLens', () => ({ getLensConnection: vi.fn(() => Promise.resolve(null)) }))
vi.mock('../components/Board/Lens/LensView', () => ({ default: () => <div /> }))
vi.mock('../components/Board/Lens/LensToolbar', () => ({ default: () => <div /> }))

const fakeUser: User = {
  id: 1, username: 'jdoe', email: 'j@example.com', first_name: 'Jane', last_name: 'Doe', avatar_url: '', display_name: 'Jane Doe',
  is_site_admin: false, must_change_password: false, must_change_username: false, has_usable_password: true, has_completed_tour: true,
}

const COLUMN_IDS = [100, 101, 102, 103, 104, 105, 106, 107, 108, 109]
const LANE_IDS = [200, 201, 202, 203, 204, 205, 206, 207]
// Column 103 is a gated stage with two sub-columns: its cells register `cell:103:<lane>:0` and `:1`
// through SubColumnDrop instead of the cell's own droppable.
const SPLIT = 103
const columns: Column[] = COLUMN_IDS.map((id, i) => ({
  id, uid: `coluid${id}`, name: `Col ${id}`, position: i, color: '#3B82F6', wip_limit: null, weight_limit: null,
  allow_card_creation: true, is_done: false, policy: null,
  ...(id === SPLIT ? { sub_columns: [{ id: 1, uid: 'sub1', position: 0, name: 'Doing' }, { id: 2, uid: 'sub2', position: 1, name: 'Ready' }] } : {}),
}) as Column)
const lanes: Swimlane[] = LANE_IDS.map((id, i) => ({
  id, uid: `laneuid${id}`, name: `Lane ${id}`, contact_email: '', notes: '', position: i, color: '#6B7280', is_collapsed: false,
  created_at: '2026-01-01', wip_limit: null, weight_limit: null, limit_enforcement: null, limit_column_ids: null, health_status: null,
  effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null,
}) as Swimlane)

function makeCard(id: number, column: number, swimlane: number): Card {
  return {
    id, uid: `carduid${id}`, column, swimlane, title: `Card ${id}`, description: '', priority: 'medium', assignee: null, labels: [],
    due_date: null, weight: 1, position: id, created_by: fakeUser, created_at: '2026-06-14T12:00:00Z', updated_at: '2026-06-14T12:00:00Z',
    last_moved_at: '2026-06-14T12:00:00Z', column_entered_at: '2026-06-14T12:00:00Z', attachment_count: 0, checklist_total: 0, checklist_done: 0, is_stale: false,
    archived_at: null, version: 1, custom_field_values: [], blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
  }
}
// One card per lane in the first column and one in the sixth: 16 cards, 64 empty cells.
const CARDS: Card[] = LANE_IDS.flatMap((lane, i) => [makeCard(1 + i * 2, 100, lane), makeCard(2 + i * 2, 105, lane)])

function makeBoard(): BoardFull {
  return {
    health_status: null, effective_health_status: null, health_status_source: null, health_status_changed_at: null, health_status_changed_by: null, health_status_note: null, health_review_days: null, health_review_due_at: null, health_auto_enabled: false, health_off_track_cards: 3, computed_health_status: null, health_computed_at: null, health_computed_counts: null, health_status_origin: null, default_preset: null,
    swimlane_rollup_field: null, commitment_column_uid: null, time_zone: null, cards_can_have_children: false, default_child_board: null,
    parent_name_singular: '', parent_name_plural: '',
    id: 1, uid: 'boarduid0001', name: 'Load Board', description: '', group: null, group_name: null, archived_card_count: 0,
    columns, swimlanes: lanes, cards: CARDS, labels: [],
    members: [{ id: 1, user: fakeUser, role: 'admin', is_moderator: false, joined_at: '' }],
    staleness_threshold_days: 7, stale_warning_pct: 50,
    allowed_priorities: ['low', 'medium', 'high', 'critical'] as BoardFull['allowed_priorities'],
    enforce_wip_limits: false, enforce_wip_hard: false, enforce_weight_limits: false, show_wip_at_limit: false, show_row_chip_field_names: true, lane_details_cap: 6, export_min_role: 'viewer', card_density: 'comfortable',
    is_starred: false, created_at: '', updated_at: '', current_user_role: 'admin',
    custom_field_definitions: [], swimlane_custom_field_definitions: [], owner: fakeUser,
    capabilities: { movement_export: false }, share_token: null, share_token_expires_at: null, share_link_active: false,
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

const app = () => (
  <ToastProvider>
    <BoardView currentUser={fakeUser} />
  </ToastProvider>
)
function renderBoard() {
  mockBoardContextValue = context(makeBoard())
  return render(app())
}

// The mouse sensor starts after 5px; every later move changes the drag rect, so dnd-kit recomputes
// collisions and publishes the steered target. Each step uses a new x so the rect always changes.
let x = 0
const settle = () => new Promise((r) => setTimeout(r, 30))
async function pickUp(cardId: number) {
  const el = document.querySelector<HTMLElement>(`[data-card-id="${cardId}"]`)
  if (!el) throw new Error(`card ${cardId} not on the board`)
  x = 0
  await act(async () => { fireEvent.mouseDown(el, { button: 0, clientX: 0, clientY: 0 }); await settle() })
  await act(async () => { x += 10; fireEvent.mouseMove(document, { clientX: x, clientY: 0 }); await settle() })
}
async function moveOver(id: string | null) {
  steer.id = id
  await act(async () => { x += 10; fireEvent.mouseMove(document, { clientX: x, clientY: 0 }); await settle() })
}

// Per-file CI budget (#3215): this file took 13.9s of the 15s global budget on nuc-2 and timed out on dell-01, which runs
// frontend-test ~3x slower (~950s vs ~330s). The global 15s left ~1s of headroom. Only the
// timeout is raised; local runs keep a strict 5s so a real slowdown is still noticed.
describe('BoardView re-renders during an ACTIVE card drag (#2955, real BoardView, 80 cells)', { timeout: process.env.CI ? 60_000 : 5_000 }, () => {
  beforeEach(() => {
    steer.id = null
    Element.prototype.scrollIntoView = vi.fn()
  })
  afterEach(() => { cleanup() })

  it('renders only the entering and leaving cells on each target change', async () => {
    renderBoard()
    expect(Object.keys(cellRenders)).toHaveLength(80)
    await pickUp(1)
    // BoardView filters the candidates to cells for a card drag. A split cell's own droppable is
    // disabled (dnd-kit leaves it out); its two sub-columns stand in: 72 cells + 8 x 2 sub-columns.
    expect(steer.candidates.size).toBe(88)
    expect([...steer.candidates].every((id) => id.startsWith('cell:'))).toBe(true)
    expect(steer.candidates.has(`cell:${SPLIT}:200`)).toBe(false)
    expect(steer.candidates.has(`cell:${SPLIT}:200:1`)).toBe(true)

    const steps: Array<[string | null, Record<string, number>]> = [
      ['cell:101:200', { '101:200': 1 }],
      ['cell:102:200', { '101:200': 1, '102:200': 1 }],
      ['cell:109:207', { '102:200': 1, '109:207': 1 }],
      ['cell:105:203', { '109:207': 1, '105:203': 1 }],
      // Into a sub-column, across to its sibling (the same cell, once), then out.
      [`cell:${SPLIT}:201:0`, { '105:203': 1, [`${SPLIT}:201`]: 1 }],
      [`cell:${SPLIT}:201:1`, { [`${SPLIT}:201`]: 1 }],
      ['cell:104:201', { [`${SPLIT}:201`]: 1, '104:201': 1 }],
      [null, { '104:201': 1 }],
    ]
    const counts: number[] = []
    for (const [target, expected] of steps) {
      clearCells()
      await moveOver(target)
      counts.push(Object.keys(cellRenders).length)
      expect(cellRenders).toEqual(expected)
      // #3372: no face re-renders on a target change, not the dragged card's, its drag copy's or those in the cell entered.
      expect(faceRenders).toEqual({})
    }
    expect(counts).toEqual([1, 2, 2, 2, 2, 1, 2, 1])
  })

  // The render bound must not cost the drop: the steered target is where the card lands, and a
  // sub-column drop carries its index as the gates passed.
  it.each([
    ['a plain cell', 'cell:102:204', [1, 102, 204, 0]],
    ['a sub-column', `cell:${SPLIT}:204:1`, [1, SPLIT, 204, 0, 1]],
  ])('drops the card into %s', async (_label, target, call) => {
    renderBoard()
    await pickUp(1)
    await moveOver(target as string)
    // The over state reaches the sub-column as a prop: its name pill shows only on the hovered one.
    expect(screen.queryAllByTestId('sub-column-drag-name').map((el) => el.textContent)).toEqual(call.length > 4 ? ['Ready'] : [])
    await act(async () => { fireEvent.mouseUp(document, { button: 0, clientX: x, clientY: 0 }); await settle() })
    expect(mockBoardContextValue.moveCard).toHaveBeenCalledTimes(1)
    expect(vi.mocked(mockBoardContextValue.moveCard).mock.calls[0]).toEqual(call)
  })

  it('picks up and drops: only the dragged card changes its face, and it reads as lifted while it is', async () => {
    renderBoard()
    const face = () => document.querySelector('[data-card-id="1"]')!
    clearCells()
    await pickUp(1)
    // Every cell re-renders at pickup (it takes the drag as a prop); of the 16 faces only the picked-up card's does.
    expect(Object.keys(faceRenders)).toEqual(['1'])
    expect(face().className).toContain('opacity-25')
    clearCells()
    await act(async () => { fireEvent.mouseUp(document, { button: 0, clientX: x, clientY: 0 }); await settle() })
    expect(Object.keys(faceRenders)).toEqual(['1'])
    expect(face().className).not.toContain('opacity-25')
  })

  // The render count above sees BoardCell's own renders, not SubColumnDrop's (a plain child of the
  // cell), so this keeps every droppable in BoardCell.tsx inside the DropRegistrar leaf.
  it('calls useDroppable only in the DropRegistrar leaf', () => {
    const src = readFileSync('src/components/Board/BoardCell.tsx', 'utf8')
    expect(src.match(/useDroppable\(/g)).toHaveLength(1)
    const leaf = src.slice(src.indexOf('const DropRegistrar = memo('), src.indexOf('function SubColumnDrop('))
    expect(leaf).toMatch(/useDroppable\(\{ id, disabled \}\)/)
    expect(src).not.toMatch(/useDndContext\(|useDndMonitor\(/)
  })
})

describe('BoardView re-renders only the card faces that changed (#3371, real BoardView and CardItem)', { timeout: process.env.CI ? 60_000 : 5_000 }, () => {
  beforeEach(async () => {
    // dnd-kit swallows clicks for 50ms after a drop, and the last test above ends with one.
    await new Promise((r) => setTimeout(r, 60))
    steer.id = null
    Element.prototype.scrollIntoView = vi.fn()
    clearCells()
  })
  afterEach(() => { cleanup() })

  it('selecting a card re-renders every cell but only that card', () => {
    renderBoard()
    expect(Object.keys(faceRenders)).toHaveLength(CARDS.length)
    clearCells()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select card Card 1' }))
    expect(Object.keys(cellRenders)).toHaveLength(80)
    expect(Object.keys(faceRenders)).toEqual(['1'])
    expect(screen.getByRole('checkbox', { name: 'Select card Card 1' })).toBeChecked()
  })

  it('a refetch that brings the same cards back as new objects re-renders no card, and one changed card alone', () => {
    const { rerender } = renderBoard()
    const refetch = (change: Partial<Card> = {}) => {
      clearCells()
      const cards = structuredClone(CARDS).map((c) => (c.id === 2 ? { ...c, ...change } : c))
      mockBoardContextValue = { ...mockBoardContextValue, board: { ...mockBoardContextValue.board!, cards } }
      rerender(app())
    }
    refetch()
    expect(faceRenders).toEqual({})
    refetch({ title: 'Renamed' })
    expect(Object.keys(faceRenders)).toEqual(['2'])
    expect(screen.getByRole('checkbox', { name: 'Select card Renamed' })).toBeInTheDocument()
  })

  // #3373: a card event replaces `board.cards`; only the cells whose cards changed may notice.
  const event = (rerender: (ui: ReactNode) => void, change: (cards: Card[]) => Card[]) => {
    clearCells()
    const board = mockBoardContextValue.board!
    mockBoardContextValue = { ...mockBoardContextValue, board: { ...board, cards: change(board.cards) } }
    rerender(app())
  }
  const edit = (id: number, patch: Partial<Card>) => (cards: Card[]) => cards.map((c) => (c.id === id ? { ...c, ...patch } : c))

  // Every card misses a Warn column's required field, and a member may not drag card 5 (someone else's, assigned to
  // someone else): both derived collections the cells take are non-empty and rebuilt on each event.
  const other = { ...fakeUser, id: 9 }
  const field = { id: 1, uid: 'cf1', name: 'Budget', field_type: 'number', choices: [], position: 0, show_on_card: false } as unknown as BoardFull['custom_field_definitions'][number]
  const strictBoard = (): BoardFull => {
    const b = makeBoard()
    return {
      ...b, current_user_role: 'member', custom_field_definitions: [field],
      columns: b.columns.map((c) => ({ ...c, entry_enforcement: 'warn', entry_requirements: [{ uid: 'r1', field_uid: 'cf1', field_set_uid: null, operator: 'gt', operand: '50000', position: 0 }] }) as unknown as Column),
      cards: b.cards.map((c) => (c.id === 5 ? { ...c, created_by: other, assignee: other } : c)),
    }
  }
  it.each([['a plain board', makeBoard], ['a member board with entry requirements', strictBoard]])('one changed card re-renders its own cell alone, on %s', (_name, make) => {
    mockBoardContextValue = context(make())
    const { rerender } = render(app())
    event(rerender, edit(2, { title: 'Renamed' }))
    expect(cellRenders).toEqual({ '105:200': 1 })
    expect(Object.keys(faceRenders)).toEqual(['2'])
    // A move touches the cell it left and the one it entered.
    event(rerender, edit(2, { column: 107 }))
    expect(cellRenders).toEqual({ '105:200': 1, '107:200': 1 })
    if (make === strictBoard) expect(document.querySelector('[data-card-id="1"]')).toHaveTextContent(/unmet/)
  })

  // The overlay's cells are rebuilt from the cards on every event; a cell whose reading is unchanged keeps its object.
  it.each(['card-count', 'dwell'])('one changed card re-renders its own cell alone with the %s overlay on', (overlay) => {
    localStorage.setItem('board:1:grid-overlay', overlay)
    try {
      const { rerender } = renderBoard()
      expect(document.querySelectorAll('[class*="leading-[13px]"]')).toHaveLength(CARDS.length) // the overlay's badges
      event(rerender, edit(2, { title: 'Renamed' }))
      expect(cellRenders).toEqual({ '105:200': 1 })
      event(rerender, edit(2, { column: 107 }))
      expect(cellRenders).toEqual({ '105:200': 1, '107:200': 1 })
    } finally { localStorage.removeItem('board:1:grid-overlay') }
  })

  // The faces hold through every unrelated event, so the board has to move them when only the time changed.
  it('moves every face onto a new day, and only at a quarter hour (#3371)', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: new Date('2026-06-15T23:50:30Z') })
    try {
      const board = makeBoard()
      mockBoardContextValue = context({ ...board, cards: board.cards.map((c) => (c.id === 2 ? { ...c, due_date: '2026-06-15' } : c)) })
      render(app())
      const face = () => document.querySelector('[data-card-id="2"]')!
      clearCells()
      act(() => { vi.advanceTimersByTime(8 * 60_000) })
      expect(faceRenders).toEqual({})
      expect(face()).not.toHaveTextContent('Overdue')
      act(() => { vi.advanceTimersByTime(2 * 60_000) })
      expect(Object.keys(faceRenders)).toHaveLength(CARDS.length)
      expect(face()).toHaveTextContent('Overdue')
    } finally { cleanup(); vi.useRealTimers() }
  })

  it('removing a card re-renders its cell alone', () => {
    const { rerender } = renderBoard()
    event(rerender, (cards) => cards.filter((c) => c.id !== 2))
    expect(cellRenders).toEqual({ '105:200': 1 })
    expect(faceRenders).toEqual({})
  })
})

describe('BoardView and the socket (#3375)', { timeout: process.env.CI ? 60_000 : 5_000 }, () => {
  afterEach(() => { cleanup(); socket.real = false; vi.unstubAllGlobals() })

  let ws: { onopen?: () => void; onmessage?: (e: { data: string }) => void } = {}
  const connect = async () => {
    vi.stubGlobal('WebSocket', class { close = vi.fn(); constructor() { ws = this as typeof ws } })
    socket.real = true
    renderBoard()
    await act(async () => { ws.onopen?.(); await settle() })
  }

  // #3474: the one render that ends the frame's mark on the live lane order; no cell or card face follows it.
  it('a frame that changes nothing renders the board once, and no cell or card', async () => {
    await connect()
    clearCells()
    boardRenders.n = 0
    act(() => { ws.onmessage?.({ data: JSON.stringify({ event: 'card.parent_changed', data: { card_ids: [] } }) }) })
    expect(boardRenders.n).toBe(1)
    expect(cellRenders).toEqual({})
    expect(faceRenders).toEqual({})
  })

  it('a keepalive ping updates the connection indicator and re-renders nothing else', async () => {
    await connect()
    fireEvent.click(screen.getByTestId('connection-status'))
    expect(screen.queryByText(/Last update/)).not.toBeInTheDocument()
    clearCells()
    boardRenders.n = 0
    act(() => { ws.onmessage?.({ data: JSON.stringify({ event: 'ping' }) }) })
    expect(screen.getByText(/Last update/)).toBeInTheDocument()
    expect(boardRenders.n).toBe(0)
    expect(cellRenders).toEqual({})
  })
})
