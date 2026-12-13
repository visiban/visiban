import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, within, act, cleanup } from '@testing-library/react'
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

  it('keeps the filter chips while loading, without counts, and the search usable', () => {
    renderPage({ groups: [], loading: true })
    expect(screen.getByRole('button', { name: 'All' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Starred' })).toBeInTheDocument()
    expect(screen.queryByText('0')).toBeNull()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search groups' }), { target: { value: 'eng' } })
    expect(screen.getByRole('searchbox', { name: 'Search groups' })).toHaveValue('eng')
  })

  it('phone: loading renders the drill-down skeleton, not the wide layout', () => {
    phone = true
    renderPage({ groups: [], loading: true })
    expect(screen.getByRole('heading', { level: 2, name: 'Groups' })).toBeInTheDocument()
    expect(screen.getByRole('searchbox', { name: 'Search all groups' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'All' })).toBeInTheDocument()
    expect(screen.getByText('Loading groups')).toBeInTheDocument()
    expect(screen.queryByRole('tree')).toBeNull()
  })

  it('phone: an unresolvable ?group falls back to the ?in level for the socket and n', () => {
    phone = true
    renderPage({}, '/groups?in=2&group=9999')
    expect(socketGroupId).toBe(2)
    fireEvent.keyDown(document.body, { key: 'n' })
    expect(screen.getByRole('dialog')).toHaveTextContent('Create under Engineering')
  })

  it('phone: a read-only viewer at the root gets n for top-level New group, matching the bar', () => {
    phone = true
    renderPage({ groups: READ_ONLY }, '/groups')
    expect(screen.getByRole('button', { name: '+ New group' })).toBeInTheDocument()
    fireEvent.keyDown(document.body, { key: 'n' })
    expect(screen.getByRole('dialog')).toHaveTextContent('Create under root')
  })

  it('phone: choosing a subgroup in a detail sets its parent as the level, one entry, and Back replays it', () => {
    phone = true
    renderPage({}, '/groups?in=1&group=2')
    fireEvent.click(screen.getByRole('button', { name: /Backend/ }))
    expect(screen.getByTestId('where')).toHaveTextContent('in=2')
    expect(screen.getByTestId('where')).toHaveTextContent('group=3')
    expect(screen.getByRole('heading', { level: 2, name: 'Engineering' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.getByTestId('where')).toHaveTextContent('/groups?in=1&group=2')
  })

  it('wide: a deep link honors ?group, else ?in, and a pick writes ?group', () => {
    renderPage({}, '/groups?in=2&group=3')
    expect(socketGroupId).toBe(3)
    expect(screen.getByRole('complementary', { name: 'Backend details' })).toBeInTheDocument()
  })

  it('wide: ?in alone selects that level, and picking a row writes ?group', () => {
    renderPage({}, '/groups?in=2')
    expect(socketGroupId).toBe(2)
    fireEvent.click(within(screen.getByRole('tree')).getByText('Backend'))
    expect(screen.getByTestId('where')).toHaveTextContent('group=3')
    expect(socketGroupId).toBe(3)
  })

  it('resizing keeps one source of truth: a wide pick is the phone detail, at its parent level', () => {
    const wide = renderPage({}, '/groups?in=1')
    fireEvent.click(within(screen.getByRole('tree')).getByText('Backend'))
    const where = screen.getByTestId('where').textContent ?? ''
    expect(new URLSearchParams(where.split('?')[1]).get('in')).toBe('2')
    wide.unmount()
    phone = true
    renderPage({}, where)
    expect(socketGroupId).toBe(3)
    expect(screen.getByRole('complementary', { name: 'Backend details' })).toBeInTheDocument()
    // The phone heading is the parent level, and Back lands on that level's list.
    expect(screen.getByRole('heading', { level: 2, name: 'Engineering' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.getByRole('heading', { level: 2, name: 'Engineering' })).toBeInTheDocument()
    expect(screen.getByRole('list', { name: 'Subgroups of Engineering' })).toBeInTheDocument()
  })

  it('a wide pick of a top-level group drops a stale ?in', () => {
    renderPage({}, '/groups?in=2')
    fireEvent.click(within(screen.getByRole('tree')).getByText('Acme Corp'))
    const q = new URLSearchParams((screen.getByTestId('where').textContent ?? '').split('?')[1])
    expect(q.get('group')).toBe('1')
    expect(q.has('in')).toBe(false)
  })

  it('two quick wide picks end on the second, never bouncing back to the first', () => {
    renderPage({}, '/groups')
    const tree = screen.getByRole('tree')
    act(() => {
      fireEvent.click(within(tree).getByText('Engineering'))
      fireEvent.click(within(tree).getByText('Backend'))
    })
    expect(new URLSearchParams((screen.getByTestId('where').textContent ?? '').split('?')[1]).get('group')).toBe('3')
    expect(socketGroupId).toBe(3)
    expect(screen.getByRole('complementary', { name: 'Backend details' })).toBeInTheDocument()
  })

  it('loading keeps the Admin chip slot so the row does not shift when counts land', () => {
    renderPage({ groups: [], loading: true })
    expect(screen.getByRole('button', { name: /admin/i })).toBeInTheDocument()
    cleanup()
    phone = true
    renderPage({ groups: [], loading: true })
    expect(screen.getByRole('button', { name: /admin/i })).toBeInTheDocument()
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
