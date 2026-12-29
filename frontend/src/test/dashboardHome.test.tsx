import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import Dashboard from '../pages/Dashboard'
import { listMyChecks } from '../api/cards'
import { ShellNavDataContext, EMPTY_SHELL_NAV_DATA, type ShellNavData } from '../contexts/ShellNavContext'
import type { Board, User } from '../types'

const mockNavigate = vi.fn()
vi.mock('react-router-dom', async () => ({
  ...(await vi.importActual<typeof import('react-router-dom')>('react-router-dom')),
  useNavigate: () => mockNavigate,
}))
// Live Home counts (#3186) the attention-counts mock answers with: board id -> counts (0, 0 unset).
const liveCounts = vi.hoisted(() => new Map<number, { stale: number; blocked: number }>())
vi.mock('../api/boards', () => ({
  getBoardAttentionCounts: vi.fn(async (ids: number[]) => ({
    computed_at: new Date().toISOString(),
    results: ids.map((id) => ({ board: id, ...(liveCounts.get(id) ?? { stale: 0, blocked: 0 }) })),
  })),
  getChildrenSettingBlockers: vi.fn().mockResolvedValue({ child_cards: 0, parent_cards: 0, default_of: [] }),
  getDefaultChildBoardOptions: vi.fn().mockResolvedValue({ boards: [] }),
  getBoardDeleteImpact: vi.fn().mockResolvedValue({ child_cards: 0, parent_boards: [], hidden_parent_boards: false, parent_cards: 0 }),
  listSampleBoards: vi.fn().mockResolvedValue([]),
  listAllBoards: vi.fn(),
  createBoard: vi.fn(),
  deleteBoard: vi.fn(),
  importBoard: vi.fn(),
  starBoard: vi.fn(),
  unstarBoard: vi.fn(),
  listBoardTemplates: vi.fn().mockResolvedValue([]),
}))
// Home's My cards (#3138) and My checks (#3497) load on their own; empty lists keep them out of these tests' way.
vi.mock('../api/cards', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/cards')>()),
  listMyCards: vi.fn().mockResolvedValue({ count: 0, results: [] }),
  listMyChecks: vi.fn().mockResolvedValue({ count: 0, results: [] }),
}))

vi.mock('../api/groups', () => ({ listAllGroups: vi.fn() }))
vi.mock('../api/notifications', () => ({
  getUnreadCount: vi.fn().mockResolvedValue(0), listNotifications: vi.fn().mockResolvedValue([]), markAllRead: vi.fn(), markRead: vi.fn(),
}))
// getSiteConfig: ImportBoardModal reads the server's import limit (#3166).
vi.mock('../api/auth', () => ({ getVersion: vi.fn().mockResolvedValue('0.3.0'), getSiteConfig: vi.fn().mockResolvedValue({}) }))

import { getBoardAttentionCounts, listAllBoards, starBoard, unstarBoard } from '../api/boards'
import { listAllGroups } from '../api/groups'

const mockListBoards = listAllBoards as ReturnType<typeof vi.fn>
const mockListGroups = listAllGroups as ReturnType<typeof vi.fn>
const mockStar = starBoard as ReturnType<typeof vi.fn>
const mockUnstar = unstarBoard as ReturnType<typeof vi.fn>
const mockCounts = getBoardAttentionCounts as ReturnType<typeof vi.fn>

const DAY = 24 * 60 * 60 * 1000
const user: User = {
  id: 1, username: 'jdoe', email: 'j@example.com', first_name: 'Jane', last_name: 'Doe', avatar_url: '', display_name: 'Jane Doe',
  is_site_admin: false, must_change_password: false, must_change_username: false,
}
/** A listed board; `_live` sets the live counts the attention-counts mock returns for it (#3186). */
const mk = (id: number, { _live, ...extra }: Record<string, unknown> = {}): Board => {
  if (_live) liveCounts.set(id, _live as { stale: number; blocked: number })
  return {
    id, name: `Board ${id}`, description: '', owner: user, group: null, group_name: null, member_count: 1, card_count: 12,
    created_at: '', updated_at: new Date(Date.now() - 2 * 3600_000).toISOString(), is_starred: false,
    effective_health_status: null, health_auto_enabled: false, health_computed_counts: null, ...extra,
  } as unknown as Board
}
const live = (stale: number, blocked: number) => ({ _live: { stale, blocked } })

function renderHome(shell: Partial<ShellNavData> = {}, onStarToggled?: () => void) {
  return render(
    <ShellNavDataContext.Provider value={{ ...EMPTY_SHELL_NAV_DATA, ...shell }}>
      <MemoryRouter>
        <Dashboard user={user} onLogout={vi.fn()} onUserUpdated={vi.fn()} onStarToggled={onStarToggled} />
      </MemoryRouter>
    </ShellNavDataContext.Provider>,
  )
}

