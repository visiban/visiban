import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { movedLaneId, movedOrder, useLaneReorder } from '../components/Board/useLaneReorder'
import type { LaneSortState } from '../hooks/useLaneSort'
import type { Swimlane } from '../types'
import { saveBoardOrder } from '../api/boards'

vi.mock('../api/boards', () => ({ saveBoardOrder: vi.fn() }))
const save = vi.mocked(saveBoardOrder)

const lane = (id: number, name: string) => ({ id, name, position: id }) as unknown as Swimlane
const LANES = [lane(1, 'Unassigned'), lane(2, 'Checkout revamp'), lane(3, 'Partner API'), lane(4, 'Billing migration'), lane(5, 'Search relevance')]
const byIds = (ids: number[]) => ids.map((id, position) => ({ ...LANES.find((l) => l.id === id)!, position }))

function Harness({ sorted = false, mine = null, pins = [], notify, announce, togglePin = vi.fn(), setSort = vi.fn(), now, listOrder }: {
  sorted?: boolean; mine?: LaneSortState['mine']; pins?: number[]; notify: ReturnType<typeof vi.fn>; announce: ReturnType<typeof vi.fn>
  togglePin?: ReturnType<typeof vi.fn>; setSort?: ReturnType<typeof vi.fn>; now?: () => number
  /** An order a list control (Lane order popover Reorder mode, phone Move later) hands over. */
  listOrder?: number[]
}) {
  const [lanes, setLanes] = useState<Swimlane[]>(LANES)
  const laneSort = {
    sort: sorted ? { key: 'f:7', reverse: false, thenBy: null, emptyFirst: false, pins, keepSorted: true } : null,
    options: [{ key: 'f:7', label: 'Priority' }],
    announce, togglePin, setSort, mine,
  } as unknown as LaneSortState
  const r = useLaneReorder({
    boardId: 9, swimlanes: lanes, visibleIds: lanes.map((l) => l.id), shownIds: lanes.map((l) => l.id), previewOrder: vi.fn(), laneSort, memberCount: 14,
    applySwimlaneOrder: (next) => setLanes(next), notify: notify as never, now,
  })
  return (
    <div>
      {lanes.map((l) => (
        <button key={l.id} type="button" data-lane-handle={l.id} aria-label={`Reorder ${l.name}`}
          aria-pressed={r.pickedLaneId === l.id || undefined}
          onKeyDown={(e) => r.onHandleKeyDown(e, l)} onBlur={() => r.onHandleBlur(l)} onClick={(e) => r.onHandlePress(l, e.currentTarget)}>⠿</button>
      ))}
      {listOrder && <button type="button" onClick={() => r.commitOrder(listOrder)}>List move</button>}
      <ol aria-label="order">{lanes.map((l) => <li key={l.id}>{l.name}</li>)}</ol>
      {r.prompt}
    </div>
  )
}

const order = () => screen.getAllByRole('listitem').map((li) => li.textContent)
const handle = (name: string) => screen.getByRole('button', { name: `Reorder ${name}` })
const lastToast = (notify: ReturnType<typeof vi.fn>) => notify.mock.calls.at(-1)![0]

