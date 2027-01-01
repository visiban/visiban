import { docsUrl } from '../help/docsUrl'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import GroupDetail from '../pages/GroupDetail'
import { ShellNavDataContext, EMPTY_SHELL_NAV_DATA } from '../contexts/ShellNavContext'
import type { Board, Group, GroupMembership, User } from '../types'

// #2478: the group page's roles (admin, member, viewer, navigation-only) and the Group settings
// view. The real Navbar renders, so these also prove the one-h1 rule on the loaded page.

const mockNavigate = vi.fn()
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom')
  return { ...actual, useNavigate: () => mockNavigate }
})

vi.mock('../components/Board/CreateBoardModal', () => ({
  default: ({ onConfirm }: { onConfirm: (n: string, t: string, s: string, d: boolean) => void }) => (
    <button onClick={() => onConfirm('Made Board', 'simple_kanban', '', false)}>Confirm create board</button>
  ),
}))
vi.mock('../components/Board/ImportBoardModal', () => ({ default: () => <div data-testid="import-board-modal" /> }))
vi.mock('../components/Board/TrelloImportModal', () => ({ default: () => null }))
vi.mock('../components/Board/BoardDeleteImpact', () => ({ default: () => null }))
vi.mock('../hooks/useGroupSocket', () => ({
  useGroupSocket: () => ({ connected: true, status: 'connected', lastEventAt: null, reconnectAttempt: 0 }),
}))
vi.mock('../api/groups', () => ({
  getGroup: vi.fn(), getGroupMembers: vi.fn(), getSubgroups: vi.fn(), getGroupBoards: vi.fn(),
  getGroupDescendantBoardsPaged: vi.fn().mockResolvedValue({ count: 0, offset: 0, page_size: 50, results: [] }),
  listAllGroups: vi.fn().mockResolvedValue([]),
  createGroupBoard: vi.fn(), removeGroupMember: vi.fn(), updateGroupMemberRole: vi.fn(), updateGroup: vi.fn(),
  setGroupHealthStatus: vi.fn(), getGroupHealthHistory: vi.fn(), deleteGroup: vi.fn(),
  listInviteLinks: vi.fn().mockResolvedValue([]), createInviteLink: vi.fn(), revokeInviteLink: vi.fn(),
  transferGroupOwnership: vi.fn(), starGroup: vi.fn().mockResolvedValue({}), unstarGroup: vi.fn().mockResolvedValue({}),
  createGroupLabel: vi.fn(), deleteGroupLabel: vi.fn(), updateGroupBoardDefaults: vi.fn(),
  getGroupHistory: vi.fn().mockResolvedValue({ results: [], has_more: false }), undoGroupMove: vi.fn(),
}))
vi.mock('../api/boards', () => ({ importBoard: vi.fn(), deleteBoard: vi.fn().mockResolvedValue(undefined) }))
vi.mock('../api/notifications', () => ({
  getUnreadCount: vi.fn().mockResolvedValue(0), listNotifications: vi.fn().mockResolvedValue([]), markAllRead: vi.fn(), markRead: vi.fn(),
}))
vi.mock('../api/auth', () => ({
  getVersion: vi.fn().mockResolvedValue('0.3.0'),
  getSiteConfig: vi.fn().mockResolvedValue({ registration_open: true, registration_mode: 'open', demo_mode: false, demo_login: null, invite_email_available: false }),
}))

import { getGroup, getGroupMembers, getSubgroups, getGroupBoards, createGroupBoard, deleteGroup, updateGroup, transferGroupOwnership, getGroupDescendantBoardsPaged } from '../api/groups'
import { deleteBoard } from '../api/boards'

const mockGetGroup = getGroup as ReturnType<typeof vi.fn>
const mockGetGroupMembers = getGroupMembers as ReturnType<typeof vi.fn>
const mockGetSubgroups = getSubgroups as ReturnType<typeof vi.fn>
const mockGetGroupBoards = getGroupBoards as ReturnType<typeof vi.fn>
const mockCreateGroupBoard = createGroupBoard as ReturnType<typeof vi.fn>
const mockDeleteGroup = deleteGroup as ReturnType<typeof vi.fn>
const mockUpdateGroup = updateGroup as ReturnType<typeof vi.fn>
const mockTransfer = transferGroupOwnership as ReturnType<typeof vi.fn>
const mockDeleteBoard = deleteBoard as ReturnType<typeof vi.fn>

const mkUser = (id: number, name: string): User => ({
  id, username: name.toLowerCase(), email: `${name}@example.com`, first_name: name, last_name: '', avatar_url: '',
  display_name: name, is_site_admin: false, must_change_password: false, must_change_username: false,
})
const owner = mkUser(9, 'Owen')
const admin = mkUser(1, 'Ada')
const member = mkUser(2, 'Mia')
const viewer = mkUser(3, 'Vic')

const baseGroup = {
  health_status: null, effective_health_status: null, health_status_source: null, health_status_changed_at: null,
  health_status_changed_by: null, health_status_note: null, health_review_days: null, health_review_due_at: null,
  id: 1, name: 'Engineering', description: 'Platform work', owner, parent: null, parent_name: null,
  member_count: 4, board_count: 1, subgroup_count: 0, created_at: '', default_board_member_role: 'member',
  allowed_priorities: [], shared_labels: [], is_starred: false, navigation_only: false, can_place_boards: false,
} as unknown as Group

const memberships = (rows: Array<[User, string]>) =>
  rows.map(([user, role], i) => ({ id: i + 1, user, role, joined_at: '' })) as unknown as GroupMembership[]
const allMembers = memberships([[owner, 'admin'], [admin, 'admin'], [member, 'member'], [viewer, 'viewer']])

const board = (over: Partial<Board> = {}) => ({
  id: 5, uid: 'b5', name: 'Roadmap', description: '', owner: member, group: 1, group_name: 'Engineering',
  member_count: 1, card_count: 3, archived_card_count: 0, created_at: '', updated_at: '', is_starred: false,
  health_status: null, effective_health_status: null, health_status_source: null,
  ...over,
}) as unknown as Board

