import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useState, useEffect } from 'react'
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import type { Group, User } from '../types'
import { ShellNavDataContext, EMPTY_SHELL_NAV_DATA } from '../contexts/ShellNavContext'
import { createParentReason, groupLevel, levelLabel, pathWithSelf, REASON_NOT_ADMIN, REASON_TOO_DEEP } from '../utils/groupParents'
import GroupParentPicker from '../components/Group/GroupParentPicker'
import CreateGroupModal from '../components/Group/CreateGroupModal'

vi.mock('../components/Layout/Navbar', () => ({ default: () => <header /> }))
vi.mock('../hooks/useGroupSocket', () => ({ useGroupSocket: () => ({ connected: true, status: 'open', lastEventAt: null, reconnectAttempt: 0 }) }))
const createGroup = vi.fn()
vi.mock('../api/groups', () => ({
  createGroup: (d: unknown) => createGroup(d),
  getGroup: vi.fn(), getGroupBoards: vi.fn().mockResolvedValue([]), starGroup: vi.fn(), unstarGroup: vi.fn(),
}))

import GroupsPage from '../pages/GroupsPage'

function g(id: number, name: string, parent: number | null, extra: Partial<Group> = {}): Group {
  return {
    id, name, parent, parent_name: null, description: '', member_count: 3, member_preview: [], board_count: 1, subgroup_count: 0,
    is_starred: false, navigation_only: false, can_place_boards: true, health_status: null, effective_health_status: null,
    health_status_source: null, health_status_changed_at: null, current_user_role: 'admin', current_user_role_source: null,
    ...extra,
  } as unknown as Group
}

// Acme (nav-only ancestor, not admin) > Eng (admin) > Platform > Infra > K8s > Pods (level 6) ; Solo is a second root.
const CHAIN: Group[] = [
  g(1, 'Acme', null, { can_place_boards: false, navigation_only: true }),
  g(2, 'Eng', 1), g(3, 'Platform', 2), g(4, 'Infra', 3), g(5, 'K8s', 4), g(6, 'Pods', 5),
  g(7, 'Solo', null, { can_place_boards: false }),
]
const byId = new Map(CHAIN.map((x) => [x.id, x]))

describe('group parent rules (#3030)', () => {
  it('level counts the chain, through a navigation-only ancestor', () => {
    expect(groupLevel(byId.get(1)!, byId)).toBe(1)
    expect(groupLevel(byId.get(2)!, byId)).toBe(2)
    expect(groupLevel(byId.get(6)!, byId)).toBe(6)
    expect(pathWithSelf(byId.get(3)!, byId).map((x) => x.name)).toEqual(['Acme', 'Eng', 'Platform'])
  })

  it('names why a parent is unavailable: not an admin first, then depth; level 5 is the last open parent', () => {
    expect(createParentReason(byId.get(1)!, byId)).toBe(REASON_NOT_ADMIN)
    expect(createParentReason(byId.get(7)!, byId)).toBe(REASON_NOT_ADMIN)
    expect(createParentReason(byId.get(5)!, byId)).toBeNull()
    expect(createParentReason(byId.get(6)!, byId)).toBe(REASON_TOO_DEEP)
    expect(REASON_TOO_DEEP).toBe('Would exceed 6 levels')
  })

  it('a parent missing from the list counts as a root; a cycle does not loop', () => {
    expect(groupLevel(g(9, 'Orphan', 99), byId)).toBe(1)
    const a = g(10, 'A', 11)
    const b = g(11, 'B', 10)
    expect(groupLevel(a, new Map([[10, a], [11, b]]))).toBe(2)
    expect(levelLabel(4)).toBe('Level 4 of 6')
    expect(levelLabel(6)).toBe('Level 6 of 6 · limit')
  })
})

