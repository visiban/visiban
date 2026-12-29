import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import GroupsPage from '../pages/GroupsPage'
import { ToastProvider } from '../contexts/ToastContext'
import { ShellNavDataContext, EMPTY_SHELL_NAV_DATA, type ShellNavData } from '../contexts/ShellNavContext'
import { getGroup } from '../api/groups'
import type { Group, User } from '../types'

// #3605: after a move to Top level, a group the mover can no longer open leaves
// the group list with its subgroups and a toast says so.

let moved: Group
vi.mock('../components/Layout/Navbar', () => ({ default: () => null }))
vi.mock('../hooks/useGroupSocket', () => ({ useGroupSocket: () => ({ connected: true, status: 'connected', lastEventAt: null, reconnectAttempt: 0 }) }))
vi.mock('../api/groups', () => ({ getGroup: vi.fn(), getGroupBoards: vi.fn().mockResolvedValue([]), starGroup: vi.fn(), unstarGroup: vi.fn() }))
vi.mock('../components/Group/MoveGroupDialog', () => ({
  default: ({ onMoved }: { onMoved: (r: unknown, parentName: string, canUndo: boolean) => void }) => (
    <button onClick={() => onMoved({ group: moved, history_entry_id: 9 }, 'Top level', false)}>Confirm move</button>
  ),
}))

function g(id: number, name: string, parent: number | null, extra: Partial<Group> = {}): Group {
  return {
    id, name, parent, parent_name: null, description: '', member_count: 1, member_preview: [], board_count: 0, subgroup_count: 0,
    is_starred: false, navigation_only: false, can_place_boards: true, health_status: null, effective_health_status: null,
    health_status_source: null, health_status_changed_at: null, current_user_role: 'admin', current_user_role_source: null, ...extra,
  } as unknown as Group
}
const TREE = [g(1, 'Acme', null, { subgroup_count: 1 }), g(2, 'Infra', 1), g(3, 'Network', 2)]
const user = { id: 7, is_site_admin: false } as unknown as User

async function moveFirstGroup(result: Group) {
  moved = result
  const removeGroup = vi.fn<(id: number) => void>()
  const shell: ShellNavData = { ...EMPTY_SHELL_NAV_DATA, groups: TREE, addGroup: vi.fn(), removeGroup }
  render(
    <ShellNavDataContext.Provider value={shell}>
      <ToastProvider>
        <MemoryRouter initialEntries={['/groups']}>
          <GroupsPage user={user} onLogout={() => {}} onUserUpdated={() => {}} />
        </MemoryRouter>
      </ToastProvider>
    </ShellNavDataContext.Provider>,
  )
  fireEvent.click(await screen.findByRole('button', { name: 'Move…' }))
  fireEvent.click(screen.getByRole('button', { name: 'Confirm move' }))
  return removeGroup
}

const httpError = (status: number) => Object.assign(new Error(String(status)), { isAxiosError: true, response: { status } })

describe('group move that ends the mover’s access (#3605)', () => {
  beforeEach(() => { localStorage.clear(); vi.mocked(getGroup).mockReset() })

  it('removes the group and its subgroups and says access ended', async () => {
    vi.mocked(getGroup).mockRejectedValue(httpError(404))
    const removeGroup = await moveFirstGroup(g(2, 'Infra', null))
    expect((await screen.findAllByText('Moved to Top level. You no longer have access to this group.')).length).toBeGreaterThan(0)
    expect(removeGroup.mock.calls.map(([id]) => id)).toEqual([2, 3])
  })

  it('keeps a group the mover can still open', async () => {
    vi.mocked(getGroup).mockResolvedValue(g(2, 'Infra', null))
    const removeGroup = await moveFirstGroup(g(2, 'Infra', null))
    await waitFor(() => expect(getGroup).toHaveBeenCalledWith(2))
    expect(removeGroup).not.toHaveBeenCalled()
  })

  it('keeps the group when the re-read fails for another reason', async () => {
    vi.mocked(getGroup).mockRejectedValue(httpError(500))
    const removeGroup = await moveFirstGroup(g(2, 'Infra', null))
    await waitFor(() => expect(getGroup).toHaveBeenCalledWith(2))
    expect(removeGroup).not.toHaveBeenCalled()
  })

  it('does not re-read after a move under another group', async () => {
    const removeGroup = await moveFirstGroup(g(2, 'Infra', 1))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Confirm move' })).not.toBeInTheDocument())
    expect(getGroup).not.toHaveBeenCalled()
    expect(removeGroup).not.toHaveBeenCalled()
  })
})
