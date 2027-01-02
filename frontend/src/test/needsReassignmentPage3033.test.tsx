import { describe, it, expect, vi, beforeEach } from 'vitest'
import userEvent from '@testing-library/user-event'
import { render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import NeedsReassignmentPage from '../pages/NeedsReassignmentPage'
import type { NeedsReassignmentPage as QueuePage, User } from '../types'

// #3033 — the Needs reassignment queue (artboard 10).

vi.mock('../components/Layout/Navbar', () => ({ default: () => <div data-testid="navbar" /> }))
vi.mock('../components/Common/Avatar', () => ({
  default: ({ user }: { user: { username: string } }) => <span data-testid={`avatar-${user.username}`} />,
}))

const mockList = vi.fn()
const mockBulk = vi.fn()
vi.mock('../api/reassignment', () => ({
  NEEDS_REASSIGNMENT_PAGE_SIZE: 50,
  listNeedsReassignment: (...a: unknown[]) => mockList(...a),
  bulkAssignNeedsReassignment: (...a: unknown[]) => mockBulk(...a),
}))
const mockBoardFull = vi.fn()
vi.mock('../api/boards', () => ({ getBoardFull: (...a: unknown[]) => mockBoardFull(...a) }))

const me = { id: 1, username: 'admin' } as User
const bu = (id: number, username: string, display_name = '') => ({ id, username, display_name, avatar_url: '' })
const sam = bu(21, 'sam', 'Sam Alvarez')
const omar = bu(22, 'omar', 'Omar Haddad')
const ana = bu(30, 'ana', 'Ana Ortiz')
const lee = bu(31, 'lee', 'Lee Kim')
const vic = bu(32, 'vic', 'Vic Viewer')

const page = (over: Partial<QueuePage> = {}): QueuePage => ({
  count: 3,
  offset: 0,
  page_size: 50,
  results: [
    { card: { id: 101, title: 'Upgrade control plane' }, board: { id: 7, name: 'Cluster upgrades' }, assignee: sam, reason: 'no_access' },
    { card: { id: 102, title: 'Drain legacy pool' }, board: { id: 7, name: 'Cluster upgrades' }, assignee: sam, reason: 'no_access' },
    { card: { id: 201, title: 'Postmortem' }, board: { id: 8, name: 'Incident follow-ups' }, assignee: omar, reason: 'view_only' },
  ],
  boards: [{ id: 7, name: 'Cluster upgrades', count: 2 }, { id: 8, name: 'Incident follow-ups', count: 1 }],
  ...over,
})

const member = (user: ReturnType<typeof bu>, role: string) => ({ id: user.id, user, role })
const rosters: Record<number, unknown> = {
  7: { members: [member(ana, 'member'), member(lee, 'admin'), member(vic, 'viewer')] },
  8: { members: [member(ana, 'collaborator'), member(vic, 'viewer')] },
}

function Where() {
  const loc = useLocation()
  return <div data-testid="where">{loc.pathname + loc.search}</div>
}

function renderAt(url = '/needs-reassignment') {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/needs-reassignment" element={<><NeedsReassignmentPage user={me} onLogout={vi.fn()} onUserUpdated={vi.fn()} /><Where /></>} />
      </Routes>
    </MemoryRouter>,
  )
}

const rowFor = (title: string) => screen.getAllByTestId('needs-reassignment-row').find((r) => within(r).queryByText(title))!

beforeEach(() => {
  vi.clearAllMocks()
  mockList.mockResolvedValue(page())
  mockBoardFull.mockImplementation((id: number) => Promise.resolve(rosters[id]))
})

