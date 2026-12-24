import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { Group, User } from '../types'

vi.mock('../api/groups', () => ({ getGroupBoards: vi.fn().mockResolvedValue([]) }))
import GroupDetailPanel from '../components/Group/Browser/GroupDetailPanel'

const grp = (over: Partial<Group>) => ({
  id: 2, name: 'Platform', description: '', is_starred: false, navigation_only: false, can_place_boards: false,
  member_count: 3, board_count: 0, subgroup_count: 0, parent: 1, current_user_role: 'admin', current_user_role_source: null,
  custom_direct_count: 0, effective_health_status: null, health_status_source: null, health_status_changed_at: null,
  ...over,
}) as unknown as Group
const parent = grp({ id: 1, name: 'Engineering', parent: null })

function renderPanel(group: Group, path: Group[], isSiteAdmin = false, onSelect: (id: number) => void = () => {}) {
  return render(
    <MemoryRouter>
      <GroupDetailPanel user={{ id: 7, is_site_admin: isSiteAdmin } as unknown as User} group={group} path={path} subgroups={[]}
        onStar={() => {}} onSelect={onSelect} />
    </MemoryRouter>,
  )
}

describe('GroupDetailPanel group path (#2883)', () => {
  it('wraps a long parent name in its button and selects the parent on click', () => {
    const onSelect = vi.fn()
    renderPanel(grp({}), [parent], false, onSelect)
    const button = screen.getByRole('button', { name: 'Engineering' })
    expect(screen.getByText('Engineering', { selector: 'span' })).toHaveClass('min-w-0', 'break-words')
    expect(button).toHaveClass('max-w-full')
    expect(button).not.toHaveClass('truncate')
    fireEvent.click(button)
    expect(onSelect).toHaveBeenCalledWith(1)
  })
})

describe('GroupDetailPanel access line (#3034)', () => {
  it('says Custom access with the direct count when the group has raising direct roles', () => {
    renderPanel(grp({ custom_direct_count: 2 }), [parent])
    const chip = screen.getByText('Custom access · 2 direct')
    expect(chip.closest('[data-access]')).toHaveAttribute('data-access', 'direct')
  })

  it('says Inherits access from the parent when the count is 0', () => {
    renderPanel(grp({}), [parent])
    const chip = screen.getByText('Inherits access from Engineering')
    expect(chip.closest('[data-access]')).toHaveAttribute('data-access', 'inherited')
  })

  it('says nothing on a root group', () => {
    renderPanel(grp({ id: 1, name: 'Engineering', parent: null }), [])
    expect(screen.queryByTestId('panel-access-summary')).toBeNull()
  })

  it('shows no admin summary to someone who does not administer the group', () => {
    renderPanel(grp({ current_user_role: 'member', custom_direct_count: 2 }), [parent])
    expect(screen.queryByTestId('panel-access-summary')).toBeNull()
  })

  it('tells a member whose access is inherited where it comes from, in plain words', () => {
    renderPanel(grp({ current_user_role: 'member', current_user_role_source: { id: 1, name: 'Engineering' } }), [parent])
    expect(screen.getByTestId('panel-access-plain')).toHaveTextContent('Access comes from Engineering')
    expect(screen.queryByTestId('panel-access-summary')).toBeNull()
  })

  it('tells a direct member so', () => {
    renderPanel(grp({ current_user_role: 'member', current_user_role_source: null }), [parent])
    expect(screen.getByTestId('panel-access-plain')).toHaveTextContent("You're a direct member")
  })

  it('shows the plain line to no admin, who gets the badge summary instead', () => {
    renderPanel(grp({ current_user_role: 'admin' }), [parent])
    expect(screen.queryByTestId('panel-access-plain')).toBeNull()
  })

  it('tells an all-content user they have full access, never that they are a direct member', () => {
    renderPanel(grp({ current_user_role: 'site_admin', current_user_role_source: null }), [parent])
    const line = screen.getByTestId('panel-access-plain')
    expect(line).toHaveTextContent('You have full access')
    expect(line).not.toHaveTextContent('direct member')
  })
})
