import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useMemo, useState } from 'react'
import { MemoryRouter, useSearchParams } from 'react-router-dom'
import type { BoardOrderChange, LaneView, LaneViewWrite, Swimlane, SwimlaneCustomFieldDefinition } from '../types'
import LaneOrderControl from '../components/Board/LaneOrderControl'
import { useLaneReorder } from '../components/Board/useLaneReorder'
import { useLaneSort } from '../hooks/useLaneSort'
import { useLaneView } from '../hooks/useLaneView'
import { useLiveLaneOrder } from '../hooks/useLiveLaneOrder'
import { deleteLaneView, getLaneView, markLaneViewSeen, saveBoardOrder, saveLaneView } from '../api/boards'
import { ToastProvider } from '../contexts/ToastContext'
import { useToast } from '../contexts/useToast'
import { lanesInMyOrder } from '../utils/laneView'

// #2705 — reordering lanes in My view: from the handle, a list and a drop, for any role. The hooks are wired as
// BoardView wires them, so "the board order is never written" is checked against the real save paths.

vi.mock('../api/boards', () => ({ getLaneView: vi.fn(), saveLaneView: vi.fn(), deleteLaneView: vi.fn(), markLaneViewSeen: vi.fn(), saveBoardOrder: vi.fn() }))
const put = vi.mocked(saveLaneView)
const seen = vi.mocked(markLaneViewSeen)

const lane = (id: number, name: string, priority?: string) => ({
  id, name, position: id, color: '#888888', wip_limit: null, limit_column_ids: null, effective_health_status: null,
  custom_field_values: priority ? [{ field_definition: 7, value: priority }] : [],
}) as unknown as Swimlane
const PRIORITY = { id: 7, name: 'Priority', field_type: 'dropdown', choices: ['Critical', 'High', 'Low'], is_admin_only: false } as SwimlaneCustomFieldDefinition
// Board order Alpha, Bravo, Charlie; by Priority Bravo, Alpha, Charlie.
const LANES = [lane(1, 'Alpha', 'Low'), lane(2, 'Bravo', 'Critical'), lane(3, 'Charlie')]
const DEFS = [PRIORITY]
const phone = vi.hoisted(() => ({ on: false }))
vi.mock('../hooks/useIsPhoneViewport', () => ({ useIsPhoneViewport: () => phone.on }))
const NO_CHANGE = 'The board order did not change.'
const sortView = (): LaneView => ({ is_active: true, kind: 'sort', lane_ids: [3, 1, 2], sort: { key: 'f:7', reverse: false, then_by: null, empty_first: false, pins: [], label: 'Priority', then_by_label: null } })
const manual = (lane_ids: number[]): LaneView => ({ is_active: true, kind: 'manual', sort: null, lane_ids })

let boardId = 900
let clock = 0
const applyBoardOrder = vi.fn()
const bodies = () => put.mock.calls.map((c) => c[1])

function Harness({ id, lanes, defs, hidden, isAdmin }: { id: number; lanes: Swimlane[]; defs: SwimlaneCustomFieldDefinition[]; hidden: number[]; isAdmin: boolean }) {
  const [searchParams, setSearchParams] = useSearchParams()
  const personal = useLaneView(id, true, true)
  const { notify } = useToast()
  const laneSort = useLaneSort({ personal, swimlanes: lanes, laneFieldDefs: defs, cardFieldDefs: [], isAdmin, cards: [], columns: [], shownCardIds: null, searchParams, setSearchParams })
  const live = useLiveLaneOrder({ ordered: laneSort.ordered, sortOn: !!laneSort.sort, quietBoardOrder: !!laneSort.mine, boardOrderIds: useMemo(() => lanes.map((l) => l.id), [lanes]) })
  const [preview, setPreview] = useState<number[] | null>(null)
  const displayed = preview ? lanesInMyOrder(live.displayed, preview) : live.displayed
  const visible = displayed.filter((l) => !hidden.includes(l.id))
  const r = useLaneReorder({
    boardId: id, swimlanes: lanes, visibleIds: visible.map((l) => l.id), shownIds: displayed.map((l) => l.id), previewOrder: setPreview,
    laneSort, memberCount: 14, applySwimlaneOrder: applyBoardOrder, notify, now: () => clock,
  })
  return (
    <>
      <LaneOrderControl state={laneSort} lanes={lanes} isAdmin={isAdmin} memberCount={14} onReorderLanes={r.commitOrder} live={live} />
      {visible.map((l) => (
        <button key={l.id} type="button" data-lane-handle={l.id} aria-label={`Reorder ${l.name}`} aria-pressed={r.pickedLaneId === l.id || undefined}
          onKeyDown={(e) => r.onHandleKeyDown(e, l)} onBlur={() => r.onHandleBlur(l)} onClick={(e) => r.onHandlePress(l, e.currentTarget)}>⠿</button>
      ))}
      <ol aria-label="order">{visible.map((l) => <li key={l.id}>{l.name}{laneSort.newLaneIds.has(l.id) ? ' (New lane)' : ''}</li>)}</ol>
      <button type="button" onClick={() => r.commitDrag(3, [3, ...displayed.map((l) => l.id).filter((x) => x !== 3)])}>Drop Charlie first</button>
      <button type="button" onClick={() => personal?.ownLane(5)}>Echo is mine</button>
      <button type="button" onClick={() => laneSort.setSort(null)}>Sort field deleted</button>
      {r.prompt}
    </>
  )
}