describe('Needs reassignment page (#3033)', () => {
  it('renders the heading, count pill, banner, board chips, columns and both reason chips', async () => {
    renderAt()
    expect(await screen.findByRole('heading', { name: 'Needs reassignment' })).toBeInTheDocument()
    expect(await screen.findByTestId('needs-reassignment-count')).toHaveTextContent('3 cards')
    expect(screen.getByRole('note')).toHaveTextContent(
      'These cards are assigned to people who can no longer be assigned on their board. Board admins get a daily digest and a bell notice until the list is empty.',
    )
    const chips = within(screen.getByRole('group', { name: 'Filter by board' }))
    expect(chips.getByRole('button', { name: 'All 3' })).toHaveAttribute('aria-pressed', 'true')
    expect(chips.getByRole('button', { name: 'Cluster upgrades 2' })).toHaveAttribute('aria-pressed', 'false')
    const table = screen.getByRole('table', { name: 'Cards that need reassignment' })
    for (const h of ['Card', 'Board', 'Was assigned to']) expect(within(table).getByRole('columnheader', { name: h })).toBeInTheDocument()
    expect(within(rowFor('Upgrade control plane')).getByText('No access')).toHaveAttribute('title', 'Assignee no longer has access')
    expect(within(rowFor('Postmortem')).getByText('View only')).toBeInTheDocument()
    expect(within(rowFor('Postmortem')).queryByText('No access')).toBeNull()
    expect(screen.getByRole('button', { name: 'Assign all to…' })).toBeEnabled()
    expect(mockList).toHaveBeenCalledWith({ board: null, group: null, offset: 0 })
  })

  it('uses ?board= as the initial filter and the chips change it', async () => {
    const user = userEvent.setup()
    renderAt('/needs-reassignment?board=7&group=4')
    await screen.findAllByTestId('needs-reassignment-row')
    expect(mockList).toHaveBeenCalledWith({ board: 7, group: 4, offset: 0 })
    expect(screen.getByRole('button', { name: 'Cluster upgrades 2' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(screen.getByRole('button', { name: 'All 3' }))
    await waitFor(() => expect(mockList).toHaveBeenLastCalledWith({ board: null, group: 4, offset: 0 }))
    expect(screen.getByTestId('where')).toHaveTextContent('/needs-reassignment?group=4')
    await user.click(screen.getByRole('button', { name: 'Incident follow-ups 1' }))
    await waitFor(() => expect(mockList).toHaveBeenLastCalledWith({ board: 8, group: 4, offset: 0 }))
  })

  it('a row Reassign offers only assignable people on that board and reassigns that card', async () => {
    const user = userEvent.setup()
    mockBulk.mockResolvedValue([{ card_id: 101, status: 'assigned', code: null }])
    renderAt()
    await user.click(await screen.findByRole('button', { name: 'Reassign Upgrade control plane' }))
    const dialog = await screen.findByRole('dialog', { name: 'Reassign “Upgrade control plane”' })
    expect(mockBoardFull).toHaveBeenCalledWith(7)
    const people = await within(dialog).findByRole('list', { name: 'People' })
    expect(within(people).getAllByRole('button').map((b) => b.textContent)).toEqual(['Ana Ortiz', 'Lee Kim'])
    mockList.mockResolvedValue(page({ count: 2, results: page().results.slice(1) }))
    await user.click(within(people).getByRole('button', { name: 'Lee Kim' }))
    expect(mockBulk).toHaveBeenCalledWith([101], 31)
    expect(await screen.findByText('Reassigned 1 card.')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect(screen.queryByText('Upgrade control plane')).toBeNull())
    expect(screen.getByRole('heading', { name: 'Needs reassignment' })).toHaveFocus()
  })

  it('the picker leaves out a deactivated person', async () => {
    const user = userEvent.setup()
    mockBoardFull.mockResolvedValue({
      members: [{ ...member(ana, 'member'), is_active: true }, { ...member(lee, 'admin'), is_active: false }],
    })
    renderAt()
    await user.click(await screen.findByRole('button', { name: 'Reassign Upgrade control plane' }))
    const people = await within(await screen.findByRole('dialog')).findByRole('list', { name: 'People' })
    expect(within(people).getAllByRole('button').map((b) => b.textContent)).toEqual(['Ana Ortiz'])
  })

  it('Unassign in the row picker sends a null assignee', async () => {
    const user = userEvent.setup()
    mockBulk.mockResolvedValue([{ card_id: 201, status: 'assigned', code: null }])
    renderAt()
    await user.click(await screen.findByRole('button', { name: 'Reassign Postmortem' }))
    const dialog = await screen.findByRole('dialog')
    await within(dialog).findByRole('list', { name: 'People' })
    await user.click(within(dialog).getByRole('button', { name: 'Unassign' }))
    expect(mockBulk).toHaveBeenCalledWith([201], null)
    expect(await screen.findByText('Unassigned 1 card.')).toBeInTheDocument()
  })

  it('Reassign selected is aria-disabled with a reason until a card is selected', async () => {
    const user = userEvent.setup()
    renderAt()
    const btn = await screen.findByRole('button', { name: 'Reassign selected' })
    expect(btn).toHaveAttribute('aria-disabled', 'true')
    expect(btn).toHaveAccessibleDescription('Select one or more cards first.')
    await user.click(btn)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByText('Select one or more cards first.', { selector: 'p' })).toBeInTheDocument()
  })

  it('selection across boards offers the people assignable on both, and a partial result keeps the skipped card selected with its reason', async () => {
    const user = userEvent.setup()
    mockBulk.mockResolvedValue([
      { card_id: 101, status: 'assigned', code: null },
      { card_id: 201, status: 'skipped', code: 'not_assignable' },
    ])
    renderAt()
    await user.click(await screen.findByRole('checkbox', { name: 'Select Upgrade control plane' }))
    await user.click(screen.getByRole('checkbox', { name: 'Select Postmortem' }))
    const btn = screen.getByRole('button', { name: 'Reassign selected' })
    expect(btn).not.toHaveAttribute('aria-disabled')
    await user.click(btn)
    const dialog = await screen.findByRole('dialog', { name: 'Reassign 2 selected cards' })
    expect(within(dialog).getByText('Only people who can be assigned on every one of these boards are listed.')).toBeInTheDocument()
    const people = await within(dialog).findByRole('list', { name: 'People' })
    expect(within(people).getAllByRole('button').map((b) => b.textContent)).toEqual(['Ana Ortiz'])
    mockList.mockResolvedValue(page({ count: 2, results: page().results.slice(1) }))
    await user.click(within(people).getByRole('button', { name: 'Ana Ortiz' }))
    expect(mockBulk).toHaveBeenCalledWith([101, 201], 30)
    expect(await screen.findByText('Reassigned 1 of 2 cards. 1 card was not changed; the reason is on each row.')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText('Upgrade control plane')).toBeNull())
    expect(within(rowFor('Postmortem')).getByTestId('needs-reassignment-skip')).toHaveTextContent("Not changed: that person can't be assigned on this board.")
    expect(screen.getByRole('checkbox', { name: 'Select Postmortem' })).toBeChecked()
  })

  it('Assign all to… covers every row on the page and offers no Unassign', async () => {
    const user = userEvent.setup()
    renderAt()
    await user.click(await screen.findByRole('button', { name: 'Assign all to…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Assign 3 cards to…' })
    await within(dialog).findByRole('list', { name: 'People' })
    expect(within(dialog).queryByRole('button', { name: 'Unassign' })).toBeNull()
  })

  it('closing the picker without saving returns focus to its opener', async () => {
    const user = userEvent.setup()
    renderAt()
    const opener = await screen.findByRole('button', { name: 'Reassign Postmortem' })
    await user.click(opener)
    await screen.findByRole('dialog')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(opener).toHaveFocus())
  })

  it('keeps the board chips (and All) when the filtered board has no cards left', async () => {
    mockList.mockResolvedValue(page({ count: 0, results: [], boards: [] }))
    renderAt('/needs-reassignment?board=7')
    expect(await screen.findByRole('button', { name: 'All 0' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('select all toggles every row on the page', async () => {
    const user = userEvent.setup()
    renderAt()
    const all = await screen.findByRole('checkbox', { name: 'Select all cards on this page' })
    await user.click(all)
    for (const t of ['Upgrade control plane', 'Drain legacy pool', 'Postmortem']) expect(screen.getByRole('checkbox', { name: `Select ${t}` })).toBeChecked()
    await user.click(all)
    expect(screen.getByRole('checkbox', { name: 'Select Postmortem' })).not.toBeChecked()
  })

  it('says so when nobody is assignable on every board in the set', async () => {
    const user = userEvent.setup()
    mockBoardFull.mockImplementation((id: number) => Promise.resolve(id === 7 ? { members: [member(lee, 'admin')] } : rosters[8]))
    renderAt()
    await user.click(await screen.findByRole('button', { name: 'Assign all to…' }))
    expect(await screen.findByText(/No one can be assigned on every one of these boards/)).toBeInTheDocument()
  })

  it('shows a load error in the picker and a save error that keeps the dialog open', async () => {
    const user = userEvent.setup()
    mockBoardFull.mockRejectedValueOnce(new Error('x'))
    renderAt()
    await user.click(await screen.findByRole('button', { name: 'Reassign Postmortem' }))
    expect(await screen.findByText("Couldn't load the people on this board. Close and try again.")).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    mockBulk.mockRejectedValueOnce(new Error('x'))
    await user.click(screen.getByRole('button', { name: 'Reassign Postmortem' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(await within(dialog).findByRole('button', { name: 'Ana Ortiz' }))
    expect(await within(dialog).findByText("Couldn't save. Try again.")).toBeInTheDocument()
  })

  it('renders the empty state', async () => {
    mockList.mockResolvedValue(page({ count: 0, results: [], boards: [] }))
    renderAt()
    expect(await screen.findByTestId('needs-reassignment-empty')).toHaveTextContent('No cards need reassignment')
    expect(screen.getByRole('button', { name: 'Assign all to…' })).toBeDisabled()
  })

  it.each([
    [404, "This board doesn't exist, or you can't see it."],
    [403, 'Only board admins can see the cards that need reassignment on this board.'],
    [500, "Couldn't load the cards that need reassignment."],
  ])('shows the %s error with Retry', async (code, message) => {
    const user = userEvent.setup()
    mockList.mockRejectedValueOnce(Object.assign(new Error('x'), { isAxiosError: true, response: { status: code } }))
    renderAt('/needs-reassignment?board=99')
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(message))
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findAllByTestId('needs-reassignment-row')).toHaveLength(3)
  })

  it('steps back to the last page that exists when the current page was emptied', async () => {
    mockList.mockImplementation((args: { offset: number }) => Promise.resolve(
      args.offset > 0 ? page({ count: 3, offset: args.offset, results: [] }) : page(),
    ))
    renderAt('/needs-reassignment?page=2')
    expect(await screen.findAllByTestId('needs-reassignment-row')).toHaveLength(3)
    expect(screen.queryByTestId('needs-reassignment-empty')).not.toBeInTheDocument()
    expect(mockList).toHaveBeenLastCalledWith({ board: null, group: null, offset: 0 })
    expect(screen.getByTestId('where')).toHaveTextContent(/^\/needs-reassignment$/)
  })

  it('pages through a long queue', async () => {
    const user = userEvent.setup()
    mockList.mockResolvedValue(page({ count: 120 }))
    renderAt()
    expect(await screen.findByText('Page 1 of 3')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Next' }))
    await waitFor(() => expect(mockList).toHaveBeenLastCalledWith({ board: null, group: null, offset: 50 }))
    expect(screen.getByTestId('where')).toHaveTextContent('/needs-reassignment?page=2')
    await user.click(await screen.findByRole('button', { name: 'Previous' }))
    await waitFor(() => expect(mockList).toHaveBeenLastCalledWith({ board: null, group: null, offset: 0 }))
  })
  // The list shrinks under the offset it was read at: the reload after the save asks for the
  // same offset, finds nothing, and falls back to the last page left rather than page 1.
  it('goes to the last remaining page after a bulk assign empties the page it was on', async () => {
    const user = userEvent.setup()
    let count = 103
    mockList.mockImplementation((args: { offset: number }) => Promise.resolve(
      page({ count, offset: args.offset, results: args.offset < count ? page().results : [] }),
    ))
    mockBulk.mockImplementation((ids: number[]) => {
      count -= ids.length
      return Promise.resolve(ids.map((card_id) => ({ card_id, status: 'assigned', code: null })))
    })
    renderAt('/needs-reassignment?page=3')
    expect(await screen.findByText('Page 3 of 3')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Assign all to…' }))
    await user.click(await screen.findByRole('button', { name: 'Ana Ortiz' }))
    expect(await screen.findByText('Page 2 of 2')).toBeInTheDocument()
    expect(mockList.mock.calls.map(([a]) => a.offset)).toEqual([100, 100, 50])
    expect(screen.getByTestId('where')).toHaveTextContent('/needs-reassignment?page=2')
    expect(screen.getAllByTestId('needs-reassignment-row')).toHaveLength(3)
  })

  it('reads page 1 for ?page=0', async () => {
    mockList.mockResolvedValue(page({ count: 120 }))
    renderAt('/needs-reassignment?page=0')
    expect(await screen.findByText('Page 1 of 3')).toBeInTheDocument()
    expect(mockList).toHaveBeenLastCalledWith({ board: null, group: null, offset: 0 })
  })
  it('steps back to the last page for a ?page= too large to be an offset', async () => {
    mockList.mockImplementation((args: { offset: number }) => Promise.resolve(
      page({ count: 120, offset: args.offset, results: args.offset < 120 ? page().results : [] }),
    ))
    renderAt(`/needs-reassignment?page=${'9'.repeat(25)}`)
    expect(await screen.findByText('Page 3 of 3')).toBeInTheDocument()
    expect(Number.isSafeInteger(mockList.mock.calls[0][0].offset)).toBe(true)
    expect(screen.getByTestId('where')).toHaveTextContent('/needs-reassignment?page=3')
  })
})
