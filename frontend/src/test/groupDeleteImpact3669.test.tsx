import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import GroupDeleteImpact from '../components/Group/GroupDeleteImpact'
import { getGroupDescendantBoardsPaged, listAllGroups } from '../api/groups'
import type { Group } from '../types'

vi.mock('../api/groups', () => ({ getGroupDescendantBoardsPaged: vi.fn(), listAllGroups: vi.fn() }))

const read = vi.mocked(getGroupDescendantBoardsPaged)
const list = vi.mocked(listAllGroups)
const boards = (count: number) => read.mockResolvedValue({ count, offset: 0, page_size: 1, results: [] })
const g = (id: number, parent: number | null) => ({ id, parent }) as Group
const status = () => screen.getByRole('status')
const text = () => status().parentElement?.textContent ?? ''
const show = (props: Partial<Parameters<typeof GroupDeleteImpact>[0]> = {}) =>
  render(<GroupDeleteImpact groupId={7} isSubgroup={false} hasSubgroups={false} mayLoseAccess={false} {...props} />)

describe('GroupDeleteImpact (#3669)', () => {
  beforeEach(() => {
    read.mockReset()
    list.mockReset()
    list.mockResolvedValue([g(7, null), g(20, null)])
  })

  it('no boards', async () => {
    boards(0)
    show()
    expect(await screen.findByText('There are no boards in the group.')).toBeInTheDocument()
    expect(text()).toContain('This permanently deletes the group.')
    expect(text()).toContain('This cannot be undone.')
    expect(read).toHaveBeenCalledWith(7, 0, 1)
  })

  it('one board', async () => {
    boards(1)
    show()
    await waitFor(() => expect(status()).toHaveTextContent(
      'The board in the group is not deleted. It becomes a personal board, and people whose access to it came only through the group lose it.',
    ))
  })

  it('several boards, warning a deleter who may lose access', async () => {
    boards(3)
    show({ mayLoseAccess: true })
    await waitFor(() => expect(status()).toHaveTextContent(
      'The 3 boards in the group are not deleted. They become personal boards, and people whose access to them came only through the group lose it. That may include you.',
    ))
  })

  it('says a subgroup delete also ends access from groups above', async () => {
    boards(2)
    show({ isSubgroup: true })
    await waitFor(() => expect(status()).toHaveTextContent(
      'came only through a group, including a group above this one, lose it.',
    ))
  })

  // Counted at every depth from the fresh group list, not the direct children.
  it.each([
    [[g(8, 7)], 'and its 1 subgroup.'],
    [[g(9, 8), g(8, 7)], 'and its 2 subgroups.'],
  ])('with subgroups, counts them and the boards across them', async (subs, ending) => {
    boards(4)
    list.mockResolvedValue([...subs, g(7, null), g(20, null), g(21, 20)])
    show()
    await waitFor(() => expect(text()).toContain(ending))
    expect(status()).toHaveTextContent(
      'The 4 boards in the group and its subgroups are not deleted. They become personal boards, and people whose access to them came only through these groups lose it.',
    )
  })

  it('states no subgroup number when the group list cannot be read', async () => {
    boards(0)
    list.mockRejectedValue(new Error('boom'))
    show({ hasSubgroups: true })
    expect(await screen.findByText('There are no boards in the group and its subgroups.')).toBeInTheDocument()
    expect(text()).toContain('This permanently deletes the group and its subgroups.')
  })

  it.each([
    ['still loading', () => read.mockReturnValue(new Promise(() => {}))],
    ['the read fails', () => read.mockRejectedValue(new Error('boom'))],
  ])('states no board number while %s', async (_name, arrange) => {
    arrange()
    show()
    await Promise.resolve()
    expect(status()).toHaveTextContent(
      'Boards are not deleted. Any board in the group becomes a personal board, and people whose access to it came only through the group lose it.',
    )
  })
})
