import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { ReactNode } from 'react'
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import BoardSwitcher from '../components/Layout/BoardSwitcher'
import NavDrawer from '../components/Layout/NavDrawer'
import { buildFlowIndex, buildSwitcherSections, homeGroupName, stepIndentRem } from '../components/Layout/shellNavModel'
import { NavDrawerContext, ShellNavDataContext } from '../contexts/ShellNavContext'
import type { ShellNavData } from '../contexts/ShellNavContext'
import type { Board, BoardFlowLink, Group, User } from '../types'

const mockListBoardFlows = vi.fn()
vi.mock('../api/boards', () => ({
  listAllBoards: vi.fn(() => Promise.resolve([])),
  listStarredBoards: vi.fn(() => Promise.resolve([])),
  listBoardFlows: () => mockListBoardFlows(),
}))
vi.mock('../api/groups', () => ({ listAllGroups: vi.fn(() => Promise.resolve([])) }))
vi.mock('../hooks/useIsPhoneViewport', () => ({ useIsPhoneViewport: () => false }))

function board(id: number, name: string, group: number | null): Board {
  return { id, name, group, group_name: group === 10 ? 'Revenue' : group === 11 ? 'Delivery' : null, effective_health_status: null } as unknown as Board
}
const groups = [{ id: 10, name: 'Revenue', parent: null }, { id: 11, name: 'Delivery', parent: null }] as unknown as Group[]
const sales = board(1, 'Sales Pipeline', 10)
const onboarding = board(2, 'Customer Onboarding', 11)
const partner = board(3, 'Partner Onboarding', 10)
const followups = board(4, 'My follow-ups', null)
const boards = [sales, onboarding, partner, followups]
const flows: BoardFlowLink[] = [
  { upstream: 1, downstream: 2 },
  { upstream: 1, downstream: 3 },
  { upstream: 4, downstream: 1 },
]

function navData(over: Partial<ShellNavData> = {}): ShellNavData {
  return {
    loading: false, groups, boards, starredBoards: [], recentBoards: [],
    addBoard: () => {}, removeBoard: () => {}, addGroup: () => {}, removeGroup: () => {},
    flows, flowsStatus: 'loaded', reloadFlows: vi.fn(),
    ...over,
  }
}

const user = { id: 1, username: 'jane', is_site_admin: false } as unknown as User

function renderDrawer(value: ShellNavData) {
  const drawer = { open: true, setOpen: vi.fn(), toggle: vi.fn(), menuButtonRef: { current: null }, registerHeader: () => () => {} }
  return render(
    <MemoryRouter>
      <NavDrawerContext.Provider value={drawer}>
        <ShellNavDataContext.Provider value={value}>
          <NavDrawer user={user} />
        </ShellNavDataContext.Provider>
      </NavDrawerContext.Provider>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  localStorage.clear()
  mockListBoardFlows.mockReset()
})

describe('flow model (#2643)', () => {
  it('keeps only pairs whose two boards are in the list, never a self pair, each pair once, by name', () => {
    const { down, up } = buildFlowIndex(
      [...flows, { upstream: 1, downstream: 2 }, { upstream: 1, downstream: 1 }, { upstream: 1, downstream: 99 }, { upstream: 98, downstream: 2 }],
      boards,
    )
    expect(down.get(1)!.map((b) => b.name)).toEqual(['Customer Onboarding', 'Partner Onboarding'])
    expect(up.get(2)!.map((b) => b.id)).toEqual([1])
    expect(down.has(98)).toBe(false)
    expect(buildFlowIndex(undefined, boards).down.size).toBe(0)
  })

  it('lists one child board under each of several upstream boards', () => {
    const { up } = buildFlowIndex([{ upstream: 1, downstream: 2 }, { upstream: 3, downstream: 2 }], boards)
    expect(up.get(2)!.map((b) => b.id)).toEqual([3, 1])
  })

  it('names the home group, Personal for no group or a group the viewer cannot see, and steps the indent', () => {
    expect(homeGroupName(onboarding, groups)).toBe('Delivery')
    expect(homeGroupName(followups, groups)).toBe('Personal')
    expect(homeGroupName(board(9, 'X', 77), groups)).toBe('Personal')
    expect([1, 2, 3, 4, 6].map((n) => stepIndentRem(n))).toEqual([1, 2, 3, 3.5, 4.5])
  })
})

