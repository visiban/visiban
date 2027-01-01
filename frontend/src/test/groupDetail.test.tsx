import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { pickOption } from './pickOption'
import { MemoryRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import GroupDetail from '../pages/GroupDetail'
import { ToastProvider } from '../contexts/ToastContext'
import type { User, Group } from '../types'
import type { BoardEvent } from '../hooks/useBoardSocket'

// #1374 — real useNavigate so the many `void navigate(...)` sites (escape,
// 404/403 redirect, create/import board, delete group, breadcrumb, Trello
// import) can be asserted on without wiring up extra routes per test.
const mockNavigate = vi.fn()
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom')
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  }
})

vi.mock('../components/Board/CreateBoardModal', () => ({
  default: ({ onConfirm, onCancel }: { onConfirm: (n: string, t: string, s: string, d: boolean, e: boolean) => void; onCancel: () => void }) => (
    <div data-testid="create-board-modal">
      <button onClick={() => onConfirm('New Board', 'simple_kanban', '', false, true)}>Confirm create board</button>
      <button onClick={onCancel}>Cancel create board</button>
    </div>
  ),
}))

vi.mock('../components/Board/ImportBoardModal', () => ({
  default: ({ onImport, onCancel, onSwitchToTrello }: { onImport: (file: File, name?: string, options?: Record<string, boolean>, meta?: { sample?: boolean }) => void; onCancel: () => void; onSwitchToTrello?: () => void }) => (
    <div data-testid="import-board-modal">
      <button onClick={() => onImport(new File(['{}'], 'board.json'), 'Imported Board')}>Confirm import board</button>
      <button onClick={() => onImport(new File(['{}'], 'simple_kanban.json'), 'Team Board', undefined, { sample: true })}>Confirm sample import board</button>
      <button onClick={() => onImport(new File(['{}'], 'board.json'), undefined, { labels: false, cards: true, comments: true, checklist: true, history: true })}>Confirm selective import board</button>
      <button onClick={onCancel}>Cancel import board</button>
      {onSwitchToTrello && <button onClick={onSwitchToTrello}>Switch to Trello</button>}
    </div>
  ),
}))

vi.mock('../components/Board/TrelloImportModal', () => ({
  default: ({ onCancel, onImported }: { onCancel: () => void; onImported: (board: { id: number }) => void }) => (
    <div data-testid="trello-import-modal">
      <button onClick={() => onImported({ id: 77 })}>Confirm trello import</button>
      <button onClick={onCancel}>Cancel trello import</button>
    </div>
  ),
}))

// Capture the onEvent callback passed to useGroupSocket so tests can simulate
// server-pushed board.created/updated/deleted events.
let capturedOnEvent: ((evt: BoardEvent) => void) | null = null
let capturedOnReconnected: (() => void) | null = null
let mockGroupSocketStatus = 'connected'
vi.mock('../hooks/useGroupSocket', () => ({
  useGroupSocket: (
    _groupId: number | null,
    onEvent: (evt: BoardEvent) => void,
    options?: { onReconnected?: () => void },
  ) => {
    capturedOnEvent = onEvent
    capturedOnReconnected = options?.onReconnected ?? null
    return { connected: true, status: mockGroupSocketStatus, lastEventAt: null, reconnectAttempt: 0 }
  },
}))

vi.mock('../api/groups', () => ({
  getGroup: vi.fn(),
  getGroupMembers: vi.fn(),
  getSubgroups: vi.fn(),
  getGroupBoards: vi.fn(),
  getGroupDescendantBoardsPaged: vi.fn().mockResolvedValue({ count: 0, offset: 0, page_size: 50, results: [] }),
  listAllGroups: vi.fn().mockResolvedValue([]),
  createGroupBoard: vi.fn(),
  removeGroupMember: vi.fn(),
  updateGroupMemberRole: vi.fn(),
  updateGroup: vi.fn(),
  setGroupHealthStatus: vi.fn(),
  getGroupHealthHistory: vi.fn(),
  deleteGroup: vi.fn(),
  listInviteLinks: vi.fn().mockResolvedValue([]),
  createInviteLink: vi.fn(),
  revokeInviteLink: vi.fn(),
  transferGroupOwnership: vi.fn(),
  starGroup: vi.fn().mockResolvedValue({}),
  unstarGroup: vi.fn().mockResolvedValue({}),
  createGroupLabel: vi.fn(),
  deleteGroupLabel: vi.fn().mockResolvedValue({}),
  updateGroupBoardDefaults: vi.fn(),
}))

vi.mock('../api/boards', () => ({
  importBoard: vi.fn(),
  previewTrelloImport: vi.fn(),
  confirmTrelloImport: vi.fn(),
}))

vi.mock('../api/notifications', () => ({
  getUnreadCount: vi.fn().mockResolvedValue(0),
  listNotifications: vi.fn().mockResolvedValue([]),
  markAllRead: vi.fn(),
  markRead: vi.fn(),
}))

vi.mock('../api/auth', () => ({
  getVersion: vi.fn().mockResolvedValue('0.3.0'),
  // InviteLinkPanel's EmailInviteForm reads it (#731); unavailable keeps the
  // section hidden so these tests stay about the page.
  getSiteConfig: vi.fn().mockResolvedValue({
    registration_open: true,
    registration_mode: 'open',
    demo_mode: false,
    demo_login: null,
    invite_email_available: false,
  }),
}))

import { transferGroupOwnership, getGroup, getGroupMembers, getSubgroups, getGroupBoards, getGroupDescendantBoardsPaged, updateGroup, setGroupHealthStatus, getGroupHealthHistory, starGroup, unstarGroup, createGroupLabel, updateGroupBoardDefaults, listInviteLinks, createGroupBoard, deleteGroup, removeGroupMember, updateGroupMemberRole, deleteGroupLabel, listAllGroups } from '../api/groups'
import { importBoard } from '../api/boards'
import { getSiteConfig } from '../api/auth'
import { announced, expectNoLiveRegionAncestor } from './confirmAnnouncer'

const mockGetGroup = getGroup as ReturnType<typeof vi.fn>
const mockGetGroupMembers = getGroupMembers as ReturnType<typeof vi.fn>
const mockGetSubgroups = getSubgroups as ReturnType<typeof vi.fn>
const mockGetGroupBoards = getGroupBoards as ReturnType<typeof vi.fn>
const mockGetGroupDescendantBoards = getGroupDescendantBoardsPaged as ReturnType<typeof vi.fn>
const mockUpdateGroup = updateGroup as ReturnType<typeof vi.fn>
const mockSetGroupHealthStatus = setGroupHealthStatus as ReturnType<typeof vi.fn>
const mockGetGroupHealthHistory = getGroupHealthHistory as ReturnType<typeof vi.fn>
const mockStarGroup = starGroup as ReturnType<typeof vi.fn>
const mockUnstarGroup = unstarGroup as ReturnType<typeof vi.fn>
const mockCreateGroupLabel = createGroupLabel as ReturnType<typeof vi.fn>
const mockUpdateGroupBoardDefaults = updateGroupBoardDefaults as ReturnType<typeof vi.fn>
const mockCreateGroupBoard = createGroupBoard as ReturnType<typeof vi.fn>
const mockRemoveGroupMember = removeGroupMember as ReturnType<typeof vi.fn>
const mockUpdateGroupMemberRole = updateGroupMemberRole as ReturnType<typeof vi.fn>
const mockDeleteGroupLabel = deleteGroupLabel as ReturnType<typeof vi.fn>
const mockDeleteGroup = deleteGroup as ReturnType<typeof vi.fn>
const mockImportBoard = importBoard as ReturnType<typeof vi.fn>

const fakeUser: User = {
  id: 1, username: 'jdoe', email: 'j@example.com', first_name: 'Jane',
  last_name: 'Doe', avatar_url: '', display_name: 'Jane Doe',
  is_site_admin: false, must_change_password: false, must_change_username: false,
}

const fakeGroup: Group = {
  health_status: null, effective_health_status: null, health_status_source: null, health_status_changed_at: null, health_status_changed_by: null, health_status_note: null, health_review_days: null, health_review_due_at: null,
  id: 1, name: 'Engineering', description: '', owner: fakeUser,
  parent: null, parent_name: null,
  member_count: 2, board_count: 1, subgroup_count: 0, created_at: '',
  default_board_member_role: 'member', allowed_priorities: [], shared_labels: [],
  is_starred: false, navigation_only: false, can_place_boards: false,
}

// `withToasts` mounts the shared toast region (#2107); omitted elsewhere because its always-mounted
// assertive region would make every `getByRole('alert')` below ambiguous.
function LocationProbe() {
  return <span data-testid="location-probe">{useLocation().search}</span>
}

function renderGroupDetail(locationState?: Record<string, unknown>, user: User = fakeUser, withToasts = false) {
  const initialEntries = locationState
    ? [{ pathname: '/groups/1', state: locationState }]
    : ['/groups/1']
  const page = (
    <MemoryRouter initialEntries={initialEntries}>
      <Routes>
        <Route path="/groups/:id" element={<GroupDetail user={user} onLogout={vi.fn()} onUserUpdated={vi.fn()} />} />
      </Routes>
    </MemoryRouter>
  )
  return render(withToasts ? <ToastProvider>{page}</ToastProvider> : page)
}

// The #2473 shell header renders the group name as the page's only h1; the page heading is an h2 (#2478).
async function openGroupSettings(section = 'Members') {
  fireEvent.click((await screen.findAllByRole('button', { name: 'Group settings' }))[0])
  if (section !== 'Members') fireEvent.click(await screen.findByRole('button', { name: section }))
}

const page = (results: unknown[]) => ({ count: results.length, offset: 0, page_size: 50, results })

