import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import CardChildrenTab from '../components/Card/CardChildrenTab'
import { useEscapeStack } from '../hooks/useEscapeStack'
import type { ChildrenState } from '../components/Card/cardChildren'
import { clockTime, moveTime, summarizePreview, useChildBoardPreviews } from '../components/Card/childBoardPreviewState'
import { getBoardFull, getBoardMovements } from '../api/boards'
import type { BoardFull, Card, CardChildRow, CardChildrenRead, CardChildrenRollup, CardMovement } from '../types'

vi.mock('../api/cards', () => ({
  getCardChildren: vi.fn(),
  getChildBoardOptions: vi.fn(),
  getChildCandidates: vi.fn(),
  linkCardParent: vi.fn(),
  moveCard: vi.fn(),
  unlinkCardChild: vi.fn(),
  addChild: vi.fn(),
  getChildrenView: vi.fn(),
}))
vi.mock('../api/boards', () => ({ patchBoard: vi.fn(), getBoardFull: vi.fn(), getBoardMovements: vi.fn() }))

const parentBoard = { id: 1, name: 'Pipeline', cards_can_have_children: true, current_user_role: 'member' as const }
const DAY = 86_400_000

function row(over: Partial<CardChildRow>): CardChildRow {
  return {
    id: 10, title: 'Child', board_id: 7, column_id: 100, column_name: 'To do',
    swimlane_id: 50, swimlane_name: 'Lane', archived: false, position: 0, assignee: null,
    blocked: false, blocked_at: null, priority: 'low', due_date: null, labels: [], ...over,
  }
}

const childCols = [
  { id: 100, name: 'To do', color: '#6B7280', wip_limit: null, is_done: false, card_count: 3 },
  { id: 101, name: 'Doing', color: '#3B82F6', wip_limit: 2, is_done: false, card_count: 2 },
  { id: 102, name: 'Done', color: '#22C55E', wip_limit: null, is_done: true, card_count: 1 },
]

function read(results: CardChildRow[]): CardChildrenRead {
  return {
    count: results.length, visible: true, offset: 0, limit: 50, results,
    board: { id: 7, name: 'Payments API', role: 'member', enforce_wip_limits: false, enforce_wip_hard: false, columns: childCols },
  }
}
const kids = [row({ id: 10, title: 'Card vault migration', column_id: 101 }), row({ id: 11, title: 'Docs', column_id: 102 })]

function state(data: CardChildrenRead | null): ChildrenState {
  return { data, error: false, loading: false, reload: vi.fn() }
}

function card(over: Partial<Card>): Card {
  return { id: 1, title: 'Card', column: 100, blocked_at: null, blocker_count: 0, is_blocked: false, archived_at: null, ...over } as Card
}

function col(id: number, name: string, over: Record<string, unknown> = {}) {
  return { id, name, position: id, wip_limit: null, is_done: false, ...over }
}

function boardFull(cards: Card[], columns = [col(100, 'To do'), col(101, 'Doing', { wip_limit: 2 }), col(102, 'Done', { is_done: true })]): BoardFull {
  return { id: 7, name: 'Payments API', cards, columns } as unknown as BoardFull
}

function move(id: number, over: Partial<CardMovement> = {}): CardMovement {
  return {
    id, card_title: `Move ${id}`, from_column_name: 'To do', to_column_name: 'Doing',
    moved_by: { id: 2, username: 'jordan', display_name: 'Jordan', avatar_url: '' },
    moved_at: new Date(Date.now() - id * 3_600_000).toISOString(),
    ...over,
  } as CardMovement
}

const defaultCards = [
  card({ id: 10, title: 'Card vault migration', column: 101, blocked_at: new Date(Date.now() - 4 * DAY).toISOString(), is_blocked: true }),
  card({ id: 11, title: 'Docs', column: 102 }),
  card({ id: 20, title: 'Ledger export', column: 101 }),
  card({ id: 21, title: 'Refunds', column: 100 }),
]

function mockReads(full: BoardFull = boardFull(defaultCards), moves: CardMovement[] = [move(1), move(2), move(3), move(4), move(5)]) {
  vi.mocked(getBoardFull).mockResolvedValue(full)
  vi.mocked(getBoardMovements).mockResolvedValue({ results: moves, count: moves.length, offset: 0, page_size: 50 })
}

