/** #446: the History view's All activity list, its filters, paging, states and card links. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useSearchParams } from 'react-router-dom'
import HistoryView from '../components/Board/HistoryView'
import type { BoardFull, BoardTimelineEntry, User } from '../types'

vi.mock('../api/boards', () => ({ getBoardTimeline: vi.fn(), getBoardMovements: vi.fn(), exportBoardMovementsCsv: vi.fn() }))
import { getBoardMovements, getBoardTimeline } from '../api/boards'
import { filledAlert, filledAlerts, findFilledAlert } from "./findAlert";
const timeline = vi.mocked(getBoardTimeline)
const movements = vi.mocked(getBoardMovements)

const alice = { id: 5, username: 'alice', display_name: 'Alice', avatar_url: '' }
const guest = { id: 9, username: 'guest', display_name: 'Guest', avatar_url: '' }
const board = {
  id: 1,
  columns: [{ id: 10, uid: 'c1', name: 'Todo', position: 0 }],
  swimlanes: [{ id: 21, uid: 's2', name: 'Globex', position: 1 }, { id: 20, uid: 's1', name: 'Acme', position: 0 }],
  members: [{ id: 1, user: alice, role: 'admin', joined_at: '' }],
  cards: [{ id: 42, title: 'Live card' }],
  capabilities: { movement_export: true },
} as unknown as BoardFull
const user = { id: 5, username: 'alice', date_format: 'YYYY-MM-DD' } as unknown as User

let nextId = 1
const live = { id: 42, uid: 'u42', title: 'Live card', archived: false, deleted: false }
function entry(over: Partial<BoardTimelineEntry> = {}): BoardTimelineEntry {
  return {
    id: nextId++, kind: 'activity', ts: '2026-05-10T12:00:00Z', actor: alice, event_type: 'comment_added',
    data: { event_type: 'comment_added', from_value: '', to_value: '' }, imported_from_username: null, card: live, ...over,
  }
}
function move(data: Record<string, unknown>, over: Partial<BoardTimelineEntry> = {}) {
  return entry({
    kind: 'move', event_type: 'move',
    data: {
      from_column: 1, from_column_name: 'Qualified', to_column: 2, to_column_name: 'Discovery', from_swimlane_name: 'Acme',
      to_swimlane_name: 'Acme', movement_type: 'move', entry_unmet: null, ...data,
    },
    ...over,
  })
}
const page = (results: BoardTimelineEntry[], next_cursor: string | null = null) => ({ results, next_cursor })

const onOpenCard = vi.fn()
/** Stands in for BoardView, which owns the URL. */
function Host({ open }: { open: boolean }) {
  const [searchParams, setSearchParams] = useSearchParams()
  return (
    <>
      <HistoryView board={board} urlSource={{ searchParams, setSearchParams }} currentUser={user} onOpenCard={onOpenCard} cardOpen={open} />
      <span data-testid="search">{`?${searchParams}`}</span>
    </>
  )
}
function view(search = '?view=history&history=all', cardOpen = false) {
  const ui = (open: boolean) => (
    <MemoryRouter initialEntries={[`/boards/1${search}`]}>
      <Host open={open} />
    </MemoryRouter>
  )
  const r = render(ui(cardOpen))
  return { ...r, setOpen: (open: boolean) => r.rerender(ui(open)) }
}
const rows = () => screen.getAllByTestId('timeline-entry')
const lastParams = () => timeline.mock.calls.at(-1)![1]
const pick = async (filter: string, option: string) => {
  fireEvent.click(screen.getByRole('button', { name: (n) => n.includes(filter) }))
  fireEvent.click(await screen.findByRole('menuitem', { name: option }))
}

beforeEach(() => {
  vi.clearAllMocks()
  timeline.mockResolvedValue(page([entry()]))
  movements.mockResolvedValue({ results: [], count: 0, offset: 0, page_size: 50 })
})

