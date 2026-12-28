import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import type { LaneView, LaneViewState } from '../types'
import { deleteLaneView, getLaneView, markLaneViewSeen, saveLaneView } from '../api/boards'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { LaneViewProvider } from '../contexts/LaneViewContext'
import { useLaneViewContext } from '../contexts/useLaneViewContext'
import { DEFAULT_INSTANCE_FLAGS, InstanceFlagsContext } from '../contexts/InstanceFlagsContext'
import { LANE_VIEW_RETRY_WAIT_MS, LANE_VIEW_WAIT_MS, useLaneView } from '../hooks/useLaneView'
import { laneViewBody, lanesInMyOrder, withUsableSort } from '../utils/laneView'

// #2705 — loading and saving My view: the wait before the first paint, the serial queue, and reset with Undo.

vi.mock('../api/boards', () => ({ getLaneView: vi.fn(), saveLaneView: vi.fn(), deleteLaneView: vi.fn(), markLaneViewSeen: vi.fn() }))
const toast = vi.hoisted(() => ({ notify: vi.fn(), dismiss: vi.fn() }))
vi.mock('../contexts/useToast', () => ({ useToast: () => toast }))
vi.mock('../contexts/BoardContext', () => ({ useBoardContext: () => ({ board: null }) }))
const get = vi.mocked(getLaneView)
const put = vi.mocked(saveLaneView)
const del = vi.mocked(deleteLaneView)
const seen = vi.mocked(markLaneViewSeen)

const manual = (lane_ids: number[]): LaneView => ({ is_active: true, kind: 'manual', sort: null, lane_ids })
const answer = (view: LaneView | null): LaneViewState => ({ view, board_order_change: null })
function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0) })

let nextBoard = 100
async function loaded(view: LaneView | null) {
  get.mockResolvedValueOnce(answer(view))
  const hook = renderHook(({ id }) => useLaneView(id, true, true), { initialProps: { id: nextBoard++ } })
  await flush()
  return hook
}

beforeEach(() => { vi.useFakeTimers(); vi.resetAllMocks(); seen.mockResolvedValue(undefined) })
afterEach(() => { vi.useRealTimers() })