const rollup: CardChildrenRollup = { visible: true, total: 6, done: 2, doing: 3, todo: 0, blocked: 1, last_moved_at: new Date(Date.now() - 2 * 3_600_000).toISOString() }

function renderTab(data: CardChildrenRead | null = read(kids), extra: { rollup?: CardChildrenRollup | null; st?: ChildrenState } = {}) {
  const { st, ...rest } = extra
  return render(<CardChildrenTab board={parentBoard} cardId={5} cardTitle="Checkout v2 launch" state={st ?? state(data)} onExitToTabs={vi.fn()} {...rest} />)
}

const toggle = () => screen.getByRole('button', { name: /Preview board|Hide preview/ })
const well = () => screen.getByRole('region', { name: 'Preview of Payments API' })

beforeEach(() => vi.clearAllMocks())

describe('Children tab group header (#2736)', () => {
  it('shows this card\'s children from the rollup with no request of its own', () => {
    renderTab(read(kids), { rollup })
    const header = screen.getByTestId('child-board-group-header')
    expect(within(header).getByText('This card')).toBeInTheDocument()
    expect(header).toHaveTextContent('2 of 6 done · 1 blocked · moved 2h ago')
    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
    expect(toggle()).toHaveTextContent('Preview board')
    expect(getBoardFull).not.toHaveBeenCalled()
    expect(getBoardMovements).not.toHaveBeenCalled()
  })

  it('falls back to the tab\'s own read when the card carries no rollup', () => {
    renderTab(read(kids))
    expect(screen.getByTestId('child-board-group-header')).toHaveTextContent('1 of 2 done')
  })

  it('a board the viewer can\'t open shows the count only: no header, toggle or preview', () => {
    renderTab({ count: 2, visible: false, offset: 0, limit: 50, results: [] }, { rollup: { visible: false, total: 2 } })
    expect(screen.getByTestId('children-hidden')).toHaveTextContent("2 children on a board you can't open")
    expect(screen.queryByTestId('child-board-group-header')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Preview board' })).not.toBeInTheDocument()
    expect(screen.queryByText(/Payments API/)).not.toBeInTheDocument()
  })
})

describe('Child board preview well (#2736)', () => {
  it('keeps one persistent, empty live region before the first expand, then announces', async () => {
    mockReads()
    renderTab()
    const live = screen.getByTestId('preview-live')
    expect(live).toHaveAttribute('role', 'status')
    expect(live).toBeEmptyDOMElement()
    await userEvent.click(toggle())
    await screen.findByText('1 of 4 done · 25%')
    expect(screen.getByTestId('preview-live')).toBe(live)
    expect(live).toHaveTextContent(/^Preview loaded, updated \d\d:\d\d$/)
    await userEvent.click(toggle())
    expect(live).toBeEmptyDOMElement()
  })

  it('expanding fetches /full/ and one page of movements once; re-expanding reuses it; Refresh refetches', async () => {
    mockReads()
    renderTab()
    await userEvent.click(toggle())
    expect(toggle()).toHaveAttribute('aria-expanded', 'true')
    expect(toggle()).toHaveTextContent('Hide preview')
    expect(document.getElementById(toggle().getAttribute('aria-controls')!)).toContainElement(well())
    await screen.findByText('1 of 4 done · 25%')
    expect(getBoardFull).toHaveBeenCalledTimes(1)
    expect(getBoardFull).toHaveBeenCalledWith(7)
    expect(getBoardMovements).toHaveBeenCalledWith(7, { exclude_type: 'archived,unarchived' })
    expect(within(well()).getByText('Whole board · Preview of Payments API')).toBeInTheDocument()
    expect(within(well()).getByTestId('preview-updated')).toHaveTextContent(/^Updated \d\d:\d\d$/)
    expect(screen.getByTestId('preview-live')).toHaveTextContent(/^Preview loaded, updated \d\d:\d\d$/)

    await userEvent.click(toggle())
    expect(screen.queryByRole('region', { name: 'Preview of Payments API' })).not.toBeInTheDocument()
    await userEvent.click(toggle())
    expect(getBoardFull).toHaveBeenCalledTimes(1)

    await userEvent.click(within(well()).getByRole('button', { name: 'Refresh' }))
    await waitFor(() => expect(getBoardFull).toHaveBeenCalledTimes(2))
    expect(getBoardMovements).toHaveBeenCalledTimes(2)
  })

  it('shows column counts with WIP in words, the oldest blocked, and the last three moves with actor and time', async () => {
    mockReads()
    renderTab()
    await userEvent.click(toggle())
    const tiles = await screen.findByTestId('preview-column-tiles')
    expect(within(tiles).getAllByRole('listitem')).toHaveLength(3)
    expect(within(tiles).getAllByRole('listitem')[1]).toHaveTextContent('Doing2at limit')
    const blocked = screen.getByTestId('preview-blocked-list')
    expect(blocked).toHaveTextContent("Card vault migration · Doing · 4d · this card's")
    expect(screen.getByText('Oldest blocked · 1 on the board')).toBeInTheDocument()
    const moves = within(screen.getByTestId('preview-moves')).getAllByRole('listitem')
    expect(moves).toHaveLength(3)
    expect(moves[0]).toHaveTextContent('Move 1 To do → Doing · Jordan ·')
    const time = moves[0].querySelector('time')!
    expect(time).toHaveAttribute('title', '1h ago')
    expect(time.textContent).toBe(moveTime(move(1).moved_at))
    // Strictly read-only: no Move or Unlink inside the well.
    expect(within(well()).queryByRole('button', { name: /Move|Unlink/ })).not.toBeInTheDocument()
    expect(within(well()).getByRole('link', { name: /Open board/ })).toHaveAttribute('href', '/boards/7')
  })

  it('loading: a static, busy skeleton that keeps the board name and Open board', async () => {
    vi.mocked(getBoardFull).mockReturnValue(new Promise(() => {}))
    vi.mocked(getBoardMovements).mockReturnValue(new Promise(() => {}))
    renderTab()
    await userEvent.click(toggle())
    expect(well()).toHaveAttribute('aria-busy', 'true')
    const skeleton = within(well()).getByTestId('preview-skeleton')
    expect(skeleton).toHaveTextContent('Loading preview…')
    expect(skeleton.innerHTML).not.toMatch(/animate-/)
    expect(screen.getByTestId('preview-live')).toHaveTextContent('Loading preview…')
    expect(within(well()).getByText('Whole board · Preview of Payments API')).toBeInTheDocument()
    expect(within(well()).getByRole('link', { name: /Open board/ })).toBeInTheDocument()
  })

  it('empty: nothing but this card\'s children, with the column and blocked counts', async () => {
    mockReads(boardFull([card({ id: 10, column: 101 }), card({ id: 11, column: 102 }), card({ id: 99, column: 100, archived_at: '2026-11-01T00:00:00Z' })]))
    renderTab()
    await userEvent.click(toggle())
    const empty = await screen.findByTestId('preview-empty')
    expect(empty).toHaveTextContent("This board has no cards besides this card's children.")
    expect(empty).toHaveTextContent('3 columns · 0 blocked')
  })

  it('error: one status line and Retry; focus stays on Retry through the retry', async () => {
    vi.mocked(getBoardFull).mockRejectedValueOnce(new Error('Network Error'))
    vi.mocked(getBoardMovements).mockResolvedValue({ results: [], count: 0, offset: 0, page_size: 50 })
    renderTab()
    await userEvent.click(toggle())
    const status = await within(well()).findByText("Couldn't load the preview. Check your connection and try again.")
    // Said once, by the persistent region; the visible line is not a second live region.
    expect(status).not.toHaveAttribute('role', 'status')
    expect(screen.getByTestId('preview-live')).toHaveTextContent("Couldn't load the preview. Check your connection and try again.")
    let resolve!: (b: BoardFull) => void
    vi.mocked(getBoardFull).mockReturnValueOnce(new Promise((r) => { resolve = r }))
    const retry = within(well()).getByRole('button', { name: 'Retry' })
    await userEvent.click(retry)
    expect(getBoardFull).toHaveBeenCalledTimes(2)
    // Still the same Retry node, still focused, while the retry is in flight.
    expect(within(well()).getByRole('button', { name: 'Retry' })).toBe(retry)
    expect(retry).toHaveFocus()
    expect(retry).toHaveAttribute('aria-disabled', 'true')
    await act(async () => { resolve(boardFull(defaultCards)) })
    expect(await screen.findByText('1 of 4 done · 25%')).toBeInTheDocument()
  })

  it('access revoked mid-session: a 404 says the board isn\'t available and drops the cached preview', async () => {
    mockReads()
    const st = state(read(kids))
    const { rerender } = renderTab(undefined, { st })
    await userEvent.click(toggle())
    await screen.findByText('1 of 4 done · 25%')
    vi.mocked(getBoardFull).mockRejectedValueOnce({ response: { status: 404 } })
    await userEvent.click(within(well()).getByRole('button', { name: 'Refresh' }))
    expect(await within(well()).findByTestId('preview-unavailable')).toHaveTextContent("This board isn't available to you")
    expect(within(well()).queryByText(/done/)).not.toBeInTheDocument()
    expect(within(well()).queryByText(/Card vault migration|Ledger export/)).not.toBeInTheDocument()
    expect(within(well()).queryByRole('link', { name: /Open board/ })).not.toBeInTheDocument()
    expect(within(well()).queryByRole('button', { name: 'Refresh' })).not.toBeInTheDocument()
    // Announced, and the tab re-reads so it can draw the count-only line.
    expect(screen.getByTestId('preview-live')).toHaveTextContent("This board isn't available to you")
    expect(st.reload).toHaveBeenCalledTimes(1)
    rerender(<CardChildrenTab board={parentBoard} cardId={5} cardTitle="Checkout v2 launch" state={state({ count: 2, visible: false, offset: 0, limit: 50, results: [] })} onExitToTabs={vi.fn()} />)
    expect(screen.getByTestId('children-hidden')).toHaveTextContent("2 children on a board you can't open")
    expect(screen.queryByText(/Payments API/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Card vault migration/)).not.toBeInTheDocument()
  })

  it('narrow sheet: Refresh, Retry and Open board carry the 44px target class; wide does not', async () => {
    const RO = globalThis.ResizeObserver
    const width = { w: 540 }
    globalThis.ResizeObserver = class {
      cb: ResizeObserverCallback
      constructor(cb: ResizeObserverCallback) { this.cb = cb }
      observe() { this.cb([{ contentRect: { width: width.w } } as ResizeObserverEntry], this as never) }
      disconnect() {}
      unobserve() {}
    } as never
    try {
      mockReads()
      const { unmount } = renderTab()
      await userEvent.click(toggle())
      await screen.findByText('1 of 4 done · 25%')
      expect(within(well()).getByRole('button', { name: 'Refresh' })).toHaveClass('min-h-11')
      expect(within(well()).getByRole('link', { name: /Open board/ })).toHaveClass('min-h-11')
      unmount()
      vi.mocked(getBoardFull).mockRejectedValueOnce(new Error('Network Error'))
      renderTab()
      await userEvent.click(toggle())
      expect(await within(well()).findByRole('button', { name: 'Retry' })).toHaveClass('min-h-11')
      cleanup()
      width.w = 900
      mockReads()
      renderTab()
      await userEvent.click(toggle())
      await screen.findByText('1 of 4 done · 25%')
      expect(within(well()).getByRole('button', { name: 'Refresh' })).not.toHaveClass('min-h-11')
    } finally { globalThis.ResizeObserver = RO }
  })

  it('a 403 renders exactly what a 404 does', async () => {
    const markup: string[] = []
    for (const status of [404, 403]) {
      vi.mocked(getBoardFull).mockRejectedValueOnce({ response: { status } })
      vi.mocked(getBoardMovements).mockResolvedValue({ results: [], count: 0, offset: 0, page_size: 50 })
      const { unmount } = renderTab()
      await userEvent.click(toggle())
      await within(well()).findByTestId('preview-unavailable')
      markup.push(well().outerHTML.replace(/id="[^"]*"/g, ''))
      unmount()
    }
    expect(markup[0]).toBe(markup[1])
  })

  it('many columns: past six the strip wraps into "name count" chips, at limit in words', async () => {
    const cols = Array.from({ length: 8 }, (_, i) => col(200 + i, `Stage ${i + 1}`, i === 2 ? { wip_limit: 1 } : {}))
    mockReads(boardFull([card({ id: 10, column: 200 }), card({ id: 30, column: 202 }), card({ id: 31, column: 203 })], cols))
    renderTab()
    await userEvent.click(toggle())
    const chips = await screen.findByTestId('preview-column-chips')
    expect(within(chips).getAllByRole('listitem')).toHaveLength(8)
    expect(within(chips).getByText('Stage 3 1 · at limit')).toHaveClass('text-warning')
    expect(within(chips).getByText('Stage 1 1')).toBeInTheDocument()
    expect(screen.queryByTestId('preview-column-tiles')).not.toBeInTheDocument()
  })

  it('blocked-heavy: the blocked count leads; the list is the three oldest, then "+N more blocked"', async () => {
    const ago = (d: number) => new Date(Date.now() - d * DAY).toISOString()
    mockReads(boardFull([
      card({ id: 10, column: 101 }),
      card({ id: 40, title: 'Push cert renewal', column: 101, blocked_at: ago(9) }),
      card({ id: 41, title: 'Crash on Android 12', column: 101, blocked_at: ago(7) }),
      card({ id: 42, title: 'App Store review', column: 101, blocked_at: ago(12) }),
      card({ id: 43, title: 'Waiting on legal', column: 100, blocker_count: 1 }),
      card({ id: 44, title: 'SDK bump', column: 100, blocked_at: ago(1) }),
    ]))
    renderTab()
    await userEvent.click(toggle())
    expect(await screen.findByTestId('preview-blocked-lead')).toHaveTextContent('5 of 6 blocked')
    const items = within(screen.getByTestId('preview-blocked-list')).getAllByRole('listitem')
    expect(items.map((li) => li.textContent?.split(' · ')[0])).toEqual(['App Store review', 'Push cert renewal', 'Crash on Android 12'])
    expect(screen.getByText('+2 more blocked')).toBeInTheDocument()
  })

  it('nested: counts only cards whose children the viewer can open, and never previews them', async () => {
    mockReads(boardFull([
      card({ id: 10, column: 101 }),
      card({ id: 50, column: 100, children_rollup: { visible: true, total: 2, done: 0, doing: 1, todo: 1, blocked: 0, last_moved_at: null } }),
      card({ id: 51, column: 100, children_rollup: { visible: true, total: 1, done: 1, doing: 0, todo: 0, blocked: 0, last_moved_at: null } }),
      card({ id: 52, column: 100, children_rollup: { visible: false, total: 3 } }),
      card({ id: 53, column: 100, children_rollup: { visible: true, total: 0, done: 0, doing: 0, todo: 0, blocked: 0, last_moved_at: null } }),
    ]))
    renderTab()
    await userEvent.click(toggle())
    expect(await screen.findByTestId('preview-nested')).toHaveTextContent("2 of this board's cards have children on other boards. Open the board to see them.")
    expect(within(well()).queryByRole('button', { name: 'Preview board' })).not.toBeInTheDocument()
  })
})

describe('Child board preview keyboard (#2736)', () => {
  it('Enter and Space toggle the disclosure', async () => {
    mockReads()
    renderTab()
    toggle().focus()
    await userEvent.keyboard('{Enter}')
    expect(toggle()).toHaveAttribute('aria-expanded', 'true')
    await userEvent.keyboard(' ')
    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
  })

  it('Esc inside the well collapses it, returns focus to the toggle and leaves the sheet open', async () => {
    mockReads()
    // Stands in for the card sheet's close handler (priority 30).
    const closeSheet = vi.fn()
    renderHook(() => useEscapeStack(() => { closeSheet() }, 30))
    renderTab()
    await userEvent.click(toggle())
    const refresh = await within(well()).findByRole('button', { name: 'Refresh' })
    refresh.focus()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('region', { name: 'Preview of Payments API' })).not.toBeInTheDocument()
    expect(toggle()).toHaveFocus()
    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
    expect(closeSheet).not.toHaveBeenCalled()
    // A second Esc, from the toggle, reaches the sheet.
    await userEvent.keyboard('{Escape}')
    expect(closeSheet).toHaveBeenCalledTimes(1)
  })

  it('Esc with focus outside the well leaves it open and goes to the sheet', async () => {
    mockReads()
    const closeSheet = vi.fn()
    renderHook(() => useEscapeStack(() => { closeSheet() }, 30))
    renderTab()
    await userEvent.click(toggle())
    toggle().focus()
    await userEvent.keyboard('{Escape}')
    expect(well()).toBeInTheDocument()
    expect(closeSheet).toHaveBeenCalledTimes(1)
  })

  it('O inside the well opens the board; O outside it does nothing', async () => {
    mockReads()
    function Where() { return <span data-testid="path">{useLocation().pathname}</span> }
    const path = () => screen.getByTestId('path').textContent
    render(
      <MemoryRouter initialEntries={['/boards/1']}>
        <Routes><Route path="*" element={<><Where /><CardChildrenTab board={parentBoard} cardId={5} cardTitle="P" state={state(read(kids))} onExitToTabs={vi.fn()} /></>} /></Routes>
      </MemoryRouter>,
    )
    await userEvent.click(toggle())
    await screen.findByText('1 of 4 done · 25%')
    toggle().focus()
    await userEvent.keyboard('o')
    expect(path()).toBe('/boards/1')
    fireEvent.keyDown(within(well()).getByRole('button', { name: 'Refresh' }), { key: 'o' })
    expect(path()).toBe('/boards/7')
  })
})

describe('useChildBoardPreviews (#2736)', () => {
  it('holds several open wells, fetches only boards not yet loaded, and ignores a superseded answer', async () => {
    const answers: Record<number, ((b: BoardFull) => void)[]> = { 7: [], 8: [] }
    vi.mocked(getBoardFull).mockImplementation((id: number) => new Promise((r) => { answers[id].push(r) }))
    vi.mocked(getBoardMovements).mockResolvedValue({ results: [], count: 0, offset: 0, page_size: 50 })
    const { result } = renderHook(() => useChildBoardPreviews())
    const opener = document.createElement('button')
    act(() => { result.current.open(7, opener); result.current.open(8) })
    expect(result.current.isExpanded(7) && result.current.isExpanded(8)).toBe(true)
    expect(getBoardFull).toHaveBeenCalledTimes(2)
    act(() => result.current.refresh(7))
    await act(async () => { answers[7][1]({ id: 7, name: 'Newer', cards: [], columns: [] } as unknown as BoardFull) })
    await act(async () => { answers[7][0]({ id: 7, name: 'Older', cards: [], columns: [] } as unknown as BoardFull) })
    expect(result.current.entry(7)?.data?.board.name).toBe('Newer')
    act(() => result.current.open(7))
    expect(getBoardFull).toHaveBeenCalledTimes(3)
    let back: HTMLElement | null = null
    act(() => { back = result.current.close(7) })
    expect(back).toBe(opener)
    expect(result.current.isExpanded(7)).toBe(false)
    expect(result.current.isExpanded(8)).toBe(true)
  })
})

describe('summarizePreview and times (#2736)', () => {
  it('counts a blocked card in a done column as blocked, not done, and a zero limit as no limit', () => {
    const s = summarizePreview(boardFull(
      [card({ id: 1, column: 102, blocked_at: '2026-11-01T00:00:00Z' }), card({ id: 2, column: 102 }), card({ id: 3, column: 101 })],
      [col(101, 'Doing', { wip_limit: 0 }), col(102, 'Done', { is_done: true, wip_limit: 1 })],
    ), new Set([3]))
    expect(s).toMatchObject({ total: 3, done: 1, pct: 33, blocked: 1, blockedLeads: false, empty: false })
    expect(s.columns.map((c) => c.wip)).toEqual(['', 'over limit'])
    expect(summarizePreview(boardFull([]), new Set()).pct).toBe(0)
  })

  it('formats in the viewer\'s time zone and survives an unknown one', () => {
    const t = Date.UTC(2026, 10, 28, 19, 2)
    expect(clockTime(t, 'UTC')).toBe('19:02')
    expect(clockTime(t, 'Not/AZone')).toMatch(/^\d\d:\d\d$/)
    expect(moveTime(new Date(t).toISOString(), 'UTC')).toMatch(/19:02/)
    expect(moveTime(new Date(t).toISOString(), 'Not/AZone')).toMatch(/\d\d:\d\d/)
  })
})