async function renderBoard({ view, change = null, lanes = LANES, hidden = [], isAdmin = false }: { view: LaneView; change?: BoardOrderChange | null; lanes?: Swimlane[]; hidden?: number[]; isAdmin?: boolean }) {
  let server: LaneView | null = view
  vi.mocked(getLaneView).mockImplementation(async () => ({ view: server, board_order_change: change }))
  put.mockImplementation(async (_id, body: LaneViewWrite) => {
    server = { ...body, sort: body.sort && { ...body.sort, label: 'Priority', then_by_label: null } }
    return { view: server, board_order_change: change }
  })
  const id = boardId++
  const tree = (l: Swimlane[], defs = DEFS) => <ToastProvider><MemoryRouter><Harness id={id} lanes={l} defs={defs} hidden={hidden} isAdmin={isAdmin} /></MemoryRouter></ToastProvider>
  const r = render(tree(lanes))
  await waitFor(() => expect(screen.getByRole('button', { name: /^Lanes: My view/ })).toBeInTheDocument())
  return { user: userEvent.setup(), withLanes: (l: Swimlane[]) => r.rerender(tree(l)), withDefs: (defs: SwimlaneCustomFieldDefinition[]) => r.rerender(tree(lanes, defs)) }
}
const order = () => within(screen.getByRole('list', { name: 'order' })).getAllByRole('listitem').map((li) => li.textContent)
const handle = (name: string) => screen.getByRole('button', { name: `Reorder ${name}` })
const press = (name: string, key: string, mods = {}) => act(async () => { fireEvent.keyDown(handle(name), { key, ...mods }) })
const alt = (name: string, key: 'ArrowUp' | 'ArrowDown', mods = {}) => press(name, key, { altKey: true, ...mods })
// The announcer fills its region a moment after the change.
const heard = (text: string) => waitFor(() => expect(screen.getAllByRole('status').map((el) => el.textContent?.trim())).toContain(text))

beforeEach(() => {
  vi.resetAllMocks()
  clock = 0
  phone.on = false
  seen.mockResolvedValue(undefined)
  vi.mocked(deleteLaneView).mockResolvedValue(undefined)
})

