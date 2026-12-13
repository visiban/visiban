import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom'
import type { Group, User } from '../types'
import { ShellNavDataContext, EMPTY_SHELL_NAV_DATA, type ShellNavData } from '../contexts/ShellNavContext'

vi.mock('../components/Layout/Navbar', () => ({ default: () => <header data-testid="navbar" /> }))
vi.mock('../components/Group/CreateGroupModal', () => ({
  default: ({ parentGroup, onClose }: { parentGroup?: Group; onClose: () => void }) => (
    <div role="dialog" aria-modal="true">Create under {parentGroup?.name ?? 'root'}<button onClick={onClose}>close</button></div>
  ),
}))
vi.mock('../hooks/useGroupSocket', () => ({ useGroupSocket: () => ({ connected: true, status: 'open', lastEventAt: null, reconnectAttempt: 0 }) }))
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

describe('Groups browser states (#3035)', () => {
  beforeEach(() => { phone = false })

  it('first run: empty state with a primary create, no tree', () => {
    renderPage({ groups: [] })
    expect(screen.getByText('Groups hold your boards and your people')).toBeInTheDocument()
    expect(screen.queryByRole('tree')).toBeNull()
    expect(screen.getByText('You aren’t in any groups yet')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Create your first group/ }))
    expect(screen.getByRole('dialog')).toHaveTextContent('Create under root')
  })

  it('a failed load shows Retry and never the empty state', () => {
    const reloadNav = vi.fn()
    renderPage({ groups: [], loadFailed: true, reloadNav })
    expect(screen.getByText('Couldn’t load your groups')).toBeInTheDocument()
    expect(screen.queryByText('Groups hold your boards and your people')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(reloadNav).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Back to Home' }))
    expect(screen.getByText('home page')).toBeInTheDocument()
  })

  it('loading keeps the row grid: skeleton rows, busy, announced', () => {
    renderPage({ groups: [], loading: true })
    const status = screen.getByRole('status', { busy: true })
    expect(within(status).getByText('Loading groups')).toBeInTheDocument()
    expect(status.querySelectorAll('[aria-hidden="true"]').length).toBeGreaterThanOrEqual(7)
    expect(screen.queryByText('Groups hold your boards and your people')).toBeNull()
  })

  it('no results: Clear search for everyone, Create only for admins', () => {
    const { unmount } = renderPage()
    fireEvent.change(screen.getByLabelText('Search groups'), { target: { value: 'kubernetez' } })
    expect(screen.getByText('No groups match “kubernetez”')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Create “kubernetez”…' }))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    unmount()
    renderPage({ groups: READ_ONLY })
    fireEvent.change(screen.getByLabelText('Search groups'), { target: { value: 'kubernetez' } })
    expect(screen.queryByRole('button', { name: /Create “/ })).toBeNull()
    fireEvent.click(screen.getAllByRole('button', { name: 'Clear search' }).find((b) => b.textContent === 'Clear search')!)
    expect(screen.getByRole('tree')).toBeInTheDocument()
  })

  it('read-only viewer: banner, no I’m admin chip, no Admin markers, New group kept', () => {
    renderPage({ groups: READ_ONLY })
    expect(screen.getByRole('note')).toHaveTextContent('needs a group admin')
    expect(screen.getByRole('link', { name: 'Who are my admins?' })).toHaveAttribute('href', '/groups/1')
    expect(screen.queryByRole('button', { name: /I.m admin/ })).toBeNull()
    expect(screen.queryByText('Admin')).toBeNull()
    expect(screen.queryByRole('button', { name: /New subgroup/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'New group' })).toBeInTheDocument()
  })

  it('an admin sees no banner', () => {
    renderPage()
    expect(screen.queryByRole('note')).toBeNull()
  })
})

describe('Groups browser on a phone (#3035)', () => {
  beforeEach(() => { phone = true })

  it('drills one level at a time, and Back climbs', () => {
    renderPage()
    expect(screen.queryByRole('tree')).toBeNull()
    expect(screen.getByRole('heading', { level: 2, name: 'Groups' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '+ New group' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Open subgroups of Acme Corp' }))
    expect(screen.getByTestId('where')).toHaveTextContent('?in=1')
    expect(screen.getByRole('heading', { level: 2, name: 'Acme Corp' })).toHaveFocus()
    expect(screen.getByText('Engineering')).toBeInTheDocument()
    expect(screen.queryByText('Backend')).toBeNull()
    expect(screen.getByRole('button', { name: '+ New subgroup in Acme Corp' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.getByTestId('where')).not.toHaveTextContent('in=')
    expect(document.activeElement).toHaveAttribute('data-phone-row', '1')
  })

  it('the create bar opens the dialog under the current level', () => {
    renderPage({}, '/groups?in=2')
    fireEvent.click(screen.getByRole('button', { name: '+ New subgroup in Engineering' }))
    expect(screen.getByRole('dialog')).toHaveTextContent('Create under Engineering')
  })

  it('tapping a row opens a full-screen detail from the URL; Back closes it', () => {
    renderPage({}, '/groups?in=1')
    fireEvent.click(screen.getByText('Engineering'))
    expect(screen.getByTestId('where')).toHaveTextContent('group=2')
    const panel = screen.getByRole('complementary', { name: 'Engineering details' })
    expect(within(panel).getByRole('link', { name: /Open group/ })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.queryByRole('complementary')).toBeNull()
  })

  it('read-only: banner, no subgroup bar inside a group, detail shows only Open group', () => {
    renderPage({ groups: READ_ONLY }, '/groups?in=1')
    expect(screen.getByRole('note')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /New subgroup/ })).toBeNull()
    fireEvent.click(screen.getByText('Engineering'))
    const panel = screen.getByRole('complementary')
    expect(within(panel).getByRole('link', { name: /Open group/ })).toBeInTheDocument()
    expect(within(panel).queryByText('New board')).toBeNull()
    expect(within(panel).queryByText('Settings')).toBeNull()
  })

  it('search lists matches across levels with their parent; no results offers Clear', () => {
    renderPage()
    fireEvent.change(screen.getByLabelText('Search all groups'), { target: { value: 'back' } })
    expect(screen.getByText('Backend')).toBeInTheDocument()
    expect(screen.getByText('in Engineering')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Search all groups'), { target: { value: 'zzz' } })
    expect(screen.getByText('No groups match “zzz”')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }))
    expect(screen.getByText('Acme Corp')).toBeInTheDocument()
  })

  it('touch targets: row 56 px, star and chevron 44 px', () => {
    renderPage()
    const row = screen.getByText('Acme Corp').closest('li')!
    expect(row.className).toContain('min-h-14')
    expect(screen.getByRole('button', { name: 'Star Acme Corp' }).className).toContain('w-11')
    expect(screen.getByRole('button', { name: 'Open subgroups of Acme Corp' }).className).toContain('h-11')
  })

  it('navigation-only rows keep a lock and drill', () => {
    renderPage()
    expect(screen.getByText('Navigation only')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Star Northwind' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open subgroups of Northwind' }))
    expect(screen.getByText('Joint delivery')).toBeInTheDocument()
  })
})
