import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { ReactNode } from 'react'
import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import NavDrawer from '../components/Layout/NavDrawer'
import { NavDrawerContext, ShellNavDataContext } from '../contexts/ShellNavContext'
import type { ShellNavData } from '../contexts/ShellNavContext'
import { useLoadShellNavData } from '../hooks/useLoadShellNavData'
import type { Board, BoardFlowLink, Group, User } from '../types'

const mockListBoardFlows = vi.fn()
const mockListAllBoards = vi.fn<() => Promise<unknown[]>>(() => Promise.resolve([]))
vi.mock('../api/boards', () => ({
  listAllBoards: () => mockListAllBoards(),
  listStarredBoards: vi.fn(() => Promise.resolve([])),
  listBoardFlows: () => mockListBoardFlows(),
}))
vi.mock('../api/groups', () => ({ listAllGroups: vi.fn(() => Promise.resolve([])) }))

const board = (id: number, name: string, group: number | null) =>
  ({ id, name, group, effective_health_status: null }) as unknown as Board
const groups = [{ id: 10, name: 'Revenue', parent: null }, { id: 11, name: 'Delivery', parent: null }] as unknown as Group[]
const boards = [board(1, 'Sales', 10), board(2, 'Alpha', 11), board(3, 'Beta', 11), board(4, 'Mine', null)]
const user = { id: 1, username: 'jane', is_site_admin: false } as unknown as User
const pair = (upstream: number, downstream: number): BoardFlowLink => ({ upstream, downstream })

const reloadFlows = vi.fn()
let open = true

function tree(flows: BoardFlowLink[], flowsFromPoll: boolean) {
  const value: ShellNavData = {
    loading: false, groups, boards, starredBoards: [], recentBoards: [],
    addBoard: () => {}, removeBoard: () => {}, addGroup: () => {}, removeGroup: () => {},
    flows, flowsStatus: 'loaded', flowsFromPoll, reloadFlows,
  }
  const drawer = { open, setOpen: vi.fn(), toggle: vi.fn(), menuButtonRef: { current: null }, registerHeader: () => () => {} }
  return (
    <MemoryRouter>
      <button type="button">Outside the drawer</button>
      <NavDrawerContext.Provider value={drawer}>
        <ShellNavDataContext.Provider value={value}>
          <NavDrawer user={user} />
        </ShellNavDataContext.Provider>
      </NavDrawerContext.Provider>
    </MemoryRouter>
  )
}

/** Renders the drawer; `poll` delivers new pairs the way a background read does. */
function renderDrawer(flows: BoardFlowLink[]) {
  const view = render(tree(flows, false))
  return {
    poll: (next: BoardFlowLink[]) => view.rerender(tree(next, true)),
    read: (next: BoardFlowLink[]) => view.rerender(tree(next, false)),
  }
}

const toggleOf = (name: string) => screen.getByRole('button', { name: (label) => label.includes('downstream board') && label.endsWith(` of ${name}`) })
/** The board's own link (its name also carries the status dot's text). */
const mineLink = () => document.querySelector<HTMLElement>('[data-flow-link="4"]')!
const list = (name: string) => screen.getByRole('list', { name: `Downstream of ${name}` })
const row = (name: string, upstream = 'Sales') => within(list(upstream)).getByRole('link', { name: (label) => label.startsWith(name) })