describe('GroupDetail', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    capturedOnEvent = null
    capturedOnReconnected = null
    // Re-apply default resolved values cleared by clearAllMocks (implementation is preserved
    // but clearAllMocks wipes the mockResolvedValue queue for one-shot overrides).
    mockGetGroupDescendantBoards.mockResolvedValue(page([]))
    mockStarGroup.mockResolvedValue({})
    mockUnstarGroup.mockResolvedValue({})
  })

  it('hides counts on a navigation-only subgroup card (#1681)', async () => {
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
    mockGetSubgroups.mockResolvedValue([
      { ...fakeGroup, id: 2, name: 'Full Sub', parent: 1, board_count: 4, member_count: 3 },
      {
        ...fakeGroup, id: 3, name: 'Edge Sub', parent: 1, navigation_only: true,
        board_count: 0, member_count: 0,
      },
    ])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail()
    expect(await screen.findByText('Edge Sub')).toBeInTheDocument()
    expect(screen.getByText(/4 boards · 3 members/)).toBeInTheDocument()
    expect(screen.queryByText(/0 boards · 0 members/)).not.toBeInTheDocument()
  })

  it('shows loading state', () => {
    mockGetGroup.mockReturnValue(new Promise(() => {}))
    mockGetGroupMembers.mockReturnValue(new Promise(() => {}))
    mockGetSubgroups.mockReturnValue(new Promise(() => {}))
    mockGetGroupBoards.mockReturnValue(new Promise(() => {}))
    renderGroupDetail()
    expect(document.querySelector('[role="status"]')).not.toBeNull()
  })

  it("records the visit in Home's recent groups once the group loads, and not on a failed load (#3029)", async () => {
    localStorage.removeItem(`user:prefs:recent-groups:${fakeUser.id}`)
    mockGetGroup.mockRejectedValueOnce(new Error('fail'))
    mockGetGroupMembers.mockResolvedValue([])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    const failed = renderGroupDetail()
    expect(await screen.findByText('Failed to load group')).toBeInTheDocument()
    expect(localStorage.getItem(`user:prefs:recent-groups:${fakeUser.id}`)).toBeNull()
    failed.unmount()
    mockGetGroup.mockResolvedValue(fakeGroup)
    renderGroupDetail()
    await waitFor(() => expect(JSON.parse(localStorage.getItem(`user:prefs:recent-groups:${fakeUser.id}`) ?? '[]')).toEqual([fakeGroup.id]))
  })

  it('shows error on failure', async () => {
    mockGetGroup.mockRejectedValue(new Error('fail'))
    mockGetGroupMembers.mockRejectedValue(new Error('fail'))
    mockGetSubgroups.mockRejectedValue(new Error('fail'))
    mockGetGroupBoards.mockRejectedValue(new Error('fail'))
    renderGroupDetail()
    expect(await screen.findByText('Failed to load group')).toBeInTheDocument()
  })

  // #2473: the early-return states keep the shell header (one h1, Home crumb, account menu).
  it('keeps the shell header with exactly one h1 while loading', () => {
    mockGetGroup.mockReturnValue(new Promise(() => {}))
    mockGetGroupMembers.mockReturnValue(new Promise(() => {}))
    mockGetSubgroups.mockReturnValue(new Promise(() => {}))
    mockGetGroupBoards.mockReturnValue(new Promise(() => {}))
    renderGroupDetail()
    const banner = screen.getByRole('banner')
    expect(within(banner).getByRole('link', { name: 'Home' })).toHaveAttribute('href', '/')
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    expect(within(banner).getByRole('heading', { level: 1, name: 'Group' })).toBeInTheDocument()
    expect(within(banner).getByRole('button', { name: /Notifications/ })).toBeInTheDocument()
  })

  it('keeps the shell header with exactly one h1 on a load error and goes Back to Home', async () => {
    mockGetGroup.mockRejectedValue(new Error('fail'))
    mockGetGroupMembers.mockRejectedValue(new Error('fail'))
    mockGetSubgroups.mockRejectedValue(new Error('fail'))
    mockGetGroupBoards.mockRejectedValue(new Error('fail'))
    renderGroupDetail()
    expect(await screen.findByText('Failed to load group')).toBeInTheDocument()
    const banner = screen.getByRole('banner')
    expect(within(banner).getByRole('link', { name: 'Home' })).toHaveAttribute('href', '/')
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Back to Home' }))
    expect(mockNavigate).toHaveBeenCalledWith('/')
  })

  it('renders exactly one h1 on the group-unavailable page (#2473)', async () => {
    mockGetGroup.mockRejectedValue({ response: { status: 404 } })
    mockGetGroupMembers.mockRejectedValue({ response: { status: 404 } })
    mockGetSubgroups.mockRejectedValue({ response: { status: 404 } })
    mockGetGroupBoards.mockRejectedValue({ response: { status: 404 } })
    renderGroupDetail()
    await screen.findByRole('heading', { level: 2, name: "This group isn't available" })
    const h1s = screen.getAllByRole('heading', { level: 1 })
    expect(h1s).toHaveLength(1)
    expect(h1s[0]).toHaveTextContent('Not available')
  })

  it('renders group details when loaded', async () => {
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetGroupMembers.mockResolvedValue([
      { id: 1, user: fakeUser, role: 'admin', joined_at: '' },
    ])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([
      { id: 1, name: 'Sprint Board', description: '', owner: fakeUser, group: 1, group_name: 'Engineering', member_count: 1, created_at: '', updated_at: '' },
    ])
    renderGroupDetail()

    // Boards tab is shown by default
    expect(await screen.findByText('Sprint Board')).toBeInTheDocument()
    expect(screen.getByText('Subgroups')).toBeInTheDocument()

    // Members and settings content live on the Group settings page
    fireEvent.click(screen.getAllByRole('button', { name: 'Group settings' })[0])
    expect(await screen.findByRole('heading', { name: 'Members' })).toBeInTheDocument()
  })

  it('offers Move to another group in the board row menu, named for its board (#2478)', async () => {
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetGroupMembers.mockResolvedValue([
      { id: 1, user: fakeUser, role: 'admin', joined_at: '' },
    ])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([
      { id: 1, name: 'Sprint Board', description: '', owner: fakeUser, group: 1, group_name: 'Engineering', member_count: 1, created_at: '', updated_at: '' },
    ])
    renderGroupDetail()

    expect(await screen.findByText('Sprint Board')).toBeInTheDocument()
    // The menu trigger names its board, since many rows share one label.
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Sprint Board' }))
    expect(await screen.findByRole('menuitem', { name: 'Move to another group' })).toBeInTheDocument()
  })

  it('shows delete group button for admin', async () => {
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetGroupMembers.mockResolvedValue([
      { id: 1, user: fakeUser, role: 'admin', joined_at: '' },
    ])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail()

    // Navigate to Group settings page where the danger zone lives
    await openGroupSettings('Danger zone')
    expect(await screen.findByText('Delete group')).toBeInTheDocument()
  })

  it('shows New board button for admin', async () => {
    mockGetGroup.mockResolvedValue({ ...fakeGroup, can_place_boards: true })
    mockGetGroupMembers.mockResolvedValue([
      { id: 1, user: fakeUser, role: 'admin', joined_at: '' },
    ])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail()

    expect(await screen.findByText('New board')).toBeInTheDocument()
  })

  // #2324 — the empty board's Import cards deep-links here with ?import=1.
  const renderAt = (url: string) => render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/groups/:id" element={<><GroupDetail user={fakeUser} onLogout={vi.fn()} onUserUpdated={vi.fn()} /><LocationProbe /></>} />
      </Routes>
    </MemoryRouter>,
  )
  it('?import=1 opens the import dialog for a viewer who can place boards, then drops the param', async () => {
    mockGetGroup.mockResolvedValue({ ...fakeGroup, can_place_boards: true })
    mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderAt('/groups/1?import=1')
    expect(await screen.findByTestId('import-board-modal')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('location-probe')).toHaveTextContent(/^$/))
  })

  it('?import=1 does nothing for a viewer who cannot place boards, and the param is dropped', async () => {
    mockGetGroup.mockResolvedValue({ ...fakeGroup, can_place_boards: false })
    mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'member', joined_at: '' }])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderAt('/groups/1?import=1')
    await waitFor(() => expect(screen.getByTestId('location-probe')).toHaveTextContent(/^$/))
    expect(screen.queryByTestId('import-board-modal')).not.toBeInTheDocument()
  })

  // #1692 — New board and Import follow the server's board-placement rule
  // (can_place_boards), not the page's own direct-role isAdmin.
  it('shows New board and Import when can_place_boards is true for a non-admin member', async () => {
    // Admin of an ancestor group only: a member here, not the owner.
    const otherOwner: User = { ...fakeUser, id: 99, username: 'boss', display_name: 'Boss' }
    mockGetGroup.mockResolvedValue({ ...fakeGroup, owner: otherOwner, can_place_boards: true })
    mockGetGroupMembers.mockResolvedValue([
      { id: 1, user: fakeUser, role: 'member', joined_at: '' },
    ])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail()

    expect(await screen.findByText('New board')).toBeInTheDocument()
    expect(screen.getByText('Import')).toBeInTheDocument()
    // Settings stays gated on the page's own admin check.
    expect(screen.queryByRole('button', { name: 'Group settings' })).not.toBeInTheDocument()
  })

  it('hides New board and Import when can_place_boards is false, even for the owner and a site admin', async () => {
    const siteAdmin: User = { ...fakeUser, is_site_admin: true }
    mockGetGroup.mockResolvedValue({ ...fakeGroup, can_place_boards: false })
    mockGetGroupMembers.mockResolvedValue([
      { id: 1, user: fakeUser, role: 'admin', joined_at: '' },
    ])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail(undefined, siteAdmin)

    expect(await screen.findByText('No boards yet.')).toBeInTheDocument()
    expect(screen.queryByText('New board')).not.toBeInTheDocument()
    expect(screen.queryByText('Import')).not.toBeInTheDocument()
    // Other admin affordances are unchanged.
    expect(screen.getAllByRole('button', { name: 'Group settings' }).length).toBeGreaterThan(0)
  })

  it('shows + New subgroup button for admin', async () => {
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetGroupMembers.mockResolvedValue([
      { id: 1, user: fakeUser, role: 'admin', joined_at: '' },
    ])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail()

    expect(await screen.findByText('+ New subgroup')).toBeInTheDocument()
  })

  it('shows Import button for admin', async () => {
    mockGetGroup.mockResolvedValue({ ...fakeGroup, can_place_boards: true })
    mockGetGroupMembers.mockResolvedValue([
      { id: 1, user: fakeUser, role: 'admin', joined_at: '' },
    ])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail()

    expect(await screen.findByText('Import')).toBeInTheDocument()
  })

  it('renders subgroups when available', async () => {
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetGroupMembers.mockResolvedValue([
      { id: 1, user: fakeUser, role: 'admin', joined_at: '' },
    ])
    mockGetSubgroups.mockResolvedValue([
      { id: 2, name: 'Frontend', owner: fakeUser, parent: 1, parent_name: 'Engineering', member_count: 1, board_count: 0, subgroup_count: 0, created_at: '' },
    ])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail()

    expect(await screen.findByText('Frontend')).toBeInTheDocument()
  })

  it('renders member list with roles', async () => {
    const otherUser: User = { ...fakeUser, id: 2, username: 'alice', display_name: 'Alice Smith' }
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetGroupMembers.mockResolvedValue([
      { id: 1, user: fakeUser, role: 'admin', joined_at: '' },
      { id: 2, user: otherUser, role: 'member', joined_at: '' },
    ])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail()

    // Navigate to Group settings page where members are listed
    await openGroupSettings('Members')
    expect(await screen.findByText('Alice Smith')).toBeInTheDocument()
    // Admin can see role selectors and remove buttons for other members
    expect(screen.getByText('Remove')).toBeInTheDocument()
  })

  it('cancelling a member removal returns focus to that member\'s Remove trigger (#1367)', async () => {
    const otherUser: User = { ...fakeUser, id: 2, username: 'alice', display_name: 'Alice Smith' }
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetGroupMembers.mockResolvedValue([
      { id: 1, user: fakeUser, role: 'admin', joined_at: '' },
      { id: 2, user: otherUser, role: 'member', joined_at: '' },
    ])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail()

    await openGroupSettings('Members')
    await screen.findByText('Alice Smith')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Remove Alice Smith from group' }))
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('button', { name: 'Remove Alice Smith from group' })).toHaveFocus()
  })

  it('surfaces an error and keeps the member listed when removal fails (#1386)', async () => {
    const otherUser: User = { ...fakeUser, id: 2, username: 'alice', display_name: 'Alice Smith' }
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetGroupMembers.mockResolvedValue([
      { id: 1, user: fakeUser, role: 'admin', joined_at: '' },
      { id: 2, user: otherUser, role: 'member', joined_at: '' },
    ])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    mockRemoveGroupMember.mockRejectedValue(new Error('boom'))
    renderGroupDetail()

    await openGroupSettings('Members')
    await screen.findByText('Alice Smith')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Remove Alice Smith from group' }))
    await user.click(screen.getByRole('button', { name: 'Remove' }))
    expect(await screen.findByText('Failed to remove member. Please try again.')).toHaveAttribute('role', 'status')
    expect(screen.getByText('Alice Smith')).toBeInTheDocument()
  })

  const setupTwoMembers = async () => {
    const otherUser: User = { ...fakeUser, id: 2, username: 'alice', display_name: 'Alice Smith' }
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetGroupMembers.mockResolvedValue([
      { id: 1, user: fakeUser, role: 'admin', joined_at: '' },
      { id: 2, user: otherUser, role: 'member', joined_at: '' },
    ])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail()
    await openGroupSettings('Members')
    await screen.findByText('Alice Smith')
  }

  it("shows the server's detail when a member removal is refused (#1785)", async () => {
    mockRemoveGroupMember.mockRejectedValue({ response: { status: 400, data: { detail: 'The group owner cannot be removed.', code: 'group_owner_protected' } } })
    await setupTwoMembers()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Remove Alice Smith from group' }))
    await user.click(screen.getByRole('button', { name: 'Remove' }))
    expect(await screen.findByText('The group owner cannot be removed.')).toHaveAttribute('role', 'status')
    expect(screen.getByText('Alice Smith')).toBeInTheDocument()
  })

  it("shows the server's detail when a role change is refused (#1785)", async () => {
    mockUpdateGroupMemberRole.mockRejectedValue({ response: { status: 400, data: { detail: 'Cannot demote the last admin.' } } })
    await setupTwoMembers()
    const user = userEvent.setup()
    const aliceRow = screen.getByText('Alice Smith').closest('li') as HTMLElement
    await user.click(within(aliceRow).getByRole('combobox'))
    await user.click(await screen.findByRole('option', { name: 'Viewer' }))
    expect(await screen.findByText('Cannot demote the last admin.')).toHaveAttribute('role', 'status')
  })

  it('falls back to the generic message when the error has no detail (#1785)', async () => {
    mockRemoveGroupMember.mockRejectedValue({ response: { status: 500, data: {} } })
    await setupTwoMembers()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Remove Alice Smith from group' }))
    await user.click(screen.getByRole('button', { name: 'Remove' }))
    expect(await screen.findByText('Failed to remove member. Please try again.')).toHaveAttribute('role', 'status')
  })

  it('offers no remove button or role dropdown on the owner row, but does on others (#1785)', async () => {
    const ownerUser: User = { ...fakeUser, id: 3, username: 'boss', display_name: 'Big Boss' }
    const otherUser: User = { ...fakeUser, id: 2, username: 'alice', display_name: 'Alice Smith' }
    mockGetGroup.mockResolvedValue({ ...fakeGroup, owner: ownerUser })
    mockGetGroupMembers.mockResolvedValue([
      { id: 1, user: fakeUser, role: 'admin', joined_at: '' },
      { id: 2, user: otherUser, role: 'member', joined_at: '' },
      { id: 3, user: ownerUser, role: 'admin', joined_at: '' },
    ])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail()
    await openGroupSettings('Members')
    await screen.findByText('Big Boss')
    const ownerRow = screen.getByText('Big Boss').closest('li') as HTMLElement
    expect(within(ownerRow).queryByRole('combobox')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Remove Big Boss from group' })).not.toBeInTheDocument()
    expect(within(ownerRow).getByText('admin')).toBeInTheDocument()
    expect(within(ownerRow).getByText('Owner')).toBeInTheDocument()
    const aliceRow = screen.getByText('Alice Smith').closest('li') as HTMLElement
    expect(within(aliceRow).getByRole('combobox')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove Alice Smith from group' })).toBeInTheDocument()
  })

  it('shows effective access alongside a limited role picker for an all-content member, keeping Remove (#2075)', async () => {
    const otherUser: User = { ...fakeUser, id: 2, username: 'alice', display_name: 'Alice Smith' }
    const plainUser: User = { ...fakeUser, id: 4, username: 'bob', display_name: 'Bob Jones' }
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetGroupMembers.mockResolvedValue([
      { id: 1, user: fakeUser, role: 'admin', joined_at: '' },
      { id: 2, user: otherUser, role: 'viewer', joined_at: '', has_all_content_access: true },
      { id: 4, user: plainUser, role: 'member', joined_at: '', has_all_content_access: false },
    ])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail()
    await openGroupSettings('Members')
    await screen.findByText('Alice Smith')
    const aliceRow = screen.getByText('Alice Smith').closest('li') as HTMLElement
    expect(within(aliceRow).getByRole('combobox')).toBeInTheDocument()
    expect(within(aliceRow).getByText('Full access')).toBeInTheDocument()
    expect(within(aliceRow).getByText(/not in effect while this account has all-content access/)).toBeInTheDocument()
    expect(within(aliceRow).getByText('Group role: Viewer — not in effect while this account has all-content access.')).toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Remove group role for Alice Smith' }))
    expect(screen.getByText('Remove this group role? Full access is not affected.')).toBeInTheDocument()
    // A member without the flag keeps the picker.
    const bobRow = screen.getByText('Bob Jones').closest('li') as HTMLElement
    expect(within(bobRow).getByRole('combobox')).toBeInTheDocument()
    expect(within(bobRow).queryByText('Full access')).not.toBeInTheDocument()
  })

  it('names every group member role picker with the member (#2187)', async () => {
    const otherUser: User = { ...fakeUser, id: 2, username: 'alice', display_name: 'Alice Smith' }
    const plainUser: User = { ...fakeUser, id: 4, username: 'bob', display_name: 'Bob Jones' }
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetGroupMembers.mockResolvedValue([
      { id: 1, user: fakeUser, role: 'admin', joined_at: '' },
      { id: 2, user: otherUser, role: 'viewer', joined_at: '', has_all_content_access: true },
      { id: 4, user: plainUser, role: 'member', joined_at: '', has_all_content_access: false },
    ])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail()
    await openGroupSettings('Members')
    await screen.findByText('Bob Jones')
    expect(screen.getByRole('combobox', { name: /, Group role for Alice Smith$/ })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: /, Group role for Bob Jones$/ })).toBeInTheDocument()
  })

  it('announces a failed group rename through a live region (#2187)', async () => {
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    mockUpdateGroup.mockRejectedValue(new Error('boom'))
    renderGroupDetail()
    const heading = await screen.findByRole('heading', { level: 2, name: 'Engineering' })
    fireEvent.click(within(heading).getByRole('button'))
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'Platform' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(await screen.findByText('Failed to rename group. Please try again.')).toHaveAttribute('role', 'status')
  })

  it('offers an all-content member below admin only their stored role and Admin, and promotes (#2165)', async () => {
    const otherUser: User = { ...fakeUser, id: 2, username: 'alice', display_name: 'Alice Smith' }
    const adminAc: User = { ...fakeUser, id: 5, username: 'ada', display_name: 'Ada Admin' }
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetGroupMembers.mockResolvedValue([
      { id: 1, user: fakeUser, role: 'admin', joined_at: '' },
      { id: 2, user: otherUser, role: 'viewer', joined_at: '', has_all_content_access: true },
      { id: 5, user: adminAc, role: 'admin', joined_at: '', has_all_content_access: true },
    ])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    mockUpdateGroupMemberRole.mockResolvedValue({ id: 2, user: otherUser, role: 'admin', joined_at: '' })
    renderGroupDetail()
    await openGroupSettings('Members')
    await screen.findByText('Alice Smith')
    const user = userEvent.setup()
    const aliceRow = screen.getByText('Alice Smith').closest('li') as HTMLElement
    expect(within(aliceRow).getByText('Full access')).toBeInTheDocument()
    await user.click(within(aliceRow).getByRole('combobox'))
    expect(within(screen.getByRole('listbox')).getAllByRole('option').map((o) => o.textContent)).toEqual(['Admin', 'Viewer'])
    await user.click(screen.getByRole('option', { name: 'Admin' }))
    expect(mockUpdateGroupMemberRole).toHaveBeenCalledWith(1, 2, 'admin')
    // An admin-role all-content row keeps the full picker.
    const adaRow = screen.getByText('Ada Admin').closest('li') as HTMLElement
    await user.click(within(adaRow).getByRole('combobox'))
    expect(within(screen.getByRole('listbox')).getAllByRole('option')).toHaveLength(4)
  })

  it('locks a site-admin direct row with no role picker or Remove for a non-site-admin admin (#2164)', async () => {
    const saUser: User = { ...fakeUser, id: 2, username: 'sam', display_name: 'Sam Admin', is_site_admin: true }
    const saAcUser: User = { ...fakeUser, id: 3, username: 'ace', display_name: 'Ace Admin', is_site_admin: true }
    const plainUser: User = { ...fakeUser, id: 4, username: 'bob', display_name: 'Bob Jones' }
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetGroupMembers.mockResolvedValue([
      { id: 1, user: fakeUser, role: 'admin', joined_at: '', is_site_admin: false },
      { id: 2, user: saUser, role: 'member', joined_at: '', has_all_content_access: false, is_site_admin: true },
      { id: 3, user: saAcUser, role: 'viewer', joined_at: '', has_all_content_access: true, is_site_admin: true },
      { id: 4, user: plainUser, role: 'member', joined_at: '', has_all_content_access: false, is_site_admin: false },
    ])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail()
    await openGroupSettings('Members')
    await screen.findByText('Sam Admin')
    const note = 'This membership is managed at the instance level and cannot be removed here.'
    const samRow = screen.getByText('Sam Admin').closest('li') as HTMLElement
    expect(within(samRow).queryByRole('combobox')).not.toBeInTheDocument()
    expect(within(samRow).queryByRole('button', { name: /Remove/ })).not.toBeInTheDocument()
    expect(within(samRow).getByText('member')).toBeInTheDocument()
    expect(within(samRow).getByText(note)).toBeInTheDocument()
    const aceRow = screen.getByText('Ace Admin').closest('li') as HTMLElement
    expect(within(aceRow).queryByRole('button', { name: /Remove/ })).not.toBeInTheDocument()
    expect(within(aceRow).getByText('Full access')).toBeInTheDocument()
    expect(within(aceRow).getByText(note)).toBeInTheDocument()
    // A row without the flag keeps its controls.
    const bobRow = screen.getByText('Bob Jones').closest('li') as HTMLElement
    expect(within(bobRow).getByRole('combobox')).toBeInTheDocument()
    expect(within(bobRow).getByRole('button', { name: 'Remove Bob Jones from group' })).toBeInTheDocument()
    expect(within(bobRow).queryByText(note)).not.toBeInTheDocument()
  })

  it('keeps Remove on a site-admin direct row for a site-admin viewer (#2164)', async () => {
    const saUser: User = { ...fakeUser, id: 2, username: 'sam', display_name: 'Sam Admin', is_site_admin: true }
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetGroupMembers.mockResolvedValue([
      { id: 1, user: fakeUser, role: 'admin', joined_at: '', is_site_admin: true },
      { id: 2, user: saUser, role: 'member', joined_at: '', has_all_content_access: false, is_site_admin: true },
    ])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail(undefined, { ...fakeUser, is_site_admin: true })
    await openGroupSettings('Members')
    await screen.findByText('Sam Admin')
    const samRow = screen.getByText('Sam Admin').closest('li') as HTMLElement
    expect(within(samRow).getByRole('combobox')).toBeInTheDocument()
    expect(within(samRow).getByRole('button', { name: 'Remove Sam Admin from group' })).toBeInTheDocument()
    expect(within(samRow).queryByText(/managed at the instance level/)).not.toBeInTheDocument()
  })

  it('shows the Full access chip on inherited, owner and self rows, and omits the role note for an unknown role (#2075)', async () => {
    const ownerUser: User = { ...fakeUser, id: 3, username: 'boss', display_name: 'Big Boss' }
    const inhUser: User = { ...fakeUser, id: 5, username: 'ina', display_name: 'Ina Inherited' }
    const oddUser: User = { ...fakeUser, id: 6, username: 'odd', display_name: 'Odd Role' }
    mockGetGroup.mockResolvedValue({ ...fakeGroup, owner: ownerUser })
    mockGetGroupMembers.mockResolvedValue([
      { id: 1, user: fakeUser, role: 'admin', joined_at: '', has_all_content_access: true },
      { id: 3, user: ownerUser, role: 'admin', joined_at: '', has_all_content_access: true },
      { id: null, user: inhUser, role: 'viewer', joined_at: '', is_inherited: true, inherited_from: 'Parent', has_all_content_access: true },
      { id: 6, user: oddUser, role: 'bogus', joined_at: '', has_all_content_access: true },
    ])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail()
    await openGroupSettings('Members')
    await screen.findByText('Big Boss')
    const rowOf = (name: string) => screen.getByText(name).closest('li') as HTMLElement
    for (const name of ['Big Boss', 'Ina Inherited', 'Odd Role']) {
      expect(within(rowOf(name)).getByText('Full access')).toBeInTheDocument()
    }
    expect(within(rowOf('Ina Inherited')).getByText(/↑ Parent/)).toBeInTheDocument()
    expect(within(rowOf('Big Boss')).getByText('Owner')).toBeInTheDocument()
    // The viewer's own row (id 1 is fakeUser) also shows the chip.
    expect(screen.getAllByText('Full access').length).toBe(4)
    // Unknown stored role: no "not in effect" note and no role named in the description.
    const odd = rowOf('Odd Role')
    expect(within(odd).queryByText(/not in effect while/)).not.toBeInTheDocument()
    expect(odd.textContent).not.toMatch(/bogus/i)
    // The inherited row has no visible note, so its description names the role.
    expect(rowOf('Ina Inherited').textContent).toMatch(/Group role: Viewer — not in effect/)
  })

  it('keeps the role picker on an admin-role all-content row and rewords the note (#2075)', async () => {
    const adminAc: User = { ...fakeUser, id: 7, username: 'ada', display_name: 'Ada Admin' }
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetGroupMembers.mockResolvedValue([
      { id: 1, user: fakeUser, role: 'admin', joined_at: '' },
      { id: 7, user: adminAc, role: 'admin', joined_at: '', has_all_content_access: true },
    ])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail()
    await openGroupSettings('Members')
    await screen.findByText('Ada Admin')
    const row = screen.getByText('Ada Admin').closest('li') as HTMLElement
    expect(within(row).getByRole('combobox')).toBeInTheDocument()
    expect(within(row).getByText('Full access')).toBeInTheDocument()
    expect(within(row).getByText("Group role: Admin — doesn't limit this account's access, and still counts as a group admin.")).toBeInTheDocument()
    expect(within(row).queryByText(/not in effect/)).not.toBeInTheDocument()
  })

  it('shows the note and chip on owner and self rows (#2075)', async () => {
    const ownerUser: User = { ...fakeUser, id: 3, username: 'boss', display_name: 'Big Boss' }
    mockGetGroup.mockResolvedValue({ ...fakeGroup, owner: ownerUser })
    mockGetGroupMembers.mockResolvedValue([
      { id: 1, user: fakeUser, role: 'admin', joined_at: '', has_all_content_access: true },
      { id: 3, user: ownerUser, role: 'viewer', joined_at: '', has_all_content_access: true },
    ])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail()
    await openGroupSettings('Members')
    await screen.findByText('Big Boss')
    const owner = screen.getByText('Big Boss').closest('li') as HTMLElement
    expect(within(owner).getByText('Full access')).toBeInTheDocument()
    expect(within(owner).getByText(/Group role: Viewer — not in effect/)).toBeInTheDocument()
    const self = screen.getByText('Jane Doe').closest('li') as HTMLElement
    expect(within(self).getByText('Full access')).toBeInTheDocument()
    expect(within(self).getByText(/Group role: Admin — doesn't limit/)).toBeInTheDocument()
  })

  it('renders the normal picker and no chip when the payload has no flag (#2075)', async () => {
    await setupTwoMembers()
    const row = screen.getByText('Alice Smith').closest('li') as HTMLElement
    expect(within(row).getByRole('combobox')).toBeInTheDocument()
    expect(screen.queryByText('Full access')).not.toBeInTheDocument()
    expect(screen.queryByText(/Group role:/)).not.toBeInTheDocument()
  })

  it('shows the existing error and keeps an all-content row when its removal is refused (#2075)', async () => {
    const otherUser: User = { ...fakeUser, id: 2, username: 'alice', display_name: 'Alice Smith' }
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetGroupMembers.mockResolvedValue([
      { id: 1, user: fakeUser, role: 'admin', joined_at: '' },
      { id: 2, user: otherUser, role: 'viewer', joined_at: '', has_all_content_access: true },
    ])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    mockRemoveGroupMember.mockRejectedValue({ response: { status: 403, data: { detail: "Cannot modify a site admin's group membership." } } })
    renderGroupDetail()
    await openGroupSettings('Members')
    await screen.findByText('Alice Smith')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Remove group role for Alice Smith' }))
    await user.click(screen.getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(screen.getByTestId('group-member-error')).not.toBeEmptyDOMElement())
    const row = screen.getByText('Alice Smith').closest('li') as HTMLElement
    expect(within(row).getByText('Full access')).toBeInTheDocument()
  })

  it('removes the member and shows no error when removal succeeds (#1386)', async () => {
    const otherUser: User = { ...fakeUser, id: 2, username: 'alice', display_name: 'Alice Smith' }
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetGroupMembers.mockResolvedValue([
      { id: 1, user: fakeUser, role: 'admin', joined_at: '' },
      { id: 2, user: otherUser, role: 'member', joined_at: '' },
    ])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    mockRemoveGroupMember.mockResolvedValue(undefined)
    renderGroupDetail()

    await openGroupSettings('Members')
    await screen.findByText('Alice Smith')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Remove Alice Smith from group' }))
    await user.click(screen.getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(screen.queryByText('Alice Smith')).not.toBeInTheDocument())
    expect(screen.getByTestId('group-member-error')).toBeEmptyDOMElement()
  })

  it('surfaces an error and keeps the old role when a role change fails (#1386)', async () => {
    const otherUser: User = { ...fakeUser, id: 2, username: 'alice', display_name: 'Alice Smith' }
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetGroupMembers.mockResolvedValue([
      { id: 1, user: fakeUser, role: 'admin', joined_at: '' },
      { id: 2, user: otherUser, role: 'member', joined_at: '' },
    ])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    mockUpdateGroupMemberRole.mockRejectedValue(new Error('boom'))
    renderGroupDetail()

    await openGroupSettings('Members')
    await screen.findByText('Alice Smith')
    const user = userEvent.setup()
    const aliceRow = screen.getByText('Alice Smith').closest('li') as HTMLElement
    await user.click(within(aliceRow).getByRole('combobox'))
    await user.click(await screen.findByRole('option', { name: 'Viewer' }))
    expect(await screen.findByText('Failed to change member role. Please try again.')).toHaveAttribute('role', 'status')
    // The selector still shows the stored role, not the attempted one
    const row = screen.getByText('Alice Smith').closest('li') as HTMLElement
    expect(within(row).getByRole('combobox')).toHaveTextContent('Member')
    expect(mockUpdateGroupMemberRole).toHaveBeenCalledWith(1, 2, 'viewer')
  })

  it('a shared label renders as a chip through colorChipStyle (#2094, #2478)', async () => {
    mockGetGroup.mockResolvedValue({ ...fakeGroup, shared_labels: [{ id: 1, name: 'Design', color: '#ffffff' }] })
    mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail()
    await openGroupSettings('Shared labels')
    const name = await screen.findByText('Design')
    expect(name).toHaveClass('cf-choice-badge')
    expect(name.style.getPropertyValue('--cf-bg-light')).not.toBe('')
  })

  it('announces the label remove prompt and a second remove while pending sends one DELETE (#1435)', async () => {
    mockGetGroup.mockResolvedValue({ ...fakeGroup, shared_labels: [{ id: 1, name: 'Design', color: '#f59e0b' }] })
    mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    let resolveDelete: () => void = () => {}
    mockDeleteGroupLabel.mockReturnValueOnce(new Promise<void>((r) => { resolveDelete = r }))
    renderGroupDetail()

    await openGroupSettings('Shared labels')
    await screen.findByText('Design')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Remove Design from group' }))
    await waitFor(() => expect(announced()).toBe('Remove Design from this group?'))
    expectNoLiveRegionAncestor(screen.getByRole('group', { name: 'Remove' }))
    await user.click(screen.getByRole('button', { name: 'Remove' }))
    // The prompt closed, so the trigger is back while the DELETE is pending.
    await user.click(screen.getByRole('button', { name: 'Remove Design from group' }))
    await user.click(screen.getByRole('button', { name: 'Remove' }))
    expect(mockDeleteGroupLabel).toHaveBeenCalledTimes(1)
    resolveDelete()
    await waitFor(() => expect(screen.queryByText('Design')).not.toBeInTheDocument())
  })

  it('a second member remove while the first DELETE is pending sends one request (#1435)', async () => {
    const otherUser: User = { ...fakeUser, id: 2, username: 'alice', display_name: 'Alice Smith' }
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetGroupMembers.mockResolvedValue([
      { id: 1, user: fakeUser, role: 'admin', joined_at: '' },
      { id: 2, user: otherUser, role: 'member', joined_at: '' },
    ])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    let resolveRemove: () => void = () => {}
    mockRemoveGroupMember.mockReturnValueOnce(new Promise<void>((r) => { resolveRemove = r }))
    renderGroupDetail()

    await openGroupSettings('Members')
    await screen.findByText('Alice Smith')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Remove Alice Smith from group' }))
    await user.click(screen.getByRole('button', { name: 'Remove' }))
    await user.click(screen.getByRole('button', { name: 'Remove Alice Smith from group' }))
    await user.click(screen.getByRole('button', { name: 'Remove' }))
    expect(mockRemoveGroupMember).toHaveBeenCalledTimes(1)
    resolveRemove()
    await waitFor(() => expect(screen.queryByText('Alice Smith')).not.toBeInTheDocument())
  })

  it('surfaces an error and keeps the label when label removal fails (#1386)', async () => {
    mockGetGroup.mockResolvedValue({ ...fakeGroup, shared_labels: [{ id: 1, name: 'Design', color: '#f59e0b' }] })
    mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    mockDeleteGroupLabel.mockRejectedValueOnce(new Error('boom'))
    renderGroupDetail()

    await openGroupSettings('Shared labels')
    await screen.findByText('Design')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Remove Design from group' }))
    await user.click(screen.getByRole('button', { name: 'Remove' }))
    expect(await screen.findByText('Failed to remove label. Please try again.')).toHaveAttribute('role', 'status')
    expect(screen.getByText('Design')).toBeInTheDocument()
  })

  it('keeps the defaults status in an always-mounted slot so Saved/error does not shift the row (#487)', async () => {
    mockGetGroup.mockResolvedValue({ ...fakeGroup, allowed_priorities: ['low', 'medium', 'high', 'urgent'] })
    mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    mockUpdateGroupBoardDefaults.mockRejectedValueOnce(new Error('boom'))
    renderGroupDetail()

    await openGroupSettings('Board defaults')
    await screen.findByRole('heading', { name: 'Board defaults' })
    const slot = screen.getByTestId('group-defaults-status')
    expect(slot).toBeEmptyDOMElement()
    // The slot itself is the live region (#1437): only its text changes.
    expect(slot).toHaveAttribute('role', 'status')
    expect(slot).toHaveAttribute('aria-live', 'polite')
    const user = userEvent.setup()
    await user.click(screen.getByLabelText('Default member role for new boards'))
    await user.click(await screen.findByRole('option', { name: 'Viewer' }))
    await waitFor(() => expect(slot).not.toBeEmptyDOMElement())
    expect(slot).toHaveClass('text-danger')
    expect(screen.getByTestId('group-defaults-status')).toBe(slot)
  })

  it('announces "Saved" through the always-mounted defaults slot (#1437, #487)', async () => {
    mockGetGroup.mockResolvedValue({ ...fakeGroup, allowed_priorities: ['low', 'medium', 'high', 'urgent'] })
    mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    mockUpdateGroupBoardDefaults.mockResolvedValueOnce({ ...fakeGroup, default_board_member_role: 'viewer' })
    renderGroupDetail()

    await openGroupSettings('Board defaults')
    await screen.findByRole('heading', { name: 'Board defaults' })
    const slot = screen.getByTestId('group-defaults-status')
    const user = userEvent.setup()
    await user.click(screen.getByLabelText('Default member role for new boards'))
    await user.click(await screen.findByRole('option', { name: 'Viewer' }))
    await waitFor(() => expect(slot).toHaveTextContent('Saved'))
    expect(slot).toHaveAttribute('role', 'status')
    expect(slot).toHaveClass('text-success')
  })

  it('reserves the member, label and delete error slots so an error does not shift the page (#487)', async () => {
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    mockDeleteGroup.mockRejectedValueOnce(new Error('boom'))
    renderGroupDetail()

    // Each slot lives in its own settings section (#2478): members, shared labels, danger zone.
    await openGroupSettings('Members')
    for (const [section, id] of [['Members', 'group-member-error'], ['Shared labels', 'group-label-error'], ['Danger zone', 'group-delete-error']]) {
      if (section !== 'Members') fireEvent.click(await screen.findByRole('button', { name: section }))
      const slot = await screen.findByTestId(id)
      expect(slot).toBeEmptyDOMElement()
      expect(slot).toHaveClass('min-h-4')
      expect(slot).toHaveAttribute('role', 'status')
      expect(slot).toHaveAttribute('aria-live', 'polite')
    }
    const deleteSlot = screen.getByTestId('group-delete-error')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Delete group' }))
    fireEvent.change(within(await screen.findByRole('dialog')).getByLabelText(/Type the group/), { target: { value: 'Engineering' } })
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete group' }))
    await waitFor(() => expect(deleteSlot).toHaveTextContent('Failed to delete group. Please try again.'))
    expect(screen.getByTestId('group-delete-error')).toBe(deleteSlot)
  })

  it('surfaces an error and stays on the page when group deletion fails (#1386)', async () => {
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    mockDeleteGroup.mockRejectedValueOnce(new Error('boom'))
    renderGroupDetail()

    await openGroupSettings('Danger zone')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Delete group' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(/Type the group/), { target: { value: 'Engineering' } })
    await user.click(within(dialog).getByRole('button', { name: 'Delete group' }))
    expect(await screen.findByText('Failed to delete group. Please try again.')).toHaveAttribute('role', 'status')
    expect(mockNavigate).not.toHaveBeenCalled()
  })

  // #3669: what the page passes to the dialog. The wording and counting are
  // covered in groupDeleteImpact3669.test.tsx.
  it('the Delete group dialog says boards are kept and names the subgroups (#3669)', async () => {
    mockGetGroup.mockResolvedValue({ ...fakeGroup, subgroup_count: 2 })
    mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    mockGetGroupDescendantBoards.mockResolvedValue({ count: 2, offset: 0, page_size: 1, results: [] })
    vi.mocked(listAllGroups).mockResolvedValueOnce([{ ...fakeGroup, id: 98, parent: fakeGroup.id }, { ...fakeGroup, id: 99, parent: 98 }])
    renderGroupDetail()

    await openGroupSettings('Danger zone')
    fireEvent.click(await screen.findByRole('button', { name: 'Delete group' }))
    const dialog = await screen.findByRole('dialog')
    expect(await within(dialog).findByText(/The 2 boards in the group and its subgroups are not deleted/)).toBeInTheDocument()
    expect(await within(dialog).findByText('This permanently deletes the group and its 2 subgroups.')).toBeInTheDocument()
    expect(within(dialog).queryByText(/all its boards/)).not.toBeInTheDocument()
  })

  it.each([
    { viewer: 'without all-content access', user: fakeUser, warned: true },
    { viewer: 'with all-content access', user: { ...fakeUser, can_access_all_content: true }, warned: false },
  ])('the Delete group dialog of a subgroup tells a viewer $viewer who loses access (#3669)', async ({ user, warned }) => {
    mockGetGroup.mockResolvedValue({ ...fakeGroup, parent: 50, parent_name: 'Company' })
    mockGetGroupMembers.mockResolvedValue([{ id: 1, user, role: 'admin', joined_at: '' }])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    mockGetGroupDescendantBoards.mockResolvedValue({ count: 2, offset: 0, page_size: 1, results: [] })
    renderGroupDetail(undefined, user)

    await openGroupSettings('Danger zone')
    fireEvent.click(await screen.findByRole('button', { name: 'Delete group' }))
    const dialog = await screen.findByRole('dialog')
    const impact = await within(dialog).findByText(/The 2 boards in the group are not deleted/)
    expect(impact).toHaveTextContent('including a group above this one')
    if (warned) expect(impact).toHaveTextContent('That may include you.')
    else expect(impact).not.toHaveTextContent('That may include you.')
  })

  describe('Delete group gating (#2129)', () => {
    const boss: User = { ...fakeUser, id: 99, username: 'boss', display_name: 'Boss' }
    const openSettings = async (viewer: User, owner: User) => {
      mockGetGroup.mockResolvedValue({ ...fakeGroup, owner })
      mockGetGroupMembers.mockResolvedValue([{ id: 1, user: viewer, role: 'admin', joined_at: '' }])
      mockGetSubgroups.mockResolvedValue([])
      mockGetGroupBoards.mockResolvedValue([])
      renderGroupDetail(undefined, viewer)
      await openGroupSettings('Danger zone')
      await screen.findByRole('heading', { name: 'Danger zone' })
    }

    it('offers Delete group to the owner and no note', async () => {
      await openSettings(fakeUser, fakeUser)
      expect(screen.getByRole('button', { name: 'Delete group' })).toBeInTheDocument()
      expect(screen.queryByText(/can delete this group/)).not.toBeInTheDocument()
    })

    it('hides Delete group from a non-owner admin and names the owner', async () => {
      await openSettings(fakeUser, boss)
      expect(screen.queryByRole('button', { name: 'Delete group' })).not.toBeInTheDocument()
      expect(screen.getByText('Only the group owner (Boss) or a user with access to all content can delete this group.')).toBeInTheDocument()
    })

    it('offers Delete group to a user with all-content access who is not the owner', async () => {
      await openSettings({ ...fakeUser, is_site_admin: true, can_access_all_content: true }, boss)
      expect(screen.getByRole('button', { name: 'Delete group' })).toBeInTheDocument()
    })

    it('hides Delete group from an is_site_admin account without all-content access', async () => {
      await openSettings({ ...fakeUser, is_site_admin: true }, boss)
      expect(screen.queryByRole('button', { name: 'Delete group' })).not.toBeInTheDocument()
    })
  })

  it('hides admin controls for non-admin member', async () => {
    const otherOwner: User = { ...fakeUser, id: 99, username: 'boss', display_name: 'Boss' }
    mockGetGroup.mockResolvedValue({ ...fakeGroup, owner: otherOwner })
    mockGetGroupMembers.mockResolvedValue([
      { id: 1, user: fakeUser, role: 'member', joined_at: '' },
    ])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail()

    // Non-admin lands on Boards tab; Group settings page is hidden entirely
    await screen.findByText(/Subgroups let you organize/)
    expect(screen.getByText('No subgroups yet')).toBeInTheDocument()
    expect(screen.getByTestId('subgroups-empty').querySelector('svg')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Group settings' })).not.toBeInTheDocument()
    expect(screen.queryByText('Delete group')).not.toBeInTheDocument()
    expect(screen.queryByText('New board')).not.toBeInTheDocument()
    expect(screen.queryByText('+ New subgroup')).not.toBeInTheDocument()
  })

  it('shows invite link panel for admin', async () => {
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetGroupMembers.mockResolvedValue([
      { id: 1, user: fakeUser, role: 'admin', joined_at: '' },
    ])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail()

    // Navigate to Group settings page where the invite link panel lives
    await openGroupSettings('Invite links')
    expect(await screen.findByRole('heading', { name: 'Invite links' })).toBeInTheDocument()
  })

  it('passes the site-admin flag to the email invite form (#1445)', async () => {
    vi.mocked(getSiteConfig).mockResolvedValueOnce({
      registration_open: false, registration_mode: 'invite_only', demo_mode: false, demo_login: null, invite_email_available: true,
    } as Awaited<ReturnType<typeof getSiteConfig>>)
    const siteAdmin: User = { ...fakeUser, is_site_admin: true }
    mockGetGroup.mockResolvedValue({ ...fakeGroup, owner: siteAdmin })
    mockGetGroupMembers.mockResolvedValue([
      { id: 1, user: siteAdmin, role: 'admin', joined_at: '' },
    ])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail(undefined, siteAdmin)

    await openGroupSettings('Invite links')
    expect(await screen.findByText('New people can join this site only from invites you email, not from a shareable link.')).toBeInTheDocument()
    expect(screen.queryByText(/New users can't sign up/)).not.toBeInTheDocument()
  })

  it('shows subgroup empty state description for non-admin', async () => {
    const otherOwner: User = { ...fakeUser, id: 99, username: 'boss', display_name: 'Boss' }
    mockGetGroup.mockResolvedValue({ ...fakeGroup, owner: otherOwner })
    mockGetGroupMembers.mockResolvedValue([
      { id: 1, user: fakeUser, role: 'member', joined_at: '' },
    ])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail()

    expect(await screen.findByText('Subgroups let you organize boards and members into nested workspaces.')).toBeInTheDocument()
  })

  it('shows subgroup empty state description for admin', async () => {
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetGroupMembers.mockResolvedValue([
      { id: 1, user: fakeUser, role: 'admin', joined_at: '' },
    ])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail()

    expect(await screen.findByText('Subgroups let you organize boards and members into nested workspaces.')).toBeInTheDocument()
  })

  it('shows join confirmation banner when arriving from invite flow', async () => {
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetGroupMembers.mockResolvedValue([])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail({ joinedGroup: 'Engineering' }, fakeUser, true)

    // A persistent success toast in the shared region (#2107).
    const toast = await screen.findByTestId('joined-notice')
    expect(toast).toHaveTextContent("You've joined Engineering. Welcome!")
    expect(toast).toHaveAttribute('data-variant', 'success')
  })

  it('does not show join banner when navigating directly to group page', async () => {
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetGroupMembers.mockResolvedValue([])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail()

    await screen.findByRole('heading', { level: 2, name: 'Engineering' }) // wait for load
    expect(screen.queryByText(/You've joined/)).not.toBeInTheDocument()
  })

  it('renders ancestor breadcrumb when ancestors array is present', async () => {
    mockGetGroup.mockResolvedValue({
      ...fakeGroup,
      ancestors: [{ id: 10, name: 'RootOrg' }, { id: 11, name: 'PlatformTeam' }],
    })
    mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail()

    // The shell header's breadcrumb carries the ancestors: Home / RootOrg / PlatformTeam / Engineering,
    // and the group name is its one h1 (#2473, #2478). Its dividers are decorative (#2012).
    const nav = await screen.findByRole('navigation', { name: 'Breadcrumb' })
    expect(within(nav).getByRole('link', { name: 'RootOrg' })).toHaveAttribute('href', '/groups/10')
    expect(within(nav).getByRole('link', { name: 'PlatformTeam' })).toHaveAttribute('href', '/groups/11')
    expect(within(nav).getByRole('heading', { level: 1 })).toHaveTextContent('Engineering')
    const dividers = within(nav).getAllByText('/')
    expect(dividers).toHaveLength(3)
    dividers.forEach((d) => expect(d).toHaveAttribute('aria-hidden', 'true'))
    // The page no longer repeats the trail in its own heading block.
    expect(screen.queryByRole('navigation', { name: 'Group breadcrumb' })).not.toBeInTheDocument()
  })

  it('does not render breadcrumb for root-level groups', async () => {
    mockGetGroup.mockResolvedValue({ ...fakeGroup, ancestors: [] })
    mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail()

    await screen.findByRole('heading', { level: 2, name: 'Engineering' })
    expect(screen.queryByRole('navigation', { name: 'Group breadcrumb' })).not.toBeInTheDocument()
  })

  it('admin sees description edit placeholder when description is empty', async () => {
    mockGetGroup.mockResolvedValue({ ...fakeGroup, description: '' })
    mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail()

    await screen.findByRole('heading', { level: 2, name: 'Engineering' })
    expect(screen.getByText('Add a description…')).toBeInTheDocument()
  })

  it('admin can click description area to edit it', async () => {
    mockGetGroup.mockResolvedValue({ ...fakeGroup, description: 'Our main engineering group' })
    mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail()

    const descText = await screen.findByText('Our main engineering group')
    fireEvent.click(descText)

    const textarea = screen.getByRole('textbox', { name: 'Group description' })
    expect((textarea as HTMLTextAreaElement).value).toBe('Our main engineering group')
  })

  it('description edit saves on blur and calls updateGroup', async () => {
    mockGetGroup.mockResolvedValue({ ...fakeGroup, description: 'Original' })
    mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    mockUpdateGroup.mockResolvedValue({ ...fakeGroup, description: 'Updated' })
    renderGroupDetail()

    const descText = await screen.findByText('Original')
    fireEvent.click(descText)

    const textarea = screen.getByRole('textbox', { name: 'Group description' })
    fireEvent.change(textarea, { target: { value: 'Updated' } })
    fireEvent.blur(textarea)

    expect(mockUpdateGroup).toHaveBeenCalledWith(1, { description: 'Updated' })
  })

  it('description edit cancels on Escape', async () => {
    mockGetGroup.mockResolvedValue({ ...fakeGroup, description: 'Original' })
    mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail()

    const descText = await screen.findByText('Original')
    fireEvent.click(descText)

    const textarea = screen.getByRole('textbox', { name: 'Group description' })
    fireEvent.change(textarea, { target: { value: 'Should not save' } })
    fireEvent.keyDown(textarea, { key: 'Escape' })

    expect(screen.queryByRole('textbox', { name: 'Group description' })).not.toBeInTheDocument()
    expect(mockUpdateGroup).not.toHaveBeenCalled()
  })

  it('non-admin with description sees plain text, no edit affordance', async () => {
    const otherOwner: User = { ...fakeUser, id: 99, username: 'boss', display_name: 'Boss' }
    mockGetGroup.mockResolvedValue({ ...fakeGroup, description: 'Team description', owner: otherOwner })
    mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'member', joined_at: '' }])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail()

    expect(await screen.findByText('Team description')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Team description'))
    // No textarea should appear for non-admin
    expect(screen.queryByRole('textbox', { name: 'Group description' })).not.toBeInTheDocument()
  })

  it('admin can click heading to start inline rename', async () => {
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail()

    const heading = await screen.findByRole('heading', { level: 2, name: 'Engineering' })
    fireEvent.click(within(heading).getByRole('button'))

    const input = screen.getByRole('textbox')
    expect(input).toBeInTheDocument()
    expect((input as HTMLInputElement).value).toBe('Engineering')
  })

  it('admin can start rename and description edit from the keyboard (#1376)', async () => {
    mockGetGroup.mockResolvedValue({ ...fakeGroup, description: 'Team description' })
    mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    const user = userEvent.setup()
    renderGroupDetail()

    const heading = await screen.findByRole('heading', { level: 2, name: 'Engineering' })
    const nameButton = within(heading).getByRole('button')
    nameButton.focus()
    expect(nameButton).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(screen.getByRole('textbox')).toHaveValue('Engineering')
    await user.keyboard('{Escape}')

    expect(screen.getByRole('button', { name: 'Rename group' })).toHaveAttribute('tabindex', '-1')
    expect(screen.getByRole('button', { name: 'Edit description' })).toHaveAttribute('tabindex', '-1')

    const descButton = screen.getByRole('button', { name: 'Team description' })
    descButton.focus()
    await user.keyboard(' ')
    expect(screen.getByRole('textbox')).toHaveValue('Team description')
  })

  it('admin rename saves on Enter and updates heading', async () => {
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    mockUpdateGroup.mockResolvedValue({ ...fakeGroup, name: 'Platform' })
    renderGroupDetail()

    const heading = await screen.findByRole('heading', { level: 2, name: 'Engineering' })
    fireEvent.click(within(heading).getByRole('button'))

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'Platform' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(mockUpdateGroup).toHaveBeenCalledWith(1, { name: 'Platform' })
  })

  it('admin rename cancels on Escape', async () => {
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail()

    const heading = await screen.findByRole('heading', { level: 2, name: 'Engineering' })
    fireEvent.click(within(heading).getByRole('button'))

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'Should not save' } })
    fireEvent.keyDown(input, { key: 'Escape' })

    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(mockUpdateGroup).not.toHaveBeenCalled()
  })

  it('rename returns focus to the name button on Escape and committed Enter, not on blur (#2170)', async () => {
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    mockUpdateGroup.mockResolvedValue({ ...fakeGroup, name: 'Platform' })
    renderGroupDetail()
    const open = async () => {
      const heading = await screen.findByRole('heading', { level: 2, name: /Engineering|Platform/ })
      fireEvent.click(within(heading).getByRole('button'))
      return screen.getByRole('textbox')
    }
    let input = await open()
    fireEvent.keyDown(input, { key: 'Escape' })
    await waitFor(() => expect(within(screen.getByRole('heading', { level: 2, name: 'Engineering' })).getByRole('button')).toHaveFocus())

    input = await open()
    fireEvent.change(input, { target: { value: 'Platform' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(within(screen.getByRole('heading', { level: 2, name: 'Platform' })).getByRole('button')).toHaveFocus())

    // Empty-name Enter keeps the editor open and sets no stale flag; a later blur-commit leaves focus alone.
    input = await open()
    fireEvent.change(input, { target: { value: '   ' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByRole('textbox')).toBeInTheDocument()
    fireEvent.change(input, { target: { value: 'Platform' } })
    const outside = document.createElement('button')
    document.body.appendChild(outside)
    outside.focus()
    fireEvent.blur(input)
    await waitFor(() => expect(screen.queryByRole('textbox')).not.toBeInTheDocument())
    expect(outside).toHaveFocus()
    outside.remove()
  })

  it('description returns focus to its button on Escape, not on blur (#2170)', async () => {
    mockGetGroup.mockResolvedValue({ ...fakeGroup, description: 'Team description' })
    mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail()
    const open = async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Team description' }))
      return screen.getByRole('textbox')
    }
    let area = await open()
    fireEvent.keyDown(area, { key: 'Escape' })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Team description' })).toHaveFocus())

    // A blur-commit leaves focus wherever the user went.
    area = await open()
    const outside = document.createElement('button')
    document.body.appendChild(outside)
    outside.focus()
    fireEvent.blur(area)
    await waitFor(() => expect(screen.queryByRole('textbox')).not.toBeInTheDocument())
    expect(outside).toHaveFocus()
    outside.remove()
  })

  it('Escape in the rename and description editors does not navigate away and returns focus (#2170)', async () => {
    mockGetGroup.mockResolvedValue({ ...fakeGroup, description: 'Team description' })
    mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail()
    mockNavigate.mockClear()

    const heading = await screen.findByRole('heading', { level: 2, name: 'Engineering' })
    fireEvent.click(within(heading).getByRole('button'))
    const input = screen.getByRole('textbox')
    input.focus()
    fireEvent.keyDown(input, { key: 'Escape' })
    await waitFor(() => expect(within(screen.getByRole('heading', { level: 2, name: 'Engineering' })).getByRole('button')).toHaveFocus())
    expect(mockNavigate).not.toHaveBeenCalled()

    fireEvent.click(await screen.findByRole('button', { name: 'Team description' }))
    const area = screen.getByRole('textbox')
    area.focus()
    fireEvent.keyDown(area, { key: 'Escape' })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Team description' })).toHaveFocus())
    expect(mockNavigate).not.toHaveBeenCalled()

    // With no editor open, Escape still leaves the page.
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(mockNavigate).toHaveBeenCalled()
  })

  it('non-admin cannot click heading to rename', async () => {
    const otherOwner: User = { ...fakeUser, id: 99, username: 'boss', display_name: 'Boss' }
    mockGetGroup.mockResolvedValue({ ...fakeGroup, owner: otherOwner })
    mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'member', joined_at: '' }])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail()

    // Wait for load — non-admin sees empty boards state text
    await screen.findByText(/Subgroups let you organize/)
    // No input should appear — heading is not interactive for non-admins
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })

  it('keeps the join toast after a tab click navigates without location state', async () => {
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail({ joinedGroup: 'Engineering' }, fakeUser, true)
    expect(await screen.findByTestId('joined-notice')).toBeInTheDocument()
    fireEvent.click((await screen.findAllByRole('button', { name: 'Group settings' }))[0])
    expect(screen.getByTestId('joined-notice')).toHaveTextContent("You've joined Engineering. Welcome!")
  })

  it('dismisses join banner when × is clicked', async () => {
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetGroupMembers.mockResolvedValue([])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail({ joinedGroup: 'Engineering' }, fakeUser, true)

    expect(await screen.findByTestId('joined-notice')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }))
    expect(screen.queryByTestId('joined-notice')).not.toBeInTheDocument()
  })

  it('toggling showSubgroupBoards calls getGroupDescendantBoardsPaged with the group ID', async () => {
    // The component issues a single getGroupDescendantBoardsPaged(groupId) request when the
    // toggle is turned on — avoiding the previous N+1 pattern of one getGroupBoards call
    // per direct subgroup. This test verifies that N+1 fix is exercised.
    const subgroup = {
      id: 5, name: 'Frontend', owner: fakeUser, parent: 1, parent_name: 'Engineering',
      member_count: 1, board_count: 1, subgroup_count: 0, created_at: '',
    }
    const subgroupBoard = {
      id: 10, name: 'Subgroup Sprint', description: '', owner: fakeUser,
      group: 5, group_name: 'Frontend', member_count: 1, created_at: '', updated_at: '',
    }

    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
    mockGetSubgroups.mockResolvedValue([subgroup])
    mockGetGroupBoards.mockResolvedValue([]) // group's own boards (no duplicates to exclude)
    mockGetGroupDescendantBoards.mockResolvedValue(page([subgroupBoard]))

    renderGroupDetail()

    // Wait for load — toggle is only rendered when subgroups exist
    const toggle = await screen.findByRole('switch')
    expect(toggle).toBeInTheDocument()

    // Toggle on
    fireEvent.click(toggle)

    // The subgroup's board should appear under the toggle section
    expect(await screen.findByText('Subgroup Sprint')).toBeInTheDocument()

    // A single call with the root group ID — not one per subgroup
    expect(mockGetGroupDescendantBoards).toHaveBeenCalledWith(1, 0, 50)
    expect(mockGetGroupDescendantBoards).toHaveBeenCalledTimes(1)
  })

  describe('subgroup boards paging (#1779)', () => {
    const sgBoard = (id: number, name: string) => ({
      id, uid: `u${id}`, name, description: '', owner: fakeUser,
      group: 5, group_name: 'Frontend', member_count: 1, created_at: '', updated_at: '',
    })
    const env = (offset: number, count: number, results: unknown[]) => ({ count, offset, page_size: 50, results })

    async function openToggle() {
      mockGetGroup.mockResolvedValue(fakeGroup)
      mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
      mockGetSubgroups.mockResolvedValue([{
        id: 5, name: 'Frontend', owner: fakeUser, parent: 1, parent_name: 'Engineering',
        member_count: 1, board_count: 1, subgroup_count: 0, created_at: '',
      }])
      mockGetGroupBoards.mockResolvedValue([])
      renderGroupDetail()
      fireEvent.click(await screen.findByRole('switch'))
    }

    it('shows a count and Load more, appends the next page and focuses its first row', async () => {
      let answer!: (v: unknown) => void
      mockGetGroupDescendantBoards
        .mockResolvedValueOnce(env(0, 3, [sgBoard(10, 'Alpha'), sgBoard(11, 'Beta')]))
        .mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
      await openToggle()
      expect(await screen.findByText('Alpha')).toBeInTheDocument()
      expect(screen.getByText('Showing 2 of 3 subgroup boards')).toBeInTheDocument()
      screen.getByRole('button', { name: 'Load more' }).focus()
      fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
      answer(env(2, 3, [sgBoard(12, 'Gamma'), sgBoard(11, 'Beta')]))
      // Read inside the callback: focus moves in the same update that removes the button (#2608).
      let focused: Element | null = null
      await waitFor(() => {
        expect(screen.getByText('Gamma')).toBeInTheDocument()
        focused = document.activeElement
      })
      expect(focused).toBe(screen.getByText('Gamma').closest('button'))
      expect(mockGetGroupDescendantBoards).toHaveBeenLastCalledWith(1, 2, 50)
      // One new row: singular.
      expect(screen.getByText('Loaded 1 more subgroup board.')).toBeInTheDocument()
      // The duplicate (id 11) is listed once, the button is gone and focus moved to the first new row.
      expect(screen.getAllByText('Beta')).toHaveLength(1)
      expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
      expect(screen.getByText('Showing 3 subgroup boards')).toBeInTheDocument()
    })

    it('keeps loaded rows when a later page fails and retries the same offset', async () => {
      mockGetGroupDescendantBoards
        .mockResolvedValueOnce(env(0, 2, [sgBoard(10, 'Alpha')]))
        .mockRejectedValueOnce(new Error('boom'))
        .mockResolvedValueOnce(env(1, 2, [sgBoard(11, 'Beta')]))
      await openToggle()
      await screen.findByText('Alpha')
      fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
      expect(await screen.findByText("Couldn't load more boards.")).toBeInTheDocument()
      expect(screen.getByText('Alpha')).toBeInTheDocument()
      const retry = screen.getByRole('button', { name: 'Retry' })
      retry.focus()
      fireEvent.click(retry)
      // The same button stays mounted (now busy), so focus never drops to <body> (#2568 rule).
      expect(document.activeElement).not.toBe(document.body)
      expect(await screen.findByText('Beta')).toBeInTheDocument()
      expect(mockGetGroupDescendantBoards).toHaveBeenLastCalledWith(1, 1, 50)
    })

    it('announces the added count and moves focus to the count line when the last page adds no new rows (#1779)', async () => {
      let answer!: (v: unknown) => void
      mockGetGroupDescendantBoards
        .mockResolvedValueOnce(env(0, 2, [sgBoard(10, 'Alpha')]))
        .mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
      await openToggle()
      await screen.findByText('Alpha')
      fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
      answer(env(1, 2, [sgBoard(10, 'Alpha')]))
      let focused: Element | null = null
      await waitFor(() => {
        expect(screen.queryByRole('button', { name: /Load more|Loading/ })).toBeNull()
        focused = document.activeElement
      })
      expect(focused).toBe(screen.getByText('Showing 1 subgroup board'))
      expect(screen.getByText('Loaded 0 more subgroup boards.')).toBeInTheDocument()
    })

    it('announces "Loaded N more" after Load more (#1779)', async () => {
      mockGetGroupDescendantBoards
        .mockResolvedValueOnce(env(0, 3, [sgBoard(10, 'Alpha')]))
        .mockResolvedValueOnce(env(1, 3, [sgBoard(11, 'Beta'), sgBoard(12, 'Gamma')]))
      await openToggle()
      await screen.findByText('Alpha')
      fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
      expect(await screen.findByText('Loaded 2 more subgroup boards.')).toBeInTheDocument()
    })

    it('a realtime event re-reads every loaded page (offsets 0 and 50) and keeps the rows (#1779)', async () => {
      const first = Array.from({ length: 50 }, (_, i) => sgBoard(100 + i, `Row${i}`))
      mockGetGroupDescendantBoards.mockImplementation(async (_g: number, offset: number) =>
        offset === 0 ? env(0, 60, first) : env(50, 60, [sgBoard(200, 'Tail')]))
      await openToggle()
      await screen.findByText('Row0')
      fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
      await screen.findByText('Tail')
      mockGetGroupDescendantBoards.mockClear()
      act(() => { capturedOnEvent?.({ event: 'group.deleted', data: { id: 99 } } as BoardEvent) })
      await waitFor(() => expect(mockGetGroupDescendantBoards).toHaveBeenCalledTimes(2))
      expect(mockGetGroupDescendantBoards).toHaveBeenNthCalledWith(1, 1, 0, 50)
      expect(mockGetGroupDescendantBoards).toHaveBeenNthCalledWith(2, 1, 50, 50)
      expect(await screen.findByText('Tail')).toBeInTheDocument()
      expect(screen.getByText('Row0')).toBeInTheDocument()
    })

    it('the realtime re-read is capped at 4 pages however many are loaded (#1779)', async () => {
      mockGetGroupDescendantBoards.mockImplementation(async (_g: number, offset: number) =>
        env(offset, 100, [sgBoard(300 + offset, `P${offset}`)]))
      await openToggle()
      await screen.findByText('P0')
      for (let i = 1; i <= 5; i++) {
        fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
        await screen.findByText(`P${i}`)
      }
      // The re-read answers with new names, so its rows are told apart from the loaded tail.
      mockGetGroupDescendantBoards.mockClear()
      mockGetGroupDescendantBoards.mockImplementation(async (_g: number, offset: number) =>
        env(offset, 100, [sgBoard(300 + offset, `R${offset}`)]))
      const p5 = screen.getByText('P5').closest('button') as HTMLButtonElement
      p5.focus()
      act(() => { capturedOnEvent?.({ event: 'group.deleted', data: { id: 99 } } as BoardEvent) })
      await waitFor(() => expect(mockGetGroupDescendantBoards).toHaveBeenCalledTimes(4))
      // Let any further (wrongly uncapped) call land before asserting the ceiling.
      await act(async () => { await Promise.resolve() })
      expect(mockGetGroupDescendantBoards).toHaveBeenCalledTimes(4)
      // The four re-read pages applied; the two loaded rows past the cap stay, and so does focus.
      expect(await screen.findByText('R0')).toBeInTheDocument()
      expect(screen.getByText('R3')).toBeInTheDocument()
      expect(screen.getByText('P4')).toBeInTheDocument()
      expect(screen.getByText('P5')).toBeInTheDocument()
      expect(screen.getByText('Showing 6 of 100 subgroup boards')).toBeInTheDocument()
      expect(screen.getByText('P5').closest('button')).toHaveFocus()
      // The offset stays at its target: Load more continues after the six rows.
      fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
      await waitFor(() => expect(mockGetGroupDescendantBoards).toHaveBeenLastCalledWith(1, 6, 50))
    })

    const rows = (from: number, n: number, prefix = 'G') =>
      Array.from({ length: n }, (_, i) => sgBoard(from + i, `${prefix}${from + i}`))

    it("a re-read for the previous group writes neither its count nor its offset into the next group (#1779)", async () => {
      mockGetGroup.mockResolvedValue(fakeGroup)
      mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
      mockGetSubgroups.mockResolvedValue([{
        id: 5, name: 'Frontend', owner: fakeUser, parent: 1, parent_name: 'Engineering',
        member_count: 1, board_count: 1, subgroup_count: 0, created_at: '',
      }])
      mockGetGroupBoards.mockResolvedValue([])
      let hold = false
      let heldCalls = 0
      let release: () => void = () => {}
      const held = new Promise<void>((r) => { release = r })
      mockGetGroupDescendantBoards.mockImplementation(async (g: number, offset: number) => {
        if (g === 1) {
          if (hold) { await held; heldCalls += 1 }
          return env(offset, 300, rows(100 + offset, 50))
        }
        return env(offset, 120, rows(1000 + offset, 50))
      })
      function Harness() {
        const [go, setGo] = useState(false)
        return (
          <MemoryRouter initialEntries={['/groups/1']}>
            <Routes>
              <Route path="/groups/:id" element={<GroupDetail user={fakeUser} onLogout={vi.fn()} onUserUpdated={vi.fn()} />} />
            </Routes>
            {go && <Navigate to="/groups/2" />}
            <button onClick={() => setGo(true)}>go-to-2</button>
          </MemoryRouter>
        )
      }
      render(<Harness />)
      fireEvent.click(await screen.findByRole('switch'))
      await screen.findByText('G100')
      fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
      await screen.findByText('G150')
      // Group 1, two pages loaded, re-read in flight; then group 2 opens and the re-read answers.
      hold = true
      act(() => { capturedOnReconnected?.() })
      fireEvent.click(screen.getByText('go-to-2'))
      expect(await screen.findByText('G1000')).toBeInTheDocument()
      await act(async () => { release() })
      await waitFor(() => expect(heldCalls).toBe(2))
      await act(async () => { await Promise.resolve() })
      expect(screen.getByText('Showing 50 of 120 subgroup boards')).toBeInTheDocument()
      mockGetGroupDescendantBoards.mockClear()
      fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
      await waitFor(() => expect(mockGetGroupDescendantBoards).toHaveBeenCalledWith(2, 50, 50))
    })

    it('a Load more that lands during a re-read keeps its offset (#1779)', async () => {
      let hold = false
      let release: () => void = () => {}
      const held = new Promise<void>((r) => { release = r })
      mockGetGroupDescendantBoards.mockImplementation(async (_g: number, offset: number) => {
        if (hold && offset === 0) { await held; return env(0, 300, rows(100, 50, 'R')) }
        return env(offset, 300, rows(100 + offset, 50))
      })
      await openToggle()
      await screen.findByText('G100')
      hold = true
      act(() => { capturedOnReconnected?.() })
      fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
      expect(await screen.findByText('G150')).toBeInTheDocument()
      await act(async () => { release() })
      expect(await screen.findByText('R100')).toBeInTheDocument()
      expect(screen.getByText('G150')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
      await waitFor(() => expect(mockGetGroupDescendantBoards).toHaveBeenLastCalledWith(1, 100, 50))
      expect(await screen.findByText('G200')).toBeInTheDocument()
    })

    it('drops a Load more answer when the toggle went off and on meanwhile (#1779)', async () => {
      let hold = false
      let release: () => void = () => {}
      const held = new Promise<void>((r) => { release = r })
      mockGetGroupDescendantBoards.mockImplementation(async (_g: number, offset: number) => {
        if (hold && offset === 50) { hold = false; await held }
        return env(offset, 300, rows(100 + offset, 50))
      })
      await openToggle()
      await screen.findByText('G100')
      hold = true
      fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
      const toggle = screen.getByRole('switch')
      fireEvent.click(toggle)
      fireEvent.click(toggle)
      expect(await screen.findByText('G100')).toBeInTheDocument()
      await act(async () => { release() })
      await act(async () => { await Promise.resolve() })
      expect(screen.queryByText('G150')).toBeNull()
      expect(screen.getByText('Showing 50 of 300 subgroup boards')).toBeInTheDocument()
      await waitFor(() => expect(screen.getByRole('button', { name: 'Load more' })).not.toHaveAttribute('aria-disabled'))
      fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
      await waitFor(() => expect(mockGetGroupDescendantBoards).toHaveBeenLastCalledWith(1, 50, 50))
      expect(await screen.findByText('G150')).toBeInTheDocument()
    })

    it('a successful re-read clears the first-page error and shows the rows (#1779)', async () => {
      mockGetGroupDescendantBoards
        .mockRejectedValueOnce(new Error('boom'))
        .mockResolvedValue(env(0, 1, [sgBoard(10, 'Alpha')]))
      await openToggle()
      expect(await screen.findByText(/Failed to load subgroup boards/)).toBeInTheDocument()
      act(() => { capturedOnReconnected?.() })
      expect(await screen.findByText('Alpha')).toBeInTheDocument()
      expect(screen.queryByText(/Failed to load subgroup boards/)).toBeNull()
    })

    it('a deleted board moves the offset back so Load more does not skip the row that shifted in (#1779)', async () => {
      mockGetGroupDescendantBoards
        .mockResolvedValueOnce(env(0, 3, [sgBoard(10, 'Alpha'), sgBoard(11, 'Beta')]))
        .mockResolvedValueOnce(env(1, 2, [sgBoard(12, 'Gamma')]))
      await openToggle()
      await screen.findByText('Alpha')
      act(() => { capturedOnEvent?.({ event: 'board.deleted', data: { board_uid: 'u10' } } as BoardEvent) })
      await waitFor(() => expect(screen.queryByText('Alpha')).toBeNull())
      fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
      expect(await screen.findByText('Gamma')).toBeInTheDocument()
      expect(mockGetGroupDescendantBoards).toHaveBeenLastCalledWith(1, 1, 50)
    })

    it('a delete from a fully loaded list lowers the count too, so no dead Load more comes back (#1779)', async () => {
      mockGetGroupDescendantBoards.mockResolvedValueOnce(env(0, 2, [sgBoard(10, 'Alpha'), sgBoard(11, 'Beta')]))
      await openToggle()
      await screen.findByText('Alpha')
      expect(screen.getByText('Showing 2 subgroup boards')).toBeInTheDocument()
      act(() => { capturedOnEvent?.({ event: 'board.deleted', data: { board_uid: 'u10' } } as BoardEvent) })
      await waitFor(() => expect(screen.queryByText('Alpha')).toBeNull())
      expect(screen.getByText('Showing 1 subgroup board')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
    })

    it('a delete from a partly loaded list lowers both the offset and the count by one (#1779)', async () => {
      mockGetGroupDescendantBoards
        .mockResolvedValueOnce(env(0, 3, [sgBoard(10, 'Alpha'), sgBoard(11, 'Beta')]))
        .mockResolvedValueOnce(env(1, 2, [sgBoard(12, 'Gamma')]))
      await openToggle()
      await screen.findByText('Alpha')
      act(() => { capturedOnEvent?.({ event: 'board.deleted', data: { board_uid: 'u10' } } as BoardEvent) })
      await waitFor(() => expect(screen.queryByText('Alpha')).toBeNull())
      expect(screen.getByText('Showing 1 of 2 subgroup boards')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
      await waitFor(() => expect(mockGetGroupDescendantBoards).toHaveBeenLastCalledWith(1, 1, 50))
    })

    it('a second removal of the same board (a local action and its socket echo) shifts the window once (#1779)', async () => {
      mockGetGroupDescendantBoards
        .mockResolvedValueOnce(env(0, 3, [sgBoard(10, 'Alpha'), sgBoard(11, 'Beta')]))
        .mockResolvedValueOnce(env(1, 2, [sgBoard(12, 'Gamma')]))
      await openToggle()
      await screen.findByText('Alpha')
      // Both before a render, so the second still finds the row in the lists.
      act(() => {
        capturedOnEvent?.({ event: 'board.deleted', data: { board_uid: 'u10' } } as BoardEvent)
        capturedOnEvent?.({ event: 'board.deleted', data: { board_uid: 'u10' } } as BoardEvent)
      })
      await waitFor(() => expect(screen.queryByText('Alpha')).toBeNull())
      expect(screen.getByText('Showing 1 of 2 subgroup boards')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
      await waitFor(() => expect(mockGetGroupDescendantBoards).toHaveBeenLastCalledWith(1, 1, 50))
    })

    it('lowers the total for a removal that lands as soon as the row is on screen (#2610)', async () => {
      mockGetGroupDescendantBoards.mockResolvedValue(env(0, 3, [sgBoard(10, 'Alpha'), sgBoard(11, 'Beta')]))
      await openToggle()
      // Fired from inside waitFor's DOM observer: after the rows commit, before passive effects run.
      let sent = false
      await waitFor(() => {
        screen.getByText('Alpha')
        if (sent) return
        sent = true
        capturedOnEvent?.({ event: 'board.deleted', data: { board_uid: 'u10' } } as BoardEvent)
      })
      await waitFor(() => expect(screen.queryByText('Alpha')).toBeNull())
      expect(await screen.findByText('Showing 1 of 2 subgroup boards')).toBeInTheDocument()
    })

    it('drops a failed Load more when the toggle went off and on meanwhile (#1779)', async () => {
      let hold = false
      let reject: (e: Error) => void = () => {}
      const held = new Promise<never>((_r, j) => { reject = j })
      mockGetGroupDescendantBoards.mockImplementation(async (_g: number, offset: number) => {
        if (hold && offset === 50) { hold = false; return held }
        return env(offset, 300, rows(100 + offset, 50))
      })
      await openToggle()
      await screen.findByText('G100')
      hold = true
      fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
      const toggle = screen.getByRole('switch')
      fireEvent.click(toggle)
      fireEvent.click(toggle)
      expect(await screen.findByText('G100')).toBeInTheDocument()
      await act(async () => { reject(new Error('boom')) })
      await act(async () => { await Promise.resolve() })
      expect(screen.queryByText("Couldn't load more boards.")).toBeNull()
      expect(screen.getByRole('button', { name: 'Load more' })).toBeInTheDocument()
    })

    it('a capped re-read after the server list shrank lowers the offset by the shrink (#1779)', async () => {
      mockGetGroupDescendantBoards.mockImplementation(async (_g: number, offset: number) =>
        env(offset, 100, [sgBoard(300 + offset, `P${offset}`)]))
      await openToggle()
      await screen.findByText('P0')
      for (let i = 1; i <= 5; i++) {
        fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
        await screen.findByText(`P${i}`)
      }
      // A subgroup with one board among the first rows was deleted: the server total is one lower.
      mockGetGroupDescendantBoards.mockClear()
      mockGetGroupDescendantBoards.mockImplementation(async (_g: number, offset: number) =>
        env(offset, 99, [sgBoard(301 + offset, `R${offset}`)]))
      act(() => { capturedOnEvent?.({ event: 'group.deleted', data: { id: 99 } } as BoardEvent) })
      expect(await screen.findByText('R0')).toBeInTheDocument()
      // Board 300 is gone and every later row moved back one: R3 is board 304, the old P4.
      await waitFor(() => expect(screen.getByText('Showing 5 of 99 subgroup boards')).toBeInTheDocument())
      expect(screen.queryByText('P4')).toBeNull()
      expect(screen.getByText('P5')).toBeInTheDocument()
      // The four re-read pages cover old positions 0-4, so Load more resumes at 5, not 6.
      fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
      await waitFor(() => expect(mockGetGroupDescendantBoards).toHaveBeenLastCalledWith(1, 5, 50))
    })

    it('a local delete during a re-read that answered before it keeps its decrement (#1779)', async () => {
      let hold = false
      let release: () => void = () => {}
      const held = new Promise<void>((r) => { release = r })
      mockGetGroupDescendantBoards.mockImplementation(async (_g: number, offset: number) => {
        if (hold && offset === 0) { hold = false; await held; return env(0, 300, rows(100, 50, 'R')) }
        return env(offset, 300, rows(100 + offset, 50))
      })
      await openToggle()
      await screen.findByText('G100')
      hold = true
      act(() => { capturedOnReconnected?.() })
      await waitFor(() => expect(hold).toBe(false))
      // Deleted while the re-read is in flight; the re-read's answer still has it (id 120).
      act(() => { capturedOnEvent?.({ event: 'board.deleted', data: { board_uid: 'u120' } } as BoardEvent) })
      await act(async () => { release() })
      expect(await screen.findByText('R100')).toBeInTheDocument()
      expect(screen.queryByText('R120')).toBeNull()
      expect(screen.getByText('Showing 49 of 299 subgroup boards')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
      await waitFor(() => expect(mockGetGroupDescendantBoards).toHaveBeenLastCalledWith(1, 49, 50))
    })

    it('shows an error with Retry, never the empty state, when the first page fails', async () => {
      mockGetGroupDescendantBoards
        .mockRejectedValueOnce(new Error('boom'))
        .mockResolvedValueOnce(env(0, 1, [sgBoard(10, 'Alpha')]))
      await openToggle()
      expect(await screen.findByText(/Failed to load subgroup boards/)).toBeInTheDocument()
      expect(screen.queryByText('No boards in subgroups.')).toBeNull()
      const retry = screen.getByRole('button', { name: 'Retry' })
      retry.focus()
      fireEvent.click(retry)
      // Retry unmounts when the reload starts; focus moved to the Boards section first.
      expect(document.activeElement).not.toBe(document.body)
      expect(await screen.findByText('Alpha')).toBeInTheDocument()
    })
  })

  // ---------------------------------------------------------------------------
  // Star / unstar (#1046)
  // ---------------------------------------------------------------------------

  describe('star / unstar', () => {
    function setupAdmin(isStarred = false) {
      mockGetGroup.mockResolvedValue({ ...fakeGroup, is_starred: isStarred })
      mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
      mockGetSubgroups.mockResolvedValue([])
      mockGetGroupBoards.mockResolvedValue([])
    }

    it('star button shows hollow star when group is not starred', async () => {
      setupAdmin(false)
      renderGroupDetail()
      await screen.findByRole('heading', { level: 2, name: 'Engineering' })
      const btn = screen.getByRole('button', { name: 'Star group' })
      expect(btn).toBeInTheDocument()
      // Button text content is the hollow star glyph
      expect(btn).toHaveTextContent('☆')
    })

    it('star button shows filled star when group is already starred', async () => {
      setupAdmin(true)
      renderGroupDetail()
      await screen.findByRole('heading', { level: 2, name: 'Engineering' })
      const btn = screen.getByRole('button', { name: 'Unstar group' })
      expect(btn).toBeInTheDocument()
      expect(btn).toHaveTextContent('★')
    })

    it('clicking star on an unstarred group calls starGroup and flips to filled star', async () => {
      setupAdmin(false)
      renderGroupDetail()
      await screen.findByRole('heading', { level: 2, name: 'Engineering' })

      fireEvent.click(screen.getByRole('button', { name: 'Star group' }))

      expect(mockStarGroup).toHaveBeenCalledWith(1)
      expect(mockUnstarGroup).not.toHaveBeenCalled()

      // Optimistic UI: the button label flips immediately to "Unstar group"
      expect(await screen.findByRole('button', { name: 'Unstar group' })).toBeInTheDocument()
    })

    it('clicking unstar on a starred group calls unstarGroup and flips to hollow star', async () => {
      setupAdmin(true)
      renderGroupDetail()
      await screen.findByRole('heading', { level: 2, name: 'Engineering' })

      fireEvent.click(screen.getByRole('button', { name: 'Unstar group' }))

      expect(mockUnstarGroup).toHaveBeenCalledWith(1)
      expect(mockStarGroup).not.toHaveBeenCalled()

      // Optimistic UI: the button label flips immediately to "Star group"
      expect(await screen.findByRole('button', { name: 'Star group' })).toBeInTheDocument()
    })

    it('reverts star state when starGroup API call fails', async () => {
      setupAdmin(false)
      mockStarGroup.mockRejectedValueOnce(new Error('network error'))
      renderGroupDetail()
      await screen.findByRole('heading', { level: 2, name: 'Engineering' })

      fireEvent.click(screen.getByRole('button', { name: 'Star group' }))

      // After the rejection the state should revert to unstarred
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Star group' })).toBeInTheDocument()
      })
    })

    it('reverts unstar state when unstarGroup API call fails', async () => {
      setupAdmin(true)
      mockUnstarGroup.mockRejectedValueOnce(new Error('network error'))
      renderGroupDetail()
      await screen.findByRole('heading', { level: 2, name: 'Engineering' })

      fireEvent.click(screen.getByRole('button', { name: 'Unstar group' }))

      // After the rejection the state should revert to starred
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Unstar group' })).toBeInTheDocument()
      })
    })

    it('group.star_changed WS event updates star indicator for current user', async () => {
      setupAdmin(false)
      renderGroupDetail()
      await screen.findByRole('heading', { level: 2, name: 'Engineering' })
      expect(screen.getByRole('button', { name: 'Star group' })).toBeInTheDocument()

      act(() => {
        capturedOnEvent?.({
          event: 'group.star_changed',
          data: { id: 1, user_id: fakeUser.id, is_starred: true },
        } as BoardEvent)
      })

      expect(screen.getByRole('button', { name: 'Unstar group' })).toBeInTheDocument()
    })

    it('group.star_changed WS event for a different user does not change star indicator', async () => {
      setupAdmin(false)
      renderGroupDetail()
      await screen.findByRole('heading', { level: 2, name: 'Engineering' })

      act(() => {
        capturedOnEvent?.({
          event: 'group.star_changed',
          data: { id: 1, user_id: 999, is_starred: true },
        } as BoardEvent)
      })

      // Still showing "Star group" (hollow) — different user, no local state change
      expect(screen.getByRole('button', { name: 'Star group' })).toBeInTheDocument()
    })
  })

  // ---------------------------------------------------------------------------
  // Real-time member + invite events (#1051)
  // ---------------------------------------------------------------------------

  describe('real-time member + invite events', () => {
    const mockListInviteLinks = listInviteLinks as ReturnType<typeof vi.fn>

    function setupAdmin() {
      mockGetGroup.mockResolvedValue(fakeGroup)
      mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
      mockGetSubgroups.mockResolvedValue([])
      mockGetGroupBoards.mockResolvedValue([])
    }

    it('member.removed WS event refetches the members list', async () => {
      setupAdmin()
      renderGroupDetail()
      await screen.findByRole('heading', { level: 2, name: 'Engineering' })
      // Initial load fetched members once.
      expect(mockGetGroupMembers).toHaveBeenCalledTimes(1)

      act(() => {
        capturedOnEvent?.({ event: 'member.removed', data: { user_id: 2 } } as BoardEvent)
      })

      await waitFor(() => expect(mockGetGroupMembers).toHaveBeenCalledTimes(2))
    })

    it('invite_link.revoked WS event reloads the invite panel', async () => {
      setupAdmin()
      renderGroupDetail()
      // Mount the invite panel (Group settings page) — it fetches links once.
      await openGroupSettings('Invite links')
      await screen.findByRole('heading', { name: 'Invite links' })
      expect(mockListInviteLinks).toHaveBeenCalledTimes(1)

      act(() => {
        capturedOnEvent?.({ event: 'invite_link.revoked', data: { id: 7 } } as BoardEvent)
      })

      // The bumped reloadSignal triggers a refetch in InviteLinkPanel.
      await waitFor(() => expect(mockListInviteLinks).toHaveBeenCalledTimes(2))
    })

    it('invite_link.created WS event reloads the invite panel (#731)', async () => {
      setupAdmin()
      renderGroupDetail()
      await openGroupSettings('Invite links')
      await screen.findByRole('heading', { name: 'Invite links' })
      expect(mockListInviteLinks).toHaveBeenCalledTimes(1)

      act(() => {
        capturedOnEvent?.({ event: 'invite_link.created', data: { id: 9 } } as BoardEvent)
      })

      await waitFor(() => expect(mockListInviteLinks).toHaveBeenCalledTimes(2))
    })

    it('invite_link.revoked WS event does not refetch the members list', async () => {
      setupAdmin()
      renderGroupDetail()
      await screen.findByRole('heading', { level: 2, name: 'Engineering' })
      expect(mockGetGroupMembers).toHaveBeenCalledTimes(1)

      act(() => {
        capturedOnEvent?.({ event: 'invite_link.revoked', data: { id: 7 } } as BoardEvent)
      })

      // Members are unaffected by an invite revoke — no extra members fetch.
      await Promise.resolve()
      expect(mockGetGroupMembers).toHaveBeenCalledTimes(1)
    })
  })

  // ---------------------------------------------------------------------------
  // Board-defaults tab (#1046)
  // ---------------------------------------------------------------------------

  describe('board-defaults tab', () => {
    async function loadAndSwitchToSettings(section = 'Shared labels') {
      mockGetGroup.mockResolvedValue({
        ...fakeGroup,
        default_board_member_role: 'member',
        allowed_priorities: ['low', 'medium', 'high', 'urgent'],
        shared_labels: [
          { id: 10, name: 'Bug', color: '#ef4444' },
        ],
      })
      mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
      mockGetSubgroups.mockResolvedValue([])
      mockGetGroupBoards.mockResolvedValue([])
      renderGroupDetail()

      await openGroupSettings(section)
    }

    it('switching to Group settings page renders the Board defaults section heading', async () => {
      await loadAndSwitchToSettings('Board defaults')
      expect(await screen.findByRole('heading', { name: 'Board defaults' })).toBeInTheDocument()
    })

    it('board defaults section shows the default member role label', async () => {
      await loadAndSwitchToSettings('Board defaults')
      expect(await screen.findByText('Default member role for new boards')).toBeInTheDocument()
    })

    it('flags the default member role as deprecated (#1430)', async () => {
      await loadAndSwitchToSettings('Board defaults')
      expect(
        await screen.findByText('Deprecated. This setting has no effect: group members get their group role on every group board.'),
      ).toBeInTheDocument()
    })

    it('associates the deprecation hint with the default role control (#1430)', async () => {
      await loadAndSwitchToSettings('Board defaults')
      const hint = await screen.findByText(/Deprecated\. This setting has no effect: group members/)
      const control = screen.getByLabelText('Default member role for new boards')
      expect(control).toHaveAccessibleDescription(hint.textContent ?? '')
    })

    it('saves the health review setting and merges the resolved due time (#2244)', async () => {
      mockUpdateGroup.mockResolvedValue({ ...fakeGroup, health_review_days: 7, health_review_due_at: '2026-12-01T00:00:00Z' })
      await loadAndSwitchToSettings('Health status review')
      await screen.findByRole('heading', { name: 'Health status review' })
      const input = screen.getByLabelText('Review status every')
      fireEvent.change(input, { target: { value: '7' } })
      fireEvent.blur(input)
      await waitFor(() => expect(mockUpdateGroup).toHaveBeenCalledWith(1, { health_review_days: 7 }))
      await waitFor(() => expect(input).toHaveValue(7))
      expect(await screen.findByText('Saved')).toBeInTheDocument()
    })

    it('board defaults section shows the shared label library heading', async () => {
      await loadAndSwitchToSettings()
      expect(await screen.findByRole('heading', { name: 'Shared labels' })).toBeInTheDocument()
    })

    it('shared labels in the group are listed under the shared label library', async () => {
      await loadAndSwitchToSettings()
      // The label "Bug" was added to the group fixture
      expect(await screen.findByText('Bug')).toBeInTheDocument()
    })

    it('Add button is disabled when label name input is empty', async () => {
      await loadAndSwitchToSettings()
      await screen.findByRole('heading', { name: 'Shared labels' })

      const addBtn = screen.getByRole('button', { name: 'New label' })
      expect(addBtn).toHaveAttribute('aria-disabled', 'true')
    })

    it('Add button is enabled after typing a label name', async () => {
      await loadAndSwitchToSettings()
      await screen.findByRole('heading', { name: 'Shared labels' })

      const input = screen.getByPlaceholderText('Label name…')
      fireEvent.change(input, { target: { value: 'Enhancement' } })

      expect(screen.getByRole('button', { name: 'New label' })).not.toBeDisabled()
    })

    it('submitting Add calls createGroupLabel with name and color', async () => {
      const newLabel = { id: 20, name: 'Enhancement', color: '#EAB308' }
      mockCreateGroupLabel.mockResolvedValue(newLabel)
      await loadAndSwitchToSettings()
      await screen.findByRole('heading', { name: 'Shared labels' })

      const input = screen.getByPlaceholderText('Label name…')
      fireEvent.change(input, { target: { value: 'Enhancement' } })
      fireEvent.click(screen.getByRole('button', { name: 'New label' }))

      await waitFor(() => {
        expect(mockCreateGroupLabel).toHaveBeenCalledWith(1, expect.objectContaining({ name: 'Enhancement' }))
      })
    })

    it('starts the new label on the Amber preset, with the custom trigger in the row (#2095)', async () => {
      mockCreateGroupLabel.mockResolvedValue({ id: 22, name: 'Amber', color: '#F59E0B' })
      await loadAndSwitchToSettings()
      await screen.findByRole('heading', { name: 'Shared labels' })

      const group = screen.getByRole('group', { name: 'Label color' })
      expect(within(group).getByRole('button', { name: 'Select color Amber' })).toHaveAttribute('aria-pressed', 'true')
      expect(within(group).getByRole('button', { name: 'Choose custom color' })).toBeInTheDocument()

      fireEvent.change(screen.getByPlaceholderText('Label name…'), { target: { value: 'Amber' } })
      fireEvent.click(screen.getByRole('button', { name: 'New label' }))

      await waitFor(() => {
        expect(mockCreateGroupLabel).toHaveBeenCalledWith(1, { name: 'Amber', color: '#F59E0B' })
      })
    })

    it('creates the label in a custom color picked in the row (#2095)', async () => {
      mockCreateGroupLabel.mockResolvedValue({ id: 23, name: 'Plum', color: '#AA00CC' })
      await loadAndSwitchToSettings()
      await screen.findByRole('heading', { name: 'Shared labels' })

      fireEvent.click(screen.getByRole('button', { name: 'Choose custom color' }))
      fireEvent.input(screen.getByRole('textbox', { name: 'Hex value' }), { target: { value: '#aa00cc' } })
      fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
      expect(screen.getByRole('button', { name: 'Custom color, selected' })).toBeInTheDocument()

      fireEvent.change(screen.getByPlaceholderText('Label name…'), { target: { value: 'Plum' } })
      fireEvent.click(screen.getByRole('button', { name: 'New label' }))

      await waitFor(() => {
        expect(mockCreateGroupLabel).toHaveBeenCalledWith(1, { name: 'Plum', color: '#AA00CC' })
      })
    })

    it('new label appears in the list after successful creation', async () => {
      const newLabel = { id: 20, name: 'Enhancement', color: '#EAB308' }
      mockCreateGroupLabel.mockResolvedValue(newLabel)
      await loadAndSwitchToSettings()
      await screen.findByRole('heading', { name: 'Shared labels' })

      const input = screen.getByPlaceholderText('Label name…')
      fireEvent.change(input, { target: { value: 'Enhancement' } })
      fireEvent.click(screen.getByRole('button', { name: 'New label' }))

      expect(await screen.findByText('Enhancement')).toBeInTheDocument()
    })

    it('pressing Enter in label name input also triggers creation', async () => {
      const newLabel = { id: 21, name: 'Spike', color: '#EAB308' }
      mockCreateGroupLabel.mockResolvedValue(newLabel)
      await loadAndSwitchToSettings()
      await screen.findByRole('heading', { name: 'Shared labels' })

      const input = screen.getByPlaceholderText('Label name…')
      fireEvent.change(input, { target: { value: 'Spike' } })
      fireEvent.keyDown(input, { key: 'Enter' })

      await waitFor(() => {
        expect(mockCreateGroupLabel).toHaveBeenCalledWith(1, expect.objectContaining({ name: 'Spike' }))
      })
    })
  })

  // ---------------------------------------------------------------------------
  // Shared-labels tab (within Settings, #1046)
  // ---------------------------------------------------------------------------

  describe('shared-labels tab', () => {
    it('shows existing shared labels for the group', async () => {
      const groupWithLabels: Group = {
        ...fakeGroup,
        shared_labels: [
          { id: 1, name: 'Frontend', color: '#3b82f6' },
          { id: 2, name: 'Backend', color: '#22c55e' },
        ],
      }
      mockGetGroup.mockResolvedValue(groupWithLabels)
      mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
      mockGetSubgroups.mockResolvedValue([])
      mockGetGroupBoards.mockResolvedValue([])
      renderGroupDetail()

      await openGroupSettings('Shared labels')

      expect(await screen.findByText('Frontend')).toBeInTheDocument()
      expect(screen.getByText('Backend')).toBeInTheDocument()
    })

    it('shows empty-state text when group has no shared labels', async () => {
      mockGetGroup.mockResolvedValue({ ...fakeGroup, shared_labels: [] })
      mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
      mockGetSubgroups.mockResolvedValue([])
      mockGetGroupBoards.mockResolvedValue([])
      renderGroupDetail()

      await openGroupSettings('Shared labels')

      expect(await screen.findByText('No shared labels yet.')).toBeInTheDocument()
    })

    it('each shared label has a Remove button', async () => {
      const groupWithLabels: Group = {
        ...fakeGroup,
        shared_labels: [
          { id: 1, name: 'Docs', color: '#8b5cf6' },
          { id: 2, name: 'Chore', color: '#64748b' },
        ],
      }
      mockGetGroup.mockResolvedValue(groupWithLabels)
      mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
      mockGetSubgroups.mockResolvedValue([])
      mockGetGroupBoards.mockResolvedValue([])
      renderGroupDetail()

      await openGroupSettings('Shared labels')
      await screen.findByText('Docs')

      // Each label row carries a Remove button
      expect(screen.getByRole('button', { name: 'Remove Docs from group' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Remove Chore from group' })).toBeInTheDocument()
    })

    it('clicking Remove on a label shows an inline confirm prompt', async () => {
      const groupWithLabel: Group = {
        ...fakeGroup,
        shared_labels: [{ id: 1, name: 'Design', color: '#f59e0b' }],
      }
      mockGetGroup.mockResolvedValue(groupWithLabel)
      mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
      mockGetSubgroups.mockResolvedValue([])
      mockGetGroupBoards.mockResolvedValue([])
      renderGroupDetail()

      await openGroupSettings('Shared labels')
      await screen.findByText('Design')

      // Click Remove on the label. The label-row Remove button is the first one;
      // the member-row Remove button lives in the Members section below.
      const removeBtn = screen.getByRole('button', { name: 'Remove Design from group' })
      fireEvent.click(removeBtn)

      // Inline confirmation prompt should appear
      expect(await screen.findByText(/from this group\?/)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Remove' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
    })

    it('confirming label removal removes the label from the list', async () => {
      const groupWithLabel: Group = {
        ...fakeGroup,
        shared_labels: [{ id: 1, name: 'Design', color: '#f59e0b' }],
      }
      mockGetGroup.mockResolvedValue(groupWithLabel)
      mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
      mockGetSubgroups.mockResolvedValue([])
      mockGetGroupBoards.mockResolvedValue([])
      renderGroupDetail()

      await openGroupSettings('Shared labels')
      await screen.findByText('Design')

      fireEvent.click(screen.getByRole('button', { name: 'Remove Design from group' }))
      await screen.findByText(/from this group\?/)
      fireEvent.click(screen.getByRole('button', { name: 'Remove' }))

      await waitFor(() => {
        expect(screen.queryByText('Design')).not.toBeInTheDocument()
      })
    })

    it('cancelling label removal returns focus to the Remove trigger (#1367)', async () => {
      const groupWithLabel: Group = {
        ...fakeGroup,
        shared_labels: [{ id: 1, name: 'Design', color: '#f59e0b' }],
      }
      mockGetGroup.mockResolvedValue(groupWithLabel)
      mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
      mockGetSubgroups.mockResolvedValue([])
      mockGetGroupBoards.mockResolvedValue([])
      renderGroupDetail()

      await openGroupSettings('Shared labels')
      await screen.findByText('Design')

      const user = userEvent.setup()
      await user.click(screen.getByRole('button', { name: 'Remove Design from group' }))
      await screen.findByText(/from this group\?/)
      await user.click(screen.getByRole('button', { name: 'Cancel' }))

      expect(screen.getByRole('button', { name: 'Remove Design from group' })).toHaveFocus()
    })

    it('cancelling label removal preserves the label in the list', async () => {
      const groupWithLabel: Group = {
        ...fakeGroup,
        shared_labels: [{ id: 1, name: 'Design', color: '#f59e0b' }],
      }
      mockGetGroup.mockResolvedValue(groupWithLabel)
      mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
      mockGetSubgroups.mockResolvedValue([])
      mockGetGroupBoards.mockResolvedValue([])
      renderGroupDetail()

      await openGroupSettings('Shared labels')
      await screen.findByText('Design')

      fireEvent.click(screen.getByRole('button', { name: 'Remove Design from group' }))
      await screen.findByText(/from this group\?/)
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

      // Label should still be visible
      expect(screen.getByText('Design')).toBeInTheDocument()
    })

    it('label removal: Escape cancels the prompt without leaving the page (#1238)', async () => {
      mockGetGroup.mockResolvedValue({ ...fakeGroup, shared_labels: [{ id: 1, name: 'Design', color: '#f59e0b' }] })
      mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
      mockGetSubgroups.mockResolvedValue([])
      mockGetGroupBoards.mockResolvedValue([])
      renderGroupDetail()

      await openGroupSettings('Shared labels')
      await screen.findByText('Design')
      fireEvent.click(screen.getByRole('button', { name: 'Remove Design from group' }))
      expect(screen.getByText(/from this group\?/)).toBeInTheDocument()

      fireEvent.keyDown(document.body, { key: 'Escape' })
      expect(screen.queryByText(/from this group\?/)).not.toBeInTheDocument()
      expect(screen.getByText('Design')).toBeInTheDocument()
    })

    it('member removal: full-sentence Confirm/Cancel prompt, and Escape cancels it without leaving the page (#1238)', async () => {
      const otherUser: User = { ...fakeUser, id: 2, username: 'alice', display_name: 'Alice Smith' }
      mockGetGroup.mockResolvedValue(fakeGroup)
      mockGetGroupMembers.mockResolvedValue([
        { id: 1, user: fakeUser, role: 'admin', joined_at: '' },
        { id: 2, user: otherUser, role: 'member', joined_at: '' },
      ])
      mockGetSubgroups.mockResolvedValue([])
      mockGetGroupBoards.mockResolvedValue([])
      renderGroupDetail()

      await openGroupSettings('Members')
      await screen.findByText('Alice Smith')
      fireEvent.click(screen.getByRole('button', { name: 'Remove Alice Smith from group' }))

      expect(screen.getByText(/from this group\?/).textContent).toBe('Remove Alice Smith from this group? They lose access to its boards.')
      await waitFor(() => expect(announced()).toBe('Remove Alice Smith from this group?'))
      expectNoLiveRegionAncestor(screen.getByRole('group', { name: 'Remove' }))
      expect(screen.getByRole('button', { name: 'Remove' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()

      // Escape dismisses the prompt rather than reaching the page-level navigate(-1)
      fireEvent.keyDown(document.body, { key: 'Escape' })
      expect(screen.queryByText(/from this group\?/)).not.toBeInTheDocument()
      expect(screen.getByText('Alice Smith')).toBeInTheDocument()
    })
  })

  describe('live updates (#753)', () => {
    const existingBoard = {
      id: 1, name: 'Sprint Board', description: '', owner: fakeUser,
      group: 1, group_name: 'Engineering', member_count: 1,
      created_at: '', updated_at: '',
    }

    async function loadGroup() {
      mockGetGroup.mockResolvedValue(fakeGroup)
      mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
      mockGetSubgroups.mockResolvedValue([])
      mockGetGroupBoards.mockResolvedValue([existingBoard])
      renderGroupDetail()
      await screen.findByText('Sprint Board')
    }

    it('appends a new board on board.created and applies the fade-in class', async () => {
      await loadGroup()
      const incoming = { ...existingBoard, id: 2, name: 'Live Board' }
      // act(sync) flushes the state update synchronously, so the row is in the
      // DOM immediately. Using findByText here would poll for up to several
      // hundred ms, during which the component's 200 ms setTimeout can fire and
      // clear animate-fade-in before we assert on it (flaky under CI load).
      act(() => {
        capturedOnEvent?.({ event: 'board.created', data: incoming } as BoardEvent)
      })
      const liveBoard = screen.getByText('Live Board')
      expect(liveBoard).toBeInTheDocument()
      const trigger = liveBoard.closest('[data-board-id]') as HTMLElement
      expect(trigger.closest('li')?.className).toContain('animate-fade-in')
      expect(trigger.closest('li')?.className).toContain('motion-reduce:animate-none')
    })

    it('ignores duplicate board.created for a board already in the list', async () => {
      await loadGroup()
      act(() => {
        capturedOnEvent?.({ event: 'board.created', data: existingBoard } as BoardEvent)
      })
      // Still exactly one row for Sprint Board.
      expect(screen.getAllByText('Sprint Board')).toHaveLength(1)
    })

    it('patches the existing row on board.updated', async () => {
      await loadGroup()
      act(() => {
        capturedOnEvent?.({
          event: 'board.updated',
          data: { ...existingBoard, name: 'Renamed Board' },
        } as BoardEvent)
      })
      expect(await screen.findByText('Renamed Board')).toBeInTheDocument()
      expect(screen.queryByText('Sprint Board')).not.toBeInTheDocument()
    })

    it('board.updated carrying the actor is_starred leaves the local star unchanged (#1559)', async () => {
      mockGetGroup.mockResolvedValue(fakeGroup)
      mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
      mockGetSubgroups.mockResolvedValue([])
      mockGetGroupBoards.mockResolvedValue([{ ...existingBoard, uid: 'board-uid-1', is_starred: false }])
      renderGroupDetail()
      await screen.findByText('Sprint Board')
      const row = () => screen.getByText(/Sprint Board|Renamed By Starrer/).closest('[data-board-id]') as HTMLElement
      expect(row()).toHaveAttribute('data-starred', 'false')
      act(() => {
        capturedOnEvent?.({
          event: 'board.updated',
          data: { ...existingBoard, uid: 'board-uid-1', name: 'Renamed By Starrer', is_starred: true },
        } as BoardEvent)
      })
      expect(await screen.findByText('Renamed By Starrer')).toBeInTheDocument()
      expect(row()).toHaveAttribute('data-starred', 'false')
      // The user's own board.star_changed still updates it.
      act(() => {
        capturedOnEvent?.({
          event: 'board.star_changed',
          data: { uid: 'board-uid-1', user_id: fakeUser.id, is_starred: true },
        } as BoardEvent)
      })
      expect(row()).toHaveAttribute('data-starred', 'true')
    })

    it('board.created with the creator is_starred appends an unstarred row (#1559)', async () => {
      await loadGroup()
      act(() => {
        capturedOnEvent?.({
          event: 'board.created',
          data: { ...existingBoard, id: 3, name: 'Starred By Creator', is_starred: true },
        } as BoardEvent)
      })
      const row = screen.getByText('Starred By Creator').closest('[data-board-id]') as HTMLElement
      expect(row).toHaveAttribute('data-starred', 'false')
    })

    it('board.updated for an unknown board id is a no-op', async () => {
      await loadGroup()
      act(() => {
        capturedOnEvent?.({
          event: 'board.updated',
          data: { ...existingBoard, id: 999, name: 'Ghost' },
        } as BoardEvent)
      })
      expect(screen.queryByText('Ghost')).not.toBeInTheDocument()
      expect(screen.getByText('Sprint Board')).toBeInTheDocument()
    })

    it('removes the row on board.deleted', async () => {
      await loadGroup()
      act(() => {
        capturedOnEvent?.({
          event: 'board.deleted',
          data: { id: 1, board_uid: 'abc' },
        } as BoardEvent)
      })
      await waitFor(() => {
        expect(screen.queryByText('Sprint Board')).not.toBeInTheDocument()
      })
    })

    it('refetches the boards list on reconnect to recover missed events', async () => {
      await loadGroup()
      // A board was created server-side while we were disconnected; the refetch
      // returns the new list.
      const refreshed = [existingBoard, { ...existingBoard, id: 9, name: 'Missed While Offline' }]
      mockGetGroupBoards.mockResolvedValueOnce(refreshed)
      await act(async () => {
        capturedOnReconnected?.()
      })
      expect(await screen.findByText('Missed While Offline')).toBeInTheDocument()
    })

    it('restores focus to the first remaining board after a remote delete', async () => {
      mockGetGroup.mockResolvedValue(fakeGroup)
      mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
      mockGetSubgroups.mockResolvedValue([])
      const boardA = { ...existingBoard, id: 1, name: 'Alpha' }
      const boardB = { ...existingBoard, id: 2, name: 'Bravo' }
      mockGetGroupBoards.mockResolvedValue([boardA, boardB])
      renderGroupDetail()
      const alphaBtn = (await screen.findByText('Alpha')).closest('[data-board-id]') as HTMLElement
      alphaBtn.focus()
      expect(document.activeElement).toBe(alphaBtn)

      // Delete the currently-focused board.
      act(() => {
        capturedOnEvent?.({ event: 'board.deleted', data: { id: 1 } } as BoardEvent)
      })

      await waitFor(() => {
        expect(screen.queryByText('Alpha')).not.toBeInTheDocument()
      })
      // Focus moved to the remaining board (Bravo).
      const bravoBtn = screen.getByText('Bravo').closest('[data-board-id]') as HTMLElement
      expect(document.activeElement).toBe(bravoBtn)
    })

    it('refetches the group on group.updated (#906)', async () => {
      const updatedGroup: Group = { ...fakeGroup, owner: { ...fakeUser, id: 2, username: 'newowner', display_name: 'New Owner' } }
      // First call: initial load; second call: triggered by group.updated event
      mockGetGroup
        .mockResolvedValueOnce(fakeGroup)
        .mockResolvedValueOnce(updatedGroup)
      await loadGroup()

      act(() => {
        capturedOnEvent?.({ event: 'group.updated', data: { id: 1, name: fakeGroup.name, owner: { id: 2, username: 'newowner', display_name: 'New Owner', avatar_url: null } } } as BoardEvent)
      })

      // getGroup must be called a second time — once for initial load, once for the event
      await waitFor(() => {
        expect(mockGetGroup).toHaveBeenCalledTimes(2)
      })
    })

    it('patches is_starred on board.star_changed for the current user (#952)', async () => {
      const boardWithUid = { ...existingBoard, uid: 'board-uid-1', is_starred: false }
      mockGetGroup.mockResolvedValue(fakeGroup)
      mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
      mockGetSubgroups.mockResolvedValue([])
      mockGetGroupBoards.mockResolvedValue([boardWithUid])
      renderGroupDetail()
      await screen.findByText('Sprint Board')

      act(() => {
        capturedOnEvent?.({
          event: 'board.star_changed',
          data: { uid: 'board-uid-1', user_id: fakeUser.id, is_starred: true },
        } as BoardEvent)
      })

      // No refetch — the boards list is patched in place. Star state mutation
      // is not directly visible in this rendering, but the event handler must
      // accept the payload without throwing and without triggering getGroup.
      expect(mockGetGroup).toHaveBeenCalledTimes(1)
    })

    it('ignores board.star_changed for a different user (#952)', async () => {
      const boardWithUid = { ...existingBoard, uid: 'board-uid-1', is_starred: false }
      mockGetGroup.mockResolvedValue(fakeGroup)
      mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
      mockGetSubgroups.mockResolvedValue([])
      mockGetGroupBoards.mockResolvedValue([boardWithUid])
      renderGroupDetail()
      await screen.findByText('Sprint Board')

      // Star event for a different user must not affect local state and must
      // not throw.  Star is per-user; the group channel broadcasts to all
      // group members, so each client filters on user_id === me.
      act(() => {
        capturedOnEvent?.({
          event: 'board.star_changed',
          data: { uid: 'board-uid-1', user_id: 999, is_starred: true },
        } as BoardEvent)
      })

      expect(mockGetGroup).toHaveBeenCalledTimes(1)
    })

    it('removes a subgroup row on group.deleted (#998)', async () => {
      const subgroup = { ...fakeGroup, id: 2, name: 'Sub Team', parent: 1 }
      mockGetGroup.mockResolvedValue(fakeGroup)
      mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
      mockGetSubgroups.mockResolvedValue([subgroup])
      mockGetGroupBoards.mockResolvedValue([existingBoard])
      renderGroupDetail()
      expect(await screen.findByText('Sub Team')).toBeInTheDocument()

      act(() => {
        capturedOnEvent?.({ event: 'group.deleted', data: { id: 2 } } as BoardEvent)
      })

      await waitFor(() => {
        expect(screen.queryByText('Sub Team')).not.toBeInTheDocument()
      })
    })

    it('refetches the shown subgroup boards when a subgroup is deleted (#1742)', async () => {
      const user = userEvent.setup()
      const subgroup = { ...fakeGroup, id: 2, name: 'Sub Team', parent: 1 }
      mockGetGroup.mockResolvedValue(fakeGroup)
      mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
      mockGetSubgroups.mockResolvedValue([subgroup])
      mockGetGroupBoards.mockResolvedValue([])
      mockGetGroupDescendantBoards.mockResolvedValue(page([]))
      renderGroupDetail()
      await screen.findByText('Sub Team')
      await user.click(screen.getByRole('switch'))
      await waitFor(() => expect(mockGetGroupDescendantBoards).toHaveBeenCalledTimes(1))

      act(() => {
        capturedOnEvent?.({ event: 'group.deleted', data: { id: 2 } } as BoardEvent)
      })

      await waitFor(() => expect(mockGetGroupDescendantBoards).toHaveBeenCalledTimes(2))
    })

    it('refetches subgroups on group.created (#998)', async () => {
      await loadGroup()
      act(() => {
        capturedOnEvent?.({ event: 'group.created', data: { id: 3, name: 'New Sub', parent: 1 } } as BoardEvent)
      })
      // getSubgroups: once on initial load, once on the event.
      await waitFor(() => {
        expect(mockGetSubgroups).toHaveBeenCalledTimes(2)
      })
    })

    it('refetches members on member.added and member.updated (#998)', async () => {
      await loadGroup()
      act(() => {
        capturedOnEvent?.({ event: 'member.added', data: { id: 5, user: fakeUser, role: 'member', joined_at: '' } } as BoardEvent)
      })
      await waitFor(() => {
        expect(mockGetGroupMembers).toHaveBeenCalledTimes(2)
      })
      act(() => {
        capturedOnEvent?.({ event: 'member.updated', data: { id: 5, user: fakeUser, role: 'admin', joined_at: '' } } as BoardEvent)
      })
      await waitFor(() => {
        expect(mockGetGroupMembers).toHaveBeenCalledTimes(3)
      })
    })

    it.each(['group.label.created', 'group.label.updated', 'group.label.deleted'])('refetches the group on %s (#998)', async (event) => {
      await loadGroup()
      const before = mockGetGroup.mock.calls.length
      act(() => {
        capturedOnEvent?.({ event, data: { id: 7, name: 'Urgent', color: '#f00' } } as BoardEvent)
      })
      await waitFor(() => {
        expect(mockGetGroup.mock.calls.length).toBe(before + 1)
      })
    })
  })
})

// #1374 — every `navigate(...)` call on this page was wrapped in `void` to
// silence the floating-promise lint rule. These tests exercise the actual
// navigation targets so a future regression (wrong path, wrong args) still
// fails loudly even though the lint rule itself can no longer catch it.
describe('GroupDetail — navigation (#1374)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    capturedOnEvent = null
    capturedOnReconnected = null
    mockGetGroupDescendantBoards.mockResolvedValue(page([]))
    mockStarGroup.mockResolvedValue({})
    mockUnstarGroup.mockResolvedValue({})
  })

  function setupAdmin(overrides: Partial<Group> = {}) {
    mockGetGroup.mockResolvedValue({ ...fakeGroup, can_place_boards: true, ...overrides })
    mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
  }

  it('Escape navigates to / when there is no browser history to go back to', async () => {
    setupAdmin()
    renderGroupDetail()
    // JSDOM has no real history, so history.length === 1 → navigate("/")
    await screen.findByText('New board')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(mockNavigate).toHaveBeenCalledWith('/')
  })

  it('Escape navigates back when browser history has previous entries', async () => {
    setupAdmin()
    const historySpy = vi.spyOn(window.history, 'length', 'get').mockReturnValue(2)
    try {
      renderGroupDetail()
      await screen.findByText('New board')
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(mockNavigate).toHaveBeenCalledWith(-1)
    } finally {
      historySpy.mockRestore()
    }
  })

  it('names the tab after the loaded group (#3382)', async () => {
    renderGroupDetail()
    await screen.findByText('New board')
    await waitFor(() => expect(document.title).toBe('Engineering – Visiban'))
  })

  it('Escape on the closed Section picker does not leave the page (#3456)', async () => {
    setupAdmin()
    renderGroupDetail()
    await openGroupSettings()
    const picker = await screen.findByRole('combobox', { name: 'Section' })
    picker.focus()
    fireEvent.keyDown(picker, { key: 'Escape' })
    expect(mockNavigate).not.toHaveBeenCalled()
  })

  it.each([404, 403])('shows the unavailable page instead of redirecting when the group fails to load with %i (#2041)', async (status) => {
    mockGetGroup.mockRejectedValue({ response: { status } })
    mockGetGroupMembers.mockRejectedValue({ response: { status } })
    mockGetSubgroups.mockRejectedValue({ response: { status } })
    mockGetGroupBoards.mockRejectedValue({ response: { status } })
    renderGroupDetail()
    const h1 = await screen.findByRole('heading', { level: 2, name: "This group isn't available" })
    await waitFor(() => expect(h1).toHaveFocus())
    expect(document.title).toBe('Not available – Visiban')
    expect(screen.getByText(/ask them to add you to the group\./)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Go to Home' })).toHaveAttribute('href', '/')
    expect(screen.queryByText('Failed to load group')).toBeNull()
    expect(mockNavigate).not.toHaveBeenCalledWith('/', { replace: true })
  })

  describe('group lost mid-session (#2041)', () => {
    const gone = { response: { status: 404 } }

    beforeEach(() => {
      mockGroupSocketStatus = 'connected'
    })

    async function loaded() {
      setupAdmin()
      renderGroupDetail()
      await screen.findByText('New board')
    }

    it('re-reads the group when the group socket has failed', async () => {
      setupAdmin()
      mockGroupSocketStatus = 'failed'
      renderGroupDetail()
      await screen.findByText('New board')
      // Initial load + the failed-socket re-read.
      await waitFor(() => expect(mockGetGroup.mock.calls.length).toBeGreaterThanOrEqual(2))
    })

    it('shows the unavailable page when a failed socket finds the group gone', async () => {
      setupAdmin()
      mockGetGroup.mockResolvedValueOnce(fakeGroup).mockRejectedValue(gone)
      mockGroupSocketStatus = 'failed'
      renderGroupDetail()
      expect(await screen.findByRole('heading', { level: 2, name: "This group isn't available" })).toBeInTheDocument()
      expect(mockNavigate).not.toHaveBeenCalledWith('/', { replace: true })
    })

    it('keeps the group when a failed socket re-read still succeeds', async () => {
      setupAdmin()
      mockGroupSocketStatus = 'failed'
      renderGroupDetail()
      await screen.findByText('New board')
      await waitFor(() => expect(mockGetGroup.mock.calls.length).toBeGreaterThanOrEqual(2))
      expect(screen.queryByRole('heading', { name: "This group isn't available" })).toBeNull()
    })

    it('group.deleted for this group re-reads it and shows the unavailable page', async () => {
      await loaded()
      mockGetGroup.mockRejectedValue(gone)
      act(() => { capturedOnEvent?.({ event: 'group.deleted', data: { id: 1 } } as BoardEvent) })
      expect(await screen.findByRole('heading', { level: 2, name: "This group isn't available" })).toBeInTheDocument()
      // A late frame must not put the lost group's name back on the tab (#3382).
      mockGetGroup.mockResolvedValue({ ...fakeGroup, name: 'Renamed' })
      act(() => { capturedOnEvent?.({ event: 'group.updated', data: { ...fakeGroup, name: 'Renamed' } } as unknown as BoardEvent) })
      await act(async () => {})
      expect(document.title).toBe('Not available – Visiban')
    })

    it("does not name the tab after the previous group while the next one loads (#3382)", async () => {
      function Harness() {
        const [go, setGo] = useState(false)
        return (
          <MemoryRouter initialEntries={['/groups/1']}>
            <Routes>
              <Route path="/groups/:id" element={<GroupDetail user={fakeUser} onLogout={vi.fn()} onUserUpdated={vi.fn()} />} />
            </Routes>
            {go && <Navigate to="/groups/2" />}
            <button onClick={() => setGo(true)}>go-to-2</button>
          </MemoryRouter>
        )
      }
      setupAdmin()
      render(<Harness />)
      await screen.findByText('New board')
      await waitFor(() => expect(document.title).toBe('Engineering – Visiban'))
      mockGetGroup.mockImplementation(() => new Promise(() => {}))
      fireEvent.click(screen.getByText('go-to-2'))
      await waitFor(() => expect(document.title).toBe('Group – Visiban'))
    })

    it("the deleter's own session ignores its group.deleted echo and navigates away", async () => {
      await loaded()
      mockDeleteGroup.mockImplementation(async () => {
        // The echo lands before the DELETE response resolves.
        mockGetGroup.mockRejectedValue(gone)
        capturedOnEvent?.({ event: 'group.deleted', data: { id: 1 } } as BoardEvent)
      })
      await openGroupSettings('Danger zone')
      fireEvent.click(await screen.findByRole('button', { name: 'Delete group' }))
      const dialog = await screen.findByRole('dialog')
      fireEvent.change(within(dialog).getByLabelText(/Type the group/), { target: { value: 'Engineering' } })
      fireEvent.click(within(dialog).getByRole('button', { name: 'Delete group' }))
      await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/'))
      await act(async () => {})
      expect(screen.queryByRole('heading', { name: "This group isn't available" })).toBeNull()
    })

    it('a failed own delete re-arms the reload path', async () => {
      await loaded()
      mockDeleteGroup.mockRejectedValueOnce(new Error('boom'))
      await openGroupSettings('Danger zone')
      fireEvent.click(await screen.findByRole('button', { name: 'Delete group' }))
      const dialog = await screen.findByRole('dialog')
      fireEvent.change(within(dialog).getByLabelText(/Type the group/), { target: { value: 'Engineering' } })
      fireEvent.click(within(dialog).getByRole('button', { name: 'Delete group' }))
      await screen.findByText('Failed to delete group. Please try again.')
      mockGetGroup.mockRejectedValue(gone)
      act(() => { capturedOnEvent?.({ event: 'group.deleted', data: { id: 1 } } as BoardEvent) })
      expect(await screen.findByRole('heading', { level: 2, name: "This group isn't available" })).toBeInTheDocument()
    })

    it("does not carry one group's unavailable state into the next group", async () => {
      mockGetGroup.mockRejectedValueOnce(gone)
      mockGetGroupMembers.mockRejectedValue(gone)
      mockGetSubgroups.mockRejectedValue(gone)
      mockGetGroupBoards.mockRejectedValue(gone)
      function Harness() {
        const [go, setGo] = useState(false)
        return (
          <MemoryRouter initialEntries={['/groups/1']}>
            <Routes>
              <Route path="/groups/:id" element={<GroupDetail user={fakeUser} onLogout={vi.fn()} onUserUpdated={vi.fn()} />} />
            </Routes>
            {go && <Navigate to="/groups/2" />}
            <button onClick={() => setGo(true)}>go-to-2</button>
          </MemoryRouter>
        )
      }
      render(<Harness />)
      await screen.findByRole('heading', { name: "This group isn't available" })
      // Group 2 loads slowly and then fails with a 5xx.
      let rejectTwo: (e: unknown) => void = () => {}
      mockGetGroup.mockImplementation(() => new Promise((_, rej) => { rejectTwo = rej }))
      mockGetGroupMembers.mockImplementation(() => new Promise(() => {}))
      mockGetSubgroups.mockImplementation(() => new Promise(() => {}))
      mockGetGroupBoards.mockImplementation(() => new Promise(() => {}))
      fireEvent.click(screen.getByText('go-to-2'))
      await waitFor(() => expect(screen.queryByRole('heading', { name: "This group isn't available" })).toBeNull())
      await act(async () => { rejectTwo(new Error('boom')) })
      expect(await screen.findByText('Failed to load group')).toBeInTheDocument()
    })
  })

  it('navigates to the new board after creating one', async () => {
    setupAdmin()
    mockCreateGroupBoard.mockResolvedValue({
      id: 42, name: 'New Board', description: '', owner: fakeUser,
      group: 1, group_name: 'Engineering', member_count: 1, created_at: '', updated_at: '',
    })
    renderGroupDetail()
    fireEvent.click(await screen.findByText('New board'))
    fireEvent.click(screen.getByText('Confirm create board'))
    await waitFor(() => {
      expect(mockNavigate).toHaveBeenCalledWith('/boards/42')
    })
    // #970: the example cards choice reaches the group's create call too.
    expect(mockCreateGroupBoard).toHaveBeenCalledWith(1, { name: 'New Board', template: 'simple_kanban', swimlane_name: '', example_cards: true })
  })

  it('navigates to the new board after importing one', async () => {
    setupAdmin()
    mockImportBoard.mockResolvedValue({
      id: 55, name: 'Imported Board', description: '', owner: fakeUser,
      group: 1, group_name: 'Engineering', member_count: 1, created_at: '', updated_at: '',
    })
    renderGroupDetail()
    fireEvent.click(await screen.findByText('Import'))
    fireEvent.click(screen.getByText('Confirm import board'))
    await waitFor(() => {
      expect(mockNavigate).toHaveBeenCalledWith('/boards/55')
    })
  })

  // #1526: a warnings-only CSV import summary is still forwarded to the board page.
  it('forwards a warnings-only import summary to the board', async () => {
    setupAdmin()
    const importSummary = {
      options_applied: { labels: true, cards: true, comments: true, checklist: true, history: true },
      skipped: { cards: 0, comments: 0, checklist_items: 0, label_refs: 0, movements: 0, activities: 0 },
      warnings: ["Skipped column 'X': the field name is empty."],
    }
    mockImportBoard.mockResolvedValue({
      id: 59, name: 'Imported Board', description: '', owner: fakeUser,
      group: 1, group_name: 'Engineering', member_count: 1, created_at: '', updated_at: '',
      import_summary: importSummary,
    })
    renderGroupDetail()
    fireEvent.click(await screen.findByText('Import'))
    fireEvent.click(screen.getByText('Confirm import board'))
    await waitFor(() => {
      expect(mockNavigate).toHaveBeenCalledWith('/boards/59', { state: { importSummary } })
    })
  })

  // #2198: a sample's demo1-demo5 assignees never match, so a sample import must
  // not hand the board an unmatched-assignee notice; a user's file still does.
  it.each([
    ['a sample', 0, 'Confirm sample import board'],
    ['a user file', 96, 'Confirm import board'],
  ])('%s import forwards an unmatched-assignee count of %i (#2198)', async (_label, expected, button) => {
    setupAdmin()
    const importSummary = {
      options_applied: { labels: true, cards: true, comments: true, checklist: true, history: true },
      skipped: { cards: 0, comments: 0, checklist_items: 0, label_refs: 0, movements: 0, activities: 0, assignees: 96 },
    }
    mockImportBoard.mockResolvedValue({
      id: 59, name: 'Imported Board', description: '', owner: fakeUser,
      group: 1, group_name: 'Engineering', member_count: 1, created_at: '', updated_at: '',
      import_summary: importSummary,
    })
    renderGroupDetail()
    fireEvent.click(await screen.findByText('Import'))
    fireEvent.click(screen.getByText(button))
    await waitFor(() => expect(mockNavigate.mock.calls.some(([to]) => to === '/boards/59')).toBe(true))
    const [, state] = mockNavigate.mock.calls.find(([to]) => to === '/boards/59') as [string, { state?: { importSummary: typeof importSummary } }?]
    if (expected === 0) expect(state).toBeUndefined()
    else expect(state?.state?.importSummary.skipped.assignees).toBe(expected)
  })

  // #119: a selective import passes its options through with the group id,
  // and hands a non-empty skip summary to the board page.
  it('passes import options through and forwards the skip summary', async () => {
    setupAdmin()
    const importSummary = {
      options_applied: { labels: false, cards: true, comments: true, checklist: true, history: true },
      skipped: { cards: 0, comments: 0, checklist_items: 0, label_refs: 4, movements: 0, activities: 0 },
    }
    mockImportBoard.mockResolvedValue({
      id: 56, name: 'Imported Board', description: '', owner: fakeUser,
      group: 1, group_name: 'Engineering', member_count: 1, created_at: '', updated_at: '',
      import_summary: importSummary,
    })
    renderGroupDetail()
    fireEvent.click(await screen.findByText('Import'))
    fireEvent.click(screen.getByText('Confirm selective import board'))
    await waitFor(() => {
      expect(mockNavigate).toHaveBeenCalledWith('/boards/56', { state: { importSummary } })
    })
    expect(mockImportBoard).toHaveBeenCalledWith(
      expect.any(File), undefined, 1,
      { labels: false, cards: true, comments: true, checklist: true, history: true },
    )
  })

  it('navigates to the new board after a Trello import', async () => {
    setupAdmin()
    renderGroupDetail()
    fireEvent.click(await screen.findByText('Import'))
    fireEvent.click(screen.getByText('Switch to Trello'))
    fireEvent.click(screen.getByText('Confirm trello import'))
    await waitFor(() => {
      expect(mockNavigate).toHaveBeenCalledWith('/boards/77')
    })
  })

  it('navigates to / after deleting the group', async () => {
    setupAdmin()
    mockDeleteGroup.mockResolvedValue(undefined)
    renderGroupDetail()
    await openGroupSettings('Danger zone')
    fireEvent.click(await screen.findByRole('button', { name: 'Delete group' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(/Type the group/), { target: { value: 'Engineering' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete group' }))
    await waitFor(() => {
      expect(mockNavigate).toHaveBeenCalledWith('/')
    })
  })

  it('navigates to the ancestor group when its breadcrumb link is clicked', async () => {
    setupAdmin({ ancestors: [{ id: 10, name: 'RootOrg' }, { id: 11, name: 'PlatformTeam' }] })
    renderGroupDetail()
    const breadcrumbNav = await screen.findByRole('navigation', { name: 'Breadcrumb' })
    expect(within(breadcrumbNav).getByRole('link', { name: 'RootOrg' })).toHaveAttribute('href', '/groups/10')
  })
})

describe('GroupDetail — health status (#1133)', () => {
  const sub: Group = {
    ...fakeGroup, id: 2, name: 'Platform', parent: 1, parent_name: 'Engineering',
    health_status: null, effective_health_status: 'at_risk', health_status_source: { id: 1, name: 'Engineering', changed_at: null },
  }
  const board = {
    id: 5, uid: 'b5', name: 'Roadmap', description: '', owner: fakeUser, group: 1, group_name: 'Engineering',
    member_count: 1, created_at: '', updated_at: '',
    health_status: 'off_track', effective_health_status: 'off_track', health_status_source: null,
  }

  beforeEach(() => {
    vi.clearAllMocks()
    capturedOnEvent = null
    mockGetGroupDescendantBoards.mockResolvedValue(page([]))
    mockGetGroupMembers.mockResolvedValue([{ id: 1, user: fakeUser, role: 'admin', joined_at: '' }])
    mockGetSubgroups.mockResolvedValue([sub])
    mockGetGroupBoards.mockResolvedValue([board])
  })

  it('lists inherited and own statuses on subgroup cards and board rows', async () => {
    mockGetGroup.mockResolvedValue(fakeGroup)
    renderGroupDetail()
    await screen.findByText('Roadmap')
    const subCard = screen.getByText('Platform').closest('button') as HTMLElement
    const subPill = subCard.querySelector('[data-health-status="at_risk"]') as HTMLElement
    expect(subPill).toHaveClass('border-dashed')
    expect(subPill).toHaveTextContent('inherited from Engineering')
    const row = screen.getByText('Roadmap').closest('li') as HTMLElement
    expect(row.querySelector('[data-health-status="off_track"]')).not.toBeNull()
  })

  it('hides listing pills when no status applies', async () => {
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetSubgroups.mockResolvedValue([{ ...sub, effective_health_status: null, health_status_source: null }])
    mockGetGroupBoards.mockResolvedValue([{ ...board, health_status: null, effective_health_status: null }])
    renderGroupDetail(undefined, { ...fakeUser, id: 99 })
    await screen.findByText('Roadmap')
    expect(document.querySelector('[data-health-status]')).toBeNull()
  })

  it('a non-admin sees no header control when nothing is set, and a history trigger when inherited', async () => {
    const member = { ...fakeUser, id: 99 }
    mockGetGroupMembers.mockResolvedValue([{ id: 1, user: member, role: 'member', joined_at: '' }])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    mockGetGroup.mockResolvedValue(fakeGroup)
    const { unmount } = renderGroupDetail(undefined, member)
    await screen.findByRole('heading', { level: 2, name: 'Engineering' })
    expect(screen.queryByRole('button', { name: /Health status/ })).not.toBeInTheDocument()
    expect(document.querySelector('[data-health-status]')).toBeNull()
    unmount()
    mockGetGroup.mockResolvedValue({ ...sub, owner: fakeUser })
    renderGroupDetail(undefined, member)
    await screen.findByRole('heading', { level: 2, name: 'Platform' })
    // A read-only trigger for the history (#2242), never a greyed-out control.
    expect(screen.getByRole('button', { name: /Health status/ })).toHaveAttribute('aria-haspopup', 'dialog')
    expect(screen.getByText('Inherited from Engineering')).toBeInTheDocument()
  })

  it('withholds the control on a navigation-only group', async () => {
    mockGetGroup.mockResolvedValue({ ...fakeGroup, navigation_only: true, effective_health_status: null })
    renderGroupDetail()
    await screen.findByRole('heading', { level: 2, name: 'Engineering' })
    expect(screen.queryByRole('button', { name: /^Health status:/ })).not.toBeInTheDocument()
  })

  it('an admin saves through the health-status action, merges the response and refetches the lists', async () => {
    const user = userEvent.setup()
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockSetGroupHealthStatus.mockResolvedValue({
      ...fakeGroup, health_status: 'off_track', effective_health_status: 'off_track',
      health_status_changed_at: new Date().toISOString(),
      health_status_changed_by: { id: 9, username: 'priya', display_name: 'Priya', avatar_url: '' },
      health_status_note: 'vendor slipped',
    })
    renderGroupDetail()
    await screen.findByText('Roadmap')
    expect(mockGetSubgroups).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: /^Health status: No status/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Health status for Engineering' })
    await user.click(within(dialog).getByRole('radio', { name: /Off track/ }))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(mockSetGroupHealthStatus).toHaveBeenCalledWith(1, { status: 'off_track', note: null }))
    expect(await screen.findByRole('button', { name: /^Health status: Off track/ })).toBeInTheDocument()
    // The caption carries the attribution (#2242).
    expect(screen.getByText('Set just now by Priya')).toHaveAttribute('title', expect.stringMatching(/^Set just now by Priya \(.+\)\. Note: vendor slipped$/))
    mockGetGroupHealthHistory.mockResolvedValue({ results: [], has_more: false })
    await user.click(screen.getByRole('button', { name: /^Health status: Off track/ }))
    const reopened = await screen.findByRole('dialog', { name: 'Health status for Engineering' })
    await user.click(within(reopened).getByRole('button', { name: 'History' }))
    await waitFor(() => expect(mockGetGroupHealthHistory).toHaveBeenCalledWith(1))
    await waitFor(() => expect(mockGetSubgroups).toHaveBeenCalledTimes(2))
    expect(mockGetGroupBoards).toHaveBeenCalledTimes(2)
  })

  it('Confirm status clears the review cue from the response, with no socket event (#2244)', async () => {
    const user = userEvent.setup()
    const DAY = 24 * 60 * 60 * 1000
    const stale = {
      ...fakeGroup, health_status: 'at_risk', effective_health_status: 'at_risk',
      health_status_changed_at: new Date(Date.now() - 18 * DAY).toISOString(),
      health_review_days: 7, health_review_due_at: new Date(Date.now() - 11 * DAY).toISOString(),
    }
    mockGetGroup.mockResolvedValue(stale)
    mockSetGroupHealthStatus.mockResolvedValue({
      ...stale, health_status_changed_at: new Date().toISOString(),
      health_review_due_at: new Date(Date.now() + 7 * DAY).toISOString(),
    })
    renderGroupDetail()
    await screen.findByText('Roadmap')
    expect(document.querySelector('[data-health-review-cue]')).not.toBeNull()
    await user.click(screen.getByRole('button', { name: /^Health status: At risk/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Health status for Engineering' })
    await user.click(within(dialog).getByRole('button', { name: 'Confirm status' }))
    await waitFor(() => expect(mockSetGroupHealthStatus).toHaveBeenCalledWith(1, { status: 'at_risk', note: null }))
    await waitFor(() => expect(document.querySelector('[data-health-review-cue]')).toBeNull())
  })

  it('group.updated refetches subgroups, boards and the shown subgroup boards', async () => {
    const user = userEvent.setup()
    mockGetGroup.mockResolvedValue(fakeGroup)
    renderGroupDetail()
    await screen.findByText('Roadmap')
    await user.click(screen.getByRole('switch'))
    await waitFor(() => expect(mockGetGroupDescendantBoards).toHaveBeenCalledTimes(1))
    mockGetSubgroups.mockResolvedValue([{ ...sub, effective_health_status: 'on_track' }])
    act(() => {
      capturedOnEvent?.({ event: 'group.updated', data: { id: 1 } } as BoardEvent)
    })
    await waitFor(() => expect(mockGetSubgroups).toHaveBeenCalledTimes(2))
    expect(mockGetGroupBoards).toHaveBeenCalledTimes(2)
    expect(mockGetGroupDescendantBoards).toHaveBeenCalledTimes(2)
    const subCard = screen.getByText('Platform').closest('button') as HTMLElement
    await waitFor(() => expect(subCard.querySelector('[data-health-status="on_track"]')).not.toBeNull())
  })

  it('opens an own board and a subgroup board from their rows (#2883)', async () => {
    const user = userEvent.setup()
    const own = { ...board, id: 41, name: 'Own row' }
    const nested = { ...board, id: 42, name: 'Nested row', group: 2, group_name: 'Platform', group_detail: { ancestors: [] } }
    mockGetGroupBoards.mockResolvedValue([own])
    mockGetGroupDescendantBoards.mockResolvedValue({ count: 1, offset: 0, page_size: 50, results: [nested] })
    mockGetGroup.mockResolvedValue(fakeGroup)
    renderGroupDetail()
    await user.click((await screen.findByText('Own row')).closest('[data-board-id]') as HTMLElement)
    expect(mockNavigate).toHaveBeenLastCalledWith('/boards/41')
    await user.click(screen.getByRole('switch'))
    await user.click((await screen.findByText('Nested row')).closest('[data-subgroup-board-id]') as HTMLElement)
    expect(mockNavigate).toHaveBeenLastCalledWith('/boards/42')
  })
})

// #3471: a picked new owner who leaves the group while the form is open counts as not picked.
describe('GroupDetail ownership transfer, stale pick (#3471)', () => {
  it('turns Transfer off again when the picked admin leaves', async () => {
    const admin = (id: number, name: string) => ({ id, user: { ...fakeUser, id, username: name, display_name: name }, role: 'admin', joined_at: '' })
    const me = { id: 1, user: fakeUser, role: 'admin', joined_at: '' }
    mockGetGroup.mockResolvedValue(fakeGroup)
    mockGetGroupMembers.mockResolvedValue([me, admin(2, 'Ana'), admin(3, 'Bo')])
    mockGetSubgroups.mockResolvedValue([])
    mockGetGroupBoards.mockResolvedValue([])
    renderGroupDetail()
    await openGroupSettings('Danger zone')
    await userEvent.click(await screen.findByRole('button', { name: 'Transfer ownership' }))
    const panel = screen.getByRole('group', { name: 'Transfer ownership details' })
    const owner = within(panel).getByRole('combobox')
    pickOption(owner, 'Ana')
    await userEvent.type(within(panel).getByRole('textbox'), 'Engineering')
    const submit = within(panel).getByRole('button', { name: 'Transfer ownership' })
    expect(submit).not.toHaveAttribute('aria-disabled')
    mockGetGroupMembers.mockResolvedValue([me, admin(3, 'Bo')])
    act(() => { capturedOnEvent?.({ event: 'member.removed', data: { user_id: 2 } } as BoardEvent) })
    await waitFor(() => expect(owner).toHaveTextContent('Select an admin…'))
    expect(submit).toHaveAttribute('aria-disabled', 'true')
    await userEvent.click(submit)
    expect(vi.mocked(transferGroupOwnership)).not.toHaveBeenCalled()
    vi.mocked(transferGroupOwnership).mockResolvedValue(fakeGroup)
    pickOption(owner, 'Bo')
    await userEvent.click(submit)
    expect(vi.mocked(transferGroupOwnership)).toHaveBeenCalledWith(1, 3, 'Engineering')
  })
})
