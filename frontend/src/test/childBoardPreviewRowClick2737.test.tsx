import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import CardChildrenTab from '../components/Card/CardChildrenTab'
import type { ChildrenState } from '../components/Card/cardChildren'
import { encodeScrollParam, parseScrollParam } from '../utils/parentReturnScroll'
import { peekBoardSeed, clearBoardSeed, stashBoardSeed } from '../hooks/boardSeed'
import { getBoardFull, getBoardMovements } from '../api/boards'
import type { BoardFull, Card, CardChildRow, CardChildrenRead, CardMovement } from '../types'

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


function renderTab(data: CardChildrenRead | null = read(kids), extra: { st?: ChildrenState } = {}) {
  const { st, ...rest } = extra
  return render(<CardChildrenTab board={parentBoard} cardId={5} cardTitle="Checkout v2 launch" state={st ?? state(data)} onExitToTabs={vi.fn()} {...rest} />)
}


const rowBtn = (name: RegExp) => screen.getByRole('button', { name })
const well = () => screen.getByRole('region', { name: 'Preview of Payments API' })

function Where() { const l = useLocation(); return <span data-testid="path">{l.pathname + l.search}</span> }
function renderRouted(extra: { children?: React.ReactNode } = {}) {
  return render(
    <MemoryRouter initialEntries={['/boards/1']}>
      <Routes><Route path="*" element={<><Where />{extra.children}<CardChildrenTab board={parentBoard} cardId={5} cardTitle="P" state={state(read(kids))} onExitToTabs={vi.fn()} /></>} /></Routes>
    </MemoryRouter>,
  )
}

beforeEach(() => { vi.clearAllMocks(); clearBoardSeed(); window.localStorage.clear() })