describe('useLaneView load', () => {
  it('waits for the record, then has it', async () => {
    const d = deferred<LaneViewState>()
    get.mockReturnValueOnce(d.promise)
    const { result } = renderHook(() => useLaneView(1, false, true))
    expect(result.current).toMatchObject({ waiting: true, status: 'loading' })
    d.resolve(answer(manual([2, 1])))
    await flush()
    expect(result.current).toMatchObject({ waiting: false, status: 'ready', view: manual([2, 1]) })
  })

  it('gives up 2 seconds after the board is there, and drops an answer that comes later', async () => {
    const d = deferred<LaneViewState>()
    get.mockReturnValueOnce(d.promise)
    const { result, rerender } = renderHook(({ ready }) => useLaneView(2, ready, true), { initialProps: { ready: false } })
    // A slow board read does not count against it.
    act(() => { vi.advanceTimersByTime(LANE_VIEW_WAIT_MS * 3) })
    expect(result.current?.waiting).toBe(true)
    rerender({ ready: true })
    act(() => { vi.advanceTimersByTime(LANE_VIEW_WAIT_MS - 1) })
    expect(result.current?.waiting).toBe(true)
    act(() => { vi.advanceTimersByTime(1) })
    expect(result.current).toMatchObject({ waiting: false, status: 'failed', loadFailures: 1 })
    d.resolve(answer(manual([2, 1])))
    await flush()
    expect(result.current).toMatchObject({ status: 'failed', view: null, lateView: true })
  })

  const givenUp = async (id: number) => {
    const first = deferred<LaneViewState>()
    get.mockReturnValueOnce(first.promise)
    const hook = renderHook(() => useLaneView(id, true, true))
    act(() => { vi.advanceTimersByTime(LANE_VIEW_WAIT_MS) })
    return { first, result: hook.result }
  }

  it.each([
    ['no view', 20, null],
    ['a view that is off', 21, { ...manual([2, 1]), is_active: false }],
  ])('takes a late answer with %s, which moves no lane', async (_name, id, view) => {
    const { first, result } = await givenUp(id)
    expect(result.current?.status).toBe('failed')
    first.resolve(answer(view))
    await flush()
    expect(result.current).toMatchObject({ status: 'ready', view })
  })

  it.each([
    ['a failed request', 22, (d: ReturnType<typeof deferred<LaneViewState>>) => d.reject(new Error('500'))],
    ['an answer without a view', 23, (d: ReturnType<typeof deferred<LaneViewState>>) => d.resolve({} as LaneViewState)],
  ])('does not count %s twice after giving up, and still refuses writes', async (_name, id, end) => {
    const { first, result } = await givenUp(id)
    end(first)
    await flush()
    expect(result.current).toMatchObject({ status: 'failed', loadFailures: 1 })
    act(() => { result.current!.write(manual([1, 2])) })
    await flush()
    expect(put).not.toHaveBeenCalled()
  })

  it('after giving up on a view that is on, Try again brings it and says it is working', async () => {
    const { first, result } = await givenUp(24)
    first.resolve(answer(manual([2, 1])))
    await flush()
    expect(result.current).toMatchObject({ status: 'failed', view: null, retrying: false, lateView: true })
    const second = deferred<LaneViewState>()
    get.mockReturnValueOnce(second.promise)
    act(() => { result.current!.retryLoad() })
    expect(result.current).toMatchObject({ status: 'failed', retrying: true, waiting: false })
    // A retry is asked for, so the 2 second limit does not apply to it.
    act(() => { vi.advanceTimersByTime(LANE_VIEW_WAIT_MS * 3) })
    second.resolve(answer(manual([2, 1])))
    await flush()
    expect(result.current).toMatchObject({ status: 'ready', retrying: false, view: manual([2, 1]) })
  })

  it('holds a late view that is on: writes stay refused until it is applied, which asks for nothing first (#3589)', async () => {
    const { first, result } = await givenUp(25)
    first.resolve({ view: manual([2, 1]), board_order_change: { changed_by: 'Dana' } })
    await flush()
    expect(result.current).toMatchObject({ status: 'failed', view: null, lateView: true, loadFailures: 1, boardOrderChange: null })
    act(() => { result.current!.write(manual([1, 2])) })
    await flush()
    expect(put).not.toHaveBeenCalled()
    // The only request after applying is the check for a newer board order, and it is not waited for.
    const check = deferred<LaneViewState>()
    get.mockReturnValueOnce(check.promise)
    act(() => { result.current!.applyLate() })
    expect(result.current).toMatchObject({ status: 'ready', view: manual([2, 1]), lateView: false, boardOrderChange: { changed_by: 'Dana' } })
    check.resolve({ view: manual([9]), board_order_change: { changed_by: 'Lee' } })
    await flush()
    // It updates the notice only: the lanes stay as applied.
    expect(result.current).toMatchObject({ view: manual([2, 1]), boardOrderChange: { changed_by: 'Lee' } })
    act(() => { result.current!.applyLate() })
    expect(get).toHaveBeenCalledTimes(2)
    put.mockResolvedValueOnce(answer(manual([1, 2])))
    act(() => { result.current!.write(manual([1, 2])) })
    await flush()
    expect(put).toHaveBeenCalledTimes(1)
  })

  it('holds a view that answers a retry after it was given up, and a new load drops it (#3589)', async () => {
    const { first, result } = await givenUp(26)
    first.reject(new Error('500'))
    await flush()
    expect(result.current).toMatchObject({ status: 'failed', lateView: false })
    const retry = deferred<LaneViewState>()
    get.mockReturnValueOnce(retry.promise)
    act(() => { result.current!.retryLoad() })
    await flush()
    act(() => { vi.advanceTimersByTime(LANE_VIEW_RETRY_WAIT_MS) })
    retry.resolve(answer(manual([2, 1])))
    await flush()
    expect(result.current).toMatchObject({ status: 'failed', view: null, lateView: true })
    get.mockRejectedValueOnce(new Error('500'))
    act(() => { result.current!.retryLoad() })
    await flush()
    expect(result.current).toMatchObject({ status: 'failed', lateView: false })
    act(() => { result.current!.applyLate() })
    expect(result.current).toMatchObject({ status: 'failed', view: null })
  })

  it('offers Try again once more when a retry never ends', async () => {
    const { result } = await givenUp(29)
    get.mockReturnValueOnce(deferred<LaneViewState>().promise)
    act(() => { result.current!.retryLoad() })
    await flush()
    act(() => { vi.advanceTimersByTime(LANE_VIEW_RETRY_WAIT_MS - 1) })
    expect(result.current?.retrying).toBe(true)
    act(() => { vi.advanceTimersByTime(1) })
    expect(result.current).toMatchObject({ status: 'failed', retrying: false, loadFailures: 2 })
  })

  it.each([
    ['takes no late view that is on from', 30, (d: ReturnType<typeof deferred<LaneViewState>>) => d.resolve(answer(manual([2, 1])))],
    ['does not count twice a late failure from', 31, (d: ReturnType<typeof deferred<LaneViewState>>) => d.reject(new Error('500'))],
  ])('%s a retry that was given up on', async (_name, id, end) => {
    const { result } = await givenUp(id)
    const second = deferred<LaneViewState>()
    get.mockReturnValueOnce(second.promise)
    act(() => { result.current!.retryLoad() })
    await flush()
    act(() => { vi.advanceTimersByTime(LANE_VIEW_RETRY_WAIT_MS) })
    end(second)
    await flush()
    expect(result.current).toMatchObject({ status: 'failed', view: null, retrying: false, loadFailures: 2 })
  })

  it.each([
    ['while the retry runs', 25, true],
    ['after the retry answered', 26, false],
  ])('ignores the first answer when it arrives %s', async (_name, id, whileRunning) => {
    const { first, result } = await givenUp(id)
    const second = deferred<LaneViewState>()
    get.mockReturnValueOnce(second.promise)
    act(() => { result.current!.retryLoad() })
    await flush()
    if (whileRunning) {
      first.resolve(answer(null))
      await flush()
      expect(result.current).toMatchObject({ status: 'failed', retrying: true })
    }
    second.resolve(answer(manual([2, 1])))
    await flush()
    first.resolve(answer(null))
    await flush()
    expect(result.current).toMatchObject({ status: 'ready', view: manual([2, 1]) })
  })

  it('a late answer for a board that was left changes nothing on the next one', async () => {
    const old = deferred<LaneViewState>()
    get.mockReturnValueOnce(old.promise).mockResolvedValueOnce(answer(manual([2, 1])))
    const hook = renderHook(({ id }) => useLaneView(id, true, true), { initialProps: { id: 27 } })
    act(() => { vi.advanceTimersByTime(LANE_VIEW_WAIT_MS) })
    hook.rerender({ id: 28 })
    await flush()
    old.resolve(answer(null))
    await flush()
    expect(hook.result.current).toMatchObject({ status: 'ready', view: manual([2, 1]) })
  })

  it('a failed load refuses every write, counts each failure, and a retry brings the record', async () => {
    get.mockRejectedValueOnce(new Error('500')).mockRejectedValueOnce(new Error('500')).mockResolvedValueOnce(answer(manual([2, 1])))
    const { result } = renderHook(() => useLaneView(3, true, true))
    await flush()
    expect(result.current?.status).toBe('failed')
    act(() => { result.current!.write(manual([1, 2])) })
    await flush()
    expect(put).not.toHaveBeenCalled()
    act(() => { result.current!.retryLoad() })
    await flush()
    expect(result.current).toMatchObject({ status: 'failed', loadFailures: 2, waiting: false })
    act(() => { result.current!.retryLoad() })
    await flush()
    expect(result.current).toMatchObject({ status: 'ready', view: manual([2, 1]) })
  })

  it('takes an answer without a view for a failure, never for "no view"', async () => {
    get.mockResolvedValueOnce({} as LaneViewState)
    const { result } = renderHook(() => useLaneView(4, true, true))
    await flush()
    expect(result.current?.status).toBe('failed')
  })

  it('is null and asks for nothing when it is not offered', async () => {
    const { result } = renderHook(() => useLaneView(5, true, false))
    await flush()
    expect(result.current).toBeNull()
    expect(get).not.toHaveBeenCalled()
  })
})