function setup(group: Partial<Group>, user: User, opts: { boards?: Board[]; subgroups?: Group[]; members?: GroupMembership[] } = {}) {
  mockGetGroup.mockResolvedValue({ ...baseGroup, ...group })
  mockGetGroupMembers.mockResolvedValue(opts.members ?? allMembers)
  mockGetSubgroups.mockResolvedValue(opts.subgroups ?? [])
  mockGetGroupBoards.mockResolvedValue(opts.boards ?? [board()])
  return user
}

const shell = { ...EMPTY_SHELL_NAV_DATA, addBoard: vi.fn(), removeBoard: vi.fn(), addGroup: vi.fn(), removeGroup: vi.fn() }

/** Phone width: the header menu's items follow `useIsPhoneViewport`, not CSS (#2972). */
function stubPhone() {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(max-width: 639px)', media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  }))
}

function Probe() {
  const l = useLocation()
  return <span data-testid="probe">{l.search}</span>
}

function renderPage(user: User, url = '/groups/1') {
  return render(
    <ShellNavDataContext.Provider value={shell}>
      <MemoryRouter initialEntries={[url]}>
        <Probe />
        <Routes>
          <Route path="/groups/:id" element={<GroupDetail user={user} onLogout={vi.fn()} onUserUpdated={vi.fn()} />} />
        </Routes>
      </MemoryRouter>
    </ShellNavDataContext.Provider>,
  )
}

const h2 = (name: string) => screen.findByRole('heading', { level: 2, name })


