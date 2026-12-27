import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, renderHook, screen } from '@testing-library/react'
import { useLayoutEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, useSearchParams } from 'react-router-dom'
import type { Swimlane } from '../types'
import { LIVE_HOLD_MS, LIVE_POLL_MS, LIVE_TAG_MS, laneFrameOrigin, laneFrameSubject, movedLanes, useLiveLaneOrder } from '../hooks/useLiveLaneOrder'
import LaneOrderControl, { LaneSortBandSlot } from '../components/Board/LaneOrderControl'
import type { LiveLaneOrder } from '../hooks/useLiveLaneOrder'
import { useLaneSort } from '../hooks/useLaneSort'

// #2700 — keep lanes sorted as the board changes, without moving them under the viewer.

const lane = (id: number, name: string): Swimlane =>
  ({ id, name, position: id, color: '#888888', custom_field_values: [], wip_limit: null, limit_column_ids: null, effective_health_status: null }) as unknown as Swimlane
const C = lane(1, 'Checkout revamp')
const S = lane(2, 'Search relevance')
const P = lane(3, 'Partner API')
const B = lane(4, 'Billing migration')
const BEFORE = [C, S, P, B]
const AFTER = [P, C, S, B] // Partner API belongs 1st now

type Props = { quietBoardOrder?: boolean; valuesReadAt?: number | null; dataKey?: unknown; ordered: Swimlane[]; sortOn: boolean; busy?: boolean; boardOrderIds?: number[] }
const reset = vi.fn()
function setup(initial: Props) {
  return renderHook((p: Props) => useLiveLaneOrder({
    ordered: p.ordered, sortOn: p.sortOn, quietBoardOrder: p.quietBoardOrder, isBusy: () => !!p.busy, resetToBoardOrder: reset, boardOrderIds: p.boardOrderIds ?? [1, 2, 3, 4],
    valuesReadAt: p.valuesReadAt, dataKey: p.dataKey,
  }), { initialProps: initial })
}
const names = (lanes: Swimlane[]) => lanes.map((l) => l.name)
const press = () => act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' })) })

beforeEach(() => { vi.useFakeTimers(); reset.mockReset() })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.innerHTML = '' })

describe('movedLanes', () => {
  it('names only the lane that jumped, not the lanes it passed', () => {
    expect([...movedLanes([1, 2, 3, 4], [3, 1, 2, 4])]).toEqual([[3, 2]])
    expect([...movedLanes([1, 2, 3], [1, 2, 3])]).toEqual([])
    expect(movedLanes([1, 2, 3, 4], [4, 3, 2, 1]).size).toBe(3)
  })
})

describe('laneFrameOrigin', () => {
  const reordered = (board_order?: object) => ({ event: 'swimlane.reordered', data: { swimlanes: [], ...(board_order ? { board_order } : {}) } })
  it('the echo of the viewer\'s own board-order save is own, compared by id', () => {
    expect(laneFrameOrigin(reordered({ actor_id: 7, actor_name: 'Jordan Diaz' }), 7)).toEqual({ remote: false })
  })
  it('a teammate with the same display name is still a teammate', () => {
    expect(laneFrameOrigin(reordered({ actor_id: 8, actor_name: 'Jordan Diaz' }), 7)).toEqual({ remote: true, boardOrderAuthor: 'Jordan Diaz' })
  })
  it('a frame with no actor_id, or no board_order, is someone else\'s and unnamed when it names nobody', () => {
    expect(laneFrameOrigin(reordered({ actor_name: '' }), 7)).toEqual({ remote: true, boardOrderAuthor: null })
    expect(laneFrameOrigin(reordered(), 7)).toEqual({ remote: true, boardOrderAuthor: null })
    expect(laneFrameOrigin(reordered({ actor_id: 7 }), undefined)).toEqual({ remote: true, boardOrderAuthor: null })
  })
  it('any other frame is remote and names no board-order author', () => {
    expect(laneFrameOrigin({ event: 'card.updated', data: {} }, 7)).toEqual({ remote: true })
  })
})