describe('useLaneView what was looked at', () => {
  const change = { changed_by: 'Dana Okafor' }
  const started = async (view: LaneView | null = manual([1, 2])) => {
    get.mockResolvedValueOnce({ view, board_order_change: change })
    const id = nextBoard++
    const hook = renderHook(() => useLaneView(id, true, true))
    await flush()
    return hook.result
  }

  it('keeps the board order change from the load and from a save, until it was looked at', async () => {
    const result = await started()
    expect(result.current?.boardOrderChange).toEqual(change)
    put.mockResolvedValueOnce({ view: manual([2, 1]), board_order_change: change })
    act(() => { result.current!.write(manual([2, 1])) })
    await flush()
    expect(result.current?.boardOrderChange).toEqual(change)
    act(() => { result.current!.boardOrderSeen() })
    act(() => { result.current!.boardOrderSeen() })
    await flush()
    expect(result.current?.boardOrderChange).toBeNull()
    expect(seen.mock.calls.map((c) => c[1])).toEqual([{ board_order: true }])
  })

  it('asks again after a reconnect, takes only the notice, and lets anything newer win', async () => {
    const result = await started()
    act(() => { result.current!.boardOrderSeen() })
    await flush()
    get.mockResolvedValueOnce({ view: manual([2, 1]), board_order_change: change })
    await act(async () => { await result.current!.refreshBoardOrderChange() })
    expect(result.current?.boardOrderChange).toEqual(change)
    expect(result.current?.view?.lane_ids).toEqual([1, 2])

    get.mockRejectedValueOnce(new Error('offline'))
    await act(async () => { await result.current!.refreshBoardOrderChange() })
    expect(result.current).toMatchObject({ status: 'ready', boardOrderChange: change })

    const late = deferred<LaneViewState>()
    get.mockReturnValueOnce(late.promise)
    let asked: Promise<void>
    act(() => { asked = result.current!.refreshBoardOrderChange() })
    act(() => { result.current!.boardOrderSeen() })
    await flush()
    await act(async () => { late.resolve({ view: manual([1, 2]), board_order_change: change }); await asked })
    expect(result.current?.boardOrderChange).toBeNull()
  })

  it('does not ask after a reconnect while My view is off', async () => {
    const result = await started({ ...manual([1, 2]), is_active: false })
    get.mockClear()
    await act(async () => { await result.current!.refreshBoardOrderChange() })
    expect(get).not.toHaveBeenCalled()
  })

  it('a save under way when it is dismissed does not bring the notice back', async () => {
    const result = await started()
    const d = deferred<LaneViewState>()
    put.mockReturnValueOnce(d.promise)
    act(() => { result.current!.write(manual([2, 1])) })
    act(() => { result.current!.boardOrderSeen() })
    await flush()
    expect(seen).not.toHaveBeenCalled()
    d.resolve({ view: manual([2, 1]), board_order_change: change })
    await flush()
    expect(result.current?.boardOrderChange).toBeNull()
    expect(seen).toHaveBeenCalledTimes(1)
  })

  it('a reorder that arrives while a save is under way keeps its notice', async () => {
    const { result } = await loaded(manual([1, 2]))
    const d = deferred<LaneViewState>()
    put.mockReturnValueOnce(d.promise)
    act(() => { result.current!.write(manual([2, 1])) })
    act(() => { result.current!.noteBoardOrderChange('Dana Okafor', false) })
    d.resolve(answer(manual([2, 1])))
    await flush()
    expect(result.current?.boardOrderChange).toEqual({ changed_by: 'Dana Okafor', viewMoved: false })
    // Nothing newer came during the next one, so its answer decides.
    put.mockResolvedValueOnce(answer(manual([1, 2])))
    act(() => { result.current!.write(manual([1, 2])) })
    await flush()
    expect(result.current?.boardOrderChange).toBeNull()
  })

  it('going back to the board order, or a reset, clears it; a live change shows only while My view is on', async () => {
    const result = await started()
    put.mockResolvedValue(answer({ ...manual([1, 2]), is_active: false }))
    act(() => { result.current!.write({ ...manual([1, 2]), is_active: false }) })
    expect(result.current?.boardOrderChange).toBeNull()
    await flush()
    act(() => { result.current!.noteBoardOrderChange('Dana Okafor') })
    expect(result.current?.boardOrderChange).toBeNull()

    const again = await started()
    act(() => { again.current!.noteBoardOrderChange(null) })
    expect(again.current?.boardOrderChange).toEqual({ changed_by: null })
    act(() => { void again.current!.reset() })
    expect(again.current?.boardOrderChange).toBeNull()
  })

  it('takes in lanes added since, marks them new unless the user added them, and tells the server after a save under way', async () => {
    const result = await started()
    const d = deferred<LaneViewState>()
    put.mockReturnValueOnce(d.promise)
    act(() => { result.current!.write(manual([2, 1])) })
    act(() => { result.current!.noticeLanes([3, 4]) })
    expect(result.current?.view?.lane_ids).toEqual([2, 1, 3, 4])
    expect([...result.current!.newLanes]).toEqual([3, 4])
    // The frame about the user's own lane can come before the answer that says it is theirs.
    act(() => { result.current!.ownLane(4) })
    act(() => { result.current!.ownLane(5) })
    act(() => { result.current!.noticeLanes([5]) })
    expect([...result.current!.newLanes]).toEqual([3])
    d.resolve(answer(manual([2, 1])))
    await flush()
    // The save's answer does not know them yet, so it must not drop them.
    expect(result.current?.view?.lane_ids).toEqual([2, 1, 3, 4, 5])
    expect(seen.mock.calls.map((c) => c[1])).toEqual([{ lanes: [3, 4, 5] }])
    expect(put).toHaveBeenCalledTimes(1)
  })

  it('says nothing when telling the server fails, and has no lanes to take in without a view', async () => {
    seen.mockRejectedValue(new Error('500'))
    const result = await started()
    act(() => { result.current!.noticeLanes([3]) })
    await flush()
    expect(result.current).toMatchObject({ saveFailures: 0, status: 'ready' })
    expect(toast.notify).not.toHaveBeenCalled()
    seen.mockClear()
    const none = await started(null)
    act(() => { none.current!.noticeLanes([3]) })
    await flush()
    expect(seen).not.toHaveBeenCalled()
  })
})

