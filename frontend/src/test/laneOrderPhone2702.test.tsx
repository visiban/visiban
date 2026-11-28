import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { MemoryRouter, useSearchParams } from 'react-router-dom'
import type { Swimlane } from '../types'
import LaneOrderControl from '../components/Board/LaneOrderControl'
import { ordinal } from '../utils/laneSort'
import { useLaneSort } from '../hooks/useLaneSort'

// #2702 — Lane order as a bottom sheet below sm, with Move up / Move down.

const phone = vi.hoisted(() => ({ value: true }))
vi.mock('../hooks/useIsPhoneViewport', () => ({ useIsPhoneViewport: () => phone.value }))

const lane = (id: number, name: string) =>
  ({ id, name, position: id, custom_field_values: [], wip_limit: null, limit_column_ids: null, effective_health_status: null }) as unknown as Swimlane
const initial = [lane(1, 'Alpha'), lane(2, 'Bravo'), lane(3, 'Charlie')]

function Harness({ isAdmin = true, onPersist }: { isAdmin?: boolean; onPersist?: (ids: number[]) => void }) {
  const [lanes, setLanes] = useState(initial)
  const [searchParams, setSearchParams] = useSearchParams()
  const state = useLaneSort({ swimlanes: lanes, laneFieldDefs: [], cardFieldDefs: [], isAdmin, cards: [], columns: [], shownCardIds: null, searchParams, setSearchParams })
  const reorder = (ids: number[]) => {
    onPersist?.(ids)
    setLanes(ids.map((id) => lanes.find((l) => l.id === id) ?? initial.find((l) => l.id === id)!))
  }
  return <LaneOrderControl state={state} lanes={lanes} isAdmin={isAdmin} hiddenLaneCount={0} memberCount={5} onReorderLanes={reorder} />
}

const setup = (props: Parameters<typeof Harness>[0] = {}) => {
  const user = userEvent.setup()
  render(<MemoryRouter initialEntries={['/b/1?view=board']}><Harness {...props} /></MemoryRouter>)
  return user
}
const trigger = () => screen.getByRole('button', { name: /^Lanes: Board order/ })

describe('Lane order bottom sheet (#2702)', () => {
  it('opens as a modal sheet with a scrim below sm and returns focus on Done, Escape and the scrim', async () => {
    const user = setup()
    await user.click(trigger())
    const dialog = screen.getByRole('dialog', { name: 'Lane order' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(dialog).toHaveAttribute('data-variant', 'sheet')
    expect(dialog.className).toContain('max-sm:fixed')
    await user.click(within(dialog).getByRole('button', { name: 'Done' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trigger()).toHaveFocus()

    await user.click(trigger())
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trigger()).toHaveFocus()

    await user.click(trigger())
    await user.click(document.querySelector('[data-lane-order-scrim]') as HTMLElement)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trigger()).toHaveFocus()
  })

  it('is a non-modal popover above the phone breakpoint', async () => {
    phone.value = false
    const user = setup()
    await user.click(trigger())
    const dialog = screen.getByRole('dialog', { name: 'Lane order' })
    expect(dialog).not.toHaveAttribute('aria-modal')
    expect(dialog).toHaveAttribute('data-variant', 'popover')
    phone.value = true
  })

  it('offers Reorder lanes to admins only', async () => {
    const user = setup({ isAdmin: false })
    await user.click(trigger())
    expect(screen.queryByRole('button', { name: 'Reorder lanes' })).toBeNull()
  })

  it('moves a lane up and down, keeps focus on the pressed button, outlines the row and announces', async () => {
    const persist = vi.fn()
    const user = setup({ onPersist: persist })
    await user.click(trigger())
    await user.click(screen.getByRole('button', { name: 'Reorder lanes' }))
    expect(screen.getByText('This is the board order. Moving a lane changes it for all 5 members.')).toBeInTheDocument()

    const up = screen.getByRole('button', { name: 'Move Charlie up' })
    await user.click(up)
    expect(persist).toHaveBeenLastCalledWith([1, 3, 2])
    expect(up).toHaveFocus()
    const rows = within(screen.getByRole('list', { name: 'Lanes in board order' })).getAllByRole('listitem')
    expect(rows.map((r) => r.textContent?.replace(/[↑↓]/g, ''))).toEqual(['Alpha', 'Charlie', 'Bravo'])
    expect(rows[1]).toHaveAttribute('data-moved')
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Charlie moved up. Now 2nd of 3 lanes.'))

    await user.click(screen.getByRole('button', { name: 'Move Charlie down' }))
    expect(persist).toHaveBeenLastCalledWith([1, 2, 3])
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Charlie moved down. Now 3rd of 3 lanes.'))
  })

  it('disables Move up on the first lane and Move down on the last, with the reason in the name', async () => {
    const persist = vi.fn()
    const user = setup({ onPersist: persist })
    await user.click(trigger())
    await user.click(screen.getByRole('button', { name: 'Reorder lanes' }))
    const first = screen.getByRole('button', { name: 'Move Alpha up, already first' })
    const last = screen.getByRole('button', { name: 'Move Charlie down, already last' })
    expect(first).toHaveAttribute('aria-disabled', 'true')
    expect(last).toHaveAttribute('aria-disabled', 'true')
    await user.click(first)
    await user.click(last)
    expect(persist).not.toHaveBeenCalled()
  })

  it('undoes the last move, and Back to lane order returns to the sort controls', async () => {
    const persist = vi.fn()
    const user = setup({ onPersist: persist })
    await user.click(trigger())
    await user.click(screen.getByRole('button', { name: 'Reorder lanes' }))
    expect(screen.getByRole('button', { name: 'Undo' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Move Bravo down' }))
    await user.click(screen.getByRole('button', { name: 'Undo' }))
    expect(persist).toHaveBeenLastCalledWith([1, 2, 3])
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Last move undone.'))
    await user.click(screen.getByRole('button', { name: 'Back to lane order' }))
    expect(screen.getByText('This is the board order. Everyone sees it. Pick a field to sort your own view.')).toBeInTheDocument()
  })

  it('formats ordinals', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22].map((n) => ordinal(n))).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd'])
  })
})
