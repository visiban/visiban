import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import BoardMembersModal from '../components/Board/BoardMembersModal'
import type { BoardFull, User } from '../types'

vi.mock('../api/boards', () => ({
  setBoardMember: vi.fn(),
  removeBoardMember: vi.fn(),
}))

import { setBoardMember, removeBoardMember } from '../api/boards'
const mockSetBoardMember = setBoardMember as ReturnType<typeof vi.fn>
const mockRemoveBoardMember = removeBoardMember as ReturnType<typeof vi.fn>

const fakeUser: User = {
  id: 1, username: 'jdoe', email: 'j@example.com', first_name: 'Jane',
  last_name: 'Doe', avatar_url: '', display_name: 'Jane Doe',
  is_site_admin: false, must_change_password: false, must_change_username: false,
}

const fakeBob = {
  id: 2, username: 'bob', display_name: 'Bob Smith', avatar_url: '',
}

const fakeBoard: BoardFull = {
  id: 1, uid: 'boarduid0001', name: 'Test', description: '', group: null, group_name: null,
  archived_card_count: 0,
  columns: [], swimlanes: [], cards: [], labels: [],
  members: [
    { id: 1, user: fakeUser, role: 'admin', is_moderator: false, joined_at: '' },
    { id: 2, user: fakeBob, role: 'member', is_moderator: false, joined_at: '' },
  ],
  staleness_threshold_days: 7, stale_warning_pct: 50, allowed_priorities: [],
  enforce_wip_limits: false, enforce_wip_hard: false, enforce_weight_limits: false, show_wip_at_limit: false, show_row_chip_field_names: true, export_min_role: 'viewer', card_density: 'comfortable', is_starred: false, created_at: '', updated_at: '', current_user_role: 'admin',
  owner: { id: 1, username: 'jdoe', display_name: 'Jane Doe', avatar_url: '' },
  capabilities: { movement_export: false },
  share_token: null,
  share_token_expires_at: null,
  share_link_active: false,
  custom_field_definitions: [],
  swimlane_custom_field_definitions: [],
}

