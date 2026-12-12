import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import type { Group, User } from '../types'
import { ShellNavDataContext, EMPTY_SHELL_NAV_DATA, type ShellNavData } from '../contexts/ShellNavContext'
import {
  buildBrowserTree, chipCounts, visibleRows, rollupBelow, matchRange, isNotReviewed, groupPath, deepestLevel,
} from '../utils/groupsBrowser'
import { accessLine, adminBadgeFor } from '../utils/groupsBrowser'
import HealthStatusShape from '../components/Common/HealthStatusShape'
import { renderHook } from '@testing-library/react'
import { useGroupTreeCollapse, clearGroupTreeCollapsePrefs } from '../hooks/useGroupTreeCollapse'

vi.mock('../components/Layout/Navbar', () => ({ default: () => <header data-testid="navbar" /> }))
vi.mock('../components/Group/CreateGroupModal', () => ({
  default: ({ parentGroup, onClose }: { parentGroup?: Group; onClose: () => void }) => (
    <div role="dialog" aria-modal="true">Create under {parentGroup?.name ?? 'root'}<button onClick={onClose}>close</button></div>
  ),
}))
const getGroupBoards = vi.fn()
const starGroup = vi.fn()
const unstarGroup = vi.fn()
const getGroup = vi.fn()
let socketHandler: ((evt: { event: string; data: Record<string, unknown> }) => void) | null = null
let socketGroupId: number | null = null
vi.mock('../hooks/useGroupSocket', () => ({
  useGroupSocket: (id: number | null, onEvent: typeof socketHandler) => { socketGroupId = id; socketHandler = onEvent; return { connected: true, status: 'open', lastEventAt: null, reconnectAttempt: 0 } },
}))
vi.mock('../api/groups', () => ({
  getGroup: (id: number) => getGroup(id),
  getGroupBoards: (id: number) => getGroupBoards(id),
  starGroup: (id: number) => starGroup(id),
  unstarGroup: (id: number) => unstarGroup(id),
}))

import GroupsPage from '../pages/GroupsPage'

const NOW = Date.parse('2026-12-12T00:00:00Z')
const DAY = 86_400_000

function g(id: number, name: string, parent: number | null, extra: Partial<Group> = {}): Group {
  return {
    id, name, parent, parent_name: null, description: '', member_count: 3, member_preview: [], board_count: 1, subgroup_count: 0,
    is_starred: false, navigation_only: false, can_place_boards: false, health_status: null, effective_health_status: null,
    health_status_source: null, health_status_changed_at: null, current_user_role: 'member', current_user_role_source: null,
    ...extra,
  } as unknown as Group
}

const GROUPS: Group[] = [
  g(1, 'Acme Corp', null, { subgroup_count: 2, can_place_boards: true, current_user_role: 'admin', health_status: 'on_track', effective_health_status: 'on_track', health_status_changed_at: new Date(NOW - 20 * DAY).toISOString() }),
  g(2, 'Engineering', 1, { subgroup_count: 1, can_place_boards: true, current_user_role: 'admin', current_user_role_source: { id: 1, name: 'Acme Corp' }, effective_health_status: 'on_track', health_status_source: { id: 1, name: 'Acme Corp' } as Group['health_status_source'] }),
  g(3, 'Backend', 2, { health_status: 'at_risk', effective_health_status: 'at_risk', health_status_changed_at: new Date(NOW - 2 * DAY).toISOString() }),
  g(4, 'Product', 1, { board_count: 0, health_status: 'off_track', effective_health_status: 'off_track', is_starred: true }),
  g(5, 'Northwind', null, { navigation_only: true, member_count: 0, board_count: 0, current_user_role: null }),
  g(6, 'Joint delivery', 5),
]