describe('Home status page (#2474)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    liveCounts.clear()
    mockListGroups.mockResolvedValue([])
    mockStar.mockResolvedValue(undefined)
    mockUnstar.mockResolvedValue(undefined)
  })

  it('greets by first name in an h2 under the header h1 "Home"', async () => {
    mockListBoards.mockResolvedValue([mk(1)])
    renderHome()
    const h2 = await screen.findByRole('heading', { level: 2, name: /^Good (morning|afternoon|evening), Jane$/ })
    expect(h2).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Home')
  })

  it('shows My cards in the main column, after Jump back in and before All boards (#3138)', async () => {
    mockListBoards.mockResolvedValue([mk(1)])
    renderHome()
    const mine = (await screen.findByRole('heading', { level: 2, name: 'My cards' })).closest('section')!
    const all = screen.getByRole('heading', { level: 2, name: 'All boards' }).closest('section')!
    expect(mine.compareDocumentPosition(all) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(await within(mine).findByTestId('mycards-empty')).toBeInTheDocument()
  })

  it('shows My checks right after My cards when you own any (#3497)', async () => {
    mockListBoards.mockResolvedValue([mk(1)])
    vi.mocked(listMyChecks).mockResolvedValueOnce({ count: 1, results: [{
      field: { id: 3, name: 'Security' }, value: null, next_action: '', target_date: null,
      card: { id: 11, uid: 'c11', title: 'Ship it' }, board: { id: 1, uid: 'b1', name: 'Board 1' }, column: { id: 9, name: 'Doing' },
    }] })
    renderHome()
    const checks = await screen.findByRole('region', { name: 'My checks' })
    expect(within(checks).getByRole('link')).toHaveAttribute('href', '/boards/1?card=11')
    expect(checks.previousElementSibling).toBe(screen.getByRole('region', { name: 'My cards' }))
  })

  it('does not load or show My checks on first run (#3497)', async () => {
    mockListBoards.mockResolvedValue([])
    renderHome()
    await screen.findByRole('button', { name: /Create a board/ })
    expect(listMyChecks).not.toHaveBeenCalled()
    expect(screen.queryByTestId('home-mychecks')).not.toBeInTheDocument()
  })

  it('opens a board from its All boards row (#2883)', async () => {
    mockListBoards.mockResolvedValue([mk(7)])
    renderHome()
    const all = await screen.findByRole('region', { name: 'All boards' })
    await userEvent.setup().click(within(all).getByText('Board 7'))
    expect(mockNavigate).toHaveBeenCalledWith('/boards/7')
  })

  it('hides My cards on first run, where Home leads with onboarding (#3138)', async () => {
    mockListBoards.mockResolvedValue([])
    renderHome()
    await screen.findByRole('button', { name: /Create a board/ })
    expect(screen.queryByRole('heading', { name: 'My cards' })).not.toBeInTheDocument()
  })

  it('writes the summary line with an at-risk clause in warning text and no zero clauses', async () => {
    mockListBoards.mockResolvedValue([mk(1, { ...live(4, 1), effective_health_status: 'at_risk' }), mk(2)])
    mockListGroups.mockResolvedValue([{ id: 9, name: 'Eng', parent: null, navigation_only: false, owner: user, member_count: 2, board_count: 1 }])
    renderHome()
    const lead = await screen.findByText(/2 boards across 1 group\./)
    expect(within(lead).getByText('1 board is at risk.')).toHaveClass('font-semibold')
    await waitFor(() => expect(lead).toHaveTextContent('4 stale and 1 blocked cards.'))
    expect(lead).not.toHaveTextContent(/this week/i)
  })

  it('shows live counts on every board, auto health on or off, never "no data" (#3186)', async () => {
    mockListBoards.mockResolvedValue([
      mk(1, { name: 'Auto Board', health_auto_enabled: true, ...live(0, 0) }),
      // A stale snapshot on the board must never be shown: the live counts win.
      mk(2, { name: 'Manual Board', health_computed_counts: { open: 1, overdue: 0, stale: 9, blocked: 9, flagged: 9 }, ...live(3, 1) }),
    ])
    renderHome()
    const rows = await screen.findAllByRole('listitem')
    const autoRow = rows.find((r) => r.textContent?.includes('Auto Board'))!
    const manualRow = rows.find((r) => r.textContent?.includes('Manual Board'))!
    await waitFor(() => expect(autoRow).toHaveTextContent('0 stale'))
    expect(manualRow).toHaveTextContent('3 stale')
    expect(manualRow).toHaveTextContent('1 blocked')
    expect(manualRow).not.toHaveTextContent('9 stale')
    expect(screen.queryByText(/no data/)).not.toBeInTheDocument()
    expect(mockCounts).toHaveBeenCalledWith([1, 2])
  })

  it('asks for counts in batches of 200 so every listed board is covered (#3362)', async () => {
    mockListBoards.mockResolvedValue(Array.from({ length: 201 }, (_, i) => mk(i + 1)))
    renderHome()
    await waitFor(() => expect(mockCounts).toHaveBeenCalledTimes(2))
    expect(mockCounts.mock.calls[0][0]).toHaveLength(200)
    expect(mockCounts.mock.calls[1][0]).toEqual([201])
  })

  it('shows a placeholder in each signal slot until the counts arrive, then one freshness line', async () => {
    let resolve: (v: unknown) => void = () => undefined
    mockCounts.mockReturnValueOnce(new Promise((r) => { resolve = r }))
    mockListBoards.mockResolvedValue([mk(1, { name: 'Alpha', effective_health_status: 'at_risk' })])
    renderHome()
    const row = within(await screen.findByRole('region', { name: 'All boards' })).getByRole('listitem')
    expect(within(row).getByTestId('signals-skeleton')).toHaveAttribute('aria-hidden', 'true')
    // The region stays empty while loading: it speaks once, with the outcome.
    expect(screen.getByTestId('counts-freshness')).toHaveTextContent(/^$/)
    // Needs attention waits for the counts, so it never reorders after it appears.
    expect(screen.queryByRole('region', { name: 'Needs attention' })).not.toBeInTheDocument()
    resolve({ computed_at: new Date().toISOString(), results: [{ board: 1, stale: 0, blocked: 2 }] })
    await waitFor(() => expect(row).toHaveTextContent('2 blocked'))
    expect(within(row).queryByTestId('signals-skeleton')).not.toBeInTheDocument()
    const fresh = screen.getByTestId('counts-freshness')
    expect(fresh).toHaveAttribute('role', 'status')
    expect(fresh).toHaveTextContent(/^Stale and blocked counts as of \d{1,2}:\d{2}( [AP]M)?\. Auto health statuses update once a day\.$/)
    expect(await screen.findByRole('region', { name: 'Needs attention' })).toHaveTextContent('2 blocked')
  })

  it('says the counts could not load, keeps the boards, and retries the counts alone', async () => {
    mockCounts.mockRejectedValueOnce(new Error('boom'))
    mockListBoards.mockResolvedValue([mk(1, { name: 'Alpha', ...live(1, 0) })])
    const u = userEvent.setup()
    renderHome()
    const row = within(await screen.findByRole('region', { name: 'All boards' })).getByRole('listitem')
    await waitFor(() => expect(row).toHaveTextContent("Stale, blocked: couldn't load"))
    expect(screen.getByTestId('counts-freshness')).toHaveTextContent("Couldn't load stale and blocked counts.")
    // #3583: plain text-danger is 4.41:1 on the light page ground.
    expect(screen.getByText("Couldn't load stale and blocked counts.")).toHaveClass('text-danger-on-tint')
    // Not a board-list failure: no "Failed to load boards", and the summary drops only the counts.
    expect(screen.queryByText(/Failed to load boards/)).not.toBeInTheDocument()
    for (const lead of screen.getAllByText(/^1 board\.$/)) expect(lead).not.toHaveTextContent(/stale/)
    const retry = screen.getByRole('button', { name: 'Retry' })
    retry.focus()
    let resolve: (v: unknown) => void = () => undefined
    mockCounts.mockReturnValueOnce(new Promise((r) => { resolve = r }))
    await u.click(retry)
    // In flight: the failed state stays (no skeletons, no "Loading"), the button says Retrying….
    const busy = screen.getByRole('button', { name: 'Retrying…' })
    expect(busy).toHaveAttribute('aria-disabled', 'true')
    expect(row).toHaveTextContent("Stale, blocked: couldn't load")
    expect(within(row).queryByTestId('signals-skeleton')).not.toBeInTheDocument()
    resolve({ computed_at: new Date().toISOString(), results: [{ board: 1, stale: 1, blocked: 0 }] })
    await waitFor(() => expect(row).toHaveTextContent('1 stale'))
    expect(mockListBoards).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'All boards' })).toHaveFocus()
  })

  describe('over WIP limit line (#471)', () => {
    const stage = (card_count: number, wip_limit: number | null) => ({ uid: `s${card_count}`, name: 'S', color: '#111111', card_count, wip_limit })
    const rowOf = async (name: string) => (await screen.findAllByRole('listitem')).find((r) => r.textContent?.includes(name))!

    it('says how many stages are over, in the warning tone, and nothing at or under the limit', async () => {
      mockListBoards.mockResolvedValue([
        mk(1, { name: 'Overfull', enforce_wip_hard: false, stage_counts: [stage(4, 3), stage(6, 5)], ...live(1, 0) }),
        mk(2, { name: 'Full', enforce_wip_hard: false, stage_counts: [stage(3, 3)], ...live(1, 0) }),
      ])
      renderHome()
      const row = await rowOf('Overfull')
      const line = within(row).getByText(/2 columns over WIP limit/)
      expect(line).toHaveClass('text-warning-on-tint', 'font-semibold', 'sm:whitespace-nowrap')
      expect(line).toHaveTextContent(/^, 2 columns over WIP limit$/)
      expect(line.querySelector('[data-status-icon="warning"]')).toHaveAttribute('aria-hidden', 'true')
      await waitFor(() => expect(row).toHaveTextContent('1 stale'))
      expect(await rowOf('Full')).not.toHaveTextContent('over WIP limit')
    })

    it('is red and names the hard limit when the board enforces it, on the row and the tile', async () => {
      mockListBoards.mockResolvedValue([mk(1, { name: 'Strict', enforce_wip_hard: true, stage_counts: [stage(4, 3)] })])
      renderHome({ recentBoards: [{ id: 1, name: 'Strict' }] })
      const lines = await screen.findAllByText(/1 column over WIP limit/)
      expect(lines).toHaveLength(2)
      for (const line of lines) {
        expect(line).toHaveClass('text-danger-on-tint')
        expect(line).toHaveTextContent(/^, 1 column over WIP limit, hard limit$/)
      }
    })

    it('stays when the live counts fail, since it comes from the board list', async () => {
      mockCounts.mockRejectedValueOnce(new Error('boom'))
      mockListBoards.mockResolvedValue([mk(1, { name: 'Overfull', enforce_wip_hard: false, stage_counts: [stage(4, 3)] })])
      renderHome()
      const row = await rowOf('Overfull')
      await waitFor(() => expect(row).toHaveTextContent("Stale, blocked: couldn't load"))
      expect(row).toHaveTextContent('1 column over WIP limit')
    })
  })

  it('"Updated" counts card changes, from last_activity_at (#471)', async () => {
    mockListBoards.mockResolvedValue([mk(1, {
      name: 'Busy', updated_at: new Date(Date.now() - 9 * DAY).toISOString(), last_activity_at: new Date(Date.now() - 3 * 3600_000).toISOString(),
    })])
    renderHome()
    const row = within(await screen.findByRole('region', { name: 'All boards' })).getByRole('listitem')
    expect(row).toHaveTextContent('Updated 3h ago')
  })

  it('rows show the status pill only when there is a status, plus "Updated <time>"', async () => {
    mockListBoards.mockResolvedValue([mk(1, { name: 'Red', effective_health_status: 'off_track' }), mk(2, { name: 'Quiet' })])
    renderHome()
    const rows = await screen.findAllByRole('listitem')
    const red = rows.find((r) => r.textContent?.includes('Red'))!
    const quiet = rows.find((r) => r.textContent?.includes('Quiet'))!
    expect(red).toHaveTextContent('Off track')
    expect(quiet).not.toHaveTextContent(/No status/)
    expect(quiet).toHaveTextContent('Updated 2h ago')
  })

  it('rows draw the stage bar on desktop only (hidden on phones), between the signals and the status (#2483)', async () => {
    const stage_counts = [{ uid: 'c1', name: 'Todo', color: '#111111', card_count: 1 }, { uid: 'c2', name: 'Shipped', color: '#222222', card_count: 1 }]
    mockListBoards.mockResolvedValue([mk(1, { name: 'Staged', stage_counts }), mk(2, { name: 'Bare', stage_counts: [] })])
    renderHome()
    const rows = await screen.findAllByRole('listitem')
    const staged = rows.find((r) => r.textContent?.includes('Staged'))!
    const bare = rows.find((r) => r.textContent?.includes('Bare'))!
    const bar = within(staged).getByTestId('stage-bar')
    expect(bar.parentElement).toHaveClass('max-sm:hidden')
    expect(within(bar).getByRole('img')).toHaveAccessibleName('Cards by column: Todo 1, Shipped 1')
    expect(within(bar).getByRole('img')).toHaveAttribute('title', 'Cards by column: Todo 1, Shipped 1')
    expect(bar).toHaveTextContent('Todo')
    expect(bar).toHaveTextContent('Shipped')
    expect(within(bare).queryByTestId('stage-bar')).not.toBeInTheDocument()
  })

  it('shows the not-reviewed cue on a row', async () => {
    mockListBoards.mockResolvedValue([mk(1, {
      health_status: 'at_risk', effective_health_status: 'at_risk', health_status_origin: 'manual',
      health_status_changed_at: new Date(Date.now() - 18 * DAY).toISOString(), health_review_due_at: new Date(Date.now() - 4 * DAY).toISOString(),
    })])
    renderHome()
    expect((await screen.findAllByText('Not reviewed in 18 days')).length).toBeGreaterThan(0)
  })

  describe('filters', () => {
    const boards = () => [
      mk(1, { name: 'Starred One', is_starred: true }),
      mk(2, { name: 'Group Two', group: 5, group_name: 'Eng', effective_health_status: 'at_risk' }),
      mk(3, { name: 'Plain Three' }),
    ]

    it('has All, Starred, Personal and At risk pills with counts', async () => {
      mockListBoards.mockResolvedValue(boards())
      renderHome()
      await screen.findByText('Group Two')
      for (const [name, n] of [['All', '3'], ['Starred', '1'], ['Personal', '2'], ['At risk', '1']]) {
        expect(screen.getByRole('button', { name: `${name} ${n}` })).toBeInTheDocument()
      }
    })

    it('filters the list and switches to the per-filter empty copy', async () => {
      mockListBoards.mockResolvedValue([mk(1, { name: 'Group Two', group: 5, group_name: 'Eng' })])
      const u = userEvent.setup()
      renderHome()
      await screen.findByText('Group Two')
      await u.click(screen.getByRole('button', { name: 'Personal 0' }))
      expect(screen.getByTestId('boards-empty')).toHaveTextContent('No personal boards. Boards you create outside a group appear here.')
      await u.click(screen.getByRole('button', { name: 'Starred 0' }))
      expect(screen.getByTestId('boards-empty')).toHaveTextContent('No starred boards yet. Star a board to pin it here and in the drawer.')
      await u.click(screen.getByRole('button', { name: 'At risk 0' }))
      expect(screen.getByTestId('boards-empty')).toHaveTextContent('No boards are at risk.')
      await u.click(screen.getByRole('button', { name: 'All 1' }))
      expect(screen.getByText('Group Two')).toBeInTheDocument()
    })

    it('the phone filter is a select with counts that drives the same list', async () => {
      mockListBoards.mockResolvedValue(boards())
      const u = userEvent.setup()
      renderHome()
      await screen.findByText('Group Two')
      await u.click(screen.getByRole('combobox', { name: /Filter boards/ }))
      expect(screen.getByRole('option', { name: 'Personal (2)' })).toBeInTheDocument()
      await u.click(screen.getByRole('option', { name: /^At risk/ }))
      // The section's heading names it; the list carries no second "All boards" label (#2487).
      const section = screen.getByRole('region', { name: 'All boards' })
      const list = within(section).getByRole('list')
      expect(list).not.toHaveAttribute('aria-label')
      expect(within(list).getAllByRole('listitem')).toHaveLength(1)
      expect(within(list).getByText('Group Two')).toBeInTheDocument()
    })
  })

  describe('star toggle', () => {
    it('stars optimistically, tells the shell, and exposes aria-pressed', async () => {
      mockListBoards.mockResolvedValue([mk(1, { name: 'Alpha' })])
      const onStarToggled = vi.fn()
      const u = userEvent.setup()
      renderHome({}, onStarToggled)
      const star = await screen.findByRole('button', { name: 'Star Alpha' })
      expect(star).toHaveAttribute('aria-pressed', 'false')
      await u.click(star)
      expect(mockStar).toHaveBeenCalledWith(1)
      expect(await screen.findByRole('button', { name: 'Unstar Alpha' })).toHaveAttribute('aria-pressed', 'true')
      await waitFor(() => expect(onStarToggled).toHaveBeenCalledOnce())
      await u.click(screen.getByRole('button', { name: 'Unstar Alpha' }))
      expect(mockUnstar).toHaveBeenCalledWith(1)
    })

    it('reverts and says so when the request fails', async () => {
      mockListBoards.mockResolvedValue([mk(1, { name: 'Alpha' })])
      mockStar.mockRejectedValue(new Error('x'))
      const u = userEvent.setup()
      renderHome()
      await u.click(await screen.findByRole('button', { name: 'Star Alpha' }))
      expect(await screen.findByTestId('dashboard-action-error')).toHaveTextContent('Failed to star the board. Please try again.')
      expect(screen.getByRole('button', { name: 'Star Alpha' })).toHaveAttribute('aria-pressed', 'false')
    })

    it('the phone row menu holds Star, Move to group and Delete', async () => {
      mockListBoards.mockResolvedValue([mk(1, { name: 'Alpha' })])
      const u = userEvent.setup()
      renderHome()
      await u.click(await screen.findByRole('button', { name: 'More actions for Alpha' }))
      expect(screen.getByRole('menuitem', { name: 'Star' })).toBeInTheDocument()
      expect(screen.getByRole('menuitem', { name: 'Move to group' })).toBeInTheDocument()
      await u.click(screen.getByRole('menuitem', { name: 'Star' }))
      expect(mockStar).toHaveBeenCalledWith(1)
    })
  })

  describe('status provenance caption (#3028)', () => {
    const src = { id: 9, name: 'Platform', changed_at: null }
    const boards = () => [
      mk(1, { name: 'Hand', effective_health_status: 'on_track', health_status_origin: 'manual', ...live(31, 0) }),
      mk(2, { name: 'Inh', effective_health_status: 'on_track', health_status_origin: 'inherited', health_status_source: src, ...live(1, 0) }),
      mk(3, { name: 'Calc', effective_health_status: 'on_track', health_status_origin: 'computed', ...live(1, 0) }),
      mk(4, { name: 'NoData', effective_health_status: 'on_track', health_status_origin: 'manual' }),
      mk(5, { name: 'NoStatus', health_status_origin: 'manual', ...live(1, 0) }),
    ]
    const recentsOf = (ids: number[]) => ids.map((id) => ({ id, name: `B${id}`, openedAt: Date.now() - 3600_000 }))

    it('rows say where a status came from, after the pill', async () => {
      mockListBoards.mockResolvedValue(boards())
      renderHome()
      const section = (await screen.findByRole('heading', { name: 'All boards' })).closest('section')!
      const row = (name: string) => within(section).getAllByRole('listitem').find((r) => r.textContent?.includes(name))!
      expect(row('Hand')).toHaveTextContent('set by hand')
      expect(row('Inh')).toHaveTextContent('inherited from Platform')
      for (const n of ['Calc', 'NoStatus']) expect(row(n)).not.toHaveTextContent(/set by hand|inherited/)
      // Every board has counts now (#3186), so a manual status on a board without auto health says so too.
      expect(row('NoData')).toHaveTextContent('set by hand')
      const pill = within(row('Hand')).getByText('On track')
      const caption = within(row('Hand')).getByText('set by hand')
      expect(pill.compareDocumentPosition(caption) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      // Visible to screen readers: not hidden and not sr-only.
      expect(caption.closest('[aria-hidden="true"], .sr-only')).toBeNull()
    })

    it('tiles show the same words inside the tile button', async () => {
      mockListBoards.mockResolvedValue(boards())
      renderHome({ recentBoards: recentsOf([1, 2, 3]) })
      const jump = (await screen.findByRole('heading', { name: 'Jump back in' })).closest('section')!
      const tile = (name: string) => within(jump).getAllByRole('listitem').find((r) => r.textContent?.includes(name))!
      expect(within(within(tile('Hand')).getByRole('button')).getByText('set by hand')).toBeInTheDocument()
      expect(tile('Inh')).toHaveTextContent('inherited from Platform')
      expect(tile('Calc')).not.toHaveTextContent(/set by hand|inherited/)
    })

    it('tiles separate the counts from the caption: sr-only comma for readers, own line for sight', async () => {
      mockListBoards.mockResolvedValue(boards())
      renderHome({ recentBoards: recentsOf([1, 2]) })
      const jump = (await screen.findByRole('heading', { name: 'Jump back in' })).closest('section')!
      const tile = (name: string) => within(jump).getAllByRole('listitem').find((r) => r.textContent?.includes(name))!
      // textContent includes sr-only text, so these hold only if the ", " separator is in the DOM.
      expect(tile('Hand').textContent).toMatch(/blocked\W*, set by hand/)
      expect(tile('Inh').textContent).toMatch(/blocked\W*, inherited from Platform/)
      // No visible dot: the caption is its own line, so a narrow tile never wraps onto a leading separator.
      expect(Array.from(tile('Hand').querySelectorAll('span')).filter((n) => n.textContent === '· ')).toHaveLength(0)
      const cap = within(tile('Hand')).getByText('set by hand')
      expect(cap).toHaveClass('block')
      expect(within(tile('Hand')).getByRole('button')).toHaveAccessibleName(/set by hand/)
    })

    it('tiles without a status get no caption', async () => {
      mockListBoards.mockResolvedValue(boards())
      renderHome({ recentBoards: recentsOf([5]) })
      const jump = (await screen.findByRole('heading', { name: 'Jump back in' })).closest('section')!
      for (const t of within(jump).getAllByRole('listitem')) expect(t).not.toHaveTextContent(/set by hand|inherited/)
    })

    it('uses the same words as Needs attention', async () => {
      mockListBoards.mockResolvedValue(boards())
      renderHome()
      const attention = (await screen.findByRole('heading', { name: 'Needs attention' })).closest('section')!
      expect(attention).toHaveTextContent('On track (set by hand)')
      expect(attention).toHaveTextContent('On track (inherited from Platform)')
    })
  })

  describe('Jump back in', () => {
    it('is hidden when this device has no recents', async () => {
      mockListBoards.mockResolvedValue([mk(1)])
      renderHome({ recentBoards: [] })
      await screen.findByRole('heading', { name: 'All boards' })
      expect(screen.queryByRole('heading', { name: 'Jump back in' })).not.toBeInTheDocument()
    })

    it('is hidden when no recent resolves to a loaded board (deleted since)', async () => {
      mockListBoards.mockResolvedValue([mk(1)])
      renderHome({ recentBoards: [{ id: 99, name: 'Gone' }] })
      await screen.findByRole('heading', { name: 'All boards' })
      expect(screen.queryByRole('heading', { name: 'Jump back in' })).not.toBeInTheDocument()
    })

    it('shows up to 3 tiles labeled "on this device" with group, status, cards, signals and age', async () => {
      mockListBoards.mockResolvedValue([
        mk(1, { name: 'Alpha', group: 5, group_name: 'Eng', effective_health_status: 'at_risk', ...live(2, 1) }),
        mk(2, { name: 'Beta' }),
        mk(3, { name: 'Gamma' }),
        mk(4, { name: 'Delta' }),
      ])
      const recents = [1, 2, 3, 4].map((id, i) => ({ id, name: `B${id}`, openedAt: Date.now() - (i + 1) * 3600_000 }))
      const u = userEvent.setup()
      renderHome({ recentBoards: recents })
      const section = (await screen.findByRole('heading', { name: 'Jump back in' })).closest('section')!
      expect(within(section).getByText('Recently opened on this device')).toBeInTheDocument()
      const tiles = within(section).getAllByRole('listitem')
      expect(tiles).toHaveLength(3)
      expect(tiles[0]).toHaveTextContent('Eng')
      expect(tiles[0]).toHaveTextContent('Alpha')
      expect(tiles[0]).toHaveTextContent('At risk')
      expect(tiles[0]).toHaveTextContent('Cards 12')
      expect(tiles[0]).toHaveTextContent('2 stale')
      expect(tiles[0]).toHaveTextContent('Opened 1h ago')
      expect(tiles[1]).toHaveTextContent('Personal')
      expect(tiles[1]).toHaveTextContent('0 stale')
      await u.click(within(tiles[0]).getByRole('button'))
      expect(mockNavigate).toHaveBeenCalledWith('/boards/1')
    })

    it('draws the stage bar with its end names, and none when the server sends no stage_counts (#2483)', async () => {
      const stage_counts = [
        { uid: 'c1', name: 'Backlog', color: '#111111', card_count: 2 },
        { uid: 'c2', name: 'Doing', color: '#222222', card_count: 0 },
        { uid: 'c3', name: 'Done', color: '#333333', card_count: 6 },
      ]
      mockListBoards.mockResolvedValue([mk(1, { name: 'Alpha', stage_counts }), mk(2, { name: 'Beta' })])
      renderHome({ recentBoards: [{ id: 1, name: 'Alpha' }, { id: 2, name: 'Beta' }] })
      const section = (await screen.findByRole('heading', { name: 'Jump back in' })).closest('section')!
      const [alpha, beta] = within(section).getAllByRole('listitem')
      const bar = within(alpha).getByRole('img', { name: 'Cards by column: Backlog 2, Doing 0, Done 6' })
      const segments = within(alpha).getAllByTestId('stage-bar-segment')
      expect(segments).toHaveLength(2)
      expect(segments[0]).toHaveStyle({ flexGrow: '2', backgroundColor: '#111111' })
      expect(segments[1]).toHaveStyle({ flexGrow: '6', backgroundColor: '#333333' })
      expect(segments[0]).toHaveStyle({ minWidth: '2px' })
      expect(bar).toHaveClass('ring-1', 'ring-line-boundary')
      expect(bar).not.toHaveAttribute('title')
      expect(bar.parentElement).toHaveTextContent('Backlog')
      expect(bar.parentElement).toHaveTextContent('Done')
      expect(within(beta).queryByTestId('stage-bar')).not.toBeInTheDocument()
    })

    it('omits the age for an entry stored before openedAt existed', async () => {
      mockListBoards.mockResolvedValue([mk(1, { name: 'Alpha' })])
      renderHome({ recentBoards: [{ id: 1, name: 'Alpha' }] })
      const section = (await screen.findByRole('heading', { name: 'Jump back in' })).closest('section')!
      expect(section).not.toHaveTextContent('Opened')
    })
  })

  describe('Groups and Needs attention', () => {
    it('links each listed group to its page, leaving navigation-only groups out', async () => {
      mockListBoards.mockResolvedValue([mk(1)])
      mockListGroups.mockResolvedValue([
        { id: 9, name: 'Eng', parent: null, navigation_only: false, owner: user, member_count: 1, board_count: 1 },
        { id: 10, name: 'Hidden', parent: null, navigation_only: true, owner: user, member_count: 0, board_count: 0 },
      ])
      renderHome()
      const section = await screen.findByRole('region', { name: 'Your groups' })
      expect(within(section).getByRole('link', { name: 'Eng 1 board' })).toHaveAttribute('href', '/groups/9')
      expect(within(section).queryByText('Hidden')).not.toBeInTheDocument()
    })

    it('ranks boards and subgroups worst first with a severity dot and meta line', async () => {
      const overdueGroup = {
        id: 11, name: 'Late Sub', parent: 9, parent_name: 'Eng', navigation_only: false, owner: user, member_count: 1, board_count: 0,
        health_status: 'at_risk', effective_health_status: 'at_risk', health_status_source: null,
        health_status_changed_at: new Date(Date.now() - 18 * DAY).toISOString(), health_review_due_at: new Date(Date.now() - 4 * DAY).toISOString(),
      }
      mockListBoards.mockResolvedValue([
        mk(1, { name: 'Stale Board', ...live(2, 0) }),
        mk(2, { name: 'Blocked Board', effective_health_status: 'at_risk', ...live(5, 3) }),
        mk(3, { name: 'Fine Board', ...live(0, 0) }),
      ])
      mockListGroups.mockResolvedValue([{ ...overdueGroup, id: 9, name: 'Eng', parent: null, health_review_due_at: null }, overdueGroup])
      const u = userEvent.setup()
      renderHome()
      const section = await screen.findByRole('region', { name: 'Needs attention' })
      const items = within(section).getAllByRole('listitem')
      expect(items.map((i) => i.textContent)).toEqual([
        'Blocked Board5 stale, 3 blocked · At risk',
        'Stale Board2 stale',
        'Late SubHealth status not reviewed in 18 days',
      ])
      await u.click(within(items[2]).getByRole('button'))
      expect(mockNavigate).toHaveBeenCalledWith('/groups/11')
    })

    it('is absent when nothing needs attention', async () => {
      mockListBoards.mockResolvedValue([mk(1, live(0, 0))])
      renderHome()
      await screen.findByRole('heading', { name: 'All boards' })
      expect(screen.queryByRole('region', { name: 'Needs attention' })).not.toBeInTheDocument()
    })
  })

  it('shows skeletons while loading', () => {
    mockListBoards.mockReturnValue(new Promise(() => undefined))
    mockListGroups.mockReturnValue(new Promise(() => undefined))
    renderHome()
    expect(screen.getByTestId('home-skeleton')).toBeInTheDocument()
  })

  describe('Your groups card (#3029, artboard 11) and side lists (#2487)', () => {
    const grp = (id: number, extra: Record<string, unknown> = {}) => ({
      id, name: `G${String(id).padStart(2, '0')}`, parent: null, parent_name: null, navigation_only: false, owner: user, member_count: 1, board_count: 0,
      is_starred: false, effective_health_status: null, ...extra,
    })
    const recentKey = `user:prefs:recent-groups:${user.id}`
    beforeEach(() => localStorage.clear())

    it('caps Starred at five with a Show all toggle that expands and collapses in place', async () => {
      const u = userEvent.setup()
      mockListBoards.mockResolvedValue([mk(1)])
      mockListGroups.mockResolvedValue(Array.from({ length: 7 }, (_, i) => grp(i + 1, { is_starred: true })))
      renderHome()
      const section = await screen.findByRole('region', { name: 'Your groups' })
      const starred = within(section).getByRole('list', { name: 'Starred' })
      expect(within(starred).getAllByRole('listitem')).toHaveLength(5)
      const toggle = within(section).getByRole('button', { name: 'Show all 7' })
      expect(toggle).toHaveAttribute('aria-expanded', 'false')
      expect(toggle).toHaveAttribute('aria-controls', 'home-groups-list')
      expect(toggle).toHaveAccessibleDescription('Starred')
      await u.click(toggle)
      expect(within(starred).getAllByRole('listitem')).toHaveLength(7)
      const fewer = within(section).getByRole('button', { name: 'Show fewer' })
      expect(fewer).toHaveAttribute('aria-expanded', 'true')
      expect(fewer).toHaveFocus()
      await u.click(fewer)
      expect(within(starred).getAllByRole('listitem')).toHaveLength(5)
    })

    it('shows no toggle when Starred fits under the cap', async () => {
      mockListBoards.mockResolvedValue([mk(1)])
      mockListGroups.mockResolvedValue([grp(1, { is_starred: true }), grp(2)])
      renderHome()
      const section = await screen.findByRole('region', { name: 'Your groups' })
      expect(within(section).queryByRole('button', { name: /^Show/ })).not.toBeInTheDocument()
    })

    it('with nothing starred says so, and Recent is filled by name before any visit', async () => {
      mockListBoards.mockResolvedValue([mk(1)])
      mockListGroups.mockResolvedValue(Array.from({ length: 7 }, (_, i) => grp(7 - i)))
      renderHome()
      const section = await screen.findByRole('region', { name: 'Your groups' })
      expect(within(section).getByTestId('groups-starred-empty')).toHaveTextContent('Star a group to pin it here.')
      expect(within(section).queryByRole('list', { name: 'Starred' })).not.toBeInTheDocument()
      const recent = within(section).getByRole('list', { name: 'Recent' })
      expect(within(recent).getAllByRole('link').map((l) => l.textContent)).toEqual(['G010 boards', 'G020 boards', 'G030 boards', 'G040 boards', 'G050 boards'])
    })

    it('lists recent visits newest first, and prunes groups no longer visible', async () => {
      localStorage.setItem(recentKey, JSON.stringify([3, 99, 1]))
      mockListBoards.mockResolvedValue([mk(1)])
      mockListGroups.mockResolvedValue([grp(1), grp(2), grp(3, { parent: 1, parent_name: 'G01' })])
      renderHome()
      const recent = within(await screen.findByRole('region', { name: 'Your groups' })).getByRole('list', { name: 'Recent' })
      expect(within(recent).getAllByRole('link').map((l) => l.getAttribute('href'))).toEqual(['/groups/3', '/groups/1'])
      expect(within(recent).getByText('in G01')).toBeInTheDocument()
      await waitFor(() => expect(JSON.parse(localStorage.getItem(recentKey) ?? '[]')).toEqual([3, 1]))
    })

    it('keeps the recent list when the groups load fails', async () => {
      localStorage.setItem(recentKey, JSON.stringify([3]))
      mockListBoards.mockResolvedValue([mk(1)])
      mockListGroups.mockRejectedValue(new Error('down'))
      renderHome()
      expect(await screen.findByText("Couldn't load groups.")).toBeInTheDocument()
      expect(JSON.parse(localStorage.getItem(recentKey) ?? '[]')).toEqual([3])
    })

    it('names a flagged health word, counts every visible group, and links to the browser', async () => {
      mockListBoards.mockResolvedValue([mk(1)])
      mockListGroups.mockResolvedValue([
        grp(1, { is_starred: true, board_count: 8, effective_health_status: 'at_risk' }),
        grp(2, { board_count: 1, effective_health_status: 'on_track' }),
        grp(3, { navigation_only: true }),
      ])
      renderHome()
      const section = await screen.findByRole('region', { name: 'Your groups' })
      const starred = within(section).getByRole('list', { name: 'Starred' })
      expect(within(starred).getByRole('link')).toHaveTextContent('G018 boards · At risk')
      expect(within(section).getByRole('link', { name: 'G02 1 board' })).toBeInTheDocument()
      expect(within(section).getByText('3 groups you can see')).toBeInTheDocument()
      expect(within(section).getByRole('link', { name: 'Browse all groups' })).toHaveAttribute('href', '/groups')
    })

    it('caps Needs attention at five with its own toggle', async () => {
      const u = userEvent.setup()
      mockListBoards.mockResolvedValue(Array.from({ length: 6 }, (_, i) => mk(i + 1, live(i + 1, 0))))
      mockListGroups.mockResolvedValue([])
      renderHome()
      const section = await screen.findByRole('region', { name: 'Needs attention' })
      expect(within(section).getAllByRole('listitem')).toHaveLength(5)
      const toggle = within(section).getByRole('button', { name: 'Show all 6' })
      expect(toggle).toHaveAccessibleDescription('Needs attention')
      await u.click(toggle)
      expect(within(section).getAllByRole('listitem')).toHaveLength(6)
    })
  })
})
