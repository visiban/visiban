import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import GroupDeleteImpact from '../components/Group/GroupDeleteImpact'
import { getGroupDescendantBoardsPaged } from '../api/groups'

vi.mock('../api/groups', () => ({ getGroupDescendantBoardsPaged: vi.fn() }))

const read = vi.mocked(getGroupDescendantBoardsPaged)
const boards = (count: number) => read.mockResolvedValue({ count, offset: 0, page_size: 1, results: [] })
const text = () => screen.getByText(/permanently deletes/).parentElement?.textContent ?? ''

describe('GroupDeleteImpact (#3669)', () => {
  beforeEach(() => { read.mockReset() })

  it('no boards', async () => {
    boards(0)
    render(<GroupDeleteImpact groupId={7} subgroupCount={0} />)
    expect(await screen.findByText('There are no boards in the group.')).toBeInTheDocument()
    expect(text()).toContain('This permanently deletes the group. This cannot be undone.')
    expect(read).toHaveBeenCalledWith(7, 0, 1)
  })

  it('one board', async () => {
    boards(1)
    render(<GroupDeleteImpact groupId={7} subgroupCount={0} />)
    expect(await screen.findByRole('status')).toHaveTextContent(
      'The 1 board in the group is not deleted. It becomes a personal board, and people who had access to it through the group lose that access.',
    )
  })

  it('several boards', async () => {
    boards(3)
    render(<GroupDeleteImpact groupId={7} subgroupCount={0} />)
    expect(await screen.findByText(
      'The 3 boards in the group are not deleted. They become personal boards, and people who had access to them through the group lose that access.',
    )).toBeInTheDocument()
  })

  it.each([
    [1, 'This permanently deletes the group and its 1 subgroup.'],
    [2, 'This permanently deletes the group and its 2 subgroups.'],
  ])('with %i subgroups, counts boards across them', async (n, first) => {
    boards(4)
    render(<GroupDeleteImpact groupId={7} subgroupCount={n} />)
    expect(await screen.findByText(
      'The 4 boards in the group and its subgroups are not deleted. They become personal boards, and people who had access to them through these groups lose that access.',
    )).toBeInTheDocument()
    expect(text()).toContain(first)
  })

  it('states no subgroup number when the count is not known', async () => {
    boards(0)
    render(<GroupDeleteImpact groupId={7} subgroupCount={null} />)
    expect(await screen.findByText('There are no boards in the group and its subgroups.')).toBeInTheDocument()
    expect(text()).toContain('This permanently deletes the group and its subgroups. This cannot be undone.')
  })

  it.each([
    ['still loading', () => read.mockReturnValue(new Promise(() => {}))],
    ['the read fails', () => read.mockRejectedValue(new Error('boom'))],
  ])('states no board number while %s', async (_name, arrange) => {
    arrange()
    render(<GroupDeleteImpact groupId={7} subgroupCount={0} />)
    await Promise.resolve()
    expect(screen.getByRole('status')).toHaveTextContent(
      'No boards are deleted. Any board in the group becomes a personal board, and people who had access to it through the group lose that access.',
    )
  })
})
