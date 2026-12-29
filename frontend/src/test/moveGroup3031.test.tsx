import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { Group, GroupMovePreview, User } from '../types'

vi.mock('../api/groups', () => ({
  getGroupBoards: vi.fn().mockResolvedValue([]),
  getMovePreview: vi.fn(),
  getMovePreviewPeople: vi.fn(),
  moveGroup: vi.fn(),
}))
import { getMovePreview, getMovePreviewPeople, moveGroup } from '../api/groups'
import MoveGroupDialog from '../components/Group/MoveGroupDialog'
import GroupDetailPanel from '../components/Group/Browser/GroupDetailPanel'
import {
  REASON_ALREADY_PARENT, REASON_INSIDE, REASON_NOT_ADMIN, REASON_SELF, REASON_TOO_DEEP,
  canMoveGroup, leaveAuthority, leavesParentsReason, mayLeave, moveTargetReason, subtreeHeight, subtreeHoldsBoards, topLevelReason, undoAuthorityMissing,
} from '../utils/groupParents'

const grp = (over: Partial<Group>) => ({
  id: 2, name: 'Platform', description: '', is_starred: false, navigation_only: false, can_place_boards: true,
  member_count: 3, board_count: 0, subgroup_count: 0, parent: 1, current_user_role: 'admin', current_user_role_source: null,
  custom_direct_count: 0, effective_health_status: null, health_status_source: null, health_status_changed_at: null,
  ...over,
}) as unknown as Group

// Root(1) -> {Platform(2) -> Team(4) -> Sub(5), Backend(3)}; Outside(6) not administered.
const root = grp({ id: 1, name: 'Root', parent: null })
const platform = grp({ id: 2, name: 'Platform', parent: 1 })
const backend = grp({ id: 3, name: 'Backend', parent: 1 })
const team = grp({ id: 4, name: 'Team', parent: 2 })
const sub = grp({ id: 5, name: 'Sub', parent: 4 })
const outside = grp({ id: 6, name: 'Outside', parent: null, can_place_boards: false, current_user_role: null })
const groups = [root, platform, backend, team, sub, outside]
const byId = new Map(groups.map((g) => [g.id, g]))

const preview = (over: Partial<GroupMovePreview> = {}): GroupMovePreview => ({
  new_path: [{ id: 1, name: 'Root' }, { id: 3, name: 'Backend' }],
  moves: { groups: 2, boards: 3, direct_members: 4 },
  access: { lost: 6, gained: 11, role_changed: 3, unchanged: 9 },
  cards_assigned_to_losers: 2,
  unassign_max: 500,
  subgroups_at_max_depth: 0,
  links_revoked: { invite: 0, share: 0 },
  guard_refusal: null,
  ...over,
})

