import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import GroupDetail from '../pages/GroupDetail'
import { InstanceFlagsContext, DEFAULT_INSTANCE_FLAGS } from '../contexts/InstanceFlagsContext'
import { DEMO_GROUP_STAR_REASON } from '../constants/demoCopy'
import type { User, Group } from '../types'

// #3196 — the hosted demo refuses a group star write, so the button is refused up front.

vi.mock('../hooks/useGroupSocket', () => ({
  useGroupSocket: () => ({ connected: true, status: 'connected', lastEventAt: null, reconnectAttempt: 0 }),
}))

vi.mock('../api/groups', () => ({
  getGroup: vi.fn(),
  getGroupMembers: vi.fn(),
  getSubgroups: vi.fn(),
  getGroupBoards: vi.fn(),
  getGroupDescendantBoardsPaged: vi.fn().mockResolvedValue({ count: 0, offset: 0, page_size: 50, results: [] }),
  listAllGroups: vi.fn().mockResolvedValue([]),
  listInviteLinks: vi.fn().mockResolvedValue([]),
  starGroup: vi.fn().mockResolvedValue({}),
  unstarGroup: vi.fn().mockResolvedValue({}),
}))

vi.mock('../api/boards', () => ({ importBoard: vi.fn() }))

vi.mock('../api/notifications', () => ({
  getUnreadCount: vi.fn().mockResolvedValue(0),
  listNotifications: vi.fn().mockResolvedValue([]),
  markAllRead: vi.fn(),
  markRead: vi.fn(),
}))

vi.mock('../api/auth', () => ({
  getVersion: vi.fn().mockResolvedValue('0.3.0'),
  getSiteConfig: vi.fn().mockResolvedValue({
    registration_open: true, registration_mode: 'open', demo_mode: false, demo_login: null, invite_email_available: false,
  }),
}))

import { getGroup, getGroupMembers, getSubgroups, getGroupBoards, starGroup } from '../api/groups'

const fakeUser: User = {
  id: 1, username: 'visitor', email: 'v@example.com', first_name: 'Vi', last_name: 'Sitor', avatar_url: '',
  display_name: 'Vi Sitor', is_site_admin: false, must_change_password: false, must_change_username: false,
}

const fakeGroup: Group = {
  health_status: null, effective_health_status: null, health_status_source: null, health_status_changed_at: null, health_status_changed_by: null, health_status_note: null, health_review_days: null, health_review_due_at: null,
  id: 1, name: 'Engineering', description: '', owner: fakeUser,
  parent: null, parent_name: null,
  member_count: 1, board_count: 0, subgroup_count: 0, created_at: '',
  default_board_member_role: 'member', allowed_priorities: [], shared_labels: [],
  is_starred: false, navigation_only: false, can_place_boards: false,
}

function renderGroup(demoMode: boolean) {
  return render(
    <InstanceFlagsContext.Provider value={{ ...DEFAULT_INSTANCE_FLAGS, demo_mode: demoMode }}>
      <MemoryRouter initialEntries={['/groups/1']}>
        <Routes>
          <Route path="/groups/:id" element={<GroupDetail user={fakeUser} onLogout={vi.fn()} onUserUpdated={vi.fn()} />} />
        </Routes>
      </MemoryRouter>
    </InstanceFlagsContext.Provider>,
  )
}

describe('GroupDetail star button in demo mode (#3196)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(getGroup as ReturnType<typeof vi.fn>).mockResolvedValue(fakeGroup)
    ;(getGroupMembers as ReturnType<typeof vi.fn>).mockResolvedValue([{ id: 1, user: fakeUser, role: 'member', joined_at: '' }])
    ;(getSubgroups as ReturnType<typeof vi.fn>).mockResolvedValue([])
    ;(getGroupBoards as ReturnType<typeof vi.fn>).mockResolvedValue([])
    ;(starGroup as ReturnType<typeof vi.fn>).mockResolvedValue({})
  })

  it('is aria-disabled with the shared reason and a click does not star', async () => {
    renderGroup(true)
    await screen.findByRole('heading', { level: 2, name: 'Engineering' })
    const btn = screen.getByRole('button', { name: `Star group. ${DEMO_GROUP_STAR_REASON}` })
    expect(btn).toHaveAttribute('aria-disabled', 'true')
    expect(btn).toHaveAttribute('title', DEMO_GROUP_STAR_REASON)
    expect(btn.className).toContain('cursor-not-allowed')
    fireEvent.click(btn)
    expect(starGroup).not.toHaveBeenCalled()
    expect(btn).toHaveTextContent('☆')
  })

  it('still stars outside demo mode', async () => {
    renderGroup(false)
    await screen.findByRole('heading', { level: 2, name: 'Engineering' })
    const btn = screen.getByRole('button', { name: 'Star group' })
    expect(btn).not.toHaveAttribute('aria-disabled')
    fireEvent.click(btn)
    expect(starGroup).toHaveBeenCalledWith(1)
  })
})