describe('GroupParentPicker (#3030)', () => {
  const reason = (x: Group) => createParentReason(x, byId)

  it('shows each reason in words, with a described, non-selectable row', async () => {
    const onChange = vi.fn()
    render(<GroupParentPicker groups={CHAIN} value={null} onChange={onChange} disabledReason={reason} />)
    const acme = screen.getByRole('treeitem', { name: /Acme/ })
    expect(acme).toHaveAttribute('aria-disabled', 'true')
    expect(within(acme).getByText('Not an admin here')).toBeInTheDocument()
    expect(acme).toHaveAttribute('aria-describedby', within(acme).getByText('Not an admin here').id)
    fireEvent.keyDown(screen.getByRole('treeitem', { name: /K8s/ }), { key: 'ArrowRight' })
    expect(within(screen.getByRole('treeitem', { name: /Pods/ })).getByText('Would exceed 6 levels')).toBeInTheDocument()
    await userEvent.click(acme)
    await userEvent.click(screen.getByRole('treeitem', { name: /Pods/ }))
    expect(onChange).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('treeitem', { name: /Platform/ }))
    expect(onChange).toHaveBeenCalledWith(3)
  })

  it('Top level selects null; the selection is marked; Enter picks, Space picks, disabled rows ignore keys', async () => {
    const onChange = vi.fn()
    render(<GroupParentPicker groups={CHAIN} value={3} onChange={onChange} disabledReason={reason} currentValue={3} />)
    const platform = screen.getByRole('treeitem', { name: /Platform/ })
    expect(platform).toHaveAttribute('aria-selected', 'true')
    expect(within(platform).getByText('Current')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /Top level/ }))
    expect(onChange).toHaveBeenLastCalledWith(null)
    const infra = screen.getByRole('treeitem', { name: /Infra/ })
    infra.focus()
    fireEvent.keyDown(infra, { key: 'Enter' })
    expect(onChange).toHaveBeenLastCalledWith(4)
    fireEvent.keyDown(infra, { key: ' ' })
    const acme = screen.getByRole('treeitem', { name: /Acme/ })
    onChange.mockClear()
    fireEvent.keyDown(acme, { key: 'Enter' })
    expect(onChange).not.toHaveBeenCalled()
  })

  it('arrows, Home/End, Left/Right move and collapse; search filters with ancestors and Escape is not handled', async () => {
    render(<GroupParentPicker groups={CHAIN} value={3} onChange={vi.fn()} disabledReason={reason} />)
    const items = () => screen.getAllByRole('treeitem')
    const first = items()[0]
    first.focus()
    fireEvent.keyDown(first, { key: 'ArrowDown' })
    expect(items()[1]).toHaveFocus()
    fireEvent.keyDown(items()[1], { key: 'ArrowUp' })
    expect(items()[0]).toHaveFocus()
    fireEvent.keyDown(items()[0], { key: 'End' })
    expect(items()[items().length - 1]).toHaveFocus()
    fireEvent.keyDown(items()[items().length - 1], { key: 'Home' })
    expect(items()[0]).toHaveFocus()
    fireEvent.keyDown(items()[0], { key: 'ArrowLeft' }) // collapse Acme
    expect(screen.queryByRole('treeitem', { name: /Eng/ })).toBeNull()
    fireEvent.keyDown(items()[0], { key: 'ArrowRight' }) // expand again
    expect(screen.getByRole('treeitem', { name: /Eng/ })).toBeInTheDocument()
    fireEvent.keyDown(items()[0], { key: 'ArrowRight' }) // into the first child
    expect(items()[1]).toHaveFocus()
    fireEvent.keyDown(items()[1], { key: 'ArrowLeft' }) // collapse Eng
    fireEvent.keyDown(items()[1], { key: 'ArrowLeft' }) // already collapsed: to the parent
    expect(items()[0]).toHaveFocus()

    const search = screen.getByRole('searchbox', { name: 'Search parent groups' })
    await userEvent.type(search, 'infra')
    expect(items().map((i) => i.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('Infra')]))
    expect(screen.queryByRole('treeitem', { name: /Solo/ })).toBeNull()
    expect(screen.getByRole('treeitem', { name: /Acme/ })).toBeInTheDocument() // ancestor kept
    const esc = fireEvent.keyDown(search, { key: 'Escape' })
    expect(esc).toBe(true) // not consumed: the dialog's Escape still closes
    await userEvent.type(search, 'zzz')
    expect(screen.getByText(/No groups match/)).toBeInTheDocument()
  })

  it('takes its reasons from the disabledReason prop, per option (a move surface adds its own)', () => {
    render(<GroupParentPicker groups={CHAIN} value={null} onChange={vi.fn()} disabledReason={(x) => (x.id === 4 ? 'Inside the moving group' : null)} />)
    expect(within(screen.getByRole('treeitem', { name: /Infra/ })).getByText('Inside the moving group')).toBeInTheDocument()
    expect(screen.getByRole('treeitem', { name: /Solo/ })).not.toHaveAttribute('aria-disabled')
  })
})

