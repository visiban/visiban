import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import GroupDetail from '../pages/GroupDetail'
import { ShellNavDataContext, EMPTY_SHELL_NAV_DATA } from '../contexts/ShellNavContext'
import type { Board, Group, GroupMembership, User } from '../types'

// #3034: GroupDetail wires the Access tab: it shows for an admin only, Change role goes through
// updateGroupMemberRole, a refusal's detail is shown, and success re-reads the members.

const mockNavigate = vi.fn()
import { pickOption } from './pickOption'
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
  getGroup: vi.fn(), getGroupMembers: vi.fn(), getGroupMembersPaged: vi.fn(), getSubgroups: vi.fn(), getGroupBoards: vi.fn(),
  getGroupDescendantBoardsPaged: vi.fn().mockResolvedValue({ count: 0, offset: 0, page_size: 50, results: [] }),
  listAllGroups: vi.fn().mockResolvedValue([]),
  createGroupBoard: vi.fn(), removeGroupMember: vi.fn(), updateGroupMemberRole: vi.fn(), updateGroup: vi.fn(),
  setGroupHealthStatus: vi.fn(), getGroupHealthHistory: vi.fn(), deleteGroup: vi.fn(),
  listInviteLinks: vi.fn().mockResolvedValue([]), createInviteLink: vi.fn(), revokeInviteLink: vi.fn(),
  transferGroupOwnership: vi.fn(), starGroup: vi.fn().mockResolvedValue({}), unstarGroup: vi.fn().mockResolvedValue({}),
  createGroupLabel: vi.fn(), deleteGroupLabel: vi.fn(), updateGroupBoardDefaults: vi.fn(),
}))
vi.mock('../api/boards', () => ({ importBoard: vi.fn(), deleteBoard: vi.fn().mockResolvedValue(undefined) }))
vi.mock('../api/notifications', () => ({
  getUnreadCount: vi.fn().mockResolvedValue(0), listNotifications: vi.fn().mockResolvedValue([]), markAllRead: vi.fn(), markRead: vi.fn(),
}))
vi.mock('../api/auth', () => ({
  getVersion: vi.fn().mockResolvedValue('0.3.0'),
  getSiteConfig: vi.fn().mockResolvedValue({ registration_open: true, registration_mode: 'open', demo_mode: false, demo_login: null, invite_email_available: false }),
}))

import { getGroup, getGroupMembers, getGroupMembersPaged, getSubgroups, getGroupBoards, createGroupBoard, deleteGroup, updateGroup, transferGroupOwnership, updateGroupMemberRole } from '../api/groups'
import { deleteBoard } from '../api/boards'

const mockGetGroup = getGroup as ReturnType<typeof vi.fn>
const mockGetGroupMembers = getGroupMembers as ReturnType<typeof vi.fn>
const mockGetPaged = getGroupMembersPaged as ReturnType<typeof vi.fn>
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
  const rows = opts.members ?? allMembers
  mockGetPaged.mockResolvedValue({ count: rows.length, offset: 0, page_size: 50, results: rows })
  mockGetSubgroups.mockResolvedValue(opts.subgroups ?? [])
  mockGetGroupBoards.mockResolvedValue(opts.boards ?? [board()])
  return user
}

const shell = { ...EMPTY_SHELL_NAV_DATA, addBoard: vi.fn(), removeBoard: vi.fn(), addGroup: vi.fn(), removeGroup: vi.fn() }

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


const mockUpdateRole = updateGroupMemberRole as ReturnType<typeof vi.fn>
void [mockCreateGroupBoard, mockDeleteGroup, mockUpdateGroup, mockTransfer, mockDeleteBoard]

describe('GroupDetail Access tab wiring (#3034)', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('Change role updates the role and re-reads the members', async () => {
    setup({}, admin)
    mockUpdateRole.mockResolvedValue({})
    renderPage(admin, '/groups/1?tab=access')
    await userEvent.click(await screen.findByRole('button', { name: 'Change role for Mia' }))
    const callsBefore = mockGetGroupMembers.mock.calls.length
    await pickOption(screen.getByRole('combobox', { name: /, Role for Mia$/ }), 'Viewer')
    expect(mockUpdateRole).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Save role for Mia' }))
    await waitFor(() => expect(mockUpdateRole).toHaveBeenCalledWith(1, 2, 'viewer'))
    await waitFor(() => expect(mockGetGroupMembers.mock.calls.length).toBeGreaterThan(callsBefore))
  })

  it('shows the server refusal and does not re-read', async () => {
    setup({}, admin)
    mockUpdateRole.mockRejectedValue({ response: { data: { detail: 'A direct role here cannot be lower than admin.' } } })
    renderPage(admin, '/groups/1?tab=access')
    await userEvent.click(await screen.findByRole('button', { name: 'Change role for Mia' }))
    const callsBefore = mockGetGroupMembers.mock.calls.length
    await pickOption(screen.getByRole('combobox', { name: /, Role for Mia$/ }), 'Viewer')
    await userEvent.click(screen.getByRole('button', { name: 'Save role for Mia' }))
    expect(await screen.findByText('A direct role here cannot be lower than admin.')).toBeInTheDocument()
    expect(mockGetGroupMembers.mock.calls.length).toBe(callsBefore)
  })

  it('a non-admin asking for ?tab=access gets the overview, with no tabs', async () => {
    setup({}, member)
    renderPage(member, '/groups/1?tab=access')
    expect(await screen.findByRole('heading', { level: 1, name: /Engineering/ })).toBeInTheDocument()
    expect(screen.queryByTestId('group-access-tab')).toBeNull()
    expect(screen.queryByRole('link', { name: 'Access' })).toBeNull()
  })

  it('a navigation-only group has no Access view for an admin', async () => {
    setup({ navigation_only: true }, admin)
    renderPage(admin, '/groups/1?tab=access')
    await waitFor(() => expect(mockGetGroup).toHaveBeenCalled())
    expect(screen.queryByTestId('group-access-tab')).toBeNull()
  })

  it('reads the people from the paged endpoint and shows the server total', async () => {
    setup({}, admin)
    mockGetPaged.mockResolvedValue({ count: 120, offset: 0, page_size: 50, results: allMembers })
    renderPage(admin, '/groups/1?tab=access')
    expect(await screen.findByRole('button', { name: 'Load more' })).toBeInTheDocument()
    expect(mockGetPaged).toHaveBeenCalledWith(1, 0, 50)
    expect(screen.getByText('Showing 4 of 120')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }))
    await waitFor(() => expect(mockGetPaged).toHaveBeenCalledWith(1, 4, 50))
  })

  it('the tab strip renders on Settings too, linking back to Access and Overview', async () => {
    setup({}, admin)
    renderPage(admin, '/groups/1?tab=settings')
    const nav = await screen.findByRole('navigation', { name: 'Group sections' })
    expect(within(nav).getByRole('link', { name: 'Settings' })).toHaveAttribute('aria-current', 'page')
    await userEvent.click(within(nav).getByRole('link', { name: 'Access' }))
    expect(await screen.findByTestId('group-access-tab')).toBeInTheDocument()
  })
})