describe('movedOrder (#2701)', () => {
  it('moves one place, to an edge, and refuses past the edge', () => {
    expect(movedOrder([1, 2, 3], [1, 2, 3], 2, 'up')).toEqual([2, 1, 3])
    expect(movedOrder([1, 2, 3], [1, 2, 3], 2, 'down')).toEqual([1, 3, 2])
    expect(movedOrder([1, 2, 3], [1, 2, 3], 3, 'top')).toEqual([3, 1, 2])
    expect(movedOrder([1, 2, 3], [1, 2, 3], 1, 'bottom')).toEqual([2, 3, 1])
    expect(movedOrder([1, 2, 3], [1, 2, 3], 1, 'up')).toBeNull()
    expect(movedOrder([1, 2, 3], [1, 2, 3], 3, 'bottom')).toBeNull()
    expect(movedOrder([1, 2, 3], [1, 3], 2, 'up')).toBeNull()
  })

  it('movedLaneId names the lane that travelled furthest, or null when nothing moved', () => {
    expect(movedLaneId([1, 2, 3, 4], [1, 4, 2, 3])).toBe(4)
    expect(movedLaneId([1, 2, 3], [2, 1, 3])).toBe(2)
    expect(movedLaneId([1, 2, 3], [1, 2, 3])).toBeNull()
  })

  it('moves past the next lane on screen, not a lane a filter hides', () => {
    // Lane 2 is hidden: moving 3 up passes 1, the lane above it on screen.
    expect(movedOrder([1, 2, 3], [1, 3], 3, 'up')).toEqual([3, 1, 2])
    expect(movedOrder([1, 2, 3], [1, 3], 1, 'down')).toEqual([2, 3, 1])
  })
})