describe('BoardMembersModal', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders member list', () => {
    render(<BoardMembersModal board={fakeBoard} onClose={vi.fn()} onMembersChanged={vi.fn()} />)
    expect(screen.getByText('Board Members')).toBeInTheDocument()
    expect(screen.getByText('Jane Doe')).toBeInTheDocument()
    expect(screen.getByText('Bob Smith')).toBeInTheDocument()
  })

  it('shows role legend', () => {
    render(<BoardMembersModal board={fakeBoard} onClose={vi.fn()} onMembersChanged={vi.fn()} />)
    expect(screen.getByText(/Full access/)).toBeInTheDocument()
    expect(screen.getByText(/Read-only/)).toBeInTheDocument()
  })

  it('renders role dropdowns', () => {
    render(<BoardMembersModal board={fakeBoard} onClose={vi.fn()} onMembersChanged={vi.fn()} />)
    // Custom dropdown triggers (role="combobox") show the current role label
    const combos = screen.getAllByRole('combobox')
    expect(combos.some((c) => c.textContent?.includes('Admin'))).toBe(true)
    expect(combos.some((c) => c.textContent?.includes('Member'))).toBe(true)
  })

  // --- New scenarios for #392 ---

  it('remove member: confirmation prompt appears when × button is clicked', async () => {
    render(<BoardMembersModal board={fakeBoard} onClose={vi.fn()} onMembersChanged={vi.fn()} />)
    // The × button has title "Remove direct board role"
    const removeBtn = screen.getAllByTitle('Remove direct board role')[0]
    await userEvent.setup().click(removeBtn)
    expect(screen.getByText(/from this board\?/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
    // Canonical inline-confirm pattern (#1238): text-xs, full sentence, font-medium Confirm
    expect(screen.getByRole('button', { name: 'Confirm' }).className).toMatch(/\bfont-medium\b/)
    expect(screen.getByText(/from this board\?/).parentElement!.className).toMatch(/\btext-xs\b/)
    expect(screen.getByText(/from this board\?/).parentElement!.className).not.toMatch(/text-\[(8|9|10|11)px\]/)
  })

  it('remove member: confirming calls removeBoardMember and invokes onMembersChanged', async () => {
    mockRemoveBoardMember.mockResolvedValue(undefined)
    const onMembersChanged = vi.fn()
    render(
      <BoardMembersModal
        board={fakeBoard}
        onClose={vi.fn()}
        onMembersChanged={onMembersChanged}
      />
    )
    const user = userEvent.setup()
    const removeBtn = screen.getAllByTitle('Remove direct board role')[0]
    await user.click(removeBtn)
    await user.click(screen.getByRole('button', { name: 'Confirm' }))
    await waitFor(() => {
      expect(mockRemoveBoardMember).toHaveBeenCalledWith(fakeBoard.id, expect.any(Number))
    })
    expect(onMembersChanged).toHaveBeenCalled()
  })

  it('remove member: cancelling confirmation dismisses prompt without API call', async () => {
    const user = userEvent.setup()
    render(<BoardMembersModal board={fakeBoard} onClose={vi.fn()} onMembersChanged={vi.fn()} />)
    const removeBtn = screen.getAllByTitle('Remove direct board role')[0]
    await user.click(removeBtn)
    expect(screen.getByText(/from this board\?/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByText(/from this board\?/)).not.toBeInTheDocument()
    expect(mockRemoveBoardMember).not.toHaveBeenCalled()
  })

  it('remove member: cancelling returns focus to that member\'s remove trigger (#1367)', async () => {
    const user = userEvent.setup()
    render(<BoardMembersModal board={fakeBoard} onClose={vi.fn()} onMembersChanged={vi.fn()} />)
    await user.click(screen.getAllByTitle('Remove direct board role')[0])
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getAllByTitle('Remove direct board role')[0]).toHaveFocus()
  })

  it('role change via dropdown: selecting a new role calls setBoardMember', async () => {
    mockSetBoardMember.mockResolvedValue({ id: 2, user: fakeBob, role: 'viewer', is_moderator: false, joined_at: '' })
    const onMembersChanged = vi.fn()
    const user = userEvent.setup()
    render(
      <BoardMembersModal
        board={fakeBoard}
        onClose={vi.fn()}
        onMembersChanged={onMembersChanged}
      />
    )
    // Find the Bob's role dropdown (second combobox — Admin is first, Member is second)
    const combos = screen.getAllByRole('combobox')
    const bobCombo = combos.find((c) => c.textContent?.includes('Member'))!
    await user.click(bobCombo)
    // Select "Viewer" from the listbox
    const viewerOption = screen.getByRole('option', { name: 'Viewer' })
    await user.click(viewerOption)
    await waitFor(() => {
      expect(mockSetBoardMember).toHaveBeenCalledWith(fakeBoard.id, fakeBob.id, 'viewer')
    })
    expect(onMembersChanged).toHaveBeenCalled()
  })

  it("role change refused: shows the server's reason", async () => {
    mockSetBoardMember.mockRejectedValue(Object.assign(new Error('Bad Request'), {
      response: { status: 400, data: { detail: 'This user is an admin of the board through its group.' } },
    }))
    const user = userEvent.setup()
    render(<BoardMembersModal board={fakeBoard} onClose={vi.fn()} onMembersChanged={vi.fn()} />)
    await user.click(screen.getAllByRole('combobox').find((c) => c.textContent?.includes('Member'))!)
    await user.click(screen.getByRole('option', { name: 'Viewer' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('This user is an admin of the board through its group.')
  })

  it('role change failure: shows an alert and keeps the previous role (#1386)', async () => {
    mockSetBoardMember.mockRejectedValue(new Error('boom'))
    const onMembersChanged = vi.fn()
    const user = userEvent.setup()
    render(<BoardMembersModal board={fakeBoard} onClose={vi.fn()} onMembersChanged={onMembersChanged} />)
    const bobCombo = screen.getAllByRole('combobox').find((c) => c.textContent?.includes('Member'))!
    await user.click(bobCombo)
    await user.click(screen.getByRole('option', { name: 'Viewer' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to update member role. Please try again.')
    expect(onMembersChanged).not.toHaveBeenCalled()
    expect(screen.getAllByRole('combobox').some((c) => c.textContent?.includes('Member'))).toBe(true)
  })

  it('remove failure: shows an alert and keeps the member listed (#1386)', async () => {
    mockRemoveBoardMember.mockRejectedValue(new Error('boom'))
    const onMembersChanged = vi.fn()
    const user = userEvent.setup()
    render(<BoardMembersModal board={fakeBoard} onClose={vi.fn()} onMembersChanged={onMembersChanged} />)
    await user.click(screen.getAllByTitle('Remove direct board role')[0])
    await user.click(screen.getByRole('button', { name: 'Confirm' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to remove member. Please try again.')
    expect(onMembersChanged).not.toHaveBeenCalled()
    expect(screen.getByText('Bob Smith')).toBeInTheDocument()
  })

  // #1290 — the lock keys on the member's real is_site_admin flag (what the
  // server enforces) plus the caller's own, not on the resolved role.
  it('site admin member shows static role text instead of role dropdown', () => {
    const boardWithSiteAdmin: BoardFull = {
      ...fakeBoard,
      members: [
        { id: 1, user: fakeUser, role: 'admin', is_moderator: false, joined_at: '' },
        { id: 3, user: { id: 3, username: 'sysadmin', display_name: 'Sys Admin', avatar_url: '' }, role: 'site_admin', is_moderator: false, is_site_admin: true, joined_at: '' },
      ],
    }
    render(<BoardMembersModal board={boardWithSiteAdmin} onClose={vi.fn()} onMembersChanged={vi.fn()} />)
    expect(screen.getByText('site admin')).toBeInTheDocument()
    // Only one combobox: the admin member's dropdown; site_admin has no dropdown
    const combos = screen.getAllByRole('combobox')
    expect(combos).toHaveLength(1)
  })

  it('locks a site admin whose row has an explicit non-site-admin role, and hides remove', () => {
    const board: BoardFull = {
      ...fakeBoard,
      members: [
        { id: 1, user: fakeUser, role: 'admin', is_moderator: false, joined_at: '' },
        { id: 3, user: { id: 3, username: 'root', display_name: 'Root Admin', avatar_url: '' }, role: 'member', is_moderator: false, is_site_admin: true, joined_at: '' },
      ],
    }
    render(<BoardMembersModal board={board} onClose={vi.fn()} onMembersChanged={vi.fn()} />)
    expect(screen.getAllByRole('combobox')).toHaveLength(1)
    expect(screen.getByTitle('Site administrator — role managed at the instance level')).toHaveTextContent('member')
    // The first row is treated as self and never has remove; the locked row
    // has none either.
    expect(screen.queryAllByTitle('Remove direct board role')).toHaveLength(0)
  })

  it('leaves an all-content member (role "site_admin", not a site admin) editable', () => {
    const board: BoardFull = {
      ...fakeBoard,
      members: [
        { id: 1, user: fakeUser, role: 'admin', is_moderator: false, joined_at: '' },
        { id: null, user: { id: 4, username: 'auditor', display_name: 'Audit Reader', avatar_url: '' }, role: 'site_admin', is_moderator: false, is_site_admin: false, joined_at: '' },
      ],
    }
    render(<BoardMembersModal board={board} onClose={vi.fn()} onMembersChanged={vi.fn()} />)
    expect(screen.getAllByRole('combobox')).toHaveLength(2)
    expect(screen.getByText('Site admin')).toBeInTheDocument()
  })

  // #1300 — a synthesized row (id: null) must pick up the created membership's
  // id so the Remove button appears without a refetch.
  it('shows the Remove button on a synthesized row right after a role is assigned (#1300)', async () => {
    const user = userEvent.setup()
    mockSetBoardMember.mockResolvedValue({ id: 31, user: fakeBob, role: 'viewer', is_moderator: false, joined_at: '' })
    const board: BoardFull = {
      ...fakeBoard,
      members: [
        { id: 1, user: fakeUser, role: 'admin', is_moderator: false, joined_at: '' },
        { id: null, user: fakeBob, role: 'member', is_moderator: false, is_site_admin: false, joined_at: '' },
      ],
    }
    render(<BoardMembersModal board={board} onClose={vi.fn()} onMembersChanged={vi.fn()} />)
    expect(screen.queryAllByTitle('Remove direct board role')).toHaveLength(0)
    await user.click(screen.getAllByRole('combobox')[1])
    await user.click(screen.getByRole('option', { name: 'Viewer' }))
    await waitFor(() => {
      expect(screen.getAllByTitle('Remove direct board role')).toHaveLength(1)
    })
  })

  it('falls back to the role and stays locked when a row has no is_site_admin key', () => {
    const board: BoardFull = {
      ...fakeBoard,
      members: [
        { id: 1, user: fakeUser, role: 'admin', is_moderator: false, joined_at: '' },
        { id: 3, user: { id: 3, username: 'legacy', display_name: 'Legacy Admin', avatar_url: '' }, role: 'site_admin', is_moderator: false, joined_at: '' },
      ],
    }
    render(<BoardMembersModal board={board} onClose={vi.fn()} onMembersChanged={vi.fn()} />)
    expect(screen.getAllByRole('combobox')).toHaveLength(1)
    expect(screen.getByText('site admin')).toBeInTheDocument()
    expect(screen.queryAllByTitle('Remove direct board role')).toHaveLength(0)
  })

  // #1717 — lock keys on a membership-backed row (id !== null) plus the flag.
  const unlockedBoard = (): BoardFull => ({
    ...fakeBoard,
    members: [
      { id: 1, user: fakeUser, role: 'admin', is_moderator: false, joined_at: '' },
      { id: null, user: { id: 6, username: 'groupadmin', display_name: 'Group Admin', avatar_url: '' }, role: 'member', is_moderator: false, is_site_admin: true, joined_at: '' },
      { id: 3, user: { id: 3, username: 'root', display_name: 'Root Admin', avatar_url: '' }, role: 'member', is_moderator: false, is_site_admin: true, joined_at: '' },
    ],
  })

  it('leaves a site-admin row with no membership (id null) editable but locks the membership-backed one (#1717)', () => {
    render(<BoardMembersModal board={unlockedBoard()} onClose={vi.fn()} onMembersChanged={vi.fn()} />)
    expect(screen.getAllByRole('combobox')).toHaveLength(2)
    expect(screen.getAllByTitle('Site administrator — role managed at the instance level')).toHaveLength(1)
  })

  it('leaves an unflagged all-content row (id null, no is_site_admin, role "site_admin") editable (#1717)', () => {
    const board: BoardFull = {
      ...fakeBoard,
      members: [
        { id: 1, user: fakeUser, role: 'admin', is_moderator: false, joined_at: '' },
        { id: null, user: { id: 7, username: 'auditor2', display_name: 'Auditor Two', avatar_url: '' }, role: 'site_admin', is_moderator: false, joined_at: '' },
      ],
    }
    render(<BoardMembersModal board={board} onClose={vi.fn()} onMembersChanged={vi.fn()} />)
    expect(screen.getAllByRole('combobox')).toHaveLength(2)
    expect(screen.queryByTitle('Site administrator — role managed at the instance level')).toBeNull()
  })

  it('shows neither site-admin row locked to a site-admin caller (#1717)', () => {
    render(<BoardMembersModal board={unlockedBoard()} onClose={vi.fn()} onMembersChanged={vi.fn()} currentUserIsSiteAdmin />)
    expect(screen.getAllByRole('combobox')).toHaveLength(3)
    expect(screen.queryByTitle('Site administrator — role managed at the instance level')).toBeNull()
  })

  it('unlocks a site admin member when the caller is a site admin', () => {
    const board: BoardFull = {
      ...fakeBoard,
      members: [
        { id: 1, user: fakeUser, role: 'admin', is_moderator: false, joined_at: '' },
        { id: 3, user: { id: 3, username: 'root', display_name: 'Root Admin', avatar_url: '' }, role: 'member', is_moderator: false, is_site_admin: true, joined_at: '' },
      ],
    }
    render(<BoardMembersModal board={board} onClose={vi.fn()} onMembersChanged={vi.fn()} currentUserIsSiteAdmin />)
    expect(screen.getAllByRole('combobox')).toHaveLength(2)
    expect(screen.getAllByTitle('Remove direct board role')).toHaveLength(1)
  })

  it('remove member: prompt closes on Confirm and the row trigger is disabled while in flight, so it cannot double-submit (#1238)', async () => {
    let resolveRemove: () => void = () => {}
    mockRemoveBoardMember.mockReturnValue(new Promise<void>((r) => { resolveRemove = r }))
    const user = userEvent.setup()
    render(<BoardMembersModal board={fakeBoard} onClose={vi.fn()} onMembersChanged={vi.fn()} />)
    await user.click(screen.getAllByTitle('Remove direct board role')[0])
    await user.click(screen.getByRole('button', { name: 'Confirm' }))
    expect(screen.queryByRole('button', { name: 'Confirm' })).not.toBeInTheDocument()
    expect(mockRemoveBoardMember).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.getAllByTitle('Remove direct board role')[0]).toBeDisabled())
    resolveRemove()
  })
})
