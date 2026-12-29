import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { filledAlert, filledAlerts } from './findAlert'
import userEvent from '@testing-library/user-event'
import { AxiosError } from 'axios'
import MoveBoardModal from '../components/Board/MoveBoardModal'
import { listAllGroups } from '../api/groups'
import { moveBoardToGroup } from '../api/boards'

vi.mock('../api/groups', () => ({ listAllGroups: vi.fn() }))
vi.mock('../api/boards', () => ({ moveBoardToGroup: vi.fn() }))

// #1900 — MoveBoardModal write flow, blocked rows, keyboard and failure copy.
const g = (id: number, name: string, parent: number | null, can = true) =>
  ({ id, name, parent, can_place_boards: can }) as never
const board = (group: number | null) => ({ id: 3, name: 'Roadmap', group }) as never
const httpError = (status: number) => new AxiosError('x', 'ERR', undefined, undefined, { status } as never)

function setup(group: number | null = null) {
  const props = { board: board(group), onMoved: vi.fn(), onClose: vi.fn() }
  render(<MoveBoardModal {...props} />)
  return props
}

describe('MoveBoardModal flow', () => {
  beforeEach(() => {
    vi.mocked(listAllGroups).mockReset().mockResolvedValue([g(1, 'Eng', null), g(2, 'Locked', null, false), g(3, 'Platform', 1)])
    vi.mocked(moveBoardToGroup).mockReset()
  })

  it('moves to the chosen group, then notifies and closes', async () => {
    const updated = { id: 3, group: 1 }
    vi.mocked(moveBoardToGroup).mockResolvedValue(updated as never)
    const user = userEvent.setup()
    const props = setup()
    await user.click(await screen.findByRole('radio', { name: /Eng/ }))
    await user.click(screen.getByRole('button', { name: 'Move' }))
    await waitFor(() => expect(props.onMoved).toHaveBeenCalledWith(updated))
    expect(moveBoardToGroup).toHaveBeenCalledWith(3, 1)
    expect(props.onClose).toHaveBeenCalled()
  })

  it('moving back to Personal sends null', async () => {
    vi.mocked(moveBoardToGroup).mockResolvedValue({} as never)
    const user = userEvent.setup()
    setup(1)
    await user.click(await screen.findByRole('radio', { name: /Personal/ }))
    await user.click(screen.getByRole('button', { name: 'Move' }))
    await waitFor(() => expect(moveBoardToGroup).toHaveBeenCalledWith(3, null))
  })

  it('a blocked group shows its reason, stays focusable and cannot be selected', async () => {
    const user = userEvent.setup()
    setup()
    const locked = await screen.findByRole('radio', { name: /Locked/ })
    expect(locked).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByText('Group admins only')).toBeInTheDocument()
    await user.click(locked)
    expect(locked).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByRole('button', { name: 'Move' })).toBeDisabled()
  })

  it('the board\'s current group reads "Current group" and a blocked parent opens onto a placeable child', async () => {
    vi.mocked(listAllGroups).mockResolvedValue([g(1, 'Eng', null, false), g(3, 'Platform', 1)])
    setup(1)
    expect(await screen.findByText('Current group')).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /Platform/ })).toBeInTheDocument()
  })

  it('without admin standing on the current group, Personal and every other group are blocked with the reason', async () => {
    vi.mocked(listAllGroups).mockResolvedValue([g(1, 'Eng', null, false), g(4, 'Design', null), g(3, 'Platform', 1)])
    const user = userEvent.setup()
    setup(1)
    const personal = await screen.findByRole('radio', { name: /Personal/ })
    const design = screen.getByRole('radio', { name: /Design/ })
    const platform = screen.getByRole('radio', { name: /Platform/ })
    for (const row of [personal, design, platform]) {
      expect(row).toHaveAttribute('aria-disabled', 'true')
      expect(row).toHaveAccessibleDescription('Current group admins only')
    }
    // The current group stays choosable ("leave it where it is").
    expect(screen.getByRole('radio', { name: /Eng/ })).not.toHaveAttribute('aria-disabled')
    expect(screen.getByText("Only an admin of this board's current group can move it out of that group.")).toBeInTheDocument()
    await user.click(personal)
    await user.click(design)
    expect(personal).toHaveAttribute('aria-checked', 'false')
    expect(design).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByRole('button', { name: 'Move' })).toBeDisabled()
    // Arrow keys still reach a blocked row but do not select it.
    screen.getByRole('radio', { name: /Eng/ }).focus()
    await user.keyboard('{ArrowUp}')
    expect(personal).toHaveFocus()
    expect(personal).toHaveAttribute('aria-checked', 'false')
    expect(moveBoardToGroup).not.toHaveBeenCalled()
  })

  it('with admin standing on the current group, Personal and placeable groups are not blocked', async () => {
    vi.mocked(listAllGroups).mockResolvedValue([g(1, 'Eng', null), g(4, 'Design', null)])
    setup(1)
    const personal = await screen.findByRole('radio', { name: /Personal/ })
    expect(personal).not.toHaveAttribute('aria-disabled')
    expect(screen.getByRole('radio', { name: /Design/ })).not.toHaveAttribute('aria-disabled')
    expect(screen.queryByText('Current group admins only')).not.toBeInTheDocument()
  })

  describe('a board in a subgroup (#3605)', () => {
    // Company (9) > Division (10) > Team (11, current) > Inner (12), and Sibling (13) under Division;
    // Second (15) is under Company and Other (14) is top level.
    const tree = (company: boolean, division: boolean) => [
      g(9, 'Company', null, company), g(10, 'Division', 9, division), g(11, 'Team', 10), g(12, 'Inner', 11),
      g(13, 'Sibling', 10), g(14, 'Other', null), g(15, 'Second', 9),
    ]
    const reason = 'Parent group admins only'

    it.each([
      ['its own admin may choose only groups inside it', false, [/Personal/, /Other/, /Second/, /Sibling/], [/Inner/, /Team/]],
      ['an admin of the middle group may choose groups inside that group', true, [/Personal/, /Other/, /Second/], [/Division/, /Sibling/, /Inner/, /Team/]],
    ])('%s', async (_title, division, blocked, open) => {
      vi.mocked(listAllGroups).mockResolvedValue(tree(false, division))
      setup(11)
      for (const name of blocked) {
        const row = await screen.findByRole('radio', { name })
        expect(row).toHaveAttribute('aria-disabled', 'true')
        expect(row).toHaveAccessibleDescription(reason)
      }
      // Fixture trees start open, except below the current group: no choice there yet.
      if (!screen.queryByRole('radio', { name: /Inner/ })) {
        await userEvent.setup().click(screen.getByRole('button', { name: 'Expand Team' }))
      }
      for (const name of open) {
        expect(screen.getByRole('radio', { name })).not.toHaveAttribute('aria-disabled')
      }
      const hint = screen.getByText('Only an admin of Company can move this board out of Company.')
      // Outside the scrolling list, so it shows whatever the scroll position.
      expect(screen.getByRole('radiogroup')).not.toContainElement(hint)
    })

    it('an admin of the top-level group may choose every group and Personal', async () => {
      vi.mocked(listAllGroups).mockResolvedValue(tree(true, true))
      setup(11)
      expect(await screen.findByRole('radio', { name: /Personal/ })).not.toHaveAttribute('aria-disabled')
      expect(screen.getByRole('radio', { name: /Other/ })).not.toHaveAttribute('aria-disabled')
      expect(screen.queryByText(reason)).not.toBeInTheDocument()
    })
  })

  it('a personal board blocks nothing for the leave rule', async () => {
    vi.mocked(listAllGroups).mockResolvedValue([g(4, 'Design', null)])
    setup(null)
    expect(await screen.findByRole('radio', { name: /Design/ })).not.toHaveAttribute('aria-disabled')
    expect(screen.queryByText('Current group admins only')).not.toBeInTheDocument()
  })

  it('a current group missing from the list leaves the server to decide', async () => {
    vi.mocked(listAllGroups).mockResolvedValue([g(4, 'Design', null)])
    setup(9)
    expect(await screen.findByRole('radio', { name: /Personal/ })).not.toHaveAttribute('aria-disabled')
    expect(screen.getByRole('radio', { name: /Design/ })).not.toHaveAttribute('aria-disabled')
  })

  it('expands and collapses a parent group', async () => {
    vi.mocked(listAllGroups).mockResolvedValue([g(1, 'Eng', null, false), g(3, 'Platform', 1, false)])
    const user = userEvent.setup()
    setup()
    await user.click(await screen.findByRole('button', { name: 'Expand Eng' }))
    expect(screen.getByRole('radio', { name: /Platform/ })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Collapse Eng' }))
    expect(screen.queryByRole('radio', { name: /Platform/ })).not.toBeInTheDocument()
    expect(screen.getByText('You can only place boards in groups where you are an admin.')).toBeInTheDocument()
  })

  it('arrow keys move focus and select the row, skipping selection on a blocked row', async () => {
    const user = userEvent.setup()
    setup()
    const personal = await screen.findByRole('radio', { name: /Personal/ })
    personal.focus()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('radio', { name: /Eng/ })).toHaveFocus()
    expect(screen.getByRole('radio', { name: /Eng/ })).toHaveAttribute('aria-checked', 'true')
    await user.keyboard('{End}')
    expect(screen.getByRole('radio', { name: /Locked/ })).toHaveFocus()
    expect(screen.getByRole('radio', { name: /Locked/ })).toHaveAttribute('aria-checked', 'false')
    await user.keyboard('{Home}')
    expect(personal).toHaveFocus()
    await user.keyboard('{ArrowUp}')
    expect(screen.getByRole('radio', { name: /Locked/ })).toHaveFocus()
  })

  it('a 403 on a group target shows the group-specific message and keeps the modal open', async () => {
    vi.mocked(moveBoardToGroup).mockRejectedValue(httpError(403))
    const user = userEvent.setup()
    const props = setup()
    await user.click(await screen.findByRole('radio', { name: /Eng/ }))
    await user.click(screen.getByRole('button', { name: 'Move' }))
    await waitFor(() => expect(filledAlert()).toHaveTextContent('Could not move this board to that group.'))
    expect(props.onClose).not.toHaveBeenCalled()
  })

  it('a 403 on a board that is in a group says only an admin of that group can move it out', async () => {
    vi.mocked(moveBoardToGroup).mockRejectedValue(httpError(403))
    const user = userEvent.setup()
    setup(5)
    await user.click(await screen.findByRole('radio', { name: /Personal/ }))
    await user.click(screen.getByRole('button', { name: 'Move' }))
    await waitFor(() => expect(filledAlert()).toHaveTextContent('Only an admin of that group (for a subgroup, of its top-level group) can move it.'))
  })

  it('a 403 moving between two groups names both admin requirements, not only the leave rule', async () => {
    vi.mocked(moveBoardToGroup).mockRejectedValue(httpError(403))
    const user = userEvent.setup()
    const props = setup(5)
    await user.click(await screen.findByRole('radio', { name: /Eng/ }))
    await user.click(screen.getByRole('button', { name: 'Move' }))
    await waitFor(() =>
      expect(filledAlert()).toHaveTextContent(
        "You must be an admin of this board's group and of the group you are moving it to.",
      ),
    )
    expect(filledAlert()).not.toHaveTextContent('Only an admin of that group (for a subgroup, of its top-level group) can move it.')
    expect(props.onClose).not.toHaveBeenCalled()
  })

  it('a server error shows the generic message and choosing again clears it', async () => {
    vi.mocked(moveBoardToGroup).mockRejectedValue(httpError(500))
    const user = userEvent.setup()
    setup()
    await user.click(await screen.findByRole('radio', { name: /Eng/ }))
    await user.click(screen.getByRole('button', { name: 'Move' }))
    await waitFor(() => expect(filledAlert()).toHaveTextContent('Could not move this board. Try again.'))
    await user.click(screen.getByRole('radio', { name: /Personal/ }))
    expect(filledAlerts()).toHaveLength(0)
  })

  it('shows a load error when groups cannot be fetched', async () => {
    vi.mocked(listAllGroups).mockRejectedValue(new Error('down'))
    setup()
    expect(await screen.findByText('Could not load groups. Please try again.')).toBeInTheDocument()
  })

  it('shows an empty note when there are no groups', async () => {
    vi.mocked(listAllGroups).mockResolvedValue([])
    setup()
    expect(await screen.findByText('No groups available.')).toBeInTheDocument()
  })
})