describe('GroupDetail roles and Group settings (#2478)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockDeleteBoard.mockResolvedValue(undefined)
  })
  afterEach(() => { vi.unstubAllGlobals() })

  // #2747: beside content-sized siblings a wrapping name needs a width floor, or it stacks one
  // character per line. jsdom has no layout, so these pin the classes checked at 390px in Chromium.
  const inherited = [
    ...memberships([[admin, 'admin']]),
    { id: 9, user: member, role: 'member', joined_at: '', is_inherited: true, inherited_from: 'Parentgroup' },
  ] as unknown as GroupMembership[]

  it('floors a subgroup board name and a member name, and lets the inherited chip wrap', async () => {
    const nested = board({ id: 6, name: 'Nested board', group: 2, group_name: 'Platform' })
    vi.mocked(getGroupDescendantBoardsPaged).mockResolvedValueOnce({ count: 1, offset: 0, page_size: 50, results: [nested] })
    const sub = { ...baseGroup, id: 2, name: 'Platform' } as unknown as Group
    renderPage(setup({ subgroup_count: 1 }, admin, { members: inherited, subgroups: [sub] }))
    await h2('Engineering')
    await userEvent.click(screen.getByRole('switch'))
    expect(await screen.findByText('Nested board')).toHaveClass('min-w-[8ch]')
    const aside = within(screen.getByTestId('group-members-card'))
    expect(aside.getByText('Mia')).toHaveClass('min-w-[8ch]')
    expect(aside.getByText('Mia').closest('li')).toHaveClass('flex-wrap')
    expect(aside.getByText('↑ Parentgroup')).toHaveClass('min-w-0', 'break-words')
    expect(aside.getByText('↑ Parentgroup')).not.toHaveClass('shrink-0', 'whitespace-nowrap')
  })

  it('floors the member name column in Group settings and lets the right cluster wrap', async () => {
    renderPage(setup({}, admin, { members: inherited }), '/groups/1?tab=settings&section=members')
    const list = within(await screen.findByRole('list', { name: 'Group members' }))
    expect(list.getByText('Mia').parentElement!.parentElement).toHaveClass('min-w-[calc(8ch+2rem)]')
    const chip = list.getByText('↑ Parentgroup')
    expect(chip).toHaveClass('min-w-0', 'break-words')
    expect(chip).not.toHaveClass('whitespace-nowrap')
    expect(chip.parentElement).toHaveClass('min-w-0', 'flex-wrap', 'justify-end')
    expect(chip.parentElement).not.toHaveClass('shrink-0')
  })

  it('an admin through a parent group gets every admin tab, whatever lower role their own row stores', async () => {
    const rows = [
      ...memberships([[owner, 'admin']]),
      { id: 7, user: viewer, role: 'viewer', joined_at: '', is_inherited: false, inherited_from: null, inherited_role: 'admin' },
      { id: 8, user: member, role: 'viewer', joined_at: '', is_inherited: false, inherited_from: null, inherited_role: 'collaborator' },
    ] as unknown as GroupMembership[]
    const role = { current_user_role: 'admin', current_user_role_source: { id: 10, name: 'RootOrg' } } as Partial<Group>
    const { unmount } = renderPage(setup(role, viewer, { members: rows }))
    await h2('Engineering')
    const strip = within(screen.getByRole('navigation', { name: 'Group sections' }))
    expect(strip.getAllByRole('link').map((l) => l.textContent)).toEqual(['Overview', 'Access', 'History', 'Settings'])
    const row = within(screen.getByTestId('group-members-card')).getByText('Vic').closest('li')!
    expect(row).toHaveTextContent(/admin/)
    unmount()

    // Members settings: the role in effect, and the picker keeps the stored one.
    renderPage(setup(role, viewer, { members: rows }), '/groups/1?tab=settings&section=members')
    const list = within(await screen.findByRole('list', { name: 'Group members' }))
    expect(list.getByText('Vic').closest('li')).toHaveTextContent(/admin/)
    const mia = within(list.getByText('Mia').closest('li')!)
    expect(mia.getByRole('combobox', { name: 'Viewer, Group role for Mia' })).toBeInTheDocument()
    expect(mia.getByText('Role in effect:')).toHaveTextContent('Role in effect: collaborator')
  })

  it('a stored viewer with no higher role sees no admin tab', async () => {
    renderPage(setup({ current_user_role: 'viewer' }, viewer))
    await h2('Engineering')
    expect(screen.queryByRole('navigation', { name: 'Group sections' })).not.toBeInTheDocument()
  })

  it('has exactly one h1 (the group name in the shell breadcrumb) and an h2 page heading', async () => {
    renderPage(setup({ ancestors: [{ id: 10, name: 'RootOrg' }] }, admin))
    await h2('Engineering')
    const h1s = screen.getAllByRole('heading', { level: 1 })
    expect(h1s).toHaveLength(1)
    expect(h1s[0]).toHaveTextContent('Engineering')
    const nav = screen.getByRole('navigation', { name: 'Breadcrumb' })
    expect(within(nav).getByRole('link', { name: 'Home' })).toBeInTheDocument()
    expect(within(nav).getByRole('link', { name: 'RootOrg' })).toHaveAttribute('href', '/groups/10')
  })

  it('has one h1 in the settings view too', async () => {
    renderPage(setup({}, admin), '/groups/1?tab=settings')
    await h2('Group settings')
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    expect(screen.getByRole('heading', { level: 3, name: 'Members' })).toBeInTheDocument()
  })

  describe('shared header (#3229)', () => {
    it('a still-mounted tab link keeps focus when pressed; a switch from the body focuses the heading', async () => {
      renderPage(setup({}, admin), '/groups/1')
      await h2('Engineering')
      const link = within(screen.getByRole('navigation', { name: 'Group sections' })).getByRole('link', { name: 'History' })
      link.focus()
      fireEvent.click(link)
      await waitFor(() => expect(within(screen.getByRole('navigation', { name: 'Group sections' })).getByRole('link', { name: 'History' })).toHaveAttribute('aria-current', 'page'))
      expect(within(screen.getByRole('navigation', { name: 'Group sections' })).getByRole('link', { name: 'History' })).toHaveFocus()
    })

    it('the header and strip are rendered once: Settings and back reuse the same nodes and keep the tab focused', async () => {
      renderPage(setup({ owner: admin }, admin), '/groups/1')
      await h2('Engineering')
      const strip = () => screen.getByRole('navigation', { name: 'Group sections' })
      const header = screen.getByTestId('group-page-header')
      const nav = strip()
      // Access reads its own paged API (covered by e2e/group-access-3034.spec.ts).
      for (const tab of ['Settings', 'Overview', 'History', 'Settings', 'Overview'] as const) {
        const link = within(strip()).getByRole('link', { name: tab })
        link.focus()
        fireEvent.click(link)
        await waitFor(() => expect(within(strip()).getByRole('link', { name: tab })).toHaveAttribute('aria-current', 'page'))
        // Same element, never a remount: a rebuilt strip resets its scroll and drops the focus (#3229).
        expect(strip()).toBe(nav)
        expect(screen.getByTestId('group-page-header')).toBe(header)
        expect(within(strip()).getByRole('link', { name: tab })).toHaveFocus()
      }
    })

    it('a header shortcut that stays mounted still moves focus to the settings view heading', async () => {
      renderPage(setup({ owner: admin }, admin), '/groups/1')
      await h2('Engineering')
      const button = within(screen.getByTestId('group-page-header')).getByRole('button', { name: 'Group settings' })
      button.focus()
      fireEvent.click(button)
      await waitFor(() => expect(screen.getByRole('heading', { level: 2, name: 'Group settings' })).toHaveFocus())
      expect(within(screen.getByTestId('group-page-header')).getByRole('button', { name: 'Group settings' })).toBe(button)
    })

    it('an admin of a navigation-only group has an Overview and Settings strip, and no Back to group (#3270)', async () => {
      renderPage(setup({ navigation_only: true, member_count: 0, board_count: 0, subgroup_count: 0 } as Partial<Group>, admin), '/groups/1?tab=settings')
      await h2('Group settings')
      const strip = screen.getByRole('navigation', { name: 'Group sections' })
      expect(within(strip).getAllByRole('link').map((l) => l.textContent)).toEqual(['Overview', 'Settings'])
      expect(within(strip).getByRole('link', { name: 'Settings' })).toHaveAttribute('aria-current', 'page')
      expect(screen.queryByRole('button', { name: 'Back to group' })).not.toBeInTheDocument()
      const overview = within(strip).getByRole('link', { name: 'Overview' })
      overview.focus()
      fireEvent.click(overview)
      await h2('Engineering')
      expect(screen.getByTestId('probe')).toHaveTextContent('')
      expect(overview).toHaveFocus()
      expect(within(screen.getByRole('navigation', { name: 'Group sections' })).getAllByRole('link')).toHaveLength(2)
      expect(screen.queryByRole('button', { name: 'Back to group' })).not.toBeInTheDocument()
    })

    it('a non-admin of a navigation-only group sees no strip (#3270)', async () => {
      renderPage(setup({ navigation_only: true, member_count: 0, board_count: 0, subgroup_count: 0 } as Partial<Group>, member), '/groups/1')
      await h2('Engineering')
      expect(screen.queryByRole('navigation', { name: 'Group sections' })).not.toBeInTheDocument()
    })

    it('shows the same header and strip on every tab; description and meta only on Overview', async () => {
      renderPage(setup({ description: 'Platform work', can_place_boards: true }, admin), '/groups/1')
      await h2('Engineering')
      const meta = /\d+ members?/
      expect(screen.getByText('Platform work')).toBeInTheDocument()
      expect(screen.getAllByText(meta).length).toBeGreaterThan(0)
      const strip = screen.getByRole('navigation', { name: 'Group sections' })
      const desc = screen.getByText('Platform work')
      expect(strip.compareDocumentPosition(desc) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      // Access renders from its own paged API (covered by e2e/group-access-3034.spec.ts).
      for (const tab of ['History', 'Settings']) {
        // Import and New board stay in the top bar on every tab (#3229).
        fireEvent.click(within(screen.getByRole('navigation', { name: 'Group sections' })).getByRole('link', { name: tab }))
        await waitFor(() => expect(within(screen.getByRole('navigation', { name: 'Group sections' })).getByRole('link', { name: tab })).toHaveAttribute('aria-current', 'page'))
        const header = screen.getByTestId('group-page-header')
        expect(within(header).getByRole('heading', { level: 2, name: 'Engineering' })).toBeInTheDocument()
        expect(within(header).getByRole('button', { name: 'Invite' })).toBeInTheDocument()
        expect(within(header).getByRole('button', { name: 'Group settings' })).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'New board' })).toBeInTheDocument()
        expect(screen.queryByText('Platform work')).not.toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'Back to group' })).not.toBeInTheDocument()
      }
    })
  })

  describe('page tabs (#3032)', () => {
    it('an admin gets Overview, Access, History and Settings; ?tab=history opens History', async () => {
      renderPage(setup({}, admin), '/groups/1?tab=history')
      const tabs = await screen.findByRole('navigation', { name: 'Group sections' })
      expect(within(tabs).getAllByRole('link').map((b) => b.textContent)).toEqual(['Overview', 'Access', 'History', 'Settings'])
      expect(within(tabs).getByRole('link', { name: 'History' })).toHaveAttribute('aria-current', 'page')
      expect(await screen.findByText("Entries can't be edited or deleted. Undoing a move adds its own entry.")).toBeInTheDocument()
      // The shared header (name, status, actions) sits above the tab strip on History (#3229).
      const title = screen.getByTestId('group-page-header')
      expect(title).toHaveTextContent('Engineering')
      expect(within(title).getByRole('button', { name: 'Invite' })).toBeInTheDocument()
      expect(title.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      fireEvent.click(within(tabs).getByRole('link', { name: 'Overview' }))
      await h2('Engineering')
      expect(screen.getByTestId('group-page-header')).toBeInTheDocument()
    })

    it('a navigation-only group falls back to the overview on ?tab=history', async () => {
      renderPage(setup({ navigation_only: true, member_count: 0, board_count: 0, subgroup_count: 0 } as Partial<Group>, admin), '/groups/1?tab=history')
      await h2('Engineering')
      expect(screen.queryByText(/Entries can't be edited/)).not.toBeInTheDocument()
    })

    it('a non-admin gets no tabs, and ?tab=history shows the overview', async () => {
      renderPage(setup({}, member), '/groups/1?tab=history')
      await h2('Engineering')
      expect(screen.queryByRole('navigation', { name: 'Group sections' })).not.toBeInTheDocument()
      expect(screen.queryByText(/Entries can't be edited/)).not.toBeInTheDocument()
    })
  })

  describe('admin', () => {
    it('sees Invite, Group settings, rename, an editable description and Manage', async () => {
      renderPage(setup({ owner: admin }, admin))
      await h2('Engineering')
      expect(screen.getByRole('button', { name: 'Invite' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Group settings' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Rename group' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /Platform work/ })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Manage' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: '+ New subgroup' })).toBeInTheDocument()
    })

    it('links to the Needs reassignment queue filtered to this group (#3033)', async () => {
      renderPage(setup({ owner: admin }, admin))
      await h2('Engineering')
      expect(screen.getByRole('link', { name: 'Cards needing reassignment' }))
        .toHaveAttribute('href', '/needs-reassignment?group=1')
    })

    it('phones get the reassignment link in the header menu (#3033)', async () => {
      stubPhone()
      renderPage(setup({ owner: admin }, admin))
      await h2('Engineering')
      fireEvent.click(screen.getByRole('button', { name: 'Group actions' }))
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Cards needing reassignment' }))
      expect(mockNavigate).toHaveBeenCalledWith('/needs-reassignment?group=1')
    })

    it('Manage opens Group settings on Members and the Overview tab returns', async () => {
      renderPage(setup({ owner: admin }, admin))
      await h2('Engineering')
      fireEvent.click(screen.getByRole('button', { name: 'Manage' }))
      await h2('Group settings')
      expect(screen.getByTestId('probe')).toHaveTextContent('tab=settings')
      expect(screen.getByTestId('probe')).toHaveTextContent('section=members')
      expect(screen.queryByRole('button', { name: 'Back to group' })).not.toBeInTheDocument()
      fireEvent.click(within(screen.getByRole('navigation', { name: 'Group sections' })).getByRole('link', { name: 'Overview' }))
      await h2('Engineering')
      expect(screen.getByTestId('probe')).toHaveTextContent('')
    })

    it('shows New board and Import only when the server allows board placement', async () => {
      const { unmount } = renderPage(setup({ owner: admin, can_place_boards: true }, admin))
      await h2('Engineering')
      expect(screen.getByRole('button', { name: 'New board' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Import' })).toBeInTheDocument()
      unmount()
      renderPage(setup({ owner: admin, can_place_boards: false }, admin))
      await h2('Engineering')
      expect(screen.queryByRole('button', { name: 'New board' })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Import' })).not.toBeInTheDocument()
    })

    it('opens the import dialog from ?import=1 and drops the param', async () => {
      renderPage(setup({ owner: admin, can_place_boards: true }, admin), '/groups/1?import=1')
      expect(await screen.findByTestId('import-board-modal')).toBeInTheDocument()
      await waitFor(() => expect(screen.getByTestId('probe')).not.toHaveTextContent('import'))
    })

    it('shows Move and, for the owner, Delete in a board row menu; a failed delete is announced', async () => {
      renderPage(setup({ owner: admin }, admin, { boards: [board({ owner: admin })] }))
      await h2('Engineering')
      fireEvent.click(screen.getByRole('button', { name: 'More actions for Roadmap' }))
      expect(await screen.findByRole('menuitem', { name: 'Move to another group' })).toBeInTheDocument()
      fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
      const user = userEvent.setup()
      await user.type(await screen.findByLabelText('Board name to confirm'), 'Roadmap')
      mockDeleteBoard.mockRejectedValueOnce(new Error('boom'))
      await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }))
      expect(await screen.findByText('Failed to delete the board. Please try again.')).toHaveAttribute('role', 'status')
      expect(shell.removeBoard).not.toHaveBeenCalled()
      expect(screen.getByText('Roadmap')).toBeInTheDocument()
    })

    it('a confirmed board delete removes the row and tells the shell', async () => {
      renderPage(setup({ owner: admin }, admin, { boards: [board({ owner: admin, card_count: 0 })] }))
      await h2('Engineering')
      fireEvent.click(screen.getByRole('button', { name: 'More actions for Roadmap' }))
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }))
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }))
      await waitFor(() => expect(mockDeleteBoard).toHaveBeenCalledWith(5))
      await waitFor(() => expect(shell.removeBoard).toHaveBeenCalledWith(5))
      expect(screen.queryByText('Roadmap')).not.toBeInTheDocument()
    })

    it('tells the shell about a board created here and a rename', async () => {
      mockCreateGroupBoard.mockResolvedValue(board({ id: 8, name: 'Made Board' }))
      mockUpdateGroup.mockResolvedValue({})
      renderPage(setup({ owner: admin, can_place_boards: true }, admin))
      await h2('Engineering')
      fireEvent.click(screen.getByRole('button', { name: 'New board' }))
      fireEvent.click(screen.getByText('Confirm create board'))
      await waitFor(() => expect(shell.addBoard).toHaveBeenCalledWith(expect.objectContaining({ id: 8 })))
      fireEvent.click(screen.getByRole('button', { name: 'Engineering' }))
      const input = screen.getByRole('textbox', { name: 'Group name' })
      fireEvent.change(input, { target: { value: 'Platform' } })
      fireEvent.keyDown(input, { key: 'Enter' })
      await waitFor(() => expect(shell.addGroup).toHaveBeenCalledWith(expect.objectContaining({ id: 1, name: 'Platform' })))
    })

    it('Delete group needs the group name typed, then tells the shell and leaves', async () => {
      mockDeleteGroup.mockResolvedValue(undefined)
      renderPage(setup({ owner: admin }, admin), '/groups/1?tab=settings&section=danger-zone')
      fireEvent.click(await screen.findByRole('button', { name: 'Delete group' }))
      const dialog = await screen.findByRole('dialog')
      const confirm = within(dialog).getByRole('button', { name: 'Delete group' })
      expect(confirm).toBeDisabled()
      fireEvent.change(within(dialog).getByLabelText(/Type the group/), { target: { value: 'Engineering' } })
      expect(confirm).toBeEnabled()
      fireEvent.click(confirm)
      await waitFor(() => expect(mockDeleteGroup).toHaveBeenCalledWith(1))
      await waitFor(() => expect(shell.removeGroup).toHaveBeenCalledWith(1))
      expect(mockNavigate).toHaveBeenCalledWith('/')
    })
  })

  describe('transfer ownership picker on a subgroup (#3671, #3712)', () => {
    const row = (user: User, role: string, over: Partial<GroupMembership> = {}) =>
      ({ id: user.id, user, role, joined_at: '', is_inherited: false, inherited_from: null, is_active: true, ...over }) as GroupMembership
    const inherited = (user: User, over: Partial<GroupMembership> = {}) =>
      row(user, 'admin', { id: null, is_inherited: true, inherited_from: 'Acme', ...over })

    async function openPanel(members: GroupMembership[]) {
      renderPage(setup({ owner: admin, parent: 2, parent_name: 'Acme' }, admin, { members }), '/groups/1?tab=settings&section=danger-zone')
      fireEvent.click(await screen.findByRole('button', { name: 'Transfer ownership' }))
      return screen.getByRole('group', { name: 'Transfer ownership details' })
    }

    it('offers active admins and says which group an inherited admin role comes from', async () => {
      const panel = await openPanel([
        row(admin, 'admin'), row(owner, 'admin'), inherited(member), row(viewer, 'admin', { is_active: false }),
        row(mkUser(4, 'Mo'), 'member'),
        inherited(mkUser(5, 'Ina'), { is_active: false }),
        inherited(mkUser(6, 'Ed'), { role: 'member' }),
        // A lower role stored here, under an admin role from a parent group.
        row(mkUser(7, 'Lou'), 'viewer', { inherited_role: 'admin', inherited_role_group: { id: 3, name: 'Root' } }),
        row(mkUser(8, 'Max'), 'viewer', { inherited_role: 'admin' }),
        row(mkUser(10, 'Dee'), 'admin', { inherited_role: 'admin', inherited_role_group: { id: 3, name: 'Root' } }),
      ])
      await userEvent.setup().click(within(panel).getByRole('combobox', { name: /New owner$/ }))
      expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual([
        'Select an admin…', 'Owen', 'Mia (admin from Acme)', 'Lou (admin from Root)', 'Max (admin from a parent group)', 'Dee',
      ])
    })

    it.each([
      ['an inherited admin, and re-reads the members', [row(admin, 'admin'), inherited(member)], 'Mia (admin from Acme)', 1],
      ['a direct admin, with no extra read', [row(admin, 'admin'), row(member, 'admin')], 'Mia', 0],
    ] as const)('transfers to %s', async (_label, members, option, rereads) => {
      mockTransfer.mockResolvedValue({ ...baseGroup, owner: member })
      const panel = await openPanel([...members])
      const user = userEvent.setup()
      await user.click(within(panel).getByRole('combobox', { name: /New owner$/ }))
      await user.click(await screen.findByRole('option', { name: option }))
      await user.type(within(panel).getByRole('textbox'), 'Engineering')
      const before = mockGetGroupMembers.mock.calls.length
      await user.click(within(panel).getByRole('button', { name: 'Transfer ownership' }))
      await waitFor(() => expect(screen.queryByRole('group', { name: 'Transfer ownership details' })).not.toBeInTheDocument())
      expect(mockTransfer).toHaveBeenCalledWith(1, member.id, 'Engineering')
      expect(mockGetGroupMembers.mock.calls.length - before).toBe(rereads)
    })

    it('says why when there is no other active admin', async () => {
      const panel = await openPanel([row(admin, 'admin'), inherited(owner, { is_active: false }), row(member, 'member')])
      expect(within(panel).getByText('No one can receive ownership yet. Make another member of this group an admin first.')).toBeInTheDocument()
      // Nothing to confirm: no input and no label pointing at nothing, only Close.
      expect(within(panel).queryByRole('textbox')).not.toBeInTheDocument()
      expect(within(panel).queryByText('New owner')).not.toBeInTheDocument()
      expect(within(panel).getAllByRole('button').map((b) => b.textContent)).toEqual(['Close'])
      fireEvent.click(within(panel).getByRole('button', { name: 'Close' }))
      expect(screen.queryByRole('group', { name: 'Transfer ownership details' })).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Transfer ownership' })).toHaveFocus()
      expect(screen.getByRole('button', { name: 'Transfer ownership' })).toHaveAccessibleDescription(/^The new owner must be an active admin/)
      expect(within(panel).queryByRole('combobox')).not.toBeInTheDocument()
    })
  })

  describe('deep links', () => {
    it('?tab=settings&section=danger-zone opens that section', async () => {
      renderPage(setup({ owner: admin }, admin), '/groups/1?tab=settings&section=danger-zone')
      expect(await screen.findByRole('heading', { level: 3, name: 'Danger zone' })).toBeInTheDocument()
      expect(screen.getByText(
        'The new owner must be an active admin of this group. An admin from a parent group is also added to this group directly as an admin.',
      )).toBeInTheDocument()
    })

    it('an unknown section falls back to Members', async () => {
      renderPage(setup({ owner: admin }, admin), '/groups/1?tab=settings&section=nope')
      expect(await screen.findByRole('heading', { level: 3, name: 'Members' })).toBeInTheDocument()
    })

    it('shows the Board defaults deprecation note and no priorities control', async () => {
      renderPage(setup({ owner: admin }, admin), '/groups/1?tab=settings&section=board-defaults')
      expect(await screen.findByText(/Deprecated\. This setting has no effect: group members/)).toBeInTheDocument()
      expect(screen.queryByText('Allowed priorities on new boards')).not.toBeInTheDocument()
    })

    it('lists the six sections in the nav', async () => {
      renderPage(setup({ owner: admin }, admin), '/groups/1?tab=settings')
      const nav = await screen.findByRole('navigation', { name: 'Group settings sections' })
      expect(within(nav).getAllByRole('button').map((b) => b.textContent)).toEqual([
        'Members4', 'Invite links', 'Health status review', 'Board defaults', 'Shared labels', 'Danger zone',
      ])
    })

    it('Delete group is for the owner only; others read who owns it', async () => {
      renderPage(setup({}, admin), '/groups/1?tab=settings&section=danger-zone')
      await screen.findByRole('heading', { level: 3, name: 'Danger zone' })
      expect(screen.queryByRole('button', { name: 'Delete group' })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Transfer ownership' })).not.toBeInTheDocument()
      expect(screen.getByText(/Only the group owner \(Owen\)/)).toBeInTheDocument()
    })
  })

  describe.each([
    ['member', member],
    ['viewer', viewer],
  ] as const)('%s', (_label, who) => {
    it('sees the overview and the Members column but no admin controls', async () => {
      renderPage(setup({}, who))
      await h2('Engineering')
      expect(screen.getByTestId('group-members-card')).toBeInTheDocument()
      const card = within(screen.getByTestId('group-members-card'))
      expect(card.getByText('Ada')).toBeInTheDocument()
      expect(card.getByText('Owner')).toBeInTheDocument()
      expect(card.getByText('viewer')).toBeInTheDocument()
      expect(card.queryByRole('button', { name: 'Manage' })).not.toBeInTheDocument()
      for (const name of ['Invite', 'Group settings', 'Rename group', '+ New subgroup', 'New board', 'Import']) {
        expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
      }
      // #3033: the reassignment queue entry is for admins of this group only.
      expect(screen.queryByRole('link', { name: 'Cards needing reassignment' })).not.toBeInTheDocument()
      expect(screen.queryByRole('menuitem', { name: 'Cards needing reassignment' })).not.toBeInTheDocument()
      // The name is plain heading text, not a rename button; the description is read-only.
      expect(screen.queryByRole('button', { name: 'Engineering' })).not.toBeInTheDocument()
      expect(screen.getByText('Platform work').closest('button')).toBeNull()
    })

    it('gets the overview, not Group settings, from a ?tab=settings deep link', async () => {
      renderPage(setup({}, who), '/groups/1?tab=settings&section=danger-zone')
      await h2('Engineering')
      expect(screen.queryByRole('heading', { name: 'Group settings' })).not.toBeInTheDocument()
      expect(screen.queryByRole('heading', { name: 'Danger zone' })).not.toBeInTheDocument()
    })

    it('has no board menu unless the board is theirs to delete', async () => {
      renderPage(setup({}, who, { boards: [board({ owner })] }))
      await h2('Engineering')
      expect(screen.getByText('Roadmap')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'More actions for Roadmap' })).not.toBeInTheDocument()
    })

    it('shows New board only when the server allows board placement', async () => {
      renderPage(setup({ can_place_boards: true }, who))
      await h2('Engineering')
      expect(screen.getByRole('button', { name: 'New board' })).toBeInTheDocument()
    })
  })

  describe('absent input', () => {
    it('treats a missing can_place_boards as not allowed', async () => {
      const group = { ...baseGroup, owner: admin } as unknown as Record<string, unknown>
      delete group.can_place_boards
      renderPage(setup(group as Partial<Group>, admin))
      await h2('Engineering')
      expect(screen.queryByRole('button', { name: 'New board' })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Import' })).not.toBeInTheDocument()
    })

    it('opens the New board dialog from ?newBoard=1 only with can_place_boards, and drops the param', async () => {
      renderPage(setup({ owner: admin, can_place_boards: true }, admin), '/groups/1?newBoard=1')
      expect(await screen.findByText('Confirm create board')).toBeInTheDocument()
      await waitFor(() => expect(screen.getByTestId('probe')).not.toHaveTextContent('newBoard'))
    })

    it('a ?newBoard=1 link does not open the dialog without can_place_boards', async () => {
      renderPage(setup({ owner: admin, can_place_boards: false }, admin), '/groups/1?newBoard=1')
      await h2('Engineering')
      await waitFor(() => expect(screen.getByTestId('probe')).not.toHaveTextContent('newBoard'))
      expect(screen.queryByText('Confirm create board')).not.toBeInTheDocument()
    })

    it('a ?import=1 link does not open the dialog without can_place_boards', async () => {
      renderPage(setup({ owner: admin, can_place_boards: false }, admin), '/groups/1?import=1')
      await h2('Engineering')
      await waitFor(() => expect(screen.getByTestId('probe')).not.toHaveTextContent('import'))
      expect(screen.queryByTestId('import-board-modal')).not.toBeInTheDocument()
    })

    it('a board with no owner and a user without all-content access gets no Delete in its row menu', async () => {
      const ownerless = board({ owner: undefined as unknown as Board['owner'] })
      renderPage(setup({ owner: admin }, admin, { boards: [ownerless] }))
      await h2('Engineering')
      fireEvent.click(screen.getByRole('button', { name: 'More actions for Roadmap' }))
      expect(await screen.findByRole('menuitem', { name: 'Move to another group' })).toBeInTheDocument()
      expect(screen.queryByRole('menuitem', { name: 'Delete' })).not.toBeInTheDocument()
    })

    it('shows the trail without ancestors when the group has none listed', async () => {
      renderPage(setup({ ancestors: undefined }, member))
      await h2('Engineering')
      expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    })
  })

  describe('navigation-only group', () => {
    const navOnly = { navigation_only: true, member_count: 0, board_count: 0, subgroup_count: 0, effective_health_status: null, health_review_due_at: null } as Partial<Group>

    it('withholds counts, the health control, the Members column and every admin control', async () => {
      renderPage(setup(navOnly, member, { boards: [], members: [] }))
      await h2('Engineering')
      expect(screen.queryByTestId('group-members-card')).not.toBeInTheDocument()
      expect(screen.queryByText(/0 members/)).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /Health status/ })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Group settings' })).not.toBeInTheDocument()
    })

    it('shows no counts or review cue on a navigation-only subgroup card', async () => {
      const sub = { ...baseGroup, id: 2, name: 'Hidden', navigation_only: true, board_count: 0, member_count: 0, health_review_due_at: '2020-01-01T00:00:00Z', effective_health_status: 'on_track', health_status: 'on_track', health_status_changed_at: '2020-01-01T00:00:00Z' } as Group
      renderPage(setup({}, member, { subgroups: [sub] }))
      await h2('Engineering')
      const card = screen.getByText('Hidden').closest('button') as HTMLElement
      expect(within(card).queryByText(/board/)).not.toBeInTheDocument()
      expect(within(card).queryByText(/Not reviewed/)).not.toBeInTheDocument()
    })
  })

  it('shows the Not reviewed cue on a subgroup card (#2244)', async () => {
    const sub = { ...baseGroup, id: 2, name: 'Stale team', health_review_due_at: '2020-01-10T00:00:00Z', effective_health_status: 'on_track', health_status: 'on_track', health_status_changed_at: '2020-01-01T00:00:00Z' } as Group
    renderPage(setup({}, member, { subgroups: [sub] }))
    await h2('Engineering')
    expect(screen.getByText(/^Not reviewed in \d+ days$/)).toBeInTheDocument()
  })

  describe('focus (#2478 ux-review)', () => {
    it('moves focus to the new view heading on Group settings and back on Overview', async () => {
      renderPage(setup({ owner: admin }, admin))
      await h2('Engineering')
      fireEvent.click(screen.getByRole('button', { name: 'Group settings' }))
      await waitFor(() => expect(screen.getByRole('heading', { level: 2, name: 'Group settings' })).toHaveFocus())
      fireEvent.click(within(screen.getByRole('navigation', { name: 'Group sections' })).getByRole('link', { name: 'Overview' }))
      await waitFor(() => expect(screen.getByRole('heading', { level: 2, name: 'Engineering' })).toHaveFocus())
    })

    it('header Invite opens the Invite links section', async () => {
      renderPage(setup({ owner: admin }, admin))
      await h2('Engineering')
      fireEvent.click(screen.getByRole('button', { name: 'Invite' }))
      expect(await screen.findByTestId('probe')).toHaveTextContent('section=invite-links')
    })

    it('after a confirmed board delete the Boards section takes focus when none are left', async () => {
      renderPage(setup({ owner: admin }, admin, { boards: [board({ owner: admin, card_count: 0 })] }))
      await h2('Engineering')
      fireEvent.click(screen.getByRole('button', { name: 'More actions for Roadmap' }))
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }))
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }))
      await waitFor(() => expect(shell.removeBoard).toHaveBeenCalledWith(5))
      await waitFor(() => expect(document.getElementById('group-boards-section')).toHaveFocus())
    })

    it('a group admin who does not own the board gets Move without Delete; a non-admin owner gets Delete without Move', async () => {
      const { unmount } = renderPage(setup({ owner }, admin, { boards: [board({ owner: member })] }))
      await h2('Engineering')
      fireEvent.click(screen.getByRole('button', { name: 'More actions for Roadmap' }))
      expect(await screen.findByRole('menuitem', { name: 'Move to another group' })).toBeInTheDocument()
      expect(screen.queryByRole('menuitem', { name: 'Delete' })).not.toBeInTheDocument()
      unmount()
      renderPage(setup({}, member, { boards: [board({ owner: member })] }))
      await h2('Engineering')
      fireEvent.click(screen.getByRole('button', { name: 'More actions for Roadmap' }))
      expect(await screen.findByRole('menuitem', { name: 'Delete' })).toBeInTheDocument()
      expect(screen.queryByRole('menuitem', { name: 'Move to another group' })).not.toBeInTheDocument()
    })

    it('a navigation-only group shows no empty Boards or Subgroups states', async () => {
      renderPage(setup({ navigation_only: true, member_count: 0, board_count: 0, subgroup_count: 0 } as Partial<Group>, member, { boards: [], members: [], subgroups: [] }))
      await h2('Engineering')
      expect(screen.queryByText('No boards yet.')).not.toBeInTheDocument()
      expect(screen.queryByText('No subgroups yet')).not.toBeInTheDocument()
    })
  })

  describe('inline transfer, members disclosure and status line (#2478 completeness)', () => {
    it('Transfer ownership opens an inline panel (no dialog), gates on the typed name, and Cancel returns focus', async () => {
      mockTransfer.mockResolvedValue({ ...baseGroup, owner: member })
      renderPage(setup({ owner: admin }, admin), '/groups/1?tab=settings&section=danger-zone')
      const opener = await screen.findByRole('button', { name: 'Transfer ownership' })
      fireEvent.click(opener)
      expect(screen.queryByText('Confirm create board')).not.toBeInTheDocument()
      expect(opener).toHaveAttribute('aria-expanded', 'true')
      const panel = screen.getByRole('group', { name: 'Transfer ownership details' })
      // The submit stays inert until an admin and the group name are given.
      const submit = within(panel).getByRole('button', { name: 'Transfer ownership' })
      expect(submit).toHaveAttribute('aria-disabled', 'true')
      fireEvent.click(submit)
      expect(mockTransfer).not.toHaveBeenCalled()
      fireEvent.click(within(panel).getByRole('button', { name: 'Cancel' }))
      expect(screen.queryByRole('group', { name: 'Transfer ownership details' })).not.toBeInTheDocument()
      expect(opener).toHaveFocus()
    })

    it('a wrong typed name with an admin picked never reaches the API', async () => {
      renderPage(setup({ owner: admin }, admin), '/groups/1?tab=settings&section=danger-zone')
      fireEvent.click(await screen.findByRole('button', { name: 'Transfer ownership' }))
      const panel = screen.getByRole('group', { name: 'Transfer ownership details' })
      fireEvent.click(within(panel).getByRole('combobox'))
      fireEvent.click(await screen.findByRole('option', { name: 'Owen' }))
      fireEvent.change(within(panel).getByLabelText(/Type the group name/), { target: { value: 'Wrong' } })
      fireEvent.click(within(panel).getByRole('button', { name: 'Transfer ownership' }))
      expect(mockTransfer).not.toHaveBeenCalled()
    })

    it('Escape closes the inline transfer panel and refocuses its opener', async () => {
      renderPage(setup({ owner: admin }, admin), '/groups/1?tab=settings&section=danger-zone')
      const opener = await screen.findByRole('button', { name: 'Transfer ownership' })
      fireEvent.click(opener)
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(screen.queryByRole('group', { name: 'Transfer ownership details' })).not.toBeInTheDocument()
      expect(opener).toHaveFocus()
    })

    it('the Members card has a phone disclosure that starts collapsed', async () => {
      renderPage(setup({}, member))
      await h2('Engineering')
      const toggle = await screen.findByTestId('group-members-disclosure')
      expect(toggle).toHaveAttribute('aria-expanded', 'false')
      expect(toggle.className).toContain('h-11')
      expect(document.getElementById('group-members-list')!.className).toContain('max-sm:hidden')
      fireEvent.click(toggle)
      expect(toggle).toHaveAttribute('aria-expanded', 'true')
      expect(document.getElementById('group-members-list')!.className).not.toContain('max-sm:hidden')
    })

    it('the meta line says who set the status and when, for a status set on this group', async () => {
      const setter = { id: 1, username: 'priya', display_name: 'Priya', avatar_url: '' }
      renderPage(setup({
        health_status: 'on_track', effective_health_status: 'on_track',
        health_status_changed_at: new Date().toISOString(), health_status_changed_by: setter,
      } as Partial<Group>, member))
      await h2('Engineering')
      expect(await screen.findByTestId('group-status-set-line')).toHaveTextContent(/^Status set .* by Priya$/)
    })

    it('shows no status line when no status is set', async () => {
      renderPage(setup({}, member))
      await h2('Engineering')
      expect(screen.queryByTestId('group-status-set-line')).not.toBeInTheDocument()
    })
  })
})