describe('useLiveLaneOrder (#2700)', () => {
  it('an own change applies at once, with no message and no tags', () => {
    const { result, rerender } = setup({ ordered: BEFORE, sortOn: true })
    press()
    rerender({ ordered: AFTER, sortOn: true })
    expect(names(result.current.displayed)).toEqual(names(AFTER))
    expect(result.current.notice).toBeNull()
    expect(result.current.tags.size).toBe(0)
  })

  it('turning the sort off applies an order with the very ids the frozen one was waiting for (#2705)', () => {
    const { result, rerender } = setup({ ordered: BEFORE, sortOn: true })
    act(() => { result.current.setKeepSorted(false) })
    act(() => { result.current.noteRemote(); rerender({ ordered: AFTER, sortOn: true }); result.current.noteFrameApplied() })
    expect(names(result.current.displayed)).toEqual(names(BEFORE))
    // Dragged there by hand: the same ids, now with no sort.
    rerender({ ordered: [...AFTER], sortOn: false })
    expect(names(result.current.displayed)).toEqual(names(AFTER))
    expect(result.current.notice).toBeNull()
  })

  it('the own save\'s echo arriving before the POST resolves applies at once, unannounced', () => {
    // Undo was just clicked (input in the last 2 seconds), and the frame lands first: it is not
    // marked remote, so it is not held and does not say "Lanes re-sorted" about the viewer's own Undo.
    const { result, rerender } = setup({ ordered: BEFORE, sortOn: false })
    press()
    const frame = { event: 'swimlane.reordered', data: { board_order: { reason: 'undo', actor_id: 7, actor_name: 'Jordan Diaz' } } }
    if (laneFrameOrigin(frame, 7).remote) act(() => { result.current.noteRemote() })
    rerender({ ordered: AFTER, sortOn: false })
    expect(names(result.current.displayed)).toEqual(names(AFTER))
    expect(result.current.notice).toBeNull()
    expect(result.current.announcement).toBe('')
    // The POST's answer then applies the same order: nothing changes.
    rerender({ ordered: [...AFTER], sortOn: false })
    act(() => { vi.advanceTimersByTime(LIVE_HOLD_MS) })
    expect(result.current.notice).toBeNull()
  })

  it('a change from someone else waits 2 seconds after input, then re-sorts and says what moved', () => {
    const { result, rerender } = setup({ ordered: BEFORE, sortOn: true })
    press()
    // Values update at once: the displayed lane objects are the fresh ones.
    const fresh = { ...P, name: 'Partner API' }
    act(() => { result.current.noteRemote(); rerender({ ordered: [fresh, C, S, B], sortOn: true }); result.current.noteFrameApplied() })
    expect(names(result.current.displayed)).toEqual(names(BEFORE))
    expect(result.current.displayed[2]).toBe(fresh)
    expect(result.current.notice?.text).toBe('Partner API changed. Lanes will re-sort when you pause.')
    expect(result.current.notice?.actions.map((a) => a.label)).toEqual(['Re-sort now'])
    expect(result.current.tags.get(3)).toBe('Changed')
    expect(result.current.announcement).toBe('Partner API changed. Lanes will re-sort when you pause.')
    act(() => { vi.advanceTimersByTime(LIVE_HOLD_MS - 10) })
    expect(names(result.current.displayed)).toEqual(names(BEFORE))
    act(() => { vi.advanceTimersByTime(20) })
    expect(names(result.current.displayed)).toEqual(names(AFTER))
    expect(result.current.notice?.text).toBe('Lanes re-sorted: Partner API moved up 2.')
    expect(result.current.notice?.actions.map((a) => a.label)).toEqual(['Dismiss'])
    expect(result.current.outlined.has(3)).toBe(true)
    expect(result.current.announcement).toBe('Lanes re-sorted: Partner API moved up 2.')
    act(() => { vi.advanceTimersByTime(LIVE_TAG_MS) })
    expect(result.current.notice).toBeNull()
    expect(result.current.tags.size).toBe(0)
  })

  it('never moves a lane while busy (a drag, an open card); polls, then applies once idle', () => {
    const { result, rerender } = setup({ ordered: BEFORE, sortOn: true, busy: true })
    act(() => { result.current.noteRemote(); rerender({ ordered: AFTER, sortOn: true, busy: true }); result.current.noteFrameApplied() })
    act(() => { vi.advanceTimersByTime(LIVE_HOLD_MS * 5) })
    expect(names(result.current.displayed)).toEqual(names(BEFORE))
    rerender({ ordered: AFTER, sortOn: true, busy: false })
    act(() => { vi.advanceTimersByTime(LIVE_POLL_MS) })
    expect(names(result.current.displayed)).toEqual(names(AFTER))
  })

  it('holds while a menu is open or the viewer is typing', () => {
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    const { result, rerender } = setup({ ordered: BEFORE, sortOn: true })
    act(() => { result.current.noteRemote(); rerender({ ordered: AFTER, sortOn: true }); result.current.noteFrameApplied() })
    act(() => { vi.advanceTimersByTime(LIVE_HOLD_MS * 3) })
    expect(names(result.current.displayed)).toEqual(names(BEFORE))
    act(() => { input.blur(); vi.advanceTimersByTime(LIVE_HOLD_MS + LIVE_POLL_MS) })
    expect(names(result.current.displayed)).toEqual(names(AFTER))
  })

  it('Re-sort now applies at once; several movers are counted', () => {
    const { result, rerender } = setup({ ordered: BEFORE, sortOn: true })
    press()
    act(() => { result.current.noteRemote(); rerender({ ordered: [B, P, C, S], sortOn: true }); result.current.noteFrameApplied() })
    expect(result.current.notice?.text).toBe('2 lanes changed. Lanes will re-sort when you pause.')
    act(() => { result.current.notice!.actions[0].run() })
    expect(names(result.current.displayed)).toEqual(names([B, P, C, S]))
    expect(result.current.notice?.text).toBe('Lanes re-sorted: 2 lanes moved.')
  })

  it('Re-sort now and Dismiss release the hold: their button unmounts, so no leave or blur arrives', () => {
    const { result, rerender } = setup({ ordered: BEFORE, sortOn: true })
    press()
    act(() => { result.current.noteRemote(); rerender({ ordered: AFTER, sortOn: true }); result.current.noteFrameApplied() })
    // Hovering the held message, then Re-sort now: the re-sorted message still expires on its own.
    act(() => { result.current.setNoticeHeld(true) })
    act(() => { result.current.notice!.actions[0].run() })
    expect(result.current.notice?.text).toBe('Lanes re-sorted: Partner API moved up 2.')
    act(() => { vi.advanceTimersByTime(LIVE_TAG_MS) })
    expect(result.current.notice).toBeNull()
    // Held, expired while held, then Dismiss: a later message is not dropped by the stale expiry.
    act(() => { result.current.noteRemote(); rerender({ ordered: BEFORE, sortOn: true }); result.current.noteFrameApplied() })
    act(() => { vi.advanceTimersByTime(LIVE_HOLD_MS) })
    act(() => { result.current.setNoticeHeld(true); vi.advanceTimersByTime(LIVE_TAG_MS) })
    act(() => { result.current.notice!.actions[0].run() })
    expect(result.current.notice).toBeNull()
    act(() => { result.current.noteRemote(); rerender({ ordered: AFTER, sortOn: true }); result.current.noteFrameApplied() })
    act(() => { vi.advanceTimersByTime(LIVE_HOLD_MS) })
    act(() => { result.current.setNoticeHeld(false) })
    expect(result.current.notice?.text).toBe('Lanes re-sorted: Partner API moved up 2.')
    act(() => { vi.advanceTimersByTime(LIVE_TAG_MS) })
    expect(result.current.notice).toBeNull()
  })

  it('the re-sorted message waits while hovered or focused, and goes on Dismiss', () => {
    const { result, rerender } = setup({ ordered: BEFORE, sortOn: true })
    act(() => { result.current.noteRemote(); rerender({ ordered: AFTER, sortOn: true }); result.current.noteFrameApplied() })
    expect(result.current.notice?.text).toBe('Lanes re-sorted: Partner API moved up 2.')
    act(() => { result.current.setNoticeHeld(true); vi.advanceTimersByTime(LIVE_TAG_MS * 2) })
    act(() => { result.current.setNoticeHeld(false) })
    expect(result.current.notice).toBeNull()
    act(() => { result.current.noteRemote(); rerender({ ordered: BEFORE, sortOn: true }); result.current.noteFrameApplied() })
    act(() => { result.current.notice!.actions[0].run() })
    expect(result.current.notice).toBeNull()
  })

  it('"Keep sorted" off freezes the order, stamps the time, tags lanes that would move, and Sort again applies', () => {
    vi.setSystemTime(new Date(2026, 11, 4, 10, 42))
    const { result, rerender } = setup({ ordered: BEFORE, sortOn: true })
    act(() => { result.current.setKeepSorted(false) })
    expect(result.current.frozenAt).toEqual(new Date(2026, 11, 4, 10, 42))
    act(() => { result.current.noteRemote(); rerender({ ordered: AFTER, sortOn: true }); result.current.noteFrameApplied() })
    act(() => { vi.advanceTimersByTime(LIVE_HOLD_MS * 3) })
    expect(names(result.current.displayed)).toEqual(names(BEFORE))
    expect(result.current.tags.get(3)).toBe('Would move up 2')
    expect(result.current.notice?.text).toMatch(/^1 lane has changed since 10:42/)
    expect(result.current.notice?.actions.map((a) => a.label)).toEqual(['Sort again'])
    act(() => { result.current.notice!.actions[0].run() })
    expect(names(result.current.displayed)).toEqual(names(AFTER))
    expect(result.current.notice).toBeNull()
    act(() => { result.current.setKeepSorted(true) })
    expect(result.current.frozenAt).toBeNull()
  })

  it('a refetch no frame asked for (tab focus, reconnect) does not apply over a frozen order', async () => {
    vi.setSystemTime(new Date(2026, 11, 4, 10, 42))
    const { result, rerender } = setup({ ordered: BEFORE, sortOn: true })
    act(() => { result.current.setKeepSorted(false) })
    let settle!: () => void
    act(() => { result.current.noteReload(new Promise<void>((r) => { settle = r })) })
    // The refetched board lands and the refetch settles in the same render, as in useBoard.
    await act(async () => { rerender({ ordered: AFTER, sortOn: true }); settle() })
    act(() => { vi.advanceTimersByTime(LIVE_HOLD_MS * 3) })
    expect(names(result.current.displayed)).toEqual(names(BEFORE))
    expect(result.current.tags.get(3)).toBe('Would move up 2')
    expect(result.current.frozenAt).toEqual(new Date(2026, 11, 4, 10, 42))
    // Once it has settled, the viewer's own change applies at once again.
    rerender({ ordered: [S, C, P, B], sortOn: true })
    expect(names(result.current.displayed)).toEqual(names([S, C, P, B]))
  })

  it('a refetch\'s change while kept sorted is held like a frame\'s, and a non-promise is ignored', async () => {
    const { result, rerender } = setup({ ordered: BEFORE, sortOn: true })
    act(() => { result.current.noteReload(undefined) })
    rerender({ ordered: [S, C, P, B], sortOn: true })
    expect(names(result.current.displayed)).toEqual(names([S, C, P, B]))
    press()
    let settle!: () => void
    act(() => { result.current.noteReload(new Promise<void>((r) => { settle = r })) })
    await act(async () => { rerender({ ordered: AFTER, sortOn: true }); settle() })
    expect(names(result.current.displayed)).toEqual(names([S, C, P, B]))
    act(() => { vi.advanceTimersByTime(LIVE_HOLD_MS) })
    expect(names(result.current.displayed)).toEqual(names(AFTER))
    expect(result.current.announcement).toMatch(/^Lanes re-sorted/)
  })

  it('"Keep sorted" off does not outlast the sort: with no sort on, a new board order applies', () => {
    const { result, rerender } = setup({ ordered: BEFORE, sortOn: true })
    act(() => { result.current.setKeepSorted(false) })
    rerender({ ordered: BEFORE, sortOn: false })
    expect(result.current.keepSorted).toBe(true)
    expect(result.current.frozenAt).toBeNull()
    act(() => { result.current.noteRemote(); rerender({ ordered: AFTER, sortOn: false }); result.current.noteFrameApplied() })
    act(() => { vi.advanceTimersByTime(LIVE_HOLD_MS * 3) })
    expect(names(result.current.displayed)).toEqual(names(AFTER))
    // A new sort starts kept sorted.
    rerender({ ordered: AFTER, sortOn: true })
    expect(result.current.keepSorted).toBe(true)
  })

  it('says nothing about "your sort" while the sort is My view\'s (#2705)', () => {
    const { result, rerender } = setup({ ordered: BEFORE, sortOn: true, quietBoardOrder: true, boardOrderIds: [1, 2, 3, 4] })
    act(() => { result.current.noteBoardOrderChange('Dana Okafor'); rerender({ ordered: BEFORE, sortOn: true, quietBoardOrder: true, boardOrderIds: [4, 3, 2, 1] }); result.current.noteFrameApplied() })
    expect(result.current.orderNotice).toBeNull()
  })

  it("a teammate's board order while a sort is on: the sort stays and the notice names them", () => {
    const { result, rerender } = setup({ ordered: BEFORE, sortOn: true, boardOrderIds: [1, 2, 3, 4] })
    act(() => { result.current.noteBoardOrderChange('Dana Okafor'); rerender({ ordered: BEFORE, sortOn: true, boardOrderIds: [4, 3, 2, 1] }); result.current.noteFrameApplied() })
    expect(result.current.orderNotice?.text).toBe('Dana Okafor changed the board order. Your sort is still on.')
    expect(result.current.orderNotice?.actions.map((a) => a.label)).toEqual(['Reset to board order', 'Dismiss'])
    act(() => { result.current.orderNotice!.actions[0].run() })
    expect(reset).toHaveBeenCalled()
    expect(result.current.orderNotice).toBeNull()
    act(() => { result.current.noteBoardOrderChange(null); rerender({ ordered: BEFORE, sortOn: true, boardOrderIds: [1, 2, 3, 4] }); result.current.noteFrameApplied() })
    expect(result.current.orderNotice?.text).toBe('The board order was changed.')
  })

  it("a teammate's board order with no sort on: same hold, then the message names them", () => {
    const { result, rerender } = setup({ ordered: BEFORE, sortOn: false })
    press()
    act(() => { result.current.noteBoardOrderChange('Dana Okafor'); rerender({ ordered: AFTER, sortOn: false, boardOrderIds: [3, 1, 2, 4] }); result.current.noteFrameApplied() })
    expect(result.current.orderNotice).toBeNull()
    expect(names(result.current.displayed)).toEqual(names(BEFORE))
    act(() => { vi.advanceTimersByTime(LIVE_HOLD_MS) })
    expect(result.current.notice?.text).toBe('Dana Okafor changed the board order: 1 lane moved.')
  })

  it('a frame that changes nothing does not hold the next own change', () => {
    const { result, rerender } = setup({ ordered: BEFORE, sortOn: true })
    press()
    act(() => { result.current.noteRemote(); rerender({ ordered: [...BEFORE], sortOn: true }); result.current.noteFrameApplied() })
    rerender({ ordered: AFTER, sortOn: true })
    expect(names(result.current.displayed)).toEqual(names(AFTER))
  })

  // #3474: nothing re-renders for such a frame, so the mark has to end with the frame itself.
  it('a frame that renders nothing does not hold the next own change, while a dialog is open', () => {
    const { result, rerender } = setup({ ordered: BEFORE, sortOn: true, busy: true })
    act(() => { result.current.noteRemote(); result.current.noteFrameApplied() })
    rerender({ ordered: AFTER, sortOn: true, busy: true })
    expect(names(result.current.displayed)).toEqual(names(AFTER))
    expect(result.current.notice).toBeNull()
  })

  it('a frame whose change lands in its own batch is still held (#3474)', () => {
    const { result, rerender } = setup({ ordered: BEFORE, sortOn: true, busy: true })
    act(() => {
      result.current.noteRemote()
      rerender({ ordered: AFTER, sortOn: true, busy: true })
      result.current.noteFrameApplied()
    })
    expect(names(result.current.displayed)).toEqual(names(BEFORE))
    expect(result.current.notice?.text).toBe('Partner API changed. Lanes will re-sort when you pause.')
  })

  // Without `act`, which would run the first frame's effects before the second could arrive (#3474).
  it('a frame that lands after a no-op frame\'s commit but before its effects is still held', async () => {
    vi.useRealTimers()
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    const wasAct = env.IS_REACT_ACT_ENVIRONMENT
    env.IS_REACT_ACT_ENVIRONMENT = false
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    const probe: { live?: LiveLaneOrder; secondFrame?: () => void } = {}
    function Probe() {
      const [lanes, setLanes] = useState(BEFORE)
      const live = useLiveLaneOrder({ ordered: lanes, sortOn: true, isBusy: () => true, boardOrderIds: [1, 2, 3, 4] })
      useLayoutEffect(() => {
        probe.live = live
        const send = probe.secondFrame
        probe.secondFrame = undefined
        if (send) queueMicrotask(() => { live.noteRemote(); setLanes(AFTER); live.noteFrameApplied(); send() })
      })
      return <p>{names(live.displayed).join()}|{live.notice?.text}</p>
    }
    try {
      root.render(<Probe />)
      await vi.waitFor(() => expect(host).toHaveTextContent('Checkout revamp'))
      const sent = new Promise<void>((resolve) => { probe.secondFrame = resolve })
      probe.live!.noteRemote()
      probe.live!.noteFrameApplied()
      await sent
      await vi.waitFor(() => expect(host).toHaveTextContent('Partner API changed. Lanes will re-sort when you pause.'))
      expect(names(probe.live!.displayed)).toEqual(names(BEFORE))
    } finally {
      root.unmount()
      env.IS_REACT_ACT_ENVIRONMENT = wasAct
    }
  })

  const laneEls = () => BEFORE.map((l, i) => {
    const el = document.createElement('div')
    el.setAttribute('data-swimlane-id', String(l.id))
    let call = 0
    el.getBoundingClientRect = () => ({ top: call++ === 0 ? i * 100 : AFTER.indexOf(l) * 100 }) as DOMRect
    el.animate = vi.fn() as unknown as HTMLElement['animate']
    document.body.appendChild(el)
    return el
  })

  it('lanes glide in 200 ms', () => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })))
    const els = laneEls()
    const { result, rerender } = setup({ ordered: BEFORE, sortOn: true })
    act(() => { result.current.noteRemote(); rerender({ ordered: AFTER, sortOn: true }); result.current.noteFrameApplied() })
    expect(els[2].animate).toHaveBeenCalledWith([{ transform: 'translateY(200px)' }, { transform: 'none' }], expect.objectContaining({ duration: 200 }))
  })

  it('honors prefers-reduced-motion: no glide', () => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })))
    const els = laneEls()
    const { result, rerender } = setup({ ordered: BEFORE, sortOn: true })
    act(() => { result.current.noteRemote(); rerender({ ordered: AFTER, sortOn: true }); result.current.noteFrameApplied() })
    expect(names(result.current.displayed)).toEqual(names(AFTER))
    for (const el of els) expect(el.animate).not.toHaveBeenCalled()
  })

  it('the lane under the pointer keeps its place on screen', () => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })))
    const els = laneEls()
    const scroll = vi.spyOn(window, 'scrollBy').mockImplementation(() => {})
    const { result, rerender } = setup({ ordered: BEFORE, sortOn: true })
    act(() => { els[0].dispatchEvent(new Event('pointermove', { bubbles: true })) })
    act(() => { vi.advanceTimersByTime(LIVE_HOLD_MS) })
    act(() => { result.current.noteRemote(); rerender({ ordered: AFTER, sortOn: true }); result.current.noteFrameApplied() })
    // Checkout revamp went from 0 to 100px: the page scrolls by the same 100px.
    expect(scroll).toHaveBeenCalledWith(0, 100)
  })
})