describe('groupsBrowser utils (#3029)', () => {
  const tree = buildBrowserTree(GROUPS)

  it('builds a sorted tree with depth, and orphans become roots', () => {
    expect(tree.map((n) => n.group.name)).toEqual(['Acme Corp', 'Northwind'])
    expect(tree[0].children.map((n) => [n.group.name, n.depth])).toEqual([['Engineering', 1], ['Product', 1]])
    expect(buildBrowserTree([g(9, 'Orphan', 99)])[0].depth).toBe(0)
    expect(deepestLevel(tree)).toBe(3)
  })

  it('counts chips over the whole tree', () => {
    expect(chipCounts(GROUPS, NOW)).toEqual({ all: 6, starred: 1, admin: 2, at_risk: 2, not_reviewed: 2, empty: 1 })
  })

  it('"Not reviewed 14d+" counts own statuses 14+ days old or never confirmed, never inherited ones', () => {
    expect(isNotReviewed(GROUPS[0], NOW)).toBe(true)
    expect(isNotReviewed(GROUPS[1], NOW)).toBe(false)
    expect(isNotReviewed(GROUPS[2], NOW)).toBe(false)
    expect(isNotReviewed(GROUPS[3], NOW)).toBe(true)
  })

  it('search keeps ancestors as dimmed context, highlights matches, and ignores collapse', () => {
    const rows = visibleRows(tree, { query: 'back', chip: 'all', collapsed: new Set([1]), now: NOW })
    expect(rows.map((r) => [r.node.group.name, r.context])).toEqual([['Acme Corp', true], ['Engineering', true], ['Backend', false]])
    expect(rows[2].match).toEqual([0, 4])
    expect(matchRange('Backend', '  ')).toBeNull()
  })

  it('chips combine with search', () => {
    expect(visibleRows(tree, { query: 'e', chip: 'starred', collapsed: new Set(), now: NOW }).filter((r) => !r.context).map((r) => r.node.group.name)).toEqual([])
    expect(visibleRows(tree, { query: 'prod', chip: 'starred', collapsed: new Set(), now: NOW }).filter((r) => !r.context).map((r) => r.node.group.name)).toEqual(['Product'])
  })

  it('collapse hides children and rolls up what is wrong below', () => {
    const rows = visibleRows(tree, { query: '', chip: 'all', collapsed: new Set([1]), now: NOW })
    expect(rows.map((r) => r.node.group.name)).toEqual(['Acme Corp', 'Northwind', 'Joint delivery'])
    expect(rollupBelow(tree[0])?.label).toBe('1 off track · 1 at risk below')
    expect(rollupBelow(tree[1])).toBeNull()
  })

  it('groupPath lists ancestors root first', () => {
    const byId = new Map(GROUPS.map((x) => [x.id, x]))
    expect(groupPath(GROUPS[2], byId).map((x) => x.name)).toEqual(['Acme Corp', 'Engineering'])
  })

  it('Admin chip is solid only for a direct admin role, and the access line names the source', () => {
    expect(adminBadgeFor(GROUPS[0])?.variant).toBe('direct')
    expect(adminBadgeFor(GROUPS[1])).toEqual({ variant: 'inherited', title: 'Inherited from Acme Corp' })
    expect(adminBadgeFor(GROUPS[2])).toBeNull()
    expect(adminBadgeFor(g(7, 'S', null, { can_place_boards: true, current_user_role: 'site_admin' }))?.variant).toBe('inherited')
    expect(adminBadgeFor(g(8, 'L', null, { can_place_boards: true, current_user_role: 'viewer' }))?.variant).toBe('inherited')
    expect(accessLine(GROUPS[0])).toBe('Admin · direct role')
    expect(accessLine(GROUPS[1])).toBe('Admin · inherited from Acme Corp')
    expect(accessLine(g(7, 'S', null, { current_user_role: 'site_admin' }))).toBe('Admin · site-wide access')
    expect(accessLine(GROUPS[4])).toBeNull()
  })

  it('HealthStatusShape draws a hollow outline of the same shape when inherited', () => {
    const { container } = render(<svg><HealthStatusShape value="at_risk" inherited /></svg>)
    const svg = container.querySelector('[data-health-shape="at_risk"]')!
    expect(svg.getAttribute('data-health-inherited')).toBe('true')
    expect(svg.querySelector('path')!.getAttribute('fill')).toBe('none')
  })
})