describe('GroupDetail Group settings docs links (#2593)', () => {
  it('Members links the group member docs from settings and from the overview Members card', async () => {
    renderPage(setup({}, admin), '/groups/1?tab=settings')
    await h2('Group settings')
    expect(screen.getByRole('link', { name: 'Learn more about group members and roles, opens docs' })).toHaveAttribute('href', docsUrl('groups.members'))
  })

  it('the overview Members card heading carries the group members link', async () => {
    renderPage(setup({}, admin))
    await h2('Engineering')
    const card = await screen.findByTestId('group-members-card')
    expect(within(card).getByRole('link', { name: 'Learn more about group members and roles, opens docs' })).toHaveAttribute('href', docsUrl('groups.members'))
  })

  it('each settings section links its own docs section', async () => {
    renderPage(setup({}, admin), '/groups/1?tab=settings&section=invite-links')
    await h2('Group settings')
    expect(await screen.findByRole('link', { name: 'Learn more about group invite links, opens docs' })).toHaveAttribute('href', docsUrl('groups.invites'))
    fireEvent.click(screen.getByRole('button', { name: 'Board defaults' }))
    expect(await screen.findByRole('link', { name: /group board defaults, opens docs/ })).toHaveAttribute('href', docsUrl('groups.defaults'))
  })
})