describe('LaneOrderControl with live re-sorting (#2700)', () => {
  function Harness() {
    const [searchParams, setSearchParams] = useSearchParams()
    const state = useLaneSort({ swimlanes: BEFORE, laneFieldDefs: [], cardFieldDefs: [], isAdmin: false, cards: [], columns: [], shownCardIds: null, searchParams, setSearchParams })
    const live = useLiveLaneOrder({ ordered: state.ordered, sortOn: !!state.sort, boardOrderIds: [1, 2, 3, 4] })
    return <LaneOrderControl state={state} lanes={BEFORE} isAdmin={false} live={live} />
  }

  it('the toggle is on by default; off stamps the time on the control', () => {
    vi.setSystemTime(new Date(2026, 11, 4, 10, 42))
    render(<MemoryRouter initialEntries={['/b/1?lsort=name']}><Harness /></MemoryRouter>)
    act(() => { screen.getByRole('button', { name: /^Lanes: Sorted by Name/ }).click() })
    const toggle = screen.getByRole('switch', { name: 'Keep sorted as things change' })
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByText('Lanes move when cards or fields change.')).toBeInTheDocument()
    act(() => { toggle.click() })
    expect(screen.getByText('The order stays put until you sort again.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Lanes: Sorted by Name.*order from 10:42/ })).toHaveTextContent(/· 10:42/)
  })

  it('shows the live messages with their actions; hovering or focusing the message holds it', () => {
    const run = vi.fn()
    const setNoticeHeld = vi.fn()
    const live = {
      displayed: BEFORE, tags: new Map(), outlined: new Set(), keepSorted: true, setKeepSorted: vi.fn(), frozenAt: null,
      notice: { text: 'Lanes re-sorted: Partner API moved up 2.', actions: [{ label: 'Dismiss', run }], dismissible: true },
      orderNotice: { text: 'Dana Okafor changed the board order. Your sort is still on.', actions: [{ label: 'Reset to board order', run }], dismissible: true },
      announcement: 'Lanes re-sorted: Partner API moved up 2.', noteRemote: vi.fn(), noteFrameApplied: vi.fn(), noteReload: vi.fn(), noteBoardOrderChange: vi.fn(), setNoticeHeld,
    } as unknown as LiveLaneOrder
    function Static() {
      const [searchParams, setSearchParams] = useSearchParams()
      const state = useLaneSort({ swimlanes: BEFORE, laneFieldDefs: [], cardFieldDefs: [], isAdmin: false, cards: [], columns: [], shownCardIds: null, searchParams, setSearchParams })
      return <LaneOrderControl state={state} lanes={BEFORE} isAdmin={false} live={live} />
    }
    const { container } = render(<MemoryRouter initialEntries={['/b/1?lsort=name']}><Static /></MemoryRouter>)
    const line = container.querySelector('[data-live-lane-notice="live"]') as HTMLElement
    expect(line).toHaveTextContent('Lanes re-sorted: Partner API moved up 2.')
    expect(container.querySelector('[data-live-lane-announcer]')).toHaveTextContent('Lanes re-sorted: Partner API moved up 2.')
    expect(screen.getByText('Dana Okafor changed the board order. Your sort is still on.')).toBeInTheDocument()
    act(() => { line.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    expect(setNoticeHeld).toHaveBeenLastCalledWith(true)
    act(() => { line.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })) })
    expect(setNoticeHeld).toHaveBeenLastCalledWith(false)
    act(() => { screen.getByRole('button', { name: 'Dismiss' }).focus() })
    expect(setNoticeHeld).toHaveBeenLastCalledWith(true)
    act(() => { screen.getByRole('button', { name: 'Dismiss' }).click(); screen.getByRole('button', { name: 'Dismiss' }).blur() })
    expect(run).toHaveBeenCalled()
    expect(setNoticeHeld).toHaveBeenLastCalledWith(false)
  })

  it('a live message that arrives after "Your view" is the one line a phone shows (#2711, #2702)', () => {
    const live = (notice: boolean) => ({
      displayed: BEFORE, tags: new Map(), outlined: new Set(), keepSorted: true, setKeepSorted: vi.fn(), frozenAt: null,
      notice: notice ? { text: 'Lanes re-sorted: Partner API moved up 2.', actions: [], dismissible: true } : null,
      orderNotice: null, announcement: '', noteRemote: vi.fn(), noteFrameApplied: vi.fn(), noteReload: vi.fn(), noteBoardOrderChange: vi.fn(), setNoticeHeld: vi.fn(),
    }) as unknown as LiveLaneOrder
    function Static({ notice }: { notice: boolean }) {
      const [searchParams, setSearchParams] = useSearchParams()
      const state = useLaneSort({ swimlanes: BEFORE, laneFieldDefs: [], cardFieldDefs: [], isAdmin: false, cards: [], columns: [], shownCardIds: null, searchParams, setSearchParams })
      return <LaneOrderControl state={state} lanes={BEFORE} isAdmin={false} live={live(notice)} viewLine={<span>Your view</span>} />
    }
    const { container, rerender } = render(<MemoryRouter initialEntries={['/b/1?lsort=name']}><Static notice={false} /></MemoryRouter>)
    const line = (key: string) => container.querySelector(`[data-status-line="${key}"]`)!
    expect(line('view')).not.toHaveClass('max-[599px]:sr-only')
    rerender(<MemoryRouter initialEntries={['/b/1?lsort=name']}><Static notice /></MemoryRouter>)
    expect(line('live')).not.toHaveClass('max-[599px]:hidden')
    expect(line('view')).toHaveClass('max-[599px]:sr-only')
    act(() => { screen.getByRole('button', { name: '1 more status message' }).click() })
    expect(line('view')).not.toHaveClass('max-[599px]:sr-only')
  })

  it('a notice action whose button goes away moves focus to the Lanes control, not the page', () => {
    function Live() {
      const [searchParams, setSearchParams] = useSearchParams()
      const state = useLaneSort({ swimlanes: BEFORE, laneFieldDefs: [], cardFieldDefs: [], isAdmin: false, cards: [], columns: [], shownCardIds: null, searchParams, setSearchParams })
      const [shown, setShown] = useState(true)
      const live = {
        displayed: BEFORE, tags: new Map(), outlined: new Set(), keepSorted: true, setKeepSorted: vi.fn(), frozenAt: null,
        notice: shown ? { text: 'Lanes re-sorted: Partner API moved up 2.', actions: [{ label: 'Dismiss', run: () => setShown(false) }], dismissible: true } : null,
        orderNotice: null, announcement: '', noteRemote: vi.fn(), noteFrameApplied: vi.fn(), noteReload: vi.fn(), noteBoardOrderChange: vi.fn(), setNoticeHeld: vi.fn(),
      } as unknown as LiveLaneOrder
      return <LaneOrderControl state={state} lanes={BEFORE} isAdmin={false} live={live} />
    }
    render(<MemoryRouter initialEntries={['/b/1?lsort=name']}><Live /></MemoryRouter>)
    const dismiss = screen.getByRole('button', { name: 'Dismiss' })
    act(() => { dismiss.focus(); dismiss.click() })
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull()
    expect(screen.getByRole('button', { name: /^Lanes: Sorted by Name/ })).toHaveFocus()
  })

  it('the band carries the live tag as text', () => {
    render(<LaneSortBandSlot lane={P} value="12 cards" pinned={false} onTogglePin={vi.fn()} liveTag="Moved up 2" outlined />)
    expect(screen.getByText('Moved up 2')).toBeInTheDocument()
  })
})