describe('CreateGroupModal parent picker (#3030)', () => {
  function renderModal(parentGroup?: Group, groups: Group[] = CHAIN) {
    return render(
      <ShellNavDataContext.Provider value={{ ...EMPTY_SHELL_NAV_DATA, groups }}>
        <CreateGroupModal parentGroup={parentGroup} onCreated={vi.fn()} onClose={vi.fn()} />
      </ShellNavDataContext.Provider>,
    )
  }
  beforeEach(() => { createGroup.mockReset() })

  it('defaults to the selected group; the path preview and level pill follow the parent', async () => {
    renderModal(byId.get(3))
    const status = () => screen.getByText(/Will be created at/).parentElement!
    expect(status()).toHaveTextContent('Will be created at›Acme›Eng›Platform›Untitled group')
    expect(status()).toHaveTextContent('Level 4 of 6')
    await userEvent.type(screen.getByLabelText('Name'), 'Reliability')
    expect(status()).toHaveTextContent('Platform›Reliability')
    await userEvent.click(screen.getByRole('treeitem', { name: /K8s/ }))
    expect(status()).toHaveTextContent('Level 6 of 6 · limit')
    await userEvent.click(screen.getByRole('button', { name: /Top level/ }))
    expect(status()).toHaveTextContent('Will be created at›Top level›Reliability')
    expect(status()).toHaveTextContent('Level 1 of 6')
  })

  it('starts on Top level when the offered parent is not allowed, and sends the chosen parent', async () => {
    renderModal(byId.get(6))
    expect(screen.getByRole('button', { name: /Top level/ })).toHaveAttribute('aria-pressed', 'true')
    createGroup.mockResolvedValue(g(20, 'New', 2))
    await userEvent.click(screen.getByRole('treeitem', { name: /Eng/ }))
    await userEvent.type(screen.getByLabelText('Name'), 'New')
    await userEvent.click(screen.getByRole('button', { name: 'Create group' }))
    expect(createGroup).toHaveBeenCalledWith(expect.objectContaining({ name: 'New', parent: 2 }))
  })

  it('shows the server message and keeps the form when the parent is refused', async () => {
    renderModal(byId.get(5))
    createGroup.mockRejectedValue({ response: { data: { parent: ['Groups can be nested at most 6 levels deep.'] } } })
    await userEvent.type(screen.getByLabelText('Name'), 'Late')
    await userEvent.click(screen.getByRole('button', { name: 'Create group' }))
    expect(await screen.findByText('Groups can be nested at most 6 levels deep.')).toBeInTheDocument()
    expect(screen.getByLabelText('Name')).toHaveValue('Late')
  })
})