beforeEach(() => {
  vi.useFakeTimers()
  open = true
  reloadFlows.mockReset()
  mockListBoardFlows.mockReset()
  mockListAllBoards.mockReset()
  mockListAllBoards.mockResolvedValue([])
  localStorage.clear()
  localStorage.setItem('visiban.navDownstream', JSON.stringify({ open: [1, 4], all: [] }))
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('drawer poll (#2853)', () => {
  it('polls every 30s while open, skips a hidden tab, and stops when closed', () => {
    const view = renderDrawer([pair(1, 2)])
    reloadFlows.mockClear()
    act(() => { vi.advanceTimersByTime(30_000) })
    expect(reloadFlows.mock.calls).toEqual([['poll']])
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    act(() => { vi.advanceTimersByTime(30_000) })
    expect(reloadFlows).toHaveBeenCalledTimes(1)
    visibility.mockRestore()
    open = false
    view.read([pair(1, 2)])
    act(() => { vi.advanceTimersByTime(90_000) })
    // Closing is reported once (#2871); nothing polls after it.
    expect(reloadFlows.mock.calls).toEqual([['poll'], ['closed']])
  })
})

describe('Added now (#2853)', () => {
  it('marks a row a poll added for 10 seconds, keeping its group in the name', () => {
    const view = renderDrawer([pair(1, 3)])
    view.poll([pair(1, 3), pair(1, 2)])
    expect(toggleOf('Sales')).toHaveTextContent('2')
    const added = row('Alpha')
    expect(added).toHaveTextContent('Added now')
    expect(added).toHaveAccessibleName(/^Alpha\s*,\s*Added now\s*, in Delivery\s*, downstream of Sales$/)
    expect(added.className).toContain('motion-reduce:animate-none')
    expect(row('Beta')).not.toHaveTextContent('Added now')
    // Sorted place, not appended.
    expect(within(list('Sales')).getAllByRole('link')[0]).toBe(added)
    // A later poll with nothing new does not restart the clock.
    act(() => { vi.advanceTimersByTime(6_000) })
    view.poll([pair(1, 3), pair(1, 2)])
    act(() => { vi.advanceTimersByTime(3_999) })
    expect(added).toHaveTextContent('Added now')
    act(() => { vi.advanceTimersByTime(1) })
    expect(added).not.toHaveTextContent('Added now')
    expect(added).toHaveTextContent('Delivery')
  })

  it('does not mark what the read on open brought', () => {
    const view = renderDrawer([pair(1, 3)])
    view.read([pair(1, 3), pair(1, 2)])
    expect(screen.queryByText('Added now')).toBeNull()
  })

  it('restarts for a pair removed and added again, and clears when the drawer closes', () => {
    const view = renderDrawer([pair(1, 3)])
    view.poll([pair(1, 3), pair(1, 2)])
    act(() => { vi.advanceTimersByTime(8_000) })
    view.poll([pair(1, 3)])
    view.poll([pair(1, 3), pair(1, 2)])
    act(() => { vi.advanceTimersByTime(8_000) })
    expect(row('Alpha')).toHaveTextContent('Added now')
    open = false
    view.poll([pair(1, 3), pair(1, 2)])
    open = true
    view.poll([pair(1, 3), pair(1, 2)])
    expect(screen.queryByText('Added now')).toBeNull()
  })
})

describe('focus when a focused control leaves (#2853)', () => {
  it('moves from a removed row to the upstream toggle', () => {
    const view = renderDrawer([pair(1, 2), pair(1, 3)])
    act(() => row('Alpha').focus())
    view.poll([pair(1, 3)])
    expect(document.activeElement).toBe(toggleOf('Sales'))
  })

  it('moves to the board link when the last row of a personal board goes', () => {
    const view = renderDrawer([pair(4, 2)])
    act(() => row('Alpha', 'Mine').focus())
    view.poll([])
    expect(screen.queryByRole('button', { name: /downstream board/ })).toBeNull()
    expect(mineLink()).toHaveTextContent('Mine')
    expect(document.activeElement).toBe(mineLink())
  })

  it('moves from a removed toggle to the board link', () => {
    const view = renderDrawer([pair(4, 2)])
    act(() => toggleOf('Mine').focus())
    view.poll([])
    expect(document.activeElement).toBe(mineLink())
  })

  it('keeps a focused board link focused when it gains or loses its toggle', () => {
    const view = renderDrawer([])
    act(() => mineLink().focus())
    view.poll([pair(4, 2)])
    expect(document.activeElement).toBe(mineLink())
    view.poll([])
    expect(document.activeElement).toBe(mineLink())
  })

  it('moves to the group link when a group board leaves with its last downstream board', () => {
    const view = renderDrawer([pair(1, 2)])
    act(() => row('Alpha').focus())
    view.poll([])
    expect(document.activeElement).toBe(screen.getByRole('link', { name: /^Revenue\s*, group/ }))
  })

  it('moves from a removed Show all button to the toggle', () => {
    localStorage.setItem('visiban.navDownstream', JSON.stringify({ open: [1], all: [] }))
    const many = Array.from({ length: 6 }, (_, i) => board(100 + i, `Child ${i}`, 11))
    boards.push(...many)
    try {
      const view = renderDrawer(many.map((b) => pair(1, b.id)))
      act(() => screen.getByRole('button', { name: /Show all 6/ }).focus())
      view.poll(many.slice(0, 5).map((b) => pair(1, b.id)))
      expect(document.activeElement).toBe(toggleOf('Sales'))
    } finally {
      boards.splice(boards.length - many.length)
    }
  })

  it('does not pull focus after a blur to nowhere, but does after a window switch', () => {
    const view = renderDrawer([pair(1, 2), pair(1, 3)])
    act(() => row('Alpha').focus())
    // A window switch blurs while the element stays the active one.
    fireEvent.focusOut(row('Alpha'))
    view.poll([pair(1, 3)])
    expect(document.activeElement).toBe(toggleOf('Sales'))
    act(() => row('Beta').focus())
    act(() => row('Beta').blur())
    view.poll([])
    expect(document.activeElement).toBe(document.body)
  })

  it('leaves focus alone when the user has moved elsewhere, and does not pull it back on reopen', () => {
    const view = renderDrawer([pair(1, 2), pair(1, 3)])
    act(() => row('Alpha').focus())
    // Outside the panel, so its onFocus never sees the move and the row stays on record.
    const outside = screen.getByRole('button', { name: 'Outside the drawer' })
    act(() => outside.focus())
    view.poll([pair(1, 3)])
    expect(document.activeElement).toBe(outside)
    act(() => row('Beta').focus())
    open = false
    view.read([pair(1, 3)])
    open = true
    view.read([])
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close navigation' }))
  })
})

describe('useLoadShellNavData poll (#2853)', () => {
  const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter>{children}</MemoryRouter>
  const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0) })

  it('does nothing before the first load lands or after it failed', async () => {
    mockListBoardFlows.mockRejectedValue(new Error('boom'))
    const { result } = renderHook(() => useLoadShellNavData(user, 0), { wrapper })
    act(() => result.current.reloadFlows!('poll'))
    await flush()
    expect(result.current.flowsStatus).toBe('failed')
    act(() => result.current.reloadFlows!('poll'))
    await flush()
    expect(mockListBoardFlows).toHaveBeenCalledTimes(1)
  })

  it('reads inside the 30s window, one at a time, and a failure stays quiet', async () => {
    mockListBoardFlows.mockResolvedValueOnce([pair(1, 2)])
    const { result } = renderHook(() => useLoadShellNavData(user, 0), { wrapper })
    await flush()
    expect(result.current.flowsFromPoll).toBe(false)

    let resolve!: (links: BoardFlowLink[]) => void
    mockListBoardFlows.mockReturnValueOnce(new Promise<BoardFlowLink[]>((r) => { resolve = r }))
    act(() => result.current.reloadFlows!('poll'))
    act(() => result.current.reloadFlows!('poll'))
    await flush()
    expect(mockListBoardFlows).toHaveBeenCalledTimes(2)
    await act(async () => { resolve([pair(1, 3)]) })
    expect(result.current.flows).toEqual([pair(1, 3)])
    expect(result.current.flowsFromPoll).toBe(true)

    mockListBoardFlows.mockRejectedValueOnce(new Error('boom'))
    act(() => result.current.reloadFlows!('poll'))
    await flush()
    expect(result.current.flowsStatus).toBe('loaded')
    expect(result.current.flows).toEqual([pair(1, 3)])
    // The failed read released the in-flight guard.
    mockListBoardFlows.mockResolvedValueOnce([])
    act(() => result.current.reloadFlows!('poll'))
    await flush()
    expect(result.current.flows).toEqual([])
  })
})