describe('useLaneView save queue', () => {
  it('sends one request at a time and only the newest waiting change', async () => {
    const { result } = await loaded(null)
    const first = deferred<LaneViewState>()
    put.mockReturnValueOnce(first.promise).mockResolvedValueOnce(answer(manual([3, 2, 1])))
    act(() => { result.current!.write(manual([1, 2, 3])) })
    act(() => { result.current!.write(manual([2, 1, 3])) })
    act(() => { result.current!.write(manual([3, 2, 1])) })
    await flush()
    expect(put).toHaveBeenCalledTimes(1)
    // The answer to the first is older than what is on screen.
    first.resolve(answer(manual([1, 2, 3])))
    await flush()
    expect(put.mock.calls.map((c) => c[1].lane_ids)).toEqual([[1, 2, 3], [3, 2, 1]])
    expect(result.current?.view?.lane_ids).toEqual([3, 2, 1])
  })

  it('keeps the order on screen when a save fails, and clears the failure on the next one that works', async () => {
    const { result } = await loaded(null)
    put.mockRejectedValueOnce(new Error('500')).mockResolvedValueOnce(answer(manual([2, 1])))
    act(() => { result.current!.write(manual([2, 1])) })
    await flush()
    expect(result.current).toMatchObject({ saveFailures: 1, view: manual([2, 1]) })
    act(() => { result.current!.write(manual([2, 1])) })
    await flush()
    expect(result.current?.saveFailures).toBe(0)
  })

  it('a failed save that a newer change replaced is not reported', async () => {
    const { result } = await loaded(null)
    const first = deferred<LaneViewState>()
    put.mockReturnValueOnce(first.promise).mockResolvedValueOnce(answer(manual([2, 1])))
    act(() => { result.current!.write(manual([1, 2])) })
    act(() => { result.current!.write(manual([2, 1])) })
    first.reject(new Error('500'))
    await flush()
    expect(result.current).toMatchObject({ saveFailures: 0, view: manual([2, 1]) })
  })

  it('keeps no record for an inactive view with nothing in it, as the server does', async () => {
    const { result } = await loaded(manual([]))
    put.mockResolvedValueOnce(answer(null))
    act(() => { result.current!.write({ ...manual([]), is_active: false }) })
    expect(result.current?.view).toBeNull()
    await flush()
  })

  it('coming straight back to a board waits for the write still on its way', async () => {
    const hook = await loaded(manual([1, 2]))
    const id = nextBoard - 1
    const save = deferred<LaneViewState>()
    put.mockReturnValueOnce(save.promise)
    act(() => { hook.result.current!.write(manual([2, 1])) })
    hook.unmount()
    get.mockClear()
    get.mockResolvedValueOnce(answer(manual([2, 1])))
    const again = renderHook(() => useLaneView(id, true, true))
    await flush()
    expect(get).not.toHaveBeenCalled()
    save.resolve(answer(manual([2, 1])))
    await flush()
    expect(get).toHaveBeenCalledTimes(1)
    expect(again.result.current?.view?.lane_ids).toEqual([2, 1])
  })
})

