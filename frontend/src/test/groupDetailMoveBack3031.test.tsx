import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import GroupDetail from '../pages/GroupDetail'
import { ToastProvider } from '../contexts/ToastContext'
import { ShellNavDataContext, EMPTY_SHELL_NAV_DATA, type ShellNavData } from '../contexts/ShellNavContext'
import type { Board, Group, GroupHistoryEntry, GroupMembership, User } from '../types'

// #3031: GroupDetail offers History's Move back… only to someone who may move the group
// (docs/features/groups.md), and never preselects Top level for a from-parent the viewer
// can't see. GroupHistoryTab and MoveGroupDialog are stubbed to expose the wiring.

const hist = vi.hoisted(() => ({ entry: null as unknown }))
vi.mock('../components/Group/History/GroupHistoryTab', () => ({
  default: ({ onMoveBack }: { onMoveBack?: (e: unknown) => void }) => (
    onMoveBack ? <button onClick={() => onMoveBack(hist.entry)}>Move back…</button> : <p>No move back</p>
  ),
}))
vi.mock('../components/Group/MoveGroupDialog', () => ({
  default: ({ initialTarget, onMoved }: { initialTarget?: number | null; onMoved: (r: unknown, parentName: string, canUndo: boolean) => void }) => (
    <div data-testid="move-dialog">
      {initialTarget === undefined ? 'picker' : `target:${String(initialTarget)}`}
      <button onClick={() => onMoved({ group: { id: 1, name: 'Engineering', parent: null }, history_entry_id: 9 }, 'Top level', true)}>Confirm move</button>
    </div>
  ),
}))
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
  getGroup: vi.fn(), getGroupMembers: vi.fn(), getGroupMembersPaged: vi.fn(), getSubgroups: vi.fn(), getGroupBoards: vi.fn(),
  getGroupDescendantBoardsPaged: vi.fn().mockResolvedValue({ count: 0, offset: 0, page_size: 50, results: [] }),
  createGroupBoard: vi.fn(), removeGroupMember: vi.fn(), updateGroupMemberRole: vi.fn(), updateGroup: vi.fn(),
  setGroupHealthStatus: vi.fn(), getGroupHealthHistory: vi.fn(), deleteGroup: vi.fn(),
  listInviteLinks: vi.fn().mockResolvedValue([]), createInviteLink: vi.fn(), revokeInviteLink: vi.fn(),
  listAllGroups: vi.fn().mockResolvedValue([]), transferGroupOwnership: vi.fn(), starGroup: vi.fn().mockResolvedValue({}), unstarGroup: vi.fn().mockResolvedValue({}),
  createGroupLabel: vi.fn(), deleteGroupLabel: vi.fn(), updateGroupBoardDefaults: vi.fn(),
}))
vi.mock('../api/boards', () => ({ importBoard: vi.fn(), deleteBoard: vi.fn().mockResolvedValue(undefined), moveBoardToGroup: vi.fn(), getBoard: vi.fn() }))
vi.mock('../api/notifications', () => ({
  getUnreadCount: vi.fn().mockResolvedValue(0), listNotifications: vi.fn().mockResolvedValue([]), markAllRead: vi.fn(), markRead: vi.fn(),
}))
vi.mock('../api/auth', () => ({
  getVersion: vi.fn().mockResolvedValue('0.3.0'),
  getSiteConfig: vi.fn().mockResolvedValue({ registration_open: true, registration_mode: 'open', demo_mode: false, demo_login: null, invite_email_available: false }),
}))

import { getGroup, getGroupMembers, getGroupMembersPaged, getSubgroups, getGroupBoards, deleteGroup } from '../api/groups'
import { getBoard, moveBoardToGroup } from '../api/boards'

const mkUser = (id: number, name: string, over: Partial<User> = {}): User => ({
  id, username: name.toLowerCase(), email: `${name}@example.com`, first_name: name, last_name: '', avatar_url: '',
  display_name: name, is_site_admin: false, must_change_password: false, must_change_username: false, ...over,
})
const ada = mkUser(1, 'Ada')

const mkGroup = (over: Partial<Group>) => ({
  health_status: null, effective_health_status: null, health_status_source: null, health_status_changed_at: null,
  health_status_changed_by: null, health_status_note: null, health_review_days: null, health_review_due_at: null,
  id: 1, name: 'Engineering', description: '', owner: mkUser(9, 'Owen'), parent: 2, parent_name: 'Platform',
  member_count: 1, board_count: 0, subgroup_count: 0, created_at: '', default_board_member_role: 'member',
  allowed_priorities: [], shared_labels: [], is_starred: false, navigation_only: false, can_place_boards: true,
  current_user_role: 'admin', ...over,
}) as unknown as Group

const moveEntry = (fromParent: GroupHistoryEntry['from_parent']) => ({
  id: 4, event: 'group.moved', created_at: '', source: 'api', actor: null,
  group: { id: 1, name: 'Engineering', visible: true }, from_parent: fromParent,
  to_parent: { id: 2, name: 'Platform', visible: true }, subject_user: null, from_role: null, to_role: null,
  undone_at: null, undo_deadline: null,
}) as unknown as GroupHistoryEntry