describe('useGroupTreeCollapse (#3029)', () => {
  beforeEach(() => localStorage.clear())

  it('persists per user and survives bad storage', () => {
    const { result, unmount } = renderHook(() => useGroupTreeCollapse(7))
    act(() => result.current.toggle(1))
    expect(JSON.parse(localStorage.getItem('user:prefs:groups-collapsed:7')!)).toEqual([1])
    unmount()
    expect(renderHook(() => useGroupTreeCollapse(7)).result.current.collapsed.has(1)).toBe(true)
    expect(renderHook(() => useGroupTreeCollapse(8)).result.current.collapsed.size).toBe(0)
    localStorage.setItem('user:prefs:groups-collapsed:9', '{bad')
    expect(renderHook(() => useGroupTreeCollapse(9)).result.current.collapsed.size).toBe(0)
    clearGroupTreeCollapsePrefs()
    expect(localStorage.getItem('user:prefs:groups-collapsed:7')).toBeNull()
  })
})

describe('GroupsPage (#3029)', () => {
  const user = { id: 7 } as unknown as User
  let addGroup: ReturnType<typeof vi.fn<(group: Group) => void>>
  let removeGroup: ReturnType<typeof vi.fn<(id: number) => void>>

  function renderPage(groups = GROUPS, loading = false) {
    addGroup = vi.fn<(group: Group) => void>()
    removeGroup = vi.fn<(id: number) => void>()
    const value: ShellNavData = { ...EMPTY_SHELL_NAV_DATA, groups, loading, addGroup, removeGroup }
    return render(
      <MemoryRouter initialEntries={['/groups']}>
        <ShellNavDataContext.Provider value={value}>
          <Routes>
            <Route path="/groups" element={<GroupsPage user={user} onLogout={() => {}} onUserUpdated={() => {}} />} />
            <Route path="/groups/:id" element={<p>group page</p>} />
          </Routes>
        </ShellNavDataContext.Provider>
      </MemoryRouter>,
    )
  }

  beforeEach(() => {
    localStorage.clear()
    vi.useRealTimers()
    getGroupBoards.mockReset().mockResolvedValue([{ id: 11, name: 'Design reviews', card_count: 12 }])
    starGroup.mockReset().mockResolvedValue(undefined)
    unstarGroup.mockReset().mockRejectedValue(new Error('down'))
  })

  it('renders the tree with chips, counts, nav-only row and a selected first row', async () => {
    renderPage()
    expect(screen.getByText('6 groups you can see · 2 you can manage')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /I'm admin/ })).toBeInTheDocument()
    const tree = screen.getByRole('tree', { name: 'Groups' })
    const items = within(tree).getAllByRole('treeitem')
    expect(items).toHaveLength(6)
    expect(items[0]).toHaveAttribute('aria-selected', 'true')
    expect(items[0]).toHaveAttribute('tabindex', '0')
    expect(items[1]).toHaveAttribute('tabindex', '-1')
    const nav = items.find((i) => i.textContent?.includes('Northwind'))!
    expect(nav).toHaveTextContent('Navigation only')
    expect(within(nav).getByText(/You belong to a subgroup of Northwind/)).toHaveClass('sr-only')
    // The tip opens on keyboard focus too, not only on hover.
    vi.useFakeTimers()
    act(() => { nav.focus() })
    act(() => { vi.advanceTimersByTime(400) })
    expect(screen.getByRole('tooltip')).toHaveTextContent(/You belong to a subgroup of Northwind/)
    vi.useRealTimers()
    expect(within(items[5]).getByText('No status')).toHaveClass('sr-only')
    expect(items[5].querySelector('[data-health-shape]')).toBeNull()
    expect(items[1].querySelector('[data-health-inherited="true"]')).not.toBeNull()
    expect(within(items[0]).getByText('Admin').closest('[data-access]')).toHaveAttribute('data-access', 'direct')
    expect(within(items[1]).getByText('Admin').closest('[data-access]')).toHaveAttribute('data-access', 'inherited')
    // Detail panel for the selection, with boards after the debounce.
    const panel = screen.getByRole('complementary', { name: 'Acme Corp details' })
    expect(within(panel).getByText(/Admin · direct role · Level 1 of 6/)).toBeInTheDocument()
    expect(await within(panel).findByText('Design reviews')).toBeInTheDocument()
    expect(within(panel).getByRole('link', { name: 'Open group' })).toHaveAttribute('href', '/groups/1')
  })

  it('panel shows a fresh own status review age, and the admin actions only where permitted', () => {
    const own = g(1, 'Fresh', null, { can_place_boards: true, current_user_role: 'admin', health_status: 'on_track', effective_health_status: 'on_track', health_status_changed_at: new Date(Date.now() - 3 * DAY).toISOString() })
    renderPage([own, g(2, 'Plain', null)])
    let panel = screen.getByRole('complementary', { name: 'Fresh details' })
    expect(within(panel).getByText('Set on this group · Reviewed 3 days ago')).toBeInTheDocument()
    expect(within(panel).getByRole('link', { name: 'New board' })).toHaveAttribute('href', '/groups/1?newBoard=1')
    expect(within(panel).getByRole('link', { name: 'Settings' })).toHaveAttribute('href', '/groups/1?tab=settings')
    expect(within(panel).getByRole('link', { name: 'View all' })).toHaveAttribute('href', '/groups/1')
    expect(within(panel).getByText('Includes people inherited from parent groups')).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: 'New subgroup' })).toBeInTheDocument()
    fireEvent.click(screen.getAllByRole('treeitem')[1])
    panel = screen.getByRole('complementary', { name: 'Plain details' })
    expect(within(panel).queryByRole('link', { name: 'New board' })).toBeNull()
    expect(within(panel).queryByRole('link', { name: 'Settings' })).toBeNull()
    expect(within(panel).queryByRole('button', { name: 'New subgroup' })).toBeNull()
  })

  it('Settings follows the group page isAdmin test: an all-content viewer with no admin row gets no link', () => {
    const own = g(1, 'Acme', null, { current_user_role: 'site_admin' as Group['current_user_role'], can_place_boards: true })
    renderPage([own])
    const panel = screen.getByRole('complementary', { name: 'Acme details' })
    expect(within(panel).queryByRole('link', { name: 'Settings' })).toBeNull()
    expect(within(panel).getByRole('link', { name: 'New board' })).toBeInTheDocument()
  })

  it('while filtering, Left on a context row moves focus to its parent and the chevron is not a control', async () => {
    renderPage()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search groups' }), { target: { value: 'back' } })
    const items = screen.getAllByRole('treeitem')
    expect(items).toHaveLength(3)
    expect(items[0].querySelectorAll('button:not([aria-label^="Add subgroup"])')).toHaveLength(1) // the star only; no chevron button
    items[1].focus()
    fireEvent.keyDown(items[1], { key: 'ArrowLeft' })
    await waitFor(() => expect(screen.getAllByRole('treeitem')[0]).toHaveFocus())
    expect(screen.getAllByRole('treeitem')).toHaveLength(3)
  })

  it('hides the I\'m admin chip when the viewer administers nothing', () => {
    renderPage(GROUPS.map((x) => ({ ...x, can_place_boards: false })))
    expect(screen.queryByRole('button', { name: /I'm admin/ })).toBeNull()
  })

  it('/ focuses search; typing filters with a status and Escape clears; no results offers Clear search', async () => {
    renderPage()
    fireEvent.keyDown(document.body, { key: '/' })
    const input = screen.getByRole('searchbox', { name: 'Search groups' })
    expect(input).toHaveFocus()
    fireEvent.change(input, { target: { value: 'back' } })
    expect(screen.getByRole('status')).toHaveTextContent('1 match in 3 rows')
    expect(screen.getAllByRole('treeitem')[0].className).toContain('opacity-75')
    expect(screen.getByText('Ancestors stay visible, dimmed, so you can see where each match lives')).toBeInTheDocument()
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input).toHaveValue('')
    fireEvent.change(input, { target: { value: 'kubernetez' } })
    expect(screen.getByRole('heading', { name: 'No groups match “kubernetez”' })).toBeInTheDocument()
    const clears = screen.getAllByRole('button', { name: 'Clear search' })
    fireEvent.click(clears[clears.length - 1])
    expect(input).toHaveValue('')
    fireEvent.click(screen.getByRole('button', { name: /Empty/ }))
    expect(screen.getAllByRole('treeitem').filter((i) => !i.className.includes('opacity-75')).map((i) => i.getAttribute('data-group-row'))).toEqual(['4'])
  })

  it('arrow keys move and expand/collapse; Enter opens', async () => {
    renderPage()
    const first = () => screen.getAllByRole('treeitem')[0]
    first().focus()
    fireEvent.keyDown(first(), { key: 'ArrowLeft' })
    expect(screen.getAllByRole('treeitem')).toHaveLength(3)
    expect(screen.getAllByRole('treeitem')[0]).toHaveTextContent('1 off track · 1 at risk below')
    fireEvent.keyDown(first(), { key: 'ArrowRight' })
    expect(screen.getAllByRole('treeitem')).toHaveLength(6)
    fireEvent.keyDown(first(), { key: 'ArrowRight' })
    await waitFor(() => expect(screen.getAllByRole('treeitem')[1]).toHaveFocus())
    expect(screen.getAllByRole('treeitem')[1]).toHaveAttribute('aria-selected', 'true')
    fireEvent.keyDown(screen.getAllByRole('treeitem')[1], { key: 'ArrowLeft' })
    fireEvent.keyDown(screen.getAllByRole('treeitem')[1], { key: 'ArrowLeft' })
    await waitFor(() => expect(first()).toHaveFocus())
    expect(screen.getAllByRole('treeitem')).toHaveLength(5)
    const last = () => screen.getAllByRole('treeitem').at(-1)!
    fireEvent.keyDown(first(), { key: 'End' })
    await waitFor(() => expect(last()).toHaveFocus())
    fireEvent.keyDown(last(), { key: 'ArrowUp' })
    fireEvent.keyDown(screen.getAllByRole('treeitem')[3], { key: 'Home' })
    fireEvent.keyDown(first(), { key: 'ArrowDown' })
    await waitFor(() => expect(screen.getAllByRole('treeitem')[1]).toHaveFocus())
    fireEvent.keyDown(screen.getAllByRole('treeitem')[1], { key: 'Enter' })
    expect(screen.getByText('group page')).toBeInTheDocument()
  })

  it('n opens the inline add row under an administered selection; New group offers a parent only for a selection the user made', () => {
    renderPage()
    fireEvent.keyDown(document.body, { key: 'n' })
    expect(screen.getByRole('textbox', { name: 'New subgroup name, under Acme Corp' })).toHaveFocus()
    expect(screen.queryByRole('dialog')).toBeNull()
    // The first row was selected automatically, not chosen: New group starts at the top level.
    fireEvent.click(screen.getByRole('button', { name: 'New group' }))
    expect(screen.getByRole('dialog')).toHaveTextContent('Create under root')
    fireEvent.click(screen.getByRole('button', { name: 'close' }))
    fireEvent.click(screen.getAllByRole('treeitem')[0])
    fireEvent.click(screen.getByRole('button', { name: 'New group' }))
    expect(screen.getByRole('dialog')).toHaveTextContent('Create under Acme Corp')
  })

  it('star toggles optimistically and rolls back on failure', async () => {
    renderPage()
    const items = screen.getAllByRole('treeitem')
    fireEvent.click(within(items[0]).getByRole('button', { name: 'Star Acme Corp' }))
    expect(addGroup).toHaveBeenCalledWith(expect.objectContaining({ id: 1, is_starred: true }))
    expect(starGroup).toHaveBeenCalledWith(1)
    const product = items.find((i) => i.textContent?.includes('Product'))!
    fireEvent.click(within(product).getByRole('button', { name: 'Star Product' }))
    await waitFor(() => expect(addGroup).toHaveBeenLastCalledWith(expect.objectContaining({ id: 4, is_starred: true })))
  })

  it('s stars the focused row from the keyboard; never on a navigation-only row or with a modifier', () => {
    renderPage()
    const items = screen.getAllByRole('treeitem')
    expect(items[0]).toHaveAttribute('aria-keyshortcuts', 's')
    fireEvent.keyDown(items[0], { key: 's' })
    expect(addGroup).toHaveBeenCalledWith(expect.objectContaining({ id: 1, is_starred: true }))
    expect(starGroup).toHaveBeenCalledWith(1)
    addGroup.mockClear()
    fireEvent.keyDown(items[0], { key: 's', metaKey: true })
    expect(addGroup).not.toHaveBeenCalled()
    const nav = items.find((i) => i.textContent?.includes('Northwind'))!
    expect(nav).not.toHaveAttribute('aria-keyshortcuts')
    fireEvent.keyDown(nav, { key: 's' })
    expect(addGroup).not.toHaveBeenCalled()
  })

  it('no-results heading sits under the page h2; the / hint hides on touch', () => {
    renderPage()
    const input = screen.getByRole('searchbox', { name: 'Search groups' })
    expect(document.querySelector('kbd')?.className).toContain('[@media(pointer:coarse)]:hidden')
    fireEvent.change(input, { target: { value: 'zzz' } })
    expect(screen.getByRole('heading', { level: 3, name: 'No groups match “zzz”' })).toBeInTheDocument()
  })

  it('a navigation-only selection fetches no boards and explains why', async () => {
    renderPage()
    fireEvent.click(screen.getAllByRole('treeitem').find((i) => i.textContent?.includes('Northwind'))!)
    const panel = screen.getByRole('complementary', { name: 'Northwind details' })
    expect(panel).toHaveTextContent('so its boards, members and health stay hidden')
    await new Promise((r) => setTimeout(r, 300))
    expect(getGroupBoards).not.toHaveBeenCalledWith(5)
  })

  it('listens on the selected group channel and applies group events', async () => {
    getGroup.mockReset().mockResolvedValue({ ...GROUPS[0], name: 'Acme Renamed' })
    renderPage()
    expect(socketGroupId).toBe(1)
    socketHandler!({ event: 'group.updated', data: { id: 1 } })
    await waitFor(() => expect(addGroup).toHaveBeenCalledWith(expect.objectContaining({ id: 1, name: 'Acme Renamed' })))
    expect(getGroup).toHaveBeenCalledWith(1)
    socketHandler!({ event: 'group.deleted', data: { id: 3 } })
    expect(removeGroup).toHaveBeenCalledWith(3)
    addGroup.mockClear()
    socketHandler!({ event: 'group.star_changed', data: { id: 1, user_id: 99, is_starred: true } })
    expect(addGroup).not.toHaveBeenCalled()
    socketHandler!({ event: 'group.star_changed', data: { id: 1, user_id: 7, is_starred: true } })
    expect(addGroup).toHaveBeenCalledWith(expect.objectContaining({ id: 1, is_starred: true }))
    socketHandler!({ event: 'group.updated', data: {} })
    expect(getGroup).toHaveBeenCalledTimes(1)
    // A navigation-only selection opens no socket (the server would refuse it).
    fireEvent.click(screen.getAllByRole('treeitem').find((i) => i.textContent?.includes('Northwind'))!)
    expect(socketGroupId).toBeNull()
  })

  it('shows loading, and a panel boards error', async () => {
    getGroupBoards.mockRejectedValue(new Error('down'))
    const { unmount } = renderPage()
    expect(await screen.findByText('Boards didn’t load.')).toBeInTheDocument()
    unmount()
    renderPage([], true)
    expect(screen.getByText('Loading groups…')).toBeInTheDocument()
  })
})
