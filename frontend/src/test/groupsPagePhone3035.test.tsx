import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom'
import type { Group, User } from '../types'
import { ShellNavDataContext, EMPTY_SHELL_NAV_DATA, type ShellNavData } from '../contexts/ShellNavContext'

vi.mock('../components/Layout/Navbar', () => ({ default: () => <header data-testid="navbar" /> }))
vi.mock('../components/Group/CreateGroupModal', () => ({
  default: ({ parentGroup, onClose }: { parentGroup?: Group; onClose: () => void }) => (
    <div role="dialog" aria-modal="true">Create under {parentGroup?.name ?? 'root'}<button onClick={onClose}>close</button></div>
  ),
}))
let socketGroupId: number | null = null
vi.mock('../hooks/useGroupSocket', () => ({ useGroupSocket: (id: number | null) => { socketGroupId = id; return { connected: true, status: 'open', lastEventAt: null, reconnectAttempt: 0 } } }))
vi.mock('../api/groups', () => ({
  getGroup: vi.fn(), getGroupBoards: vi.fn().mockResolvedValue([]), starGroup: vi.fn().mockResolvedValue(undefined), unstarGroup: vi.fn().mockResolvedValue(undefined),
}))
let phone = false
vi.mock('../hooks/useIsPhoneViewport', () => ({ useIsPhoneViewport: () => phone, useIsStackedRail: () => false }))

import GroupsPage from '../pages/GroupsPage'

function g(id: number, name: string, parent: number | null, extra: Partial<Group> = {}): Group {
  return {
    id, name, parent, parent_name: null, description: '', member_count: 3, member_preview: [], board_count: 1, subgroup_count: 0,
    is_starred: false, navigation_only: false, can_place_boards: false, health_status: null, effective_health_status: null,
    health_status_source: null, health_status_changed_at: null, current_user_role: 'member', current_user_role_source: null, ...extra,
  } as unknown as Group
}
const ADMIN_TREE = [
  g(1, 'Acme Corp', null, { subgroup_count: 1, can_place_boards: true, current_user_role: 'admin' }),
  g(2, 'Engineering', 1, { subgroup_count: 1, can_place_boards: true, current_user_role: 'admin' }),
  g(3, 'Backend', 2, { can_place_boards: true, current_user_role: 'admin' }),
  g(4, 'Northwind', null, { navigation_only: true, subgroup_count: 1 }),
  g(5, 'Joint delivery', 4),
]
const READ_ONLY = [g(1, 'Acme Corp', null, { subgroup_count: 1 }), g(2, 'Engineering', 1)]
const user = { id: 7, username: 'kelly', is_site_admin: false } as unknown as User

function Where() { const l = useLocation(); return <output data-testid="where">{l.pathname + l.search}</output> }

function renderPage(over: Partial<ShellNavData> = {}, entry = '/groups') {
  const value: ShellNavData = { ...EMPTY_SHELL_NAV_DATA, groups: ADMIN_TREE, addGroup: vi.fn(), removeGroup: vi.fn(), ...over }
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <ShellNavDataContext.Provider value={value}>
        <Where />
        <Routes>
          <Route path="/groups" element={<GroupsPage user={user} onLogout={() => {}} onUserUpdated={() => {}} />} />
          <Route path="/groups/:id" element={<p>group page</p>} />
          <Route path="/" element={<p>home page</p>} />
        </Routes>
      </ShellNavDataContext.Provider>
    </MemoryRouter>,
  )
}

describe('Groups page selection and loading (#3035)', () => {
  beforeEach(() => { phone = false; socketGroupId = null })

  it('hides the filter chips while loading so "All 0" never reads as no groups', () => {
    renderPage({ groups: [], loading: true })
    expect(screen.queryByRole('button', { name: /All/ })).toBeNull()
    expect(screen.queryByText(/Starred/)).toBeNull()
  })

  it('phone: the socket follows the drill-down, not the hidden wide tree', () => {
    phone = true
    renderPage({}, '/groups')
    expect(socketGroupId).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open subgroups of Acme Corp' }))
    expect(socketGroupId).toBe(1)
    fireEvent.click(screen.getByRole('button', { name: 'Open subgroups of Engineering' }))
    expect(socketGroupId).toBe(2)
  })

  it('phone: n opens a subgroup under the level, and a top-level group at the root', () => {
    phone = true
    renderPage({}, '/groups?in=2')
    fireEvent.keyDown(document.body, { key: 'n' })
    expect(screen.getByRole('dialog')).toHaveTextContent('Create under Engineering')
  })

  it('phone: n at the root starts a top-level group, never a subgroup of an invisible row', () => {
    phone = true
    renderPage({}, '/groups')
    fireEvent.keyDown(document.body, { key: 'n' })
    expect(screen.getByRole('dialog')).toHaveTextContent('Create under root')
  })

  it('phone: n does nothing at a level the viewer cannot add to', () => {
    phone = true
    renderPage({ groups: READ_ONLY }, '/groups?in=1')
    fireEvent.keyDown(document.body, { key: 'n' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('wide: the first row stays selected and drives the socket', () => {
    renderPage()
    expect(socketGroupId).toBe(1)
  })
})