// #3486: server values are re-read after the frame's mark has ended.
describe('useLiveLaneOrder: an order change from a server value re-read (#3486)', () => {
  const at = () => Date.now()
  const loaded = (dataKey = 0) => {
    const h = setup({ ordered: BEFORE, sortOn: true, busy: true, dataKey })
    act(() => { vi.advanceTimersByTime(250) })
    const first = at()
    h.rerender({ ordered: BEFORE, sortOn: true, busy: true, dataKey, valuesReadAt: first })
    const next = (p: Partial<Props>) => h.rerender({ ordered: BEFORE, sortOn: true, busy: true, dataKey, valuesReadAt: first, ...p })
    return { ...h, first, next }
  }
  const frame = (h: ReturnType<typeof loaded>) => act(() => { h.result.current.noteRemote(); h.result.current.noteFrameApplied() })

  it('a re-read after a frame that rendered nothing is held while busy', () => {
    const h = loaded()
    frame(h)
    act(() => { vi.advanceTimersByTime(250) })
    h.next({ ordered: AFTER, valuesReadAt: at() })
    expect(names(h.result.current.displayed)).toEqual(names(BEFORE))
    expect(h.result.current.notice?.text).toMatch(/Lanes will re-sort when you pause/)
  })

  it('a re-read after a frame that changed data is held too', () => {
    const h = loaded()
    act(() => { h.result.current.noteRemote(); h.next({ dataKey: 1 }); h.result.current.noteFrameApplied() })
    act(() => { vi.advanceTimersByTime(250) })
    h.next({ dataKey: 1, ordered: AFTER, valuesReadAt: at() })
    expect(names(h.result.current.displayed)).toEqual(names(BEFORE))
  })

  it("the viewer's own edit applies at once, its echo frame included", () => {
    const h = loaded()
    act(() => { vi.advanceTimersByTime(10) })
    h.next({ dataKey: 1 })
    frame(h)
    act(() => { vi.advanceTimersByTime(250) })
    h.next({ dataKey: 1, ordered: AFTER, valuesReadAt: at() })
    expect(names(h.result.current.displayed)).toEqual(names(AFTER))
    expect(h.result.current.notice).toBeNull()
  })

  it("an own edit made while a teammate's read is in flight: that read is held, the next applies", () => {
    const h = loaded()
    frame(h)
    act(() => { vi.advanceTimersByTime(250) })
    const theirs = at()
    act(() => { vi.advanceTimersByTime(10) })
    h.next({ dataKey: 1 })
    h.next({ dataKey: 1, ordered: AFTER, valuesReadAt: theirs })
    expect(names(h.result.current.displayed)).toEqual(names(BEFORE))
    act(() => { vi.advanceTimersByTime(250) })
    const mine = [...AFTER].reverse()
    h.next({ dataKey: 1, ordered: mine, valuesReadAt: at() })
    expect(names(h.result.current.displayed)).toEqual(names(mine))
  })

  it("the viewer's own sort change applies at once while a re-read is in flight", () => {
    const h = loaded()
    frame(h)
    h.next({ ordered: AFTER })
    expect(names(h.result.current.displayed)).toEqual(names(AFTER))
    expect(h.result.current.notice).toBeNull()
  })

  it("the first read under a new filter is the viewer's own", () => {
    const h = loaded()
    frame(h)
    h.next({ valuesReadAt: null })
    act(() => { vi.advanceTimersByTime(250) })
    h.next({ ordered: AFTER, valuesReadAt: at() })
    expect(names(h.result.current.displayed)).toEqual(names(AFTER))
  })

  it("releases a held echo read when the read that follows the viewer's write keeps the same order", () => {
    const h = loaded()
    frame(h)
    act(() => { vi.advanceTimersByTime(250) })
    const echoRead = at()
    act(() => { vi.advanceTimersByTime(10) })
    act(() => { h.result.current.noteOwnChange() })
    act(() => { h.next({ ordered: AFTER, valuesReadAt: echoRead }) })
    expect(names(h.result.current.displayed)).toEqual(names(BEFORE))
    act(() => { vi.advanceTimersByTime(250) })
    act(() => { h.next({ ordered: AFTER, valuesReadAt: at() }) })
    expect(names(h.result.current.displayed)).toEqual(names(AFTER))
    expect(h.result.current.notice).toBeNull()
  })

  it('a data change while an unasked refetch is in flight is not taken for the viewer\'s own', async () => {
    const h = loaded()
    let settle = () => {}
    act(() => { h.result.current.noteReload(new Promise<void>((resolve) => { settle = resolve })) })
    act(() => { h.next({ dataKey: 1 }) })
    await act(async () => { settle() })
    act(() => { vi.advanceTimersByTime(250) })
    act(() => { h.next({ dataKey: 1, ordered: AFTER, valuesReadAt: at() }) })
    expect(names(h.result.current.displayed)).toEqual(names(BEFORE))
  })

  it('neither a confirmed own write nor the read that follows it thaws a frozen order', () => {
    const h = loaded()
    act(() => { h.result.current.setKeepSorted(false) })
    frame(h)
    act(() => { vi.advanceTimersByTime(250) })
    act(() => { h.next({ ordered: AFTER, valuesReadAt: at() }) })
    act(() => { h.result.current.noteOwnChange() })
    expect(names(h.result.current.displayed)).toEqual(names(BEFORE))
    act(() => { vi.advanceTimersByTime(250) })
    act(() => { h.next({ ordered: AFTER, valuesReadAt: at() }) })
    expect(names(h.result.current.displayed)).toEqual(names(BEFORE))
    expect(h.result.current.notice?.actions.map((a) => a.label)).toEqual(['Sort again'])
  })
})