describe('Children tab row click opens the preview (#2737)', () => {
  it('a row click expands the well in place, never navigates, pins the clicked line and rings the row', async () => {
    mockReads()
    renderRouted()
    await userEvent.click(rowBtn(/^Card vault migration/))
    expect(screen.getByTestId('path')).toHaveTextContent('/boards/1')
    const pinned = await screen.findByTestId('preview-pinned')
    expect(pinned).toHaveTextContent(/^You clicked Card vault migration · Doing$/)
    expect(rowBtn(/^Card vault migration/)).toHaveClass('ring-2')
    expect(well()).toHaveFocus()
  })

  it('Enter on a focused row does the same', async () => {
    mockReads()
    renderRouted()
    rowBtn(/^Docs/).focus()
    await userEvent.keyboard('{Enter}')
    expect(await screen.findByTestId('preview-pinned')).toHaveTextContent('You clicked Docs · Done')
    expect(screen.getByTestId('path')).toHaveTextContent('/boards/1')
  })

  it('the pinned line shows how long a blocked card has been blocked, and exists when the card is in no well list', async () => {
    const blockedKid = row({ id: 12, title: 'Hidden gem', column_id: 101, blocked: true, blocked_at: new Date(Date.now() - 4 * DAY).toISOString() })
    mockReads(boardFull([card({ id: 99, title: 'Other', column: 100 })]))
    render(<MemoryRouter><CardChildrenTab board={parentBoard} cardId={5} cardTitle="P" state={state(read([blockedKid]))} onExitToTabs={vi.fn()} /></MemoryRouter>)
    await userEvent.click(rowBtn(/^Hidden gem/))
    expect(await screen.findByTestId('preview-pinned')).toHaveTextContent(/^You clicked Hidden gem · Doing · blocked 4d/)
  })

  it('Esc collapses the well and returns focus to the row that opened it', async () => {
    mockReads()
    renderRouted()
    await userEvent.click(rowBtn(/^Card vault migration/))
    await screen.findByTestId('preview-pinned')
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('region', { name: 'Preview of Payments API' })).not.toBeInTheDocument()
    expect(rowBtn(/^Card vault migration/)).toHaveFocus()
    expect(rowBtn(/^Card vault migration/)).not.toHaveClass('ring-2')
  })

  it('O opens the board on the clicked card with from_parent; a toggle-opened well opens the plain board', async () => {
    mockReads()
    renderRouted()
    await userEvent.click(rowBtn(/^Card vault migration/))
    await screen.findByTestId('preview-pinned')
    await userEvent.keyboard('o')
    expect(screen.getByTestId('path')).toHaveTextContent('/boards/7?card=10&from_parent=5')
  })

  it.each([
    ['Hide preview', async () => { await userEvent.click(screen.getByRole('button', { name: 'Hide preview' })) }],
    ['Collapse all previews', async () => { await userEvent.click(screen.getByRole('button', { name: /Collapse all previews/ })) }],
    ['E', async () => { rowBtn(/^Card vault migration/).focus(); await userEvent.keyboard('e') }],
  ])('closing the well with %s clears the clicked row, so a toggle-opened well is plain', async (_name, close) => {
    mockReads()
    renderRouted()
    await userEvent.click(rowBtn(/^Card vault migration/))
    await screen.findByTestId('preview-pinned')
    await close()
    expect(screen.queryByRole('region', { name: 'Preview of Payments API' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Preview board' }))
    await screen.findByText('1 of 4 done · 25%')
    expect(screen.queryByTestId('preview-pinned')).not.toBeInTheDocument()
    expect(rowBtn(/^Card vault migration/)).not.toHaveClass('ring-2')
    expect(well()).not.toHaveFocus()
    expect(screen.getByRole('link', { name: /Open board/ })).toHaveAttribute('href', '/boards/7')
  })

  it('Open board without a clicked row has no from_parent', async () => {
    mockReads()
    renderRouted()
    await userEvent.click(screen.getByRole('button', { name: 'Preview board' }))
    await screen.findByText('1 of 4 done · 25%')
    expect(screen.getByRole('link', { name: /Open board/ })).toHaveAttribute('href', '/boards/7')
  })

  it('shows the one-time note, and Got it hides it for good', async () => {
    mockReads()
    const { unmount } = renderRouted()
    expect(screen.getByTestId('children-click-note')).toHaveTextContent('New: clicking a child shows its board here. To go to it, use Open board.')
    await userEvent.click(screen.getByRole('button', { name: 'Got it' }))
    expect(screen.queryByTestId('children-click-note')).not.toBeInTheDocument()
    unmount()
    renderRouted()
    expect(screen.queryByTestId('children-click-note')).not.toBeInTheDocument()
  })

  it('survives a browser with no storage', async () => {
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    renderRouted()
    await userEvent.click(screen.getByRole('button', { name: 'Got it' }))
    expect(screen.queryByTestId('children-click-note')).not.toBeInTheDocument()
    spy.mockRestore(); set.mockRestore()
  })
})

describe('Expand all previews and E (#2738)', () => {
  it('the tab carries the shortcut scope and the button toggles the previews', async () => {
    mockReads()
    renderTab()
    expect(screen.getByTestId('card-children-tab')).toHaveAttribute('data-shortcut-scope', 'children-previews')
    await userEvent.click(screen.getByRole('button', { name: /Expand all previews/ }))
    await screen.findByText('1 of 4 done · 25%')
    expect(getBoardFull).toHaveBeenCalledTimes(1)
    await userEvent.click(screen.getByRole('button', { name: /Collapse all previews/ }))
    expect(screen.queryByRole('region', { name: 'Preview of Payments API' })).not.toBeInTheDocument()
    // Expanding again reuses the read already held.
    await userEvent.click(screen.getByRole('button', { name: /Expand all previews/ }))
    expect(getBoardFull).toHaveBeenCalledTimes(1)
  })

  it('E inside the tab toggles the previews and does not reach the board', async () => {
    mockReads()
    renderTab()
    rowBtn(/^Docs/).focus()
    await userEvent.keyboard('e')
    expect(await screen.findByRole('region', { name: 'Preview of Payments API' })).toBeInTheDocument()
    await userEvent.keyboard('E')
    expect(screen.queryByRole('region', { name: 'Preview of Payments API' })).not.toBeInTheDocument()
  })

  it('E works inside the card sheet dialog that surrounds the tab, but not inside a dialog opened in the tab', async () => {
    mockReads()
    render(<div role="dialog" aria-label="Card"><CardChildrenTab board={parentBoard} cardId={5} cardTitle="P" state={state(read(kids))} onExitToTabs={vi.fn()} /></div>)
    rowBtn(/^Docs/).focus()
    await userEvent.keyboard('e')
    expect(await screen.findByRole('region', { name: 'Preview of Payments API' })).toBeInTheDocument()
    await userEvent.keyboard('e')
    const inner = document.createElement('div')
    inner.setAttribute('role', 'dialog')
    const btn = document.createElement('button')
    inner.appendChild(btn)
    screen.getByTestId('card-children-tab').appendChild(inner)
    fireEvent.keyDown(btn, { key: 'e' })
    expect(screen.queryByRole('region', { name: 'Preview of Payments API' })).not.toBeInTheDocument()
  })

  it('E is ignored while typing and with a modifier', async () => {
    mockReads()
    renderTab()
    const input = document.createElement('input')
    screen.getByTestId('card-children-tab').appendChild(input)
    fireEvent.keyDown(input, { key: 'e' })
    fireEvent.keyDown(rowBtn(/^Docs/), { key: 'e', metaKey: true })
    expect(screen.queryByRole('region', { name: 'Preview of Payments API' })).not.toBeInTheDocument()
  })
})

describe('board seed handoff (#2749)', () => {
  it('Open board stashes the read the well holds, and it is gone after clearing', async () => {
    mockReads()
    renderRouted()
    await userEvent.click(screen.getByRole('button', { name: 'Preview board' }))
    await screen.findByText('1 of 4 done · 25%')
    expect(peekBoardSeed(7)).toBeNull()
    await userEvent.click(screen.getByRole('link', { name: /Open board/ }))
    expect(peekBoardSeed(7)?.name).toBe('Payments API')
    expect(peekBoardSeed(8)).toBeNull()
    clearBoardSeed()
    expect(peekBoardSeed(7)).toBeNull()
  })

  it('a modified click on Open board (new tab) does not stash a seed', async () => {
    mockReads()
    renderRouted()
    await userEvent.click(screen.getByRole('button', { name: 'Preview board' }))
    await screen.findByText('1 of 4 done · 25%')
    fireEvent.click(screen.getByRole('link', { name: /Open board/ }), { ctrlKey: true })
    expect(peekBoardSeed(7)).toBeNull()
  })

  it('a seed expires', () => {
    vi.useFakeTimers()
    try {
      stash()
      expect(peekBoardSeed(7)).not.toBeNull()
      vi.advanceTimersByTime(31_000)
      expect(peekBoardSeed(7)).toBeNull()
    } finally { vi.useRealTimers() }
  })
})
function stash() { stashBoardSeed(boardFull([])) }

describe('parent scroll carried across Open board (#2740)', () => {
  it('Open board from a clicked row carries the parent board scroll as from_scroll; none when not scrolled', async () => {
    mockReads()
    const scroller = document.createElement('div')
    scroller.setAttribute('data-board-scroll', '')
    document.body.appendChild(scroller)
    try {
      renderRouted()
      await userEvent.click(rowBtn(/^Card vault migration/))
      await screen.findByTestId('preview-pinned')
      scroller.scrollTop = 340
      scroller.scrollLeft = 120
      await userEvent.keyboard('o')
      expect(screen.getByTestId('path')).toHaveTextContent('/boards/7?card=10&from_parent=5&from_scroll=120x340')
    } finally { scroller.remove() }
  })

  it('encodes and parses defensively', () => {
    expect(encodeScrollParam({ left: 12.4, top: -5 })).toBe('12x0')
    expect(parseScrollParam('120x340')).toEqual({ left: 120, top: 340 })
    for (const bad of [null, '', 'x', '1x', '-1x2', '1x2x3', 'ax1', '99999999x1']) expect(parseScrollParam(bad)).toBeNull()
  })
})