describe('Reordering in My view (#2705)', () => {
  it('a member moves a lane of a sorted view: it starts from what is on screen, becomes My order, and Undo brings the sort back', async () => {
    const { user } = await renderBoard({ view: sortView() })
    expect(order()).toEqual(['Bravo', 'Alpha', 'Charlie'])
    handle('Charlie').focus()
    await alt('Charlie', 'ArrowUp')
    expect(order()).toEqual(['Bravo', 'Charlie', 'Alpha'])
    expect(handle('Charlie')).toHaveFocus()
    expect(bodies()).toEqual([expect.objectContaining({ is_active: true, kind: 'manual', lane_ids: [2, 3, 1], sort: expect.objectContaining({ key: 'f:7' }) })])
    expect(screen.getByRole('button', { name: 'Lanes: My view, my order. Change lane order' })).toBeInTheDocument()
    await heard(`Charlie moved to 2nd of 3 lanes in your view. ${NO_CHANGE}`)
    await user.click(screen.getByRole('button', { name: 'Undo' }))
    expect(order()).toEqual(['Bravo', 'Alpha', 'Charlie'])
    expect(bodies().at(-1)).toMatchObject({ kind: 'sort', lane_ids: [3, 1, 2] })
    await heard('Last move undone.')
    expect(saveBoardOrder).not.toHaveBeenCalled()
    expect(applyBoardOrder).not.toHaveBeenCalled()
  })

  it('no role writes the board order from it, an admin included, and a sorted view opens no prompt', async () => {
    const { user } = await renderBoard({ view: sortView(), isAdmin: true })
    await user.click(handle('Charlie'))
    expect(screen.queryByTestId('lane-sorted-prompt')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Drop Charlie first' }))
    await alt('Bravo', 'ArrowDown', { shiftKey: true })
    await press('Alpha', ' ')
    await press('Alpha', 'ArrowUp')
    await press('Alpha', ' ')
    expect(bodies().map((b) => b.lane_ids)).toEqual([[3, 2, 1], [3, 1, 2], [1, 3, 2]])
    expect(saveBoardOrder).not.toHaveBeenCalled()
    expect(applyBoardOrder).not.toHaveBeenCalled()
  })

  it('a lane picked up with Space moves unsaved; Escape brings the sorted view back, Space saves', async () => {
    await renderBoard({ view: sortView() })
    handle('Bravo').focus()
    await press('Bravo', ' ')
    await heard('Bravo picked up. Use the arrow keys to move, Space to drop, Escape to cancel.')
    await press('Bravo', 'ArrowDown')
    expect(order()).toEqual(['Alpha', 'Bravo', 'Charlie'])
    await press('Bravo', 'Escape')
    expect(order()).toEqual(['Bravo', 'Alpha', 'Charlie'])
    await heard('Move canceled. Bravo is back in 1st place.')
    // Picked up and dropped where it was: nothing to save.
    await press('Bravo', ' ')
    await press('Bravo', ' ')
    expect(put).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: /^Lanes: My view, sorted by Priority/ })).toBeInTheDocument()
    await press('Bravo', ' ')
    await press('Bravo', 'ArrowDown')
    await press('Bravo', ' ')
    expect(order()).toEqual(['Alpha', 'Bravo', 'Charlie'])
    expect(bodies()).toEqual([expect.objectContaining({ kind: 'manual', lane_ids: [1, 2, 3] })])
    await heard(`Bravo moved to 2nd of 3 lanes in your view. ${NO_CHANGE}`)
  })

  it('going back to the board order with a lane picked up puts it back', async () => {
    const { user } = await renderBoard({ view: manual([3, 2, 1]) })
    await press('Charlie', ' ')
    await press('Charlie', 'ArrowDown')
    expect(order()).toEqual(['Bravo', 'Charlie', 'Alpha'])
    await user.click(screen.getByRole('button', { name: /^Lanes: My view/ }))
    await user.click(within(screen.getByRole('dialog', { name: 'Lane order' })).getByRole('button', { name: 'Board order' }))
    expect(order()).toEqual(['Alpha', 'Bravo', 'Charlie'])
    expect(handle('Charlie')).not.toHaveAttribute('aria-pressed')
  })

  it('moves within 10 seconds are one run for Undo, unless the view was changed another way in between', async () => {
    const { user } = await renderBoard({ view: manual([1, 2, 3]) })
    await alt('Charlie', 'ArrowUp')
    clock = 9_000
    await alt('Charlie', 'ArrowUp')
    await alt('Charlie', 'ArrowUp')
    await heard('Charlie is already first.')
    expect(order()).toEqual(['Charlie', 'Alpha', 'Bravo'])
    await user.click(screen.getByRole('button', { name: 'Undo' }))
    expect(order()).toEqual(['Alpha', 'Bravo', 'Charlie'])

    await alt('Charlie', 'ArrowUp')
    await user.click(screen.getByRole('button', { name: /^Lanes: My view/ }))
    await user.click(within(screen.getByRole('dialog', { name: 'Lane order' })).getByRole('radio', { name: 'Priority' }))
    expect(order()).toEqual(['Bravo', 'Alpha', 'Charlie'])
    await alt('Alpha', 'ArrowUp')
    await user.click(screen.getByRole('button', { name: 'Undo' }))
    // Back to the sort that move replaced, not to the order before the first one.
    expect(order()).toEqual(['Bravo', 'Alpha', 'Charlie'])
  })

  it('places a lane among the lanes on screen, and keeps the ones a filter hides', async () => {
    const { user } = await renderBoard({ view: manual([1, 2, 3]), hidden: [2] })
    await alt('Charlie', 'ArrowUp')
    expect(bodies()).toEqual([expect.objectContaining({ lane_ids: [3, 1, 2] })])
    await heard(`Charlie moved to 1st of 2 lanes in your view. ${NO_CHANGE}`)
    await user.click(screen.getByRole('button', { name: 'Undo' }))
    expect(order()).toEqual(['Alpha', 'Charlie'])
  })

  it('a move that is not saved stays on screen and says so', async () => {
    await renderBoard({ view: manual([1, 2, 3]) })
    put.mockRejectedValueOnce(new Error('500'))
    await alt('Charlie', 'ArrowUp')
    expect(await screen.findByText("Your view wasn't saved. It will be lost when you leave this board.")).toBeInTheDocument()
    expect(order()).toEqual(['Alpha', 'Charlie', 'Bravo'])
  })

  it('every member reorders from the Reorder lanes list, sorted or not, with its own Undo', async () => {
    const { user } = await renderBoard({ view: sortView() })
    await user.click(screen.getByRole('button', { name: /^Lanes: My view/ }))
    const dialog = within(screen.getByRole('dialog', { name: 'Lane order' }))
    await user.click(dialog.getByRole('button', { name: 'Reorder lanes' }))
    expect(dialog.getByText('Only you see this order. It follows you to every device. Teammates still see the board order.')).toBeInTheDocument()
    expect(dialog.queryByText(/This is the board order/)).not.toBeInTheDocument()
    const list = () => within(dialog.getByRole('list', { name: 'Lanes in your view' })).getAllByRole('listitem').map((li) => li.firstChild!.textContent)
    expect(list()).toEqual(['Bravo', 'Alpha', 'Charlie'])
    await user.click(dialog.getByRole('button', { name: 'Move Charlie up' }))
    expect(list()).toEqual(['Bravo', 'Charlie', 'Alpha'])
    expect(dialog.getByRole('button', { name: 'Move Charlie up' })).toHaveFocus()
    await heard(`Charlie moved to 2nd of 3 lanes in your view. ${NO_CHANGE}`)
    await user.click(dialog.getByRole('button', { name: 'Undo' }))
    expect(list()).toEqual(['Bravo', 'Alpha', 'Charlie'])
    expect(bodies().at(-1)).toMatchObject({ kind: 'sort' })
    expect(saveBoardOrder).not.toHaveBeenCalled()
  })
})