describe('laneFrameSubject (#3508)', () => {
  it.each([
    [{ event: 'card.updated', data: { id: 12, version: 3 } }, 'card:12@3'],
    [{ event: 'card.moved', data: { card: { id: 12, version: 4 }, movement: {} } }, 'card:12@4'],
    [{ event: 'card.updated', data: { id: 12 } }, 'card:12'],
    [{ event: 'swimlane.created', data: { id: 3 } }, 'swimlane:3'],
    [{ event: 'column.updated', data: { id: 4 } }, 'column:4'],
    [{ event: 'card.deleted', data: { card_uid: 'x' } }, 'card.deleted'],
    [{ event: 'swimlane.deleted', data: { swimlane_uid: 'x' } }, 'swimlane.deleted'],
    [{ event: 'card.unarchived', data: { id: 12, version: 3 } }, 'card.unarchived'],
    [{ event: 'card.children_changed', data: { parent_id: 1 } }, undefined],
    [{ event: 'card.updated', data: {} }, undefined],
    [{ event: 'card.updated' }, undefined],
    [{ event: 'label.updated', data: { id: 5 } }, undefined],
  ])('%j is about %s', (event, subject) => { expect(laneFrameSubject(event)).toBe(subject) })
})

describe('useLiveLaneOrder: a re-sort that is already held (#3508)', () => {
  const frame = (h: ReturnType<typeof setup>, ordered: Swimlane[], subject?: string) =>
    act(() => { h.result.current.noteRemote(subject); h.rerender({ ordered, sortOn: true, busy: true }); h.result.current.noteFrameApplied() })

  it('turning "Keep sorted" off drops the hold, so its timer never applies the order', () => {
    const h = setup({ ordered: BEFORE, sortOn: true })
    press()
    act(() => { h.result.current.noteRemote(); h.rerender({ ordered: AFTER, sortOn: true }); h.result.current.noteFrameApplied() })
    expect(h.result.current.notice?.text).toMatch(/Lanes will re-sort when you pause/)
    act(() => { h.result.current.setKeepSorted(false) })
    act(() => { vi.advanceTimersByTime(LIVE_HOLD_MS * 3) })
    expect(names(h.result.current.displayed)).toEqual(names(BEFORE))
    expect(h.result.current.tags.get(3)).toBe('Would move up 2')
    expect(h.result.current.notice?.actions.map((a) => a.label)).toEqual(['Sort again'])
    act(() => { h.result.current.setKeepSorted(true) })
    expect(names(h.result.current.displayed)).toEqual(names(AFTER))
  })

  it("the viewer's own write releases the hold its echo caused, and only that one", () => {
    const h = setup({ ordered: BEFORE, sortOn: true, busy: true })
    frame(h, AFTER, 'card:1')
    expect(names(h.result.current.displayed)).toEqual(names(BEFORE))
    act(() => { h.result.current.noteOwnChange('card:2') })
    expect(names(h.result.current.displayed)).toEqual(names(BEFORE))
    act(() => { h.result.current.noteOwnChange('card:1'); h.result.current.noteOwnChange('card:2') })
    expect(names(h.result.current.displayed)).toEqual(names(AFTER))
    expect(h.result.current.notice).toBeNull()
  })

  it('a frame that changed no order, or one from an earlier hold, does not count as the echo', () => {
    const h = setup({ ordered: BEFORE, sortOn: true, busy: true })
    frame(h, BEFORE, 'card:1')
    frame(h, AFTER, 'card:2')
    act(() => { h.result.current.noteOwnChange('card:1') })
    expect(names(h.result.current.displayed)).toEqual(names(BEFORE))
    act(() => { h.result.current.noteOwnChange('card:2') })
    expect(names(h.result.current.displayed)).toEqual(names(AFTER))
    frame(h, BEFORE, 'card:3')
    act(() => { h.result.current.noteOwnChange('card:2') })
    expect(names(h.result.current.displayed)).toEqual(names(AFTER))
  })
})

