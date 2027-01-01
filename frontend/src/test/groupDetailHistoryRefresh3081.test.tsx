import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import GroupDetail from '../pages/GroupDetail'
import { ShellNavDataContext, EMPTY_SHELL_NAV_DATA } from '../contexts/ShellNavContext'
import type { Group, GroupMembership, User } from '../types'

// #3081: an open History tab refetches on the frames that can add a row to it (group.updated
// after a move to, from or of this group; member.* after a role change), and group.updated
// refetches the subgroups, whose rows carry the "Custom (+N direct)" count. The tab is stubbed
// to print the reload signal GroupDetail passes it; the socket mock captures the page's handler.

const sock = vi.hoisted(() => ({ onEvent: null as null | ((e: { event: string; data: unknown }) => void) }))
vi.mock('../components/Group/History/GroupHistoryTab', () => ({
  default: ({ reloadSignal }: { reloadSignal?: number }) => <p data-testid="history-signal">{String(reloadSignal)}</p>,
}))
vi.mock('../components/Group/MoveGroupDialog', () => ({
  default: ({ initialTarget }: { initialTarget?: number | null }) => (
    <div data-testid="move-dialog">{initialTarget === undefined ? 'picker' : `target:${String(initialTarget)}`}</div>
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
  useGroupSocket: (_id: number | null, onEvent: (e: { event: string; data: unknown }) => void) => {
    sock.onEvent = onEvent
    return { connected: true, status: 'connected', lastEventAt: null, reconnectAttempt: 0 }
  },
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

import { getGroup, getGroupMembers, getGroupMembersPaged, getSubgroups, getGroupBoards } from '../api/groups'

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

function renderHistory(parent: Group, user: User = ada) {
  vi.mocked(getGroup).mockResolvedValue(mkGroup({}))
  const rows = [{ id: 1, user: ada, role: 'admin', joined_at: '' }] as unknown as GroupMembership[]
  vi.mocked(getGroupMembers).mockResolvedValue(rows)
  vi.mocked(getGroupMembersPaged).mockResolvedValue({ count: 1, offset: 0, page_size: 50, results: rows } as never)
  vi.mocked(getSubgroups).mockResolvedValue([])
  vi.mocked(getGroupBoards).mockResolvedValue([])
  const shell = { ...EMPTY_SHELL_NAV_DATA, groups: [parent], addBoard: vi.fn(), removeBoard: vi.fn(), addGroup: vi.fn(), removeGroup: vi.fn() }
  return render(
    <ShellNavDataContext.Provider value={shell}>
      <MemoryRouter initialEntries={['/groups/1?tab=history']}>
        <Routes>
          <Route path="/groups/:id" element={<GroupDetail user={user} onLogout={vi.fn()} onUserUpdated={vi.fn()} />} />
        </Routes>
      </MemoryRouter>
    </ShellNavDataContext.Provider>,
  )
}

describe('GroupDetail History and subgroup refresh (#3081)', () => {
  beforeEach(() => { vi.clearAllMocks() })

  const frame = (event: string, data: unknown = { id: 2 }) => act(() => { sock.onEvent?.({ event, data }) })

  it('bumps the History reload signal on group.updated and member.*, and refetches subgroups on group.updated', async () => {
    renderHistory(mkGroup({ id: 2, name: 'Platform', parent: null }))
    expect(await screen.findByTestId('history-signal')).toHaveTextContent('0')
    const subgroupReads = vi.mocked(getSubgroups).mock.calls.length
    frame('group.updated', { id: 3 })
    expect(screen.getByTestId('history-signal')).toHaveTextContent('1')
    expect(vi.mocked(getSubgroups).mock.calls.length).toBeGreaterThan(subgroupReads)
    frame('member.updated', { id: 1 })
    expect(screen.getByTestId('history-signal')).toHaveTextContent('2')
    frame('member.added', { id: 1 })
    frame('member.removed', { id: 1 })
    expect(screen.getByTestId('history-signal')).toHaveTextContent('4')
  })

  it('leaves the History signal alone on frames that add no History row', async () => {
    renderHistory(mkGroup({ id: 2, name: 'Platform', parent: null }))
    expect(await screen.findByTestId('history-signal')).toHaveTextContent('0')
    frame('board.updated', { id: 9 })
    frame('invite_link.created', { id: 4 })
    frame('group.label.created', { id: 2 })
    expect(screen.getByTestId('history-signal')).toHaveTextContent('0')
  })
})