describe('The New lane tag (#2705)', () => {
  const four = [...LANES, lane(4, 'Delta')]

  it('a lane added while away joins the end of My order, tagged for this visit, and the server is told', async () => {
    await renderBoard({ view: manual([3, 1, 2]), lanes: four })
    await waitFor(() => expect(order()).toEqual(['Charlie', 'Alpha', 'Bravo', 'Delta (New lane)']))
    expect(seen.mock.calls.map((c) => c[1])).toEqual([{ lanes: [4] }])
    // A move keeps the tag: it lasts until the next visit.
    await alt('Delta', 'ArrowUp')
    expect(order()).toEqual(['Charlie', 'Alpha', 'Delta (New lane)', 'Bravo'])
  })

  it('a lane added now is tagged unless the viewer added it; a deleted one just goes', async () => {
    const { user, withLanes } = await renderBoard({ view: manual([3, 1, 2]) })
    withLanes([...four, lane(5, 'Echo')])
    await waitFor(() => expect(order()).toEqual(['Charlie', 'Alpha', 'Bravo', 'Delta (New lane)', 'Echo (New lane)']))
    await user.click(screen.getByRole('button', { name: 'Echo is mine' }))
    expect(order().at(-1)).toBe('Echo')
    withLanes(four.slice(1))
    expect(order()).toEqual(['Charlie', 'Bravo', 'Delta (New lane)'])
    expect(put).not.toHaveBeenCalled()
  })

  it('is not used while My view is a sort', async () => {
    await renderBoard({ view: sortView(), lanes: four })
    expect(order()).toEqual(['Bravo', 'Alpha', 'Charlie', 'Delta'])
    expect(seen).not.toHaveBeenCalled()
  })
})