describe('switcher flow sections (#2643)', () => {
  const homeGroup = (b: Board) => homeGroupName(b, groups)
  const flowArg = { currentName: 'Sales Pipeline', downstream: [onboarding, partner], upstream: [followups], homeGroup }

  it('puts Downstream and Feeds this board first, then the rest, each board once', () => {
    const sections = buildSwitcherSections(sales, navData(), '', 0, flowArg)
    expect(sections.map((s) => [s.title, s.ariaLabel])).toEqual([
      ['Downstream of this board', 'Downstream of Sales Pipeline'],
      ['Feeds this board', 'Upstream of Sales Pipeline'],
      ['Revenue', 'Rest of Revenue'],
    ])
    expect(sections[0].options.map((o) => o.label)).toEqual([
      'downstream of Sales Pipeline',
      'downstream of Sales Pipeline',
    ])
    expect(sections[1].options[0].label).toBe('feeds Sales Pipeline')
    // Partner Onboarding is in the flow section, so the group section has only the current board.
    expect(sections[2].options.map((o) => o.label)).toEqual(['in Revenue'])
  })

  it('flattens search into one Matching boards list with the relation in the meta', () => {
    const sections = buildSwitcherSections(sales, navData(), 'o', 0, flowArg)
    expect(sections.map((s) => s.title)).toEqual(['Matching boards'])
    expect(sections[0].options.map((o) => o.meta)).toEqual(['Downstream · Delivery', 'Downstream · Revenue', 'Feeds this · Personal'])
  })

  it('without flows the sections are exactly as before', () => {
    const sections = buildSwitcherSections(sales, navData(), '', 0)
    expect(sections).toEqual([{ title: 'Revenue', options: [
      { id: 1, name: 'Sales Pipeline', tone: 'none' }, { id: 3, name: 'Partner Onboarding', tone: 'none' },
    ] }])
  })

  it('renders the flow groups and named options in the popover', () => {
    render(
      <MemoryRouter>
        <ShellNavDataContext.Provider value={navData()}>
          <BoardSwitcher board={sales} />
        </ShellNavDataContext.Provider>
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Sales Pipeline, switch board' }))
    const down = screen.getByRole('group', { name: 'Downstream of Sales Pipeline' })
    expect(within(down).getByRole('option', { name: /Customer Onboarding\s*,\s*in\s+Delivery\s*,\s*downstream of Sales Pipeline$/ })).toHaveTextContent('Delivery')
    expect(screen.getByRole('group', { name: 'Upstream of Sales Pipeline' })).toBeInTheDocument()
  })
})

describe('NavDrawer downstream boards (#2643)', () => {
  it('renders no toggle, caption or notice when there are no relationships', () => {
    renderDrawer(navData({ flows: [] }))
    expect(screen.queryByRole('button', { name: /downstream board/ })).toBeNull()
    expect(screen.queryByText(/from card links/)).toBeNull()
    expect(screen.queryByText(/didn.t load/)).toBeNull()
  })

  it('shows a separate toggle with the visible count, closed, and opens the labeled list', () => {
    const value = navData()
    renderDrawer(value)
    expect(value.reloadFlows).toHaveBeenCalled()
    const toggle = screen.getByRole('button', { name: '2 downstream boards of Sales Pipeline' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(toggle).toHaveTextContent('2')
    // Sales Pipeline is listed under its group, which keeps its own name and count.
    expect(screen.getByRole('list', { name: 'Boards in Revenue that feed other boards' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /^Revenue\s*,\s*group\s*,\s*2\s+boards$/ })).toBeInTheDocument()
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(toggle).toHaveClass('text-info-on-tint') // #3585: text-info on bg-primary/15 is 4.04:1 in light
    const list = screen.getByRole('list', { name: 'Downstream of Sales Pipeline' })
    expect(toggle).toHaveAttribute('aria-controls', list.id)
    expect(screen.getByText('Feeds 2 boards, from card links')).toHaveAttribute('aria-hidden', 'true')
    const row = within(list).getByRole('link', { name: /^Customer Onboarding/ })
    expect(row).toHaveTextContent('Delivery')
    // Relation and home group are in the name from content (no aria-label).
    expect(within(list).getByRole('link', { name: /Customer Onboarding\s*,\s*in\s+Delivery\s*,\s*downstream of Sales Pipeline$/ })).toBe(row)
    expect(within(list).getByRole('link', { name: /^Partner Onboarding\s*,\s*downstream of Sales Pipeline$/ })).toBeInTheDocument()
    // Same group as the upstream board: no home-group meta.
    expect(within(list).getByRole('link', { name: /Partner Onboarding/ })).not.toHaveTextContent('Revenue')
    expect(JSON.parse(localStorage.getItem('visiban.navDownstream')!)).toEqual({ open: [1], all: [] })
    // A personal upstream board gets its toggle under Personal boards.
    expect(screen.getByRole('button', { name: '1 downstream board of My follow-ups' })).toBeInTheDocument()
  })

  it('remembers the open state on this device', () => {
    localStorage.setItem('visiban.navDownstream', JSON.stringify({ open: [1], all: [] }))
    renderDrawer(navData())
    expect(screen.getByRole('button', { name: '2 downstream boards of Sales Pipeline' })).toHaveAttribute('aria-expanded', 'true')
  })

  it('survives unreadable storage by starting closed', () => {
    localStorage.setItem('visiban.navDownstream', '{not json')
    renderDrawer(navData())
    expect(screen.getByRole('button', { name: '2 downstream boards of Sales Pipeline' })).toHaveAttribute('aria-expanded', 'false')
  })

  it('shows the first five, then Show all N', () => {
    const many = Array.from({ length: 7 }, (_, i) => board(100 + i, `Child ${i}`, 11))
    renderDrawer(navData({
      boards: [...boards, ...many],
      flows: many.map((b) => ({ upstream: 1, downstream: b.id })),
    }))
    fireEvent.click(screen.getByRole('button', { name: '7 downstream boards of Sales Pipeline' }))
    const list = screen.getByRole('list', { name: 'Downstream of Sales Pipeline' })
    expect(within(list).getAllByRole('link')).toHaveLength(5)
    fireEvent.click(within(list).getByRole('button', { name: 'Show all 7 downstream boards of Sales Pipeline' }))
    expect(within(list).getAllByRole('link')).toHaveLength(7)
    const fewer = within(list).getByRole('button', { name: 'Show fewer downstream boards of Sales Pipeline' })
    expect(fewer).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(fewer)
    expect(within(list).getAllByRole('link')).toHaveLength(5)
  })

  it('shows one quiet notice with Retry when the load fails', () => {
    const value = navData({ flows: [], flowsStatus: 'failed' })
    renderDrawer(value)
    expect(screen.getByText('Downstream boards didn’t load. Everything else works.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(value.reloadFlows).toHaveBeenLastCalledWith(true)
  })

  it('lifts the downstream toggle, row, Show all and Retry to 44px on a coarse pointer (#3043)', () => {
    const coarseH = '[@media(pointer:coarse)]:min-h-11'
    const many = Array.from({ length: 7 }, (_, i) => board(100 + i, `Child ${i}`, 11))
    const { unmount } = renderDrawer(navData({
      boards: [...boards, ...many],
      flows: many.map((b) => ({ upstream: 1, downstream: b.id })),
    }))
    const toggle = screen.getByRole('button', { name: '7 downstream boards of Sales Pipeline' })
    expect(toggle.className).toContain('[@media(pointer:coarse)]:h-11')
    expect(toggle.className).toContain('[@media(pointer:coarse)]:min-w-11')
    fireEvent.click(toggle)
    const list = screen.getByRole('list', { name: 'Downstream of Sales Pipeline' })
    expect(within(list).getAllByRole('link')[0].className).toContain(coarseH)
    expect(within(list).getByRole('button', { name: /^Show all 7/ }).className).toContain(coarseH)
    unmount()
    renderDrawer(navData({ flows: [], flowsStatus: 'failed' }))
    expect(screen.getByRole('button', { name: 'Retry' }).className).toContain('[@media(pointer:coarse)]:h-11')
  })

  describe('slow load', () => {
    beforeEach(() => vi.useFakeTimers())
    afterEach(() => vi.useRealTimers())

    it('says it is loading only after two seconds', () => {
      renderDrawer(navData({ flows: [], flowsStatus: 'loading' }))
      expect(screen.getByRole('status')).toHaveTextContent('')
      act(() => { vi.advanceTimersByTime(2000) })
      expect(screen.getByRole('status')).toHaveTextContent('Loading downstream boards…')
    })
  })
})

describe('useLoadShellNavData flows (#2643)', () => {
  const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter>{children}</MemoryRouter>

  it('loads the pairs, and reports a failed load without throwing', async () => {
    const { useLoadShellNavData } = await import('../hooks/useLoadShellNavData')
    mockListBoardFlows.mockResolvedValueOnce(flows)
    const { result } = renderHook(() => useLoadShellNavData(user, 0), { wrapper })
    expect(result.current.flowsStatus).toBe('loading')
    await waitFor(() => expect(result.current.flowsStatus).toBe('loaded'))
    expect(result.current.flows).toEqual(flows)

    mockListBoardFlows.mockRejectedValueOnce(new Error('boom'))
    // Within 30s of a load a plain reload is skipped; Retry forces one.
    act(() => result.current.reloadFlows!())
    expect(mockListBoardFlows).toHaveBeenCalledTimes(1)
    act(() => result.current.reloadFlows!(true))
    await waitFor(() => expect(result.current.flowsStatus).toBe('failed'))
    // The last pairs stay until a load succeeds.
    expect(result.current.flows).toEqual(flows)
  })
})