describe('inline add on the Groups page (#3030)', () => {
  const user = { id: 7 } as unknown as User
  const TREE: Group[] = [
    g(1, 'Acme', null), g(2, 'Eng', 1), g(3, 'Platform', 2), g(4, 'Infra', 3), g(5, 'K8s', 4),
    g(6, 'Pods', 5, { subgroup_count: 0 }), g(7, 'Viewer-only', null, { can_place_boards: false, current_user_role: 'member' }),
  ]
  let next = 100

  const hostApi: { remove: (id: number) => void } = { remove: () => {} }
  function Host({ initial }: { initial: Group[] }) {
    const [groups, setGroups] = useState(initial)
    useEffect(() => { hostApi.remove = (id) => setGroups((p) => p.filter((y) => y.id !== id)) }, [])
    const addGroup = (x: Group) => setGroups((p) => (p.some((y) => y.id === x.id) ? p.map((y) => (y.id === x.id ? x : y)) : [...p, x]))
    return (
      <MemoryRouter initialEntries={['/groups']}>
        <ShellNavDataContext.Provider value={{ ...EMPTY_SHELL_NAV_DATA, groups, addGroup, removeGroup: (id: number) => hostApi.remove(id) }}>
          <Routes><Route path="/groups" element={<GroupsPage user={user} onLogout={() => {}} onUserUpdated={() => {}} />} /></Routes>
        </ShellNavDataContext.Provider>
      </MemoryRouter>
    )
  }

  beforeEach(() => {
    localStorage.clear()
    createGroup.mockReset()
    next = 100
    createGroup.mockImplementation(async (d: { name: string; parent: number }) => g(next++, d.name, d.parent))
  })

  const nameBox = (under: string) => screen.getByRole('textbox', { name: `New subgroup name, under ${under}` })

  it('offers Add subgroup only on rows the viewer administers with room below, and never on level 6', () => {
    render(<Host initial={TREE} />)
    expect(screen.getByRole('button', { name: 'Add subgroup to Acme' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add subgroup to K8s' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add subgroup to Pods' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Add subgroup to Viewer-only' })).toBeNull()
    // `n` on a row that cannot take a child does nothing
    fireEvent.click(screen.getByRole('treeitem', { name: /Viewer-only/ }))
    fireEvent.keyDown(document.body, { key: 'n' })
    expect(screen.queryByRole('textbox', { name: /New subgroup name/ })).toBeNull()
  })

  it('Enter creates under the parent, tags the row Created and stays for a sibling; Esc finishes and refocuses the parent', async () => {
    const u = userEvent.setup()
    render(<Host initial={TREE} />)
    await u.click(screen.getByRole('button', { name: 'Add subgroup to Eng' }))
    const box = nameBox('Eng')
    expect(box).toHaveFocus()
    expect(screen.getByText('Enter')).toBeInTheDocument()
    await u.type(box, 'CI tooling{Enter}')
    await waitFor(() => expect(createGroup).toHaveBeenCalledWith({ name: 'CI tooling', parent: 2 }))
    const created = await screen.findByRole('treeitem', { name: /CI tooling/ })
    expect(within(created).getByText('Created')).toBeInTheDocument()
    expect(nameBox('Eng')).toHaveValue('')
    expect(nameBox('Eng')).toHaveFocus()
    await u.type(nameBox('Eng'), 'Local envs{Enter}')
    await screen.findByRole('treeitem', { name: /Local envs/ })
    expect(createGroup).toHaveBeenCalledTimes(2)
    await u.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('textbox', { name: /New subgroup name/ })).toBeNull())
    await waitFor(() => expect(screen.getByRole('treeitem', { name: /^Eng/ })).toHaveFocus())
  })

  it('Tab indents under the group just created (waiting for it), and shows the limit at level 6 where Tab is ignored', async () => {
    const u = userEvent.setup()
    render(<Host initial={TREE} />)
    fireEvent.click(screen.getByRole('treeitem', { name: /Infra/ }))
    fireEvent.keyDown(document.body, { key: 'n' })
    await u.type(nameBox('Infra'), 'Five{Enter}{Tab}')
    const nested = await screen.findByRole('textbox', { name: 'New subgroup name, under Five' })
    expect(nested).toHaveFocus()
    expect(createGroup).toHaveBeenCalledWith({ name: 'Five', parent: 4 })
    // Five is level 5, so the next group is level 6: the limit shows and Tab stays put
    expect(screen.getByText('Level 6 of 6 · limit')).toBeInTheDocument()
    expect(screen.getByText(/Tab can.t indent further/)).toBeInTheDocument()
    await u.type(nested, 'Six')
    await u.tab()
    expect(nested).toHaveFocus()
    await u.keyboard('{Enter}')
    await waitFor(() => expect(createGroup).toHaveBeenLastCalledWith({ name: 'Six', parent: 100 }))
  })

  it('Tab with nothing created yet leaves the row alone (ends the session on blur)', async () => {
    const u = userEvent.setup()
    render(<Host initial={TREE} />)
    await u.click(screen.getByRole('button', { name: 'Add subgroup to Eng' }))
    await u.tab()
    expect(createGroup).not.toHaveBeenCalled()
    // the empty row is not left orphaned once focus leaves it
    await waitFor(() => expect(screen.queryByRole('textbox', { name: /New subgroup name/ })).toBeNull())
  })

  it('Esc while a Tab waits on an in-flight create finishes the session; the create still counts', async () => {
    const u = userEvent.setup()
    let release: (v: Group) => void = () => {}
    createGroup.mockImplementationOnce(() => new Promise<Group>((res) => { release = res }))
    render(<Host initial={TREE} />)
    await u.click(screen.getByRole('button', { name: 'Add subgroup to Eng' }))
    await u.type(nameBox('Eng'), 'Slow{Enter}')
    fireEvent.keyDown(nameBox('Eng'), { key: 'Tab' })
    fireEvent.keyDown(nameBox('Eng'), { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('textbox', { name: /New subgroup name/ })).toBeNull())
    release(g(300, 'Slow', 2))
    const created = await screen.findByRole('treeitem', { name: /Slow/ })
    expect(within(created).getByText('Created')).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: /New subgroup name/ })).toBeNull()
  })

  it('a create that settles after Esc does not leak into the next session (success): no indent under the old group, Created tag kept', async () => {
    const u = userEvent.setup()
    let release: (v: Group) => void = () => {}
    createGroup.mockImplementationOnce(() => new Promise<Group>((res) => { release = res }))
    render(<Host initial={TREE} />)
    await u.click(screen.getByRole('button', { name: 'Add subgroup to Eng' }))
    await u.type(nameBox('Eng'), 'Slow{Enter}')
    fireEvent.keyDown(nameBox('Eng'), { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('textbox', { name: /New subgroup name/ })).toBeNull())
    await u.click(screen.getByRole('button', { name: 'Add subgroup to Eng' }))
    release(g(301, 'Slow', 2))
    const created = await screen.findByRole('treeitem', { name: /Slow/ })
    expect(within(created).getByText('Created')).toBeInTheDocument()
    // Nothing was created in this session, and the old create must not count: Tab does not indent.
    fireEvent.keyDown(nameBox('Eng'), { key: 'Tab' })
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.queryByRole('textbox', { name: 'New subgroup name, under Slow' })).toBeNull()
    expect(createGroup).toHaveBeenCalledTimes(1)
  })

  it('a create refused after Esc leaves no error or draft in the next session', async () => {
    const u = userEvent.setup()
    let refuse: (e: unknown) => void = () => {}
    createGroup.mockImplementationOnce(() => new Promise<Group>((_, rej) => { refuse = rej }))
    render(<Host initial={TREE} />)
    await u.click(screen.getByRole('button', { name: 'Add subgroup to Eng' }))
    await u.type(nameBox('Eng'), 'Dup{Enter}')
    fireEvent.keyDown(nameBox('Eng'), { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('textbox', { name: /New subgroup name/ })).toBeNull())
    await u.click(screen.getByRole('button', { name: 'Add subgroup to Eng' }))
    refuse({ response: { data: { name: ['A group with this name already exists here.'] } } })
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.queryByText('A group with this name already exists here.')).toBeNull()
    expect(nameBox('Eng')).toHaveValue('')
  })

  it('Tab keeps text that was typed but not submitted when it indents under the last created group', async () => {
    const u = userEvent.setup()
    render(<Host initial={TREE} />)
    await u.click(screen.getByRole('button', { name: 'Add subgroup to Eng' }))
    await u.type(nameBox('Eng'), 'First{Enter}')
    await screen.findByRole('treeitem', { name: /First/ })
    await u.type(nameBox('Eng'), 'Draft')
    await u.tab()
    const nested = await screen.findByRole('textbox', { name: 'New subgroup name, under First' })
    expect(nested).toHaveValue('Draft')
    expect(createGroup).toHaveBeenCalledTimes(1)
  })

  it('New group starts on Top level until the user selects a group; the automatic first row is not a choice', async () => {
    const u = userEvent.setup()
    render(<Host initial={TREE} />)
    const status = () => screen.getByText(/Will be created at/).parentElement!
    await u.click(screen.getByRole('button', { name: /^New group$/ }))
    expect(status()).toHaveTextContent('Will be created at›Top level›Untitled group')
    await u.click(screen.getByRole('button', { name: 'Cancel' }))
    await u.click(screen.getByRole('treeitem', { name: /Platform/ }))
    await u.click(screen.getByRole('button', { name: /^New group$/ }))
    expect(status()).toHaveTextContent('Will be created at›Acme›Eng›Platform›Untitled group')
  })

  it('New group falls back to Top level when the selected group disappears from the list', async () => {
    const u = userEvent.setup()
    render(<Host initial={TREE} />)
    await u.click(screen.getByRole('treeitem', { name: /Platform/ }))
    act(() => hostApi.remove(3))
    await waitFor(() => expect(screen.queryByRole('treeitem', { name: /Platform/ })).toBeNull())
    await u.click(screen.getByRole('button', { name: /^New group$/ }))
    expect(screen.getByText(/Will be created at/).parentElement!).toHaveTextContent('Will be created at›Top level›Untitled group')
  })

  it('keeps the text and shows the server message when a create is refused', async () => {
    const u = userEvent.setup()
    createGroup.mockRejectedValueOnce({ response: { data: { name: ['A group with this name already exists here.'] } } })
    render(<Host initial={TREE} />)
    await u.click(screen.getByRole('button', { name: 'Add subgroup to Eng' }))
    await u.type(nameBox('Eng'), 'Platform{Enter}')
    expect(await screen.findByText('A group with this name already exists here.')).toBeInTheDocument()
    expect(nameBox('Eng')).toHaveValue('Platform')
  })

  it('runs rapid creates one after another', async () => {
    const u = userEvent.setup()
    let running = 0
    let overlap = false
    createGroup.mockImplementation(async (d: { name: string; parent: number }) => {
      running += 1
      if (running > 1) overlap = true
      await new Promise((r) => setTimeout(r, 15))
      running -= 1
      return g(next++, d.name, d.parent)
    })
    render(<Host initial={TREE} />)
    await u.click(screen.getByRole('button', { name: 'Add subgroup to Eng' }))
    await u.type(nameBox('Eng'), 'One{Enter}Two{Enter}Three{Enter}')
    await waitFor(() => expect(createGroup).toHaveBeenCalledTimes(3), { timeout: 4000 })
    expect(overlap).toBe(false)
    expect(createGroup.mock.calls.map((c) => c[0].name)).toEqual(['One', 'Two', 'Three'])
  })
})