describe('move target reasons (#3031)', () => {
  const h = subtreeHeight(team, groups)
  it('measures the subtree', () => {
    expect(h).toBe(2)
    expect(subtreeHeight(sub, groups)).toBe(1)
  })
  it('gives each artboard reason', () => {
    expect(moveTargetReason(team, team, byId, h)).toBe(REASON_SELF)
    expect(moveTargetReason(sub, team, byId, h)).toBe(REASON_INSIDE)
    expect(moveTargetReason(platform, team, byId, h)).toBe(REASON_ALREADY_PARENT)
    expect(moveTargetReason(outside, team, byId, h)).toBe(REASON_NOT_ADMIN)
    expect(moveTargetReason(backend, team, byId, h)).toBeNull()
  })
  it('refuses a target that would push the subtree past six levels', () => {
    const chain = [grp({ id: 10, name: 'L1', parent: null })]
    for (let i = 2; i <= 5; i++) chain.push(grp({ id: 9 + i, name: `L${i}`, parent: 8 + i }))
    const all = new Map([...groups, ...chain].map((g) => [g.id, g]))
    // L5 is on level 5; Team plus Sub needs two more levels.
    expect(moveTargetReason(chain[4], team, all, h)).toBe(REASON_TOO_DEEP)
    expect(moveTargetReason(chain[3], team, all, h)).toBeNull()
  })
  it('asks for an admin of a group that stays above, or of the top-level group (#3605)', () => {
    expect(leaveAuthority(sub, platform.id, byId)).toBe(platform)
    expect(leaveAuthority(sub, backend.id, byId)).toBe(root)
    expect(leaveAuthority(sub, outside.id, byId)).toBe(root)
    expect(leaveAuthority(sub, null, byId)).toBe(root)
    // Platform's admin, with no role on Root: inside Platform only.
    const mid = new Map([...byId, [1, { ...root, can_place_boards: false }]])
    expect(moveTargetReason(platform, sub, mid, 1)).toBeNull()
    expect(moveTargetReason(backend, sub, mid, 1)).toBe(leavesParentsReason('Root'))
    expect(topLevelReason(sub, mid)).toBe('Parent group admins only: Root')
    expect(topLevelReason(sub, byId)).toBeNull()
    expect(topLevelReason(root, byId)).toBe(REASON_ALREADY_PARENT)
  })
  it('leaves it to the server while the parents are not loaded (#3605)', () => {
    const partial = new Map([[5, sub], [4, team]])
    expect(leaveAuthority(sub, null, partial)).toBeUndefined()
    expect(mayLeave(sub, null, partial)).toBe(true)
  })
  it('names whose admins could undo a move the viewer could not (#3605)', () => {
    // Inside one tree the same admin can move it back.
    expect(undoAuthorityMissing(sub, backend.id, byId)).toBeNull()
    // From the viewer's own top-level group into a subgroup whose top-level group they do not administer.
    const mine = grp({ id: 8, name: 'Mine', parent: null })
    const inOutside = grp({ id: 9, name: 'Inner', parent: 6 })
    const all = new Map([...byId, [8, mine], [9, inOutside]])
    expect(undoAuthorityMissing(mine, 9, all)).toBe(outside)
    expect(undoAuthorityMissing(sub, 9, all)).toBe(outside)
    // At top level only a role on the group itself is left.
    expect(undoAuthorityMissing(sub, null, byId)).toBeNull()
    const inherited = grp({ ...sub, current_user_role_source: { id: 1, name: 'Root' } })
    expect(undoAuthorityMissing(inherited, null, byId)).toBe(inherited)
    expect(undoAuthorityMissing(grp({ ...inherited, current_user_role: 'site_admin' }), null, byId)).toBeNull()
    // Not known: the server decides.
    expect(undoAuthorityMissing(grp({ ...sub, current_user_role: undefined }), null, byId)).toBeNull()
    expect(undoAuthorityMissing(sub, 404, byId)).toBeNull()
  })
  it('sees boards anywhere in the subtree (#3605)', () => {
    const full = groups.map((g) => (g.id === 5 ? { ...g, board_count: 1 } : g))
    expect(subtreeHoldsBoards(platform, full, byId)).toBe(true)
    expect(subtreeHoldsBoards(backend, full, byId)).toBe(false)
  })
  // The third argument is the viewer's can_access_all_content (the flag the server's admin
  // rule reads), not is_site_admin: GroupsPage and GroupDetail pass user.can_access_all_content.
  it('lets only parent-chain admins (or the group admin at top level, or all-content access) move', () => {
    expect(canMoveGroup(team, byId, false)).toBe(true)
    expect(canMoveGroup(grp({ id: 7, parent: 6 }), new Map([...byId, [7, grp({ id: 7, parent: 6 })]]), false)).toBe(false)
    expect(canMoveGroup(outside, byId, false)).toBe(false)
    expect(canMoveGroup(outside, byId, true)).toBe(true)
    expect(canMoveGroup(root, byId, false)).toBe(true)
    expect(canMoveGroup(grp({ navigation_only: true }), byId, false)).toBe(false)
  })
})