describe('useLaneView reset', () => {
  it('shows the board order at once, deletes, and Undo saves the same record', async () => {
    const { result } = await loaded(manual([2, 1]))
    del.mockResolvedValueOnce(undefined)
    put.mockResolvedValueOnce(answer(manual([2, 1])))
    act(() => { void result.current!.reset() })
    expect(result.current?.view).toBeNull()
    await flush()
    const input = toast.notify.mock.calls[0][0]
    expect(input).toMatchObject({ variant: 'success', title: "You're back on the board order. Your view was cleared.", action: { label: 'Undo', undo: true } })
    toast.dismiss.mockClear()
    act(() => { input.action.onAction() })
    expect(result.current?.view).toEqual(manual([2, 1]))
    expect(toast.dismiss).toHaveBeenCalledWith('my-view')
    await flush()
    expect(put.mock.calls[0][1]).toEqual(manual([2, 1]))
  })

  it('puts the view back and says so when the delete fails', async () => {
    const { result } = await loaded(manual([2, 1]))
    del.mockRejectedValueOnce(new Error('500'))
    act(() => { void result.current!.reset() })
    await flush()
    expect(result.current?.view).toEqual(manual([2, 1]))
    expect(toast.notify).toHaveBeenCalledWith(expect.objectContaining({ variant: 'danger', title: 'Failed to reset your view. Please try again.' }))
  })

  it('a reset during a save is sent after it, so the save cannot bring the view back', async () => {
    const { result } = await loaded(manual([1, 2]))
    const save = deferred<LaneViewState>()
    put.mockReturnValueOnce(save.promise)
    del.mockResolvedValueOnce(undefined)
    act(() => { result.current!.write(manual([2, 1])) })
    act(() => { void result.current!.reset() })
    await flush()
    expect(del).not.toHaveBeenCalled()
    save.resolve(answer(manual([2, 1])))
    await flush()
    expect(del).toHaveBeenCalledTimes(1)
    expect(result.current?.view).toBeNull()
  })

  it('offers no Undo when a newer change replaced the reset', async () => {
    const { result } = await loaded(manual([1, 2]))
    const gone = deferred<undefined>()
    del.mockReturnValueOnce(gone.promise)
    put.mockResolvedValueOnce(answer(manual([2, 1])))
    act(() => { void result.current!.reset() })
    act(() => { result.current!.write(manual([2, 1])) })
    gone.resolve(undefined)
    await flush()
    expect(toast.notify).not.toHaveBeenCalled()
    expect(result.current?.view?.lane_ids).toEqual([2, 1])
  })
})