describe('The Reorder lanes list in My view (#2705)', () => {
  it('shows no toast over the rows, and closes when My view goes off under it, so no tap reaches the board order', async () => {
    const { user } = await renderBoard({ view: sortView(), isAdmin: true })
    await user.click(screen.getByRole('button', { name: /^Lanes: My view/ }))
    await user.click(screen.getByRole('button', { name: 'Reorder lanes' }))
    await user.click(screen.getByRole('button', { name: 'Move Charlie up' }))
    // Its first move turns the sort into My order, and the list stays.
    await heard(`Charlie moved to 2nd of 3 lanes in your view. ${NO_CHANGE}`)
    expect(document.querySelector('[data-toast-id]')).toBeNull()
    await user.click(screen.getByText('Sort field deleted'))
    expect(screen.queryByRole('button', { name: /^Move Charlie/ })).not.toBeInTheDocument()
    expect(saveBoardOrder).not.toHaveBeenCalled()
  })

  it('on a phone, closes when the field of the view is deleted while it is open, and the sheet stays', async () => {
    phone.on = true
    const { user, withDefs } = await renderBoard({ view: sortView(), isAdmin: true })
    await user.click(screen.getByRole('button', { name: /^Lanes: My view/ }))
    await user.click(screen.getByRole('button', { name: 'Reorder lanes' }))
    expect(screen.getByRole('button', { name: 'Move Charlie up' })).toBeInTheDocument()
    // No press: one outside the sheet would close all of it, list or not.
    withDefs([])
    await waitFor(() => expect(screen.getByRole('button', { name: /^Lanes: Board order/, hidden: true })).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: /^Move Charlie/ })).not.toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Lane order' })).toBeInTheDocument()
    expect(saveBoardOrder).not.toHaveBeenCalled()
  })

  it('keeps the whole sentence in the toast on a phone', async () => {
    await renderBoard({ view: sortView() })
    await alt('Charlie', 'ArrowUp')
    expect(document.querySelector('[data-toast-id] p')?.className).not.toContain('line-clamp')
  })
})

describe('Compare with board order and the order-changed notice (#2705)', () => {
  const rows = () => within(screen.getByRole('table')).getAllByRole('row').map((r) => Array.from(r.children)
    // The phone's copy of "For you" is in the lane's own cell; jsdom applies no media query, so both are here.
    .map((c) => c.querySelector('.break-words')?.textContent ?? c.textContent))

  it('shows each lane with both places in a table, returns focus to its link, and resets from inside', async () => {
    const { user } = await renderBoard({ view: manual([3, 1, 2]), hidden: [1] })
    const link = screen.getByRole('button', { name: 'Compare with board order' })
    await user.click(link)
    const dialog = screen.getByRole('dialog', { name: 'Your view and the board order' })
    // Lanes a filter hides are in it.
    expect(rows()).toEqual([
      ['#', 'My view', 'Board order', 'For you'],
      ['1', 'Charlie', 'Alpha', '2 higher'],
      ['2', 'Alpha', 'Bravo', '1 lower'],
      ['3', 'Bravo', 'Charlie', '1 lower'],
    ])
    expect(within(dialog).getByRole('rowheader', { name: /^Charlie/ })).toBeInTheDocument()
    await user.click(within(dialog).getAllByRole('button', { name: 'Close' }).at(-1)!)
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(link).toHaveFocus()
    await user.click(link)
    await user.click(within(screen.getByRole('dialog', { name: 'Your view and the board order' })).getByRole('button', { name: 'Reset to board order' }))
    expect(await screen.findByText("You're back on the board order. Your view was cleared.")).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Lanes: Board order/ })).toHaveFocus()
  })

  it('says "Same place" for a lane that did not move', async () => {
    const { user } = await renderBoard({ view: manual([2, 1, 3]) })
    await user.click(screen.getByRole('button', { name: 'Compare with board order' }))
    expect(rows().slice(1).map((r) => r[3])).toEqual(['1 higher', '1 lower', 'Same place'])
  })

  it('names who changed the board order; seeing it opens the comparison and ends the notice', async () => {
    const { user } = await renderBoard({ view: manual([3, 1, 2]), change: { changed_by: 'Dana Okafor' } })
    await heard('Dana Okafor changed the board order. Your view is unchanged.')
    await user.click(screen.getByRole('button', { name: 'See the new board order' }))
    expect(screen.getByRole('table')).toBeInTheDocument()
    expect(document.querySelector('[data-status-line="myview-order"]')).toBeNull()
    await waitFor(() => expect(seen.mock.calls.map((c) => c[1])).toEqual([{ board_order: true }]))
    await user.keyboard('{Escape}')
    expect(screen.getByRole('button', { name: /^Lanes: My view/ })).toHaveFocus()
    expect(order()).toEqual(['Charlie', 'Alpha', 'Bravo'])
  })

  it('does not guess a name, and Dismiss ends it with focus on the Lanes control', async () => {
    const { user } = await renderBoard({ view: manual([3, 1, 2]), change: { changed_by: null } })
    expect(screen.getByText('The board order was changed.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(document.querySelector('[data-status-line="myview-order"]')).toBeNull()
    expect(screen.getByRole('button', { name: /^Lanes: My view/ })).toHaveFocus()
    expect(seen).toHaveBeenCalledTimes(1)
  })
})