describe('useLaneReorder keyboard (#2701)', () => {
  let notify: ReturnType<typeof vi.fn>
  let announce: ReturnType<typeof vi.fn>
  beforeEach(() => {
    notify = vi.fn(); announce = vi.fn(); save.mockReset()
    save.mockImplementation(async (_b, ids) => byIds(ids))
  })

  it('never writes the board order while My view is on, even with no view to save to (#2705)', () => {
    render(<Harness mine="manual" listOrder={[2, 1, 3, 4, 5]} notify={notify} announce={announce} />)
    fireEvent.keyDown(handle('Partner API'), { key: 'ArrowUp', altKey: true })
    fireEvent.keyDown(handle('Partner API'), { key: ' ' })
    fireEvent.keyDown(handle('Partner API'), { key: 'ArrowUp' })
    fireEvent.keyDown(handle('Partner API'), { key: ' ' })
    fireEvent.click(screen.getByRole('button', { name: 'List move' }))
    expect(save).not.toHaveBeenCalled()
    expect(order()).toEqual(LANES.map((l) => l.name))
  })

  it('Alt + ↑ moves one place, saves it as a manual change, announces the place and keeps focus', async () => {
    render(<Harness notify={notify} announce={announce} />)
    handle('Partner API').focus()
    fireEvent.keyDown(handle('Partner API'), { key: 'ArrowUp', altKey: true })
    expect(order()).toEqual(['Unassigned', 'Partner API', 'Checkout revamp', 'Billing migration', 'Search relevance'])
    expect(announce).toHaveBeenCalledWith('Partner API moved up. Now 2nd of 5 lanes.')
    expect(handle('Partner API')).toHaveFocus()
    await waitFor(() => expect(notify).toHaveBeenCalled())
    expect(save).toHaveBeenCalledWith(9, [1, 3, 2, 4, 5], [1, 2, 3, 4, 5], { reason: 'manual' })
    expect(lastToast(notify)).toMatchObject({ title: 'Lane order changed for all 14 members.', announce: false, action: { label: 'Undo' } })
  })

  it('Alt + Shift + ↑ / ↓ goes to the top or bottom; at an edge it says so and saves nothing', async () => {
    render(<Harness notify={notify} announce={announce} />)
    fireEvent.keyDown(handle('Partner API'), { key: 'ArrowDown', altKey: true, shiftKey: true })
    expect(order().at(-1)).toBe('Partner API')
    expect(announce).toHaveBeenLastCalledWith('Partner API moved down. Now 5th of 5 lanes.')
    fireEvent.keyDown(handle('Partner API'), { key: 'ArrowUp', altKey: true, shiftKey: true })
    expect(order()[0]).toBe('Partner API')
    fireEvent.keyDown(handle('Partner API'), { key: 'ArrowUp', altKey: true })
    expect(announce).toHaveBeenLastCalledWith('Partner API is already first.')
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
  })

  it('a run of moves within 10 seconds is one Undo, back to the order before the run', async () => {
    let t = 1_000
    render(<Harness notify={notify} announce={announce} now={() => t} />)
    fireEvent.keyDown(handle('Search relevance'), { key: 'ArrowUp', altKey: true })
    t += 4_000
    fireEvent.keyDown(handle('Search relevance'), { key: 'ArrowUp', altKey: true })
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
    // Each save's expected order is the order the previous one wrote.
    expect(save.mock.calls[1].slice(1)).toEqual([[1, 2, 5, 3, 4], [1, 2, 3, 5, 4], { reason: 'manual' }])
    await act(async () => { await lastToast(notify).action.onAction() })
    expect(save).toHaveBeenLastCalledWith(9, [1, 2, 3, 4, 5], [1, 2, 5, 3, 4], { reason: 'undo' })
    expect(order()).toEqual(LANES.map((l) => l.name))
    expect(lastToast(notify)).toMatchObject({ title: 'Board order restored.' })
  })

  it('moves more than 10 seconds apart are separate runs', async () => {
    let t = 1_000
    render(<Harness notify={notify} announce={announce} now={() => t} />)
    fireEvent.keyDown(handle('Search relevance'), { key: 'ArrowUp', altKey: true })
    t += 11_000
    fireEvent.keyDown(handle('Search relevance'), { key: 'ArrowUp', altKey: true })
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
    await act(async () => { await lastToast(notify).action.onAction() })
    expect(save).toHaveBeenLastCalledWith(9, [1, 2, 3, 5, 4], [1, 2, 5, 3, 4], { reason: 'undo' })
  })

  it('a failed save puts the lane back, says so as an alert and keeps focus on the handle', async () => {
    save.mockRejectedValueOnce(new Error('offline'))
    render(<Harness notify={notify} announce={announce} />)
    handle('Partner API').focus()
    fireEvent.keyDown(handle('Partner API'), { key: 'ArrowUp', altKey: true })
    await waitFor(() => expect(notify).toHaveBeenCalled())
    expect(lastToast(notify)).toMatchObject({ variant: 'danger', title: 'Failed to save lane order. Please try again. Partner API is back in 3rd place.' })
    expect(order()).toEqual(LANES.map((l) => l.name))
    expect(handle('Partner API')).toHaveFocus()
  })

  it('Space picks up, arrows move without saving, Space drops and saves once', async () => {
    render(<Harness notify={notify} announce={announce} />)
    const h = handle('Checkout revamp')
    fireEvent.keyDown(h, { key: ' ' })
    expect(announce).toHaveBeenLastCalledWith('Checkout revamp picked up. Use the arrow keys to move, Space to drop, Escape to cancel.')
    expect(h).toHaveAttribute('aria-pressed', 'true')
    fireEvent.keyDown(h, { key: 'ArrowDown' })
    fireEvent.keyDown(handle('Checkout revamp'), { key: 'ArrowDown' })
    expect(announce).toHaveBeenLastCalledWith('Checkout revamp moved down. Now 4th of 5 lanes.')
    expect(save).not.toHaveBeenCalled()
    fireEvent.keyDown(handle('Checkout revamp'), { key: ' ' })
    expect(announce).toHaveBeenLastCalledWith('Checkout revamp dropped. Now 4th of 5 lanes.')
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    expect(save).toHaveBeenCalledWith(9, [1, 3, 4, 2, 5], [1, 2, 3, 4, 5], { reason: 'manual' })
  })

  it('Escape cancels a pick-up and puts the lane back', () => {
    render(<Harness notify={notify} announce={announce} />)
    fireEvent.keyDown(handle('Checkout revamp'), { key: ' ' })
    fireEvent.keyDown(handle('Checkout revamp'), { key: 'ArrowDown' })
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(order()).toEqual(LANES.map((l) => l.name))
    expect(announce).toHaveBeenLastCalledWith('Move canceled. Checkout revamp is back in 2nd place.')
    expect(handle('Checkout revamp')).not.toHaveAttribute('aria-pressed')
    expect(save).not.toHaveBeenCalled()
  })

  it('focus leaving a picked-up handle cancels the pick-up; the blur from a move does not', async () => {
    vi.useFakeTimers()
    try {
      render(<Harness notify={notify} announce={announce} />)
      const h = handle('Checkout revamp')
      act(() => { h.focus() })
      fireEvent.keyDown(h, { key: ' ' })
      fireEvent.keyDown(h, { key: 'ArrowDown' })
      // A move's re-insert blurs the handle, then the layout effect focuses it again.
      act(() => { fireEvent.blur(handle('Checkout revamp')); handle('Checkout revamp').focus() })
      act(() => { vi.runAllTimers() })
      expect(handle('Checkout revamp')).toHaveAttribute('aria-pressed', 'true')
      act(() => { handle('Checkout revamp').blur(); document.body.focus() })
      act(() => { vi.runAllTimers() })
      expect(handle('Checkout revamp')).not.toHaveAttribute('aria-pressed')
      expect(announce).toHaveBeenLastCalledWith('Move canceled. Checkout revamp is back in 2nd place.')
      expect(order()).toEqual(LANES.map((l) => l.name))
      expect(save).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('plain ↑ / ↓ go to the next lane\'s handle', () => {
    render(<Harness notify={notify} announce={announce} />)
    handle('Partner API').focus()
    fireEvent.keyDown(handle('Partner API'), { key: 'ArrowDown' })
    expect(handle('Billing migration')).toHaveFocus()
    fireEvent.keyDown(handle('Billing migration'), { key: 'ArrowUp' })
    expect(handle('Partner API')).toHaveFocus()
    expect(save).not.toHaveBeenCalled()
  })
})

describe('useLaneReorder while a sort is on (#2701)', () => {
  it('no key moves a lane; a press or Alt + arrow opens the prompt with its two actions', () => {
    const notify = vi.fn(); const announce = vi.fn(); const togglePin = vi.fn(); const setSort = vi.fn()
    save.mockReset()
    render(<Harness sorted notify={notify} announce={announce} togglePin={togglePin} setSort={setSort} />)
    fireEvent.keyDown(handle('Partner API'), { key: 'ArrowUp', altKey: true })
    fireEvent.keyDown(handle('Partner API'), { key: ' ' })
    expect(order()).toEqual(LANES.map((l) => l.name))
    const prompt = screen.getByRole('dialog', { name: 'Move Partner API' })
    expect(prompt).toHaveTextContent("Lanes are sorted by Priority, so they can't be dragged. To move Partner API:")
    expect(prompt).toHaveTextContent('Turning off the sort shows the board order. Dragging there changes it for everyone.')
    expect(screen.getByRole('button', { name: 'Pin to the top' })).toHaveFocus()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(handle('Partner API')).toHaveFocus()

    fireEvent.click(handle('Partner API'))
    fireEvent.click(screen.getByRole('button', { name: 'Pin to the top' }))
    expect(togglePin).toHaveBeenCalledWith(expect.objectContaining({ id: 3 }))
    fireEvent.click(handle('Partner API'))
    fireEvent.click(screen.getByRole('button', { name: 'Turn off the sort and reorder' }))
    expect(setSort).toHaveBeenCalledWith(null)
    expect(announce).toHaveBeenLastCalledWith('Showing the board order.')
    expect(save).not.toHaveBeenCalled()
  })

  it('the prompt opens above a handle near the bottom of the screen, scrolls if it must, and closes when focus leaves it', () => {
    const heightSpy = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(150)
    try {
      render(<><Harness sorted notify={vi.fn()} announce={vi.fn()} /><button type="button">Elsewhere</button></>)
      const h = handle('Partner API')
      vi.spyOn(h, 'getBoundingClientRect').mockReturnValue({ top: window.innerHeight - 40, bottom: window.innerHeight - 8, left: 20, right: 52, width: 32, height: 32, x: 20, y: 0, toJSON: () => ({}) })
      fireEvent.click(h)
      const prompt = screen.getByRole('dialog', { name: 'Move Partner API' })
      // Above: its bottom edge 4px over the handle's top.
      expect(prompt.style.top).toBe(`${window.innerHeight - 40 - 4 - 150}px`)
      expect(prompt.style.maxHeight).not.toBe('')
      expect(prompt.className).toContain('overflow-y-auto')
      expect(screen.getByRole('button', { name: 'Pin to the top' })).toHaveFocus()
      // Focus moving within the prompt, or back to its handle, keeps it open.
      fireEvent.blur(screen.getByRole('button', { name: 'Pin to the top' }), { relatedTarget: screen.getByRole('button', { name: 'Turn off the sort and reorder' }) })
      fireEvent.blur(screen.getByRole('button', { name: 'Pin to the top' }), { relatedTarget: h })
      expect(screen.getByRole('dialog', { name: 'Move Partner API' })).toBeInTheDocument()
      // Tab past its last button closes it.
      fireEvent.blur(screen.getByRole('button', { name: 'Turn off the sort and reorder' }), { relatedTarget: screen.getByRole('button', { name: 'Elsewhere' }) })
      expect(screen.queryByRole('dialog')).toBeNull()
    } finally {
      heightSpy.mockRestore()
    }
  })

  it('P pins or unpins the focused lane only while a sort is on', () => {
    const togglePin = vi.fn()
    const { unmount } = render(<Harness sorted notify={vi.fn()} announce={vi.fn()} togglePin={togglePin} />)
    fireEvent.keyDown(handle('Partner API'), { key: 'p' })
    expect(togglePin).toHaveBeenCalledTimes(1)
    unmount()
    const off = vi.fn()
    render(<Harness notify={vi.fn()} announce={vi.fn()} togglePin={off} />)
    fireEvent.keyDown(handle('Partner API'), { key: 'p' })
    expect(off).not.toHaveBeenCalled()
  })

  it('a lane that is already pinned is not offered Pin to the top', () => {
    render(<Harness sorted pins={[2]} notify={vi.fn()} announce={vi.fn()} />)
    fireEvent.click(handle('Checkout revamp'))
    expect(screen.getByRole('dialog', { name: 'Move Checkout revamp' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Pin to the top' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Turn off the sort and reorder' })).toBeInTheDocument()
  })
})

describe('useLaneReorder Undo (#2701)', () => {
  it('Undo expects the order the run saved, and a 409 applies the board\'s order and says Undo did not apply', async () => {
    const notify = vi.fn()
    save.mockReset()
    const conflict = Object.assign(new Error('409'), {
      isAxiosError: true, response: { status: 409, data: { changed_by: 'Dana Okafor', swimlanes: byIds([5, 4, 3, 2, 1]) } },
    })
    save.mockImplementationOnce(async (_b, ids) => byIds(ids)).mockRejectedValueOnce(conflict)
    render(<Harness notify={notify} announce={vi.fn()} />)
    fireEvent.keyDown(handle('Checkout revamp'), { key: 'ArrowUp', altKey: true })
    await waitFor(() => expect(notify).toHaveBeenCalled())
    await act(async () => { await lastToast(notify).action.onAction() })
    expect(save).toHaveBeenLastCalledWith(9, [1, 2, 3, 4, 5], [2, 1, 3, 4, 5], { reason: 'undo' })
    expect(lastToast(notify)).toMatchObject({
      variant: 'danger', title: "Undo did not apply: Dana Okafor changed the board order since. The board shows Dana Okafor's order.",
    })
    expect(order()).toEqual(['Search relevance', 'Billing migration', 'Partner API', 'Checkout revamp', 'Unassigned'])
  })

  it('a failed Undo says "Failed to undo"', async () => {
    const notify = vi.fn()
    save.mockReset()
    save.mockImplementationOnce(async (_b, ids) => byIds(ids)).mockRejectedValueOnce(new Error('down'))
    render(<Harness notify={notify} announce={vi.fn()} />)
    fireEvent.keyDown(handle('Checkout revamp'), { key: 'ArrowUp', altKey: true })
    await waitFor(() => expect(notify).toHaveBeenCalled())
    await act(async () => { await lastToast(notify).action.onAction() })
    expect(lastToast(notify)).toMatchObject({ variant: 'danger', title: 'Failed to undo. Please try again.' })
  })
})

describe('useLaneReorder list controls (#2701)', () => {
  const notify = vi.fn()
  const announce = vi.fn()
  beforeEach(() => { notify.mockReset(); announce.mockReset(); save.mockReset() })

  it('a Lane order popover or phone move saves as a manual change with the order it replaces, with Undo', async () => {
    save.mockImplementation(async (_b, ids) => byIds(ids))
    render(<Harness notify={notify} announce={announce} listOrder={[1, 3, 2, 4, 5]} />)
    fireEvent.click(screen.getByRole('button', { name: 'List move' }))
    expect(order()).toEqual(['Unassigned', 'Partner API', 'Checkout revamp', 'Billing migration', 'Search relevance'])
    await waitFor(() => expect(save).toHaveBeenCalledWith(9, [1, 3, 2, 4, 5], [1, 2, 3, 4, 5], { reason: 'manual' }))
    await waitFor(() => expect(lastToast(notify)).toMatchObject({ title: 'Lane order changed for all 14 members.', action: expect.objectContaining({ label: 'Undo' }) }))
  })

  it('a 409 on a list move takes the board\'s order and says the save failed', async () => {
    const conflict = Object.assign(new Error('409'), {
      isAxiosError: true, response: { status: 409, data: { changed_by: 'Dana Okafor', swimlanes: byIds([5, 4, 3, 2, 1]) } },
    })
    save.mockRejectedValueOnce(conflict)
    render(<Harness notify={notify} announce={announce} listOrder={[2, 1, 3, 4, 5]} />)
    fireEvent.click(screen.getByRole('button', { name: 'List move' }))
    await waitFor(() => expect(notify).toHaveBeenCalled())
    expect(lastToast(notify)).toMatchObject({ variant: 'danger' })
    expect(order()).toEqual(['Search relevance', 'Billing migration', 'Partner API', 'Checkout revamp', 'Unassigned'])
  })

  it('an order that moves nothing saves nothing', () => {
    render(<Harness notify={notify} announce={announce} listOrder={[1, 2, 3, 4, 5]} />)
    fireEvent.click(screen.getByRole('button', { name: 'List move' }))
    expect(save).not.toHaveBeenCalled()
  })
})

describe('the sorted prompt closed by the viewport (#3630)', () => {
  const open = () => {
    render(<><Harness sorted notify={vi.fn()} announce={vi.fn()} /><input aria-label="other" /></>)
    act(() => { fireEvent.click(handle('Partner API')) })
  }
  const viewport = {
    resize: () => act(() => { window.dispatchEvent(new Event('resize')) }),
    scroll: () => act(() => { document.body.dispatchEvent(new Event('scroll')) }),
  }

  it.each(['resize', 'scroll'] as const)('hands focus back to the lane handle on a %s', (event) => {
    open()
    act(() => { screen.getByRole('dialog').querySelector('button')!.focus() })
    viewport[event]()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(handle('Partner API')).toHaveFocus()
  })

  it('leaves focus that was elsewhere alone', () => {
    open()
    act(() => { screen.getByRole('textbox', { name: 'other' }).focus() })
    viewport.resize()
    expect(screen.getByRole('textbox', { name: 'other' })).toHaveFocus()
  })
})