// Server values are read after the frame that changed them, and an own write asks for a read as well (#3508).
describe('useLiveLaneOrder: whose hold an own values read releases (#3508)', () => {
  const at = () => { vi.advanceTimersByTime(10); return Date.now() }
  const start = () => {
    const h = setup({ ordered: BEFORE, sortOn: true, busy: true, valuesReadAt: Date.now() })
    let last: Partial<Props> = { ordered: BEFORE, valuesReadAt: Date.now() }
    const show = (p: Partial<Props>) => act(() => { last = { ...last, ...p }; h.rerender({ sortOn: true, busy: true, ...last } as Props) })
    const frame = (subject: string, p: Partial<Props> = {}) => act(() => { h.result.current.noteRemote(subject); show(p); h.result.current.noteFrameApplied() })
    const own = (subject: string) => act(() => { h.result.current.noteOwnChange(subject) })
    return { show, frame, own, order: () => names(h.result.current.displayed) }
  }

  it.each([
    ['a frame', (h: ReturnType<typeof start>) => h.frame('card:99', { ordered: AFTER })],
    ["a frame's values read", (h: ReturnType<typeof start>) => { h.frame('card:99'); h.show({ ordered: AFTER, valuesReadAt: at() }) }],
  ])("%s holds a teammate's re-sort through the read an autosave asks for", (_n, teammate) => {
    const h = start()
    teammate(h)
    at()
    h.own('card:12')
    h.show({ valuesReadAt: at() })
    expect(h.order()).toEqual(names(BEFORE))
  })

  it('keeps it through the read of an autosave that changed the data itself', () => {
    const h = start()
    h.frame('card:99', { ordered: AFTER })
    at()
    act(() => { h.own('card:12'); h.show({ dataKey: 1 }) })
    h.show({ valuesReadAt: at() })
    expect(h.order()).toEqual(names(BEFORE))
  })

  it("the viewer's own write releases the read its echo asked for, at once", () => {
    const h = start()
    h.frame('card:12')
    h.show({ ordered: AFTER, valuesReadAt: at() })
    expect(h.order()).toEqual(names(BEFORE))
    at()
    h.own('card:12')
    expect(h.order()).toEqual(names(AFTER))
  })

  it('and when that read lands after the write, the next read releases it', () => {
    const h = start()
    const asked = at()
    at()
    h.frame('card:12')
    at()
    h.own('card:12')
    h.show({ ordered: AFTER, valuesReadAt: asked })
    expect(h.order()).toEqual(names(BEFORE))
    h.show({ valuesReadAt: at() })
    expect(h.order()).toEqual(names(AFTER))
  })

  // One read answers several frames, so it is the viewer's only when all of them were.
  it.each([
    ["a teammate's frame", 'card:99@1'],
    ["a teammate's delete", 'card.deleted'],
    ["a teammate's earlier change to the same card", 'card:12@2'],
  ])("keeps the hold of a read that %s shares with the viewer's own echo", (_n, theirs) => {
    const h = start()
    h.frame(theirs)
    h.frame('card:12@3')
    h.show({ ordered: AFTER, valuesReadAt: at() })
    at()
    h.own('card:12@3')
    expect(h.order()).toEqual(names(BEFORE))
    h.show({ valuesReadAt: at() })
    expect(h.order()).toEqual(names(BEFORE))
  })

  it("releases a read of several echoes once each of the viewer's writes has answered", () => {
    const h = start()
    h.frame('swimlane:1')
    h.frame('swimlane:2')
    h.show({ ordered: AFTER, valuesReadAt: at() })
    at()
    h.own('swimlane:1')
    expect(h.order()).toEqual(names(BEFORE))
    h.own('swimlane:2')
    expect(h.order()).toEqual(names(AFTER))
  })

  it("releases it when one write answered before the read landed", () => {
    const h = start()
    const asked = at()
    h.frame('swimlane:1')
    h.frame('swimlane:2')
    at()
    h.own('swimlane:1')
    h.show({ ordered: AFTER, valuesReadAt: asked })
    h.own('swimlane:2')
    expect(h.order()).toEqual(names(BEFORE))
    h.show({ valuesReadAt: at() })
    expect(h.order()).toEqual(names(AFTER))
  })
})