describe('the Moves and All activity switch', () => {
  it('opens on Moves, and keeps the choice in the URL', async () => {
    view('?view=history&column_id=10&show=stale')
    expect(await screen.findByTestId('movement-history-view')).toBeInTheDocument()
    expect(movements.mock.calls[0][1]).toMatchObject({ to_column_id: '10' })
    const group = screen.getByRole('group', { name: 'History shows' })
    expect(within(group).getByRole('button', { name: 'Moves' })).toHaveAttribute('aria-pressed', 'true')

    fireEvent.click(within(group).getByRole('button', { name: 'All activity' }))
    expect(await screen.findByTestId('board-timeline-view')).toBeInTheDocument()
    // The board's quick filters (?show=) are not History's to touch.
    expect(screen.getByTestId('search')).toHaveTextContent('?view=history&show=stale&history=all')

    fireEvent.click(within(group).getByRole('button', { name: 'Moves' }))
    await waitFor(() => expect(movements.mock.calls.at(-1)![1]).not.toHaveProperty('to_column_id'))
    expect(screen.getByTestId('search')).toHaveTextContent('?view=history&show=stale')
  })

  it('does nothing when the active one is pressed', async () => {
    view()
    await screen.findByRole('list', { name: 'Board activity' })
    fireEvent.click(screen.getByRole('button', { name: 'All activity' }))
    expect(timeline).toHaveBeenCalledTimes(1)
  })

  it('has no Column filter and no Export CSV', async () => {
    view()
    await screen.findByRole('list', { name: 'Board activity' })
    expect(screen.queryByRole('button', { name: /Column/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Export CSV' })).toBeNull()
  })
})

describe('rows', () => {
  it('says what happened to each card, by whom and when', async () => {
    timeline.mockResolvedValue(page([
      move({}),
      move({ to_swimlane_name: 'Globex', from_gates_open: 1, entry_unmet: [{ name: 'Budget' }] }),
      move({ from_column: null, from_column_name: '' }, { actor: null }),
      move({ movement_type: 'archived' }),
      move({ movement_type: 'unarchived' }),
      entry({ kind: 'gate', event_type: 'gate_passed', data: { kind: 'pass', column_name: 'Build', sub_column_name: 'Review', to_index: 1, cause: 'move' } }),
      entry({ event_type: 'due_date_change', data: { from_value: '', to_value: '2026-06-01' }, imported_from_username: 'ada' }),
    ]))
    view()
    await screen.findByRole('list', { name: 'Board activity' })
    const text = rows().map((r) => r.textContent)
    expect(text[0]).toMatch(/^Live cardQualified → DiscoveryAlice · 2026-05-10/)
    expect(text[1]).toContain('Qualified → Discovery · Globex · left 1 sub-column early · 1 entry requirement not met')
    const note = screen.getByTestId('timeline-entry-note')
    expect(note).toHaveClass('text-fg-tertiary')
    expect(note).not.toHaveClass('text-warning-on-tint')
    expect(text[2]).toContain('Created in DiscoveryUnknown · ')
    expect(text[3]).toContain('Archived')
    expect(text[4]).toContain('Reactivated')
    expect(text[5]).toContain('Moved to Review in Build')
    expect(text[6]).toContain('Due date: (none) → 2026-06-01')
    expect(text[6]).toContain('imported, originally ada')
    expect(rows()[0].querySelector('time')).toHaveAttribute('dateTime', '2026-05-10T12:00:00Z')
  })

  it('leaves out a kind it does not know', async () => {
    timeline.mockResolvedValue(page([entry({ kind: 'future' as 'move' }), entry()]))
    view()
    await screen.findByRole('list', { name: 'Board activity' })
    expect(rows()).toHaveLength(1)
  })

  it('links only a card that is on the board, and tags archived and deleted ones', async () => {
    timeline.mockResolvedValue(page([
      entry(),
      entry({ card: { id: 7, uid: 'a', title: 'Old', archived: true, deleted: false } }),
      entry({ card: { id: null, uid: 'b', title: 'Gone', archived: false, deleted: true } }),
      entry({ card: { id: 8, uid: 'c', title: 'New elsewhere', archived: false, deleted: false } }),
    ]))
    view()
    fireEvent.click(await screen.findByRole('button', { name: 'Live card' }))
    expect(onOpenCard).toHaveBeenCalledWith(42)
    const [, archived, deleted, missing] = rows()
    for (const r of [archived, deleted, missing]) expect(within(r).queryByRole('button')).toBeNull()
    expect(within(archived).getByText('Archived')).toBeInTheDocument()
    expect(within(deleted).getByText('Deleted')).toBeInTheDocument()
    expect(missing).not.toHaveTextContent(/Archived|Deleted/)
  })

  it('returns focus to the title when the card closes', async () => {
    const { setOpen } = view()
    const title = await screen.findByRole('button', { name: 'Live card' })
    fireEvent.click(title)
    setOpen(true)
    expect(document.body).toHaveFocus()
    setOpen(false)
    expect(title).toHaveFocus()
  })
})

describe('filters', () => {
  it.each([
    ['Comments', 'comment'],
    ['Moves', 'move,gate'],
    ['Field changes', 'field,checklist,attachment,system'],
    ['Blocks', 'block'],
    ['Archived', 'archive'],
  ])('Action %s asks for %s', async (label, groups) => {
    view()
    await screen.findByRole('list', { name: 'Board activity' })
    await pick('Action', label)
    await waitFor(() => expect(lastParams()).toEqual({ event_types: groups }))
  })

  it('combines user, swimlane and dates, and clears them', async () => {
    timeline.mockResolvedValue(page([entry({ actor: guest })]))
    view()
    await screen.findByRole('list', { name: 'Board activity' })
    // Someone who is not in the member list but appears in the results can be picked.
    await pick('User', 'Guest')
    await pick('Current swimlane', 'Globex')
    fireEvent.change(screen.getByLabelText('Since date'), { target: { value: '2026-05-01' } })
    fireEvent.change(screen.getByLabelText('Until date'), { target: { value: '2026-05-31' } })
    await waitFor(() => expect(lastParams()).toEqual({ actor_id: '9', swimlane_id: '21', since: '2026-05-01', until: '2026-05-31' }))
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    await waitFor(() => expect(lastParams()).toEqual({}))
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull()
  })

  it('drops an answer that arrives after the filter changed', async () => {
    let late: (p: ReturnType<typeof page>) => void = () => {}
    timeline.mockReturnValueOnce(new Promise((r) => { late = r }))
    timeline.mockResolvedValue(page([entry({ card: { ...live, id: 1, title: 'Filtered' } })]))
    view()
    await pick('Action', 'Comments')
    expect(await screen.findByText('Filtered')).toBeInTheDocument()
    await act(async () => late(page([entry({ card: { ...live, id: 1, title: 'Stale' } })])))
    expect(screen.queryByText('Stale')).toBeNull()
  })
})

describe('states and paging', () => {
  it('tells an empty board from an empty filter', async () => {
    timeline.mockResolvedValue(page([]))
    view()
    expect(await screen.findByText('No activity recorded yet.')).toBeInTheDocument()
    await pick('Action', 'Blocks')
    expect(await screen.findByText('No activity matches the current filters.')).toBeInTheDocument()
  })

  it('offers Retry when the first load fails, and focuses the view once it works', async () => {
    timeline.mockRejectedValueOnce(new Error('x')).mockRejectedValueOnce(new Error('x'))
    view()
    expect(await findFilledAlert()).toHaveTextContent('Failed to load activity.')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(timeline).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Retry' })).toHaveAttribute('aria-disabled', 'false'))
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('list', { name: 'Board activity' })).toBeInTheDocument()
    expect(screen.getByTestId('board-timeline-view')).toHaveFocus()
  })

  it('Refresh retries a failed first load and keeps its own focus', async () => {
    timeline.mockRejectedValueOnce(new Error('x'))
    view()
    await findFilledAlert()
    const refresh = screen.getByRole('button', { name: 'Refresh' })
    refresh.focus()
    fireEvent.click(refresh)
    expect(await screen.findByRole('list', { name: 'Board activity' })).toBeInTheDocument()
    expect(refresh).toHaveFocus()
  })

  it('loads more without repeating a row, keeps the rows on failure, and moves focus off the last button', async () => {
    const first = entry()
    const second = entry()
    timeline.mockResolvedValueOnce(page([first], 'CUR')).mockRejectedValueOnce(new Error('x')).mockResolvedValueOnce(page([first, second]))
    view()
    const button = await screen.findByRole('button', { name: 'Load more' })
    button.focus()
    fireEvent.click(button)
    expect(button).toHaveTextContent('Loading…')
    fireEvent.click(button)
    expect(await findFilledAlert()).toHaveTextContent("Couldn't load more.")
    expect(rows()).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(rows()).toHaveLength(2))
    expect(timeline).toHaveBeenCalledTimes(3)
    expect(lastParams()).toEqual({ cursor: 'CUR' })
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
    expect(rows()[1]).toHaveFocus()
    // Only that row is focusable: a click on another must not ring it.
    expect(rows()[0]).not.toHaveAttribute('tabindex')
    expect(screen.getByRole('status')).toHaveTextContent('1 more entry loaded')
  })

  it('refreshes in place, keeping the rows when that fails', async () => {
    view()
    await screen.findByRole('list', { name: 'Board activity' })
    timeline.mockRejectedValueOnce(new Error('x'))
    const refresh = screen.getByRole('button', { name: 'Refresh' })
    fireEvent.click(refresh)
    expect(refresh).toHaveTextContent('Refreshing…')
    expect(rows()).toHaveLength(1)
    expect(await findFilledAlert()).toHaveTextContent("Couldn't refresh.")
    expect(rows()).toHaveLength(1)
    // The message sits outside the scroller, and Retry keeps its place and focus while it runs.
    expect(screen.getByRole('list').parentElement).not.toContainElement(filledAlert())
    timeline.mockResolvedValueOnce(page([entry(), entry()]))
    const retry = screen.getByRole('button', { name: 'Retry' })
    retry.focus()
    fireEvent.click(retry)
    expect(retry).toHaveFocus()
    await waitFor(() => expect(rows()).toHaveLength(2))
    expect((filledAlerts()[0] ?? null)).toBeNull()
    expect(screen.getByTestId('board-timeline-view')).toHaveFocus()
  })
})