describe('MoveGroupDialog (#3031)', () => {
  beforeEach(() => {
    vi.mocked(getMovePreview).mockReset()
    vi.mocked(moveGroup).mockReset()
    vi.mocked(getMovePreviewPeople).mockReset()
  })

  it('picks a target, shows the access impact and moves with the card choice', async () => {
    vi.mocked(getMovePreview).mockResolvedValue(preview())
    vi.mocked(moveGroup).mockResolvedValue({ group: team, history_entry_id: 9, undo_expires_at: '', cards_unassigned: 2 })
    vi.mocked(getMovePreviewPeople).mockResolvedValue({ count: 10, results: [{ id: 8, username: 'pat', display_name: 'Pat' } as never] })
    const onMoved = vi.fn()
    render(<MoveGroupDialog group={team} groups={groups} onMoved={onMoved} onClose={() => {}} />)
    // Nothing is chosen on open: Top level is never the default (ux-review).
    expect(screen.getByRole('button', { name: 'Review move' })).toBeDisabled()
    expect(screen.getByText(REASON_ALREADY_PARENT)).toBeInTheDocument()
    expect(screen.getByText(REASON_NOT_ADMIN)).toBeInTheDocument()
    fireEvent.click(screen.getByText('Backend'))
    fireEvent.click(screen.getByRole('button', { name: 'Review move' }))
    await screen.findByText('Inherited access will change')
    expect(getMovePreview).toHaveBeenCalledWith(4, 3)
    expect(screen.getByText('−6')).toBeInTheDocument()
    // Artboard 4 copy (#3247): the title names the new parent, the reasons name the old and new parents, no Back.
    expect(screen.getByRole('dialog', { name: 'Move “Team” to Backend?' })).toBeInTheDocument()
    expect(screen.getByText(/It moves with its 1 subgroup\. Nothing is deleted, and the move can be undone\./)).toBeInTheDocument()
    expect(screen.getByText(/they only had it through Platform/)).toBeInTheDocument()
    expect(screen.getByText(/gain access through Backend/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Back' })).not.toBeInTheDocument()
    expect(screen.getByText('+11')).toBeInTheDocument()
    expect(screen.getByText('3 boards · 2 groups incl. this one · 4 direct members')).toBeInTheDocument()
    expect(screen.getByTestId('move-after-path')).toHaveTextContent('Root › Backend › Team')
    expect(screen.getByText('Logged in the audit trail. You can undo for 10 seconds.')).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /Keep assignments and flag them/ })).toBeChecked()
    fireEvent.click(screen.getAllByRole('button', { name: /^See who/ })[0])
    expect(await screen.findByText('Pat')).toBeInTheDocument()
    expect(screen.getByText('and 9 more')).toBeInTheDocument()
    expect(getMovePreviewPeople).toHaveBeenCalledWith(4, 3, 'lost')
    fireEvent.click(screen.getByRole('radio', { name: /Unassign these cards now/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Move group' }))
    await waitFor(() => expect(onMoved).toHaveBeenCalled())
    expect(moveGroup).toHaveBeenCalledWith(4, 3, 'unassign')
    expect(onMoved.mock.calls[0].slice(1)).toEqual(['Backend', true])
  })

  it('offers See who on the unchanged row too, asking for change=unchanged', async () => {
    vi.mocked(getMovePreview).mockResolvedValue(preview())
    vi.mocked(getMovePreviewPeople).mockResolvedValue({ count: 1, results: [{ id: 5, username: 'una', display_name: 'Una' } as never] })
    render(<MoveGroupDialog group={team} groups={groups} onMoved={() => {}} onClose={() => {}} initialTarget={3} />)
    await screen.findByText('Inherited access will change')
    fireEvent.click(screen.getByRole('button', { name: 'See who: 9 people unchanged' }))
    expect(await screen.findByText('Una')).toBeInTheDocument()
    expect(getMovePreviewPeople).toHaveBeenCalledWith(4, 3, 'unchanged')
  })

  it('offers no See who on a row with a zero count', async () => {
    vi.mocked(getMovePreview).mockResolvedValue(preview({ access: { lost: 1, gained: 0, role_changed: 0, unchanged: 0 } }))
    render(<MoveGroupDialog group={team} groups={groups} onMoved={() => {}} onClose={() => {}} initialTarget={3} />)
    await screen.findByText('Inherited access will change')
    expect(screen.getAllByRole('button', { name: /^See who/ })).toHaveLength(1)
  })

  it('keeps Move group unavailable on a guard refusal, and warns about level six', async () => {
    vi.mocked(getMovePreview).mockResolvedValue(preview({
      guard_refusal: { detail: 'Synced from the directory.', code: 'group_move_refused' }, subgroups_at_max_depth: 1,
    }))
    render(<MoveGroupDialog group={team} groups={groups} onMoved={() => {}} onClose={() => {}} initialTarget={3} />)
    expect(await screen.findByText('Synced from the directory.')).toBeInTheDocument()
    expect(screen.getByText(/1 subgroup will be on level 6/)).toBeInTheDocument()
    const move = screen.getByRole('button', { name: 'Move group' })
    expect(move).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(move)
    expect(moveGroup).not.toHaveBeenCalled()
  })

  it('mounts the refusal alert before the preview brings the refusal (#3453)', async () => {
    let resolve!: (p: GroupMovePreview) => void
    vi.mocked(getMovePreview).mockReturnValue(new Promise((r) => { resolve = r }))
    render(<MoveGroupDialog group={team} groups={groups} onMoved={() => {}} onClose={() => {}} initialTarget={3} />)
    const refusal = () => screen.getAllByRole('alert').find((el) => el.id.endsWith('-refusal'))!
    const slot = refusal()
    expect(slot).toHaveTextContent('')
    await act(async () => { resolve(preview({ guard_refusal: { detail: 'Synced from the directory.', code: 'group_move_refused' } })) })
    expect(refusal()).toBe(slot)
    expect(slot).toHaveTextContent('Synced from the directory.')
  })

  it('describes the unavailable Move group button while the preview loads, and by the refusal after (#1692, #3453)', async () => {
    let resolve!: (p: GroupMovePreview) => void
    vi.mocked(getMovePreview).mockReturnValue(new Promise((r) => { resolve = r }))
    render(<MoveGroupDialog group={team} groups={groups} onMoved={() => {}} onClose={() => {}} initialTarget={3} />)
    const move = screen.getByRole('button', { name: 'Move group' })
    expect(move).toHaveAttribute('aria-disabled', 'true')
    expect(move).toHaveAccessibleDescription('Move group is available once the access impact has loaded.')
    await act(async () => { resolve(preview({ guard_refusal: { detail: 'Synced from the directory.', code: 'group_move_refused' } })) })
    expect(move).toHaveAccessibleDescription('Synced from the directory.')
    // Two elements sharing an id would leave the description to whichever comes first.
    const ids = [...document.querySelectorAll('[id]')].map((el) => el.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('shows a preview error with Retry', async () => {
    vi.mocked(getMovePreview).mockRejectedValueOnce({ response: { data: { parent: ['This group is already there.'] } } })
    vi.mocked(getMovePreview).mockResolvedValueOnce(preview({ cards_assigned_to_losers: 0 }))
    render(<MoveGroupDialog group={team} groups={groups} onMoved={() => {}} onClose={() => {}} initialTarget={3} />)
    expect(await screen.findByText('This group is already there.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await screen.findByText('Inherited access will change')
    expect(screen.queryByText(/Cards assigned to people who lose access/)).not.toBeInTheDocument()
  })

  it.each([[2, 2, false], [1, 2, false], [3, 2, true]])('with %i shown and a limit of %i the limit note is %s and Move group stays enabled', async (shown, max, note) => {
    vi.mocked(getMovePreview).mockResolvedValue(preview({ cards_assigned_to_losers: shown, unassign_max: max }))
    render(<MoveGroupDialog group={team} groups={groups} onMoved={() => {}} onClose={() => {}} initialTarget={3} />)
    await screen.findByText('Inherited access will change')
    fireEvent.click(screen.getByRole('radio', { name: /Unassign these cards now/ }))
    expect(!!screen.queryByText(/at most 2 cards/)).toBe(note)
    expect(screen.getByRole('button', { name: 'Move group' })).not.toHaveAttribute('aria-disabled', 'true')
  })

  it('sends an unassign above the shown limit and renders the server refusal, then allows keep and flag', async () => {
    vi.mocked(getMovePreview).mockResolvedValue(preview({ cards_assigned_to_losers: 3, unassign_max: 2 }))
    vi.mocked(moveGroup).mockRejectedValueOnce({ response: { data: { detail: '612 cards would be unassigned; the most one move can unassign is 500.', code: 'unassign_over_cap' } } })
    vi.mocked(moveGroup).mockResolvedValueOnce({} as never)
    const onMoved = vi.fn()
    render(<MoveGroupDialog group={team} groups={groups} onMoved={onMoved} onClose={() => {}} initialTarget={3} />)
    await screen.findByText('Inherited access will change')
    fireEvent.click(screen.getByRole('radio', { name: /Unassign these cards now/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Move group' }))
    expect(await screen.findByText(/most one move can unassign is 500/)).toBeInTheDocument()
    expect(moveGroup).toHaveBeenCalledWith(4, 3, 'unassign')
    fireEvent.click(screen.getByRole('radio', { name: /Keep assignments and flag them/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Move group' }))
    await waitFor(() => expect(onMoved).toHaveBeenCalled())
    expect(moveGroup).toHaveBeenLastCalledWith(4, 3, 'keep_flag')
  })

  it('reports a failed move', async () => {
    vi.mocked(getMovePreview).mockResolvedValue(preview())
    vi.mocked(moveGroup).mockRejectedValue({ response: { data: { detail: 'No.' } } })
    render(<MoveGroupDialog group={team} groups={groups} onMoved={() => {}} onClose={() => {}} initialTarget={3} />)
    await screen.findByText('Inherited access will change')
    fireEvent.click(screen.getByRole('button', { name: 'Move group' }))
    expect(await screen.findByText('No.')).toBeInTheDocument()
  })

  it('previews a move to the top level', async () => {
    vi.mocked(getMovePreview).mockResolvedValue(preview({ new_path: [] }))
    render(<MoveGroupDialog group={team} groups={groups} onMoved={() => {}} onClose={() => {}} />)
    fireEvent.click(screen.getByText('Top level'))
    fireEvent.click(screen.getByRole('button', { name: 'Review move' }))
    await screen.findByText('Inherited access will change')
    expect(getMovePreview).toHaveBeenCalledWith(4, null)
    expect(screen.getByTestId('move-after-path')).toHaveTextContent('Top level › Team')
  })

  it('blocks Top level in the picker with the group whose admins decide (#3605)', () => {
    const limited = groups.map((g) => (g.id === 1 ? { ...g, can_place_boards: false } : g))
    render(<MoveGroupDialog group={team} groups={limited} onMoved={() => {}} onClose={() => {}} />)
    const top = screen.getByRole('button', { name: /^Top level/ })
    expect(top).toHaveAttribute('aria-disabled', 'true')
    expect(top).toHaveAccessibleDescription('Parent group admins only: Root')
    fireEvent.click(top)
    expect(top).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('button', { name: 'Review move' })).toBeDisabled()
  })

  it('says before the move that it cannot be undone, and whose admins can move it back (#3605)', async () => {
    const inherited = grp({ ...team, current_user_role_source: { id: 1, name: 'Root' } })
    vi.mocked(getMovePreview).mockResolvedValue(preview({ new_path: [], links_revoked: { invite: 1, share: 0 } }))
    vi.mocked(moveGroup).mockResolvedValue({ group: inherited, history_entry_id: 9, undo_expires_at: '', cards_unassigned: 0 })
    const onMoved = vi.fn()
    render(<MoveGroupDialog group={inherited} groups={groups.map((g) => (g.id === 4 ? inherited : g))} onMoved={onMoved} onClose={() => {}} initialTarget={null} />)
    expect(await screen.findByText(/Nothing is deleted\. You won’t be able to undo this move: only an admin of Team can move it back\./)).toBeInTheDocument()
    expect(screen.getByText('Logged in the audit trail. You can’t undo this move.')).toBeInTheDocument()
    expect(screen.getByText('They stay unassigned.')).toBeInTheDocument()
    expect(screen.queryByText(/can be undone|You can undo|Undo puts|Undo doesn/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Move group' }))
    await waitFor(() => expect(onMoved).toHaveBeenCalledWith(expect.anything(), null, false))
  })

  it('omits the reasons on zero-count rows and names the fallbacks', async () => {
    vi.mocked(getMovePreview).mockResolvedValue(preview({ moves: { groups: 1, boards: 0, direct_members: 0 }, access: { lost: 0, gained: 0, role_changed: 0, unchanged: 2 } }))
    const orphan = grp({ id: 7, name: 'Orphan', parent: 77 })
    render(<MoveGroupDialog group={orphan} groups={[...groups, orphan]} onMoved={() => {}} onClose={() => {}} initialTarget={99} />)
    await screen.findByText('Inherited access will change')
    expect(screen.getByRole('dialog', { name: 'Move “Orphan” to the new parent?' })).toBeInTheDocument()
    expect(screen.getByText(/It has no subgroups\. Nothing is deleted/)).toBeInTheDocument()
    expect(screen.queryByText(/they only had it through/)).not.toBeInTheDocument()
    expect(screen.queryByText(/gain access through/)).not.toBeInTheDocument()
  })

  it('names the fallback old and new parents when the rows have counts', async () => {
    vi.mocked(getMovePreview).mockResolvedValue(preview())
    const orphan = grp({ id: 7, name: 'Orphan', parent: 77 })
    render(<MoveGroupDialog group={orphan} groups={[...groups, orphan]} onMoved={() => {}} onClose={() => {}} initialTarget={99} />)
    await screen.findByText('Inherited access will change')
    expect(screen.getByText(/they only had it through its old parent/)).toBeInTheDocument()
    expect(screen.getByText(/gain access through the new parent/)).toBeInTheDocument()
  })
})

describe('GroupDetailPanel Move… button (#3031)', () => {
  it('shows Move… only with onMove', () => {
    const onMove = vi.fn()
    const user = { id: 7, is_site_admin: false } as unknown as User
    const { rerender } = render(<MemoryRouter><GroupDetailPanel user={user} group={team} path={[root, platform]} subgroups={[]} onStar={() => {}} onSelect={() => {}} onMove={onMove} /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'Move…' }))
    expect(onMove).toHaveBeenCalledWith(team)
    rerender(<MemoryRouter><GroupDetailPanel user={user} group={team} path={[root, platform]} subgroups={[]} onStar={() => {}} onSelect={() => {}} /></MemoryRouter>)
    expect(screen.queryByRole('button', { name: 'Move…' })).not.toBeInTheDocument()
  })
})