describe('useLoadShellNavData follow-ups (#2871)', () => {
  const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter>{children}</MemoryRouter>
  const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0) })
  const load = async () => {
    const hook = renderHook(() => useLoadShellNavData(user, 0), { wrapper })
    await flush()
    return hook.result
  }
  const poll = async (result: Awaited<ReturnType<typeof load>>, links: BoardFlowLink[]) => {
    mockListBoardFlows.mockResolvedValueOnce(links)
    act(() => result.current.reloadFlows!('poll'))
    await flush()
  }
  const ids = (result: Awaited<ReturnType<typeof load>>) => result.current.boards.map((b) => b.id)

  it('rereads the lists once for a board it does not have, adding only that board', async () => {
    mockListAllBoards.mockResolvedValueOnce([boards[0]])
    mockListBoardFlows.mockResolvedValueOnce([])
    const result = await load()
    expect(mockListAllBoards).toHaveBeenCalledTimes(1)
    mockListAllBoards.mockResolvedValue([boards[0], boards[1], boards[2]])
    await poll(result, [pair(1, 2)])
    expect(ids(result)).toEqual([1, 2])
    await poll(result, [pair(1, 2)])
    expect(mockListAllBoards).toHaveBeenCalledTimes(2)
  })

  it('does not keep asking for a board the list lacks, until its pair leaves and returns', async () => {
    mockListBoardFlows.mockResolvedValueOnce([pair(1, 99)])
    mockListAllBoards.mockResolvedValue([boards[0]])
    const result = await load()
    expect(mockListAllBoards).toHaveBeenCalledTimes(2)
    await poll(result, [pair(1, 99)])
    expect(mockListAllBoards).toHaveBeenCalledTimes(2)
    await poll(result, [])
    await poll(result, [pair(1, 99)])
    expect(mockListAllBoards).toHaveBeenCalledTimes(3)
  })

  it('asks again on the next read when the reread fails', async () => {
    mockListAllBoards.mockResolvedValueOnce([boards[0]])
    mockListBoardFlows.mockResolvedValueOnce([])
    const result = await load()
    mockListAllBoards.mockRejectedValueOnce(new Error('boom'))
    await poll(result, [pair(1, 2)])
    expect(ids(result)).toEqual([1])
    mockListAllBoards.mockResolvedValueOnce([boards[0], boards[1]])
    await poll(result, [pair(1, 2)])
    expect(ids(result)).toEqual([1, 2])
  })

  it('does not call the first poll fresh after a close and a reopen that skipped its read', async () => {
    mockListBoardFlows.mockResolvedValueOnce([pair(1, 2)])
    const result = await load()
    // The first open: nothing was closed yet, so a poll marks as usual.
    act(() => result.current.reloadFlows!())
    await poll(result, [pair(1, 2)])
    expect(result.current.flowsFromPoll).toBe(true)
    // A reopen inside the 30s window: no read, so the next one covers the closed time.
    act(() => result.current.reloadFlows!('closed'))
    act(() => result.current.reloadFlows!())
    await poll(result, [pair(1, 2), pair(1, 3)])
    expect(mockListBoardFlows).toHaveBeenCalledTimes(3)
    expect(result.current.flowsFromPoll).toBe(false)
    await poll(result, [pair(1, 2)])
    expect(result.current.flowsFromPoll).toBe(true)
  })

  it('holds the mark back when a read in flight at close lands after it', async () => {
    mockListBoardFlows.mockResolvedValueOnce([pair(1, 2)])
    const result = await load()
    let resolve!: (links: BoardFlowLink[]) => void
    mockListBoardFlows.mockReturnValueOnce(new Promise<BoardFlowLink[]>((r) => { resolve = r }))
    act(() => result.current.reloadFlows!('poll'))
    await flush()
    act(() => result.current.reloadFlows!('closed'))
    await act(async () => { resolve([pair(1, 2)]) })
    expect(result.current.flowsFromPoll).toBe(false)
    await poll(result, [pair(1, 2), pair(1, 3)])
    expect(result.current.flowsFromPoll).toBe(false)
  })
})