function renderHistory(parent: Group | Group[], user: User = ada, query = 'tab=history', over: Partial<Group> = {}, shellOver: Partial<ShellNavData> = {}, boards: Board[] = []) {
  vi.mocked(getGroup).mockResolvedValue(mkGroup(over))
  const rows = [{ id: 1, user: ada, role: 'admin', joined_at: '' }] as unknown as GroupMembership[]
  vi.mocked(getGroupMembers).mockResolvedValue(rows)
  vi.mocked(getGroupMembersPaged).mockResolvedValue({ count: 1, offset: 0, page_size: 50, results: rows } as never)
  vi.mocked(getSubgroups).mockResolvedValue([])
  vi.mocked(getGroupBoards).mockResolvedValue(boards)
  const shell = { ...EMPTY_SHELL_NAV_DATA, groups: [parent].flat(), addBoard: vi.fn(), removeBoard: vi.fn(), addGroup: vi.fn(), removeGroup: vi.fn(), ...shellOver }
  return render(
    <ShellNavDataContext.Provider value={shell}>
      <ToastProvider>
        <MemoryRouter initialEntries={[`/groups/1?${query}`]}>
          <Routes>
            <Route path="/groups/:id" element={<GroupDetail user={user} onLogout={vi.fn()} onUserUpdated={vi.fn()} />} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </ShellNavDataContext.Provider>,
  )
}