describe('LaneViewProvider', () => {
  const at = (demo_mode: boolean) => renderHook(() => useLaneViewContext(), {
    wrapper: ({ children }) => (
      <InstanceFlagsContext.Provider value={{ ...DEFAULT_INSTANCE_FLAGS, demo_mode }}>
        <MemoryRouter initialEntries={['/boards/77']}>
          <Routes><Route path="/boards/:id" element={<LaneViewProvider>{children}</LaneViewProvider>} /></Routes>
        </MemoryRouter>
      </InstanceFlagsContext.Provider>
    ),
  })

  it('reads the board in the address without waiting for the board itself', async () => {
    get.mockResolvedValueOnce(answer(manual([2, 1])))
    const { result } = at(false)
    await flush()
    expect(get).toHaveBeenCalledWith(77)
    expect(result.current?.status).toBe('ready')
  })

  it('offers nothing on the demo, whose visitors share one account', async () => {
    const { result } = at(true)
    await flush()
    expect(result.current).toBeNull()
    expect(get).not.toHaveBeenCalled()
  })
})

describe('lane view helpers', () => {
  const sort = { key: 'f:7', reverse: true, then_by: 'f:8', empty_first: true, pins: [3], label: 'Priority', then_by_label: 'Region' }

  it('sends the whole record without the labels the server writes', () => {
    expect(laneViewBody({ is_active: true, kind: 'sort', sort, lane_ids: [2] })).toEqual({
      is_active: true, kind: 'sort', lane_ids: [2], sort: { key: 'f:7', reverse: true, then_by: 'f:8', empty_first: true, pins: [3] },
    })
  })

  it('drops a kept sort whose field is gone, and leaves one in use alone', () => {
    const body = laneViewBody({ is_active: true, kind: 'manual', sort, lane_ids: [2] })
    expect(withUsableSort(body, () => false)).toMatchObject({ kind: 'manual', sort: null, lane_ids: [2] })
    expect(withUsableSort(body, (k) => k === 'f:7').sort).toMatchObject({ key: 'f:7', then_by: null })
    expect(withUsableSort(body, () => true)).toBe(body)
    const active = { ...body, kind: 'sort' as const }
    expect(withUsableSort(active, () => false)).toBe(active)
    expect(withUsableSort({ ...active, is_active: false }, () => false)).toMatchObject({ is_active: false, kind: 'manual', sort: null })
  })

  it('puts a lane the order does not list at the end, in board order', () => {
    const lanes = [1, 2, 3, 4].map((id) => ({ id })) as never
    expect(lanesInMyOrder(lanes, [4, 2, 99]).map((l) => l.id)).toEqual([4, 2, 1, 3])
  })
})