describe('GroupDetail Move back… wiring (#3031)', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('leaves the page after a move back that ends the mover’s access (#3605)', async () => {
    hist.entry = moveEntry(null)
    const removeGroup = vi.fn()
    renderHistory(mkGroup({ id: 2, name: 'Platform', parent: null }), ada, 'tab=history', {}, { removeGroup })
    fireEvent.click(await screen.findByRole('button', { name: 'Move back…' }))
    vi.mocked(getGroup).mockRejectedValue(Object.assign(new Error('404'), { isAxiosError: true, response: { status: 404 } }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm move' }))
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/groups', { replace: true }))
    expect(removeGroup).toHaveBeenCalledWith(1)
    expect(screen.getAllByText('Moved to Top level. You no longer have access to this group.').length).toBeGreaterThan(0)
  })

  it('stays on the page after a move back the mover keeps access through (#3605)', async () => {
    hist.entry = moveEntry(null)
    renderHistory(mkGroup({ id: 2, name: 'Platform', parent: null }))
    fireEvent.click(await screen.findByRole('button', { name: 'Move back…' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm move' }))
    expect(await screen.findByRole('button', { name: /Undo/ })).toBeInTheDocument()
    expect(mockNavigate).not.toHaveBeenCalledWith('/groups', { replace: true })
  })

  it('offers no Move back… to a group admin who does not administer the parent chain', async () => {
    renderHistory(mkGroup({ id: 2, name: 'Platform', parent: null, can_place_boards: false, current_user_role: null }))
    expect(await screen.findByText('No move back')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Move back…' })).not.toBeInTheDocument()
  })

  it('offers Move back… to a parent-chain admin, preselecting a visible from-parent', async () => {
    hist.entry = moveEntry({ id: 5, name: 'Infra', visible: true })
    renderHistory(mkGroup({ id: 2, name: 'Platform', parent: null }))
    fireEvent.click(await screen.findByRole('button', { name: 'Move back…' }))
    expect(screen.getByTestId('move-dialog')).toHaveTextContent('target:5')
  })

  it('opens the picker, never Top level, when the from-parent is not visible', async () => {
    hist.entry = moveEntry({ id: null, name: null, visible: false })
    renderHistory(mkGroup({ id: 2, name: 'Platform', parent: null }))
    fireEvent.click(await screen.findByRole('button', { name: 'Move back…' }))
    expect(screen.getByTestId('move-dialog')).toHaveTextContent('picker')
  })

  it('preselects Top level only when the group really came from top level', async () => {
    hist.entry = moveEntry(null)
    renderHistory(mkGroup({ id: 2, name: 'Platform', parent: null }))
    fireEvent.click(await screen.findByRole('button', { name: 'Move back…' }))
    expect(screen.getByTestId('move-dialog')).toHaveTextContent('target:null')
  })

  it('an all-content admin may move back without a parent-chain role', async () => {
    hist.entry = moveEntry({ id: 5, name: 'Infra', visible: true })
    renderHistory(mkGroup({ id: 2, name: 'Platform', parent: null, can_place_boards: false, current_user_role: null }),
      mkUser(1, 'Ada', { is_site_admin: true, can_access_all_content: true }))
    expect(await screen.findByRole('button', { name: 'Move back…' })).toBeInTheDocument()
  })

  it('is_site_admin alone (without can_access_all_content) does not grant Move back…', async () => {
    hist.entry = moveEntry({ id: 5, name: 'Infra', visible: true })
    renderHistory(mkGroup({ id: 2, name: 'Platform', parent: null, can_place_boards: false, current_user_role: null }),
      mkUser(1, 'Ada', { is_site_admin: true, can_access_all_content: false }))
    expect(await screen.findByText('No move back')).toBeInTheDocument()
  })
})

describe('GroupDetail Delete group on a subgroup (#3605)', () => {
  beforeEach(() => { vi.clearAllMocks() })
  const danger = 'tab=settings&section=danger-zone'
  const parent = (over: Partial<Group>) => mkGroup({ id: 2, name: 'Platform', parent: null, current_user_role: null, ...over })

  it('shows an owner with no admin role above why there is no Delete group', async () => {
    renderHistory(parent({ can_place_boards: false }), ada, danger, { owner: ada })
    expect(await screen.findByText('You own this subgroup, but deleting it also needs admin on a group above it.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete group' })).not.toBeInTheDocument()
  })

  it('names the top-level group whose admins decide while the subgroup holds boards', async () => {
    renderHistory([parent({ can_place_boards: true, parent: 3 }), parent({ id: 3, name: 'Company', can_place_boards: false })], ada, danger, { owner: ada, board_count: 2 })
    expect(await screen.findByText('You own this subgroup, but it or one of its subgroups holds boards, so deleting it also needs admin on Company. You can move the boards to a group above it first.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete group' })).not.toBeInTheDocument()
  })

  it('offers it to an owner who is an admin above', async () => {
    renderHistory(parent({ can_place_boards: true }), ada, danger, { owner: ada })
    expect(await screen.findByRole('button', { name: 'Delete group' })).toBeInTheDocument()
  })

  it('shows neither the button nor a reason while the groups above are loading', async () => {
    renderHistory([], ada, danger, { owner: ada }, { loading: true })
    expect(await screen.findByText('Checking whether you can delete this group…')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete group' })).not.toBeInTheDocument()
  })

  it('shows the reason the server gives for a refusal', async () => {
    const detail = 'You must also be an admin of a group above this subgroup to delete it.'
    vi.mocked(deleteGroup).mockRejectedValue({ response: { status: 403, data: { detail } } })
    const actor = userEvent.setup()
    // The parent is not in the nav list, so the server decides.
    renderHistory(parent({ id: 7 }), ada, danger, { owner: ada })
    await actor.click(await screen.findByRole('button', { name: 'Delete group' }))
    const dialog = await screen.findByRole('dialog')
    await actor.type(within(dialog).getByRole('textbox'), 'Engineering')
    await actor.click(within(dialog).getByRole('button', { name: 'Delete group' }))
    expect(await screen.findByText(detail)).toHaveAttribute('role', 'status')
  })
})

describe('GroupDetail after a board moves to Personal (#3605)', () => {
  beforeEach(() => { vi.clearAllMocks() })
  const gone = 'Moved to Personal. You no longer have access to this board.'
  const board = (ownerId: number) => ({
    id: 40, name: 'Roadmap', description: '', owner: mkUser(ownerId, 'Owen'), group: 1, group_name: 'Engineering',
    member_count: 1, card_count: 0, archived_card_count: 0, created_at: '', updated_at: '',
  }) as unknown as Board

  it.each([
    ['drops it from the shell lists and says so when it is no longer found', 9, 404, true],
    ['keeps it when it can still be read', 9, null, false],
    ['keeps it when the check fails for another reason', 9, 500, false],
    ['does not check a board the mover owns', 1, 404, false],
  ])('%s', async (_name, ownerId, status, dropped) => {
    const removeBoard = vi.fn()
    const moved = { ...board(ownerId), group: null, group_name: null }
    vi.mocked(moveBoardToGroup).mockResolvedValue(moved as never)
    if (status === null) vi.mocked(getBoard).mockResolvedValue(moved as never)
    else vi.mocked(getBoard).mockRejectedValue(Object.assign(new Error('x'), { isAxiosError: true, response: { status } }))
    const actor = userEvent.setup()
    renderHistory(mkGroup({ id: 2, name: 'Platform', parent: null }), ada, '', {}, { removeBoard }, [board(ownerId)])
    await actor.click(await screen.findByRole('button', { name: 'More actions for Roadmap' }))
    await actor.click(await screen.findByRole('menuitem', { name: 'Move to another group' }))
    await actor.click(await screen.findByRole('radio', { name: /Personal/ }))
    await actor.click(screen.getByRole('button', { name: 'Move' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    // The row that opened the dialog is gone; focus is on the group's heading, not <body>.
    await waitFor(() => expect(screen.getByRole('heading', { level: 2, name: /Engineering/ })).toHaveFocus())
    expect(screen.queryByRole('button', { name: 'More actions for Roadmap' })).not.toBeInTheDocument()
    if (dropped) {
      expect((await screen.findAllByText(gone)).length).toBeGreaterThan(0)
      expect(removeBoard).toHaveBeenCalledWith(40)
    } else {
      if (ownerId === 1) expect(getBoard).not.toHaveBeenCalled()
      else await waitFor(() => expect(getBoard).toHaveBeenCalledWith(40))
      expect(removeBoard).not.toHaveBeenCalled()
      expect(screen.queryByText(gone)).not.toBeInTheDocument()
    }
  })
})
