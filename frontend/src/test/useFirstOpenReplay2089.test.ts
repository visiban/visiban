import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { HELD_BACK_RETRY_MS, REPLAY_TIMEOUT_MS, mergeReplay, useFirstOpenReplay } from '../hooks/useFirstOpenReplay'
import type { BoardEvent } from '../hooks/useBoardSocket'

const { getBoardEvents } = vi.hoisted(() => ({ getBoardEvents: vi.fn() }))
vi.mock('../api/boards', () => ({ getBoardEvents }))

const row = (id: number, event = 'card.updated') => ({
  id, event, data: { n: id }, actor_id: null, actor: null, created_at: '2026-12-21T00:00:00Z', redacted_at: null,
})
const frame = (id: number | undefined, event = 'card.updated'): BoardEvent =>
  id === undefined ? { event, data: {} } : { event, data: { n: id }, event_id: id }
const page = (rows: ReturnType<typeof row>[], extra = {}) => ({ results: rows, next_cursor: null, held_back: false, ...extra })

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

/** Records applies and resyncs in one list, so their order can be asserted. */
function setup(boardId = 1, recountArchived?: () => void) {
  const log: (number | string)[] = []
  const hook = renderHook(
    ({ id }) => useFirstOpenReplay({
      boardId: id,
      apply: (e) => log.push(e.event_id ?? e.event),
      resync: () => log.push('resync'),
      recountArchived,
    }),
    { initialProps: { id: boardId } },
  )
  return { log, ...hook }
}

beforeEach(() => {
  getBoardEvents.mockReset()
  vi.useFakeTimers()
})
afterEach(() => { vi.useRealTimers() })

describe('mergeReplay (#2089)', () => {
  it('orders by event_id, keeps each event once and puts frames with no feed row last', () => {
    const merged = mergeReplay([frame(4), frame(6)], [frame(undefined, 'webhook.changed'), frame(7), frame(6), frame(5)])
    expect(merged.map((e) => e.event_id ?? e.event)).toEqual([4, 5, 6, 7, 'webhook.changed'])
  })
})

describe('useFirstOpenReplay (#2089)', () => {
  it('applies an event committed between the /full/ read and the socket join', async () => {
    getBoardEvents.mockResolvedValue(page([row(8)]))
    const { result, log } = setup()
    await act(() => result.current.start(7))
    expect(getBoardEvents).toHaveBeenCalledWith(1, { after: 7, limit: 100 }, expect.objectContaining({ signal: expect.any(AbortSignal) }))
    expect(log).toEqual([8])
  })

  it.each(['card.archived', 'card.unarchived', 'card.deleted'])('re-reads the archived count after replaying %s', async (event) => {
    getBoardEvents.mockResolvedValue(page([row(8, event)]))
    const recount = vi.fn()
    const { result, log } = setup(1, recount)
    await act(() => result.current.start(7))
    expect(log).toEqual([8])
    expect(recount).toHaveBeenCalledTimes(1)
  })

  it('leaves the archived count alone when no replayed row can change it', async () => {
    getBoardEvents.mockResolvedValue(page([row(8)]))
    const recount = vi.fn()
    const { result } = setup(1, recount)
    await act(() => result.current.start(7))
    expect(recount).not.toHaveBeenCalled()
  })

  it('treats 0 as a cursor, not as a missing one', async () => {
    getBoardEvents.mockResolvedValue(page([row(1)]))
    const { result, log } = setup()
    await act(() => result.current.start(0))
    expect(getBoardEvents.mock.calls[0][1]).toEqual({ after: 0, limit: 100 })
    expect(log).toEqual([1])
  })

  it('re-reads without asking the feed when the cursor is null', async () => {
    const { result, log } = setup()
    await act(() => result.current.start(null))
    expect(getBoardEvents).not.toHaveBeenCalled()
    act(() => result.current.onEvent(frame(3)))
    expect(log).toEqual(['resync', 3])
  })

  it('holds a frame that arrives during the replay and applies it in event_id order, once', async () => {
    const read = deferred<ReturnType<typeof page>>()
    getBoardEvents.mockReturnValue(read.promise)
    const { result, log } = setup()
    act(() => { void result.current.start(7) })
    act(() => { result.current.onEvent(frame(9)); result.current.onEvent(frame(10)) })
    expect(log).toEqual([])
    await act(async () => { read.resolve(page([row(8), row(9)])) })
    expect(log).toEqual([8, 9, 10])
    act(() => result.current.onEvent(frame(11)))
    expect(log).toEqual([8, 9, 10, 11])
  })

  it.each([
    ['410', () => Promise.reject({ response: { status: 410 } })],
    ['a network error', () => Promise.reject(new Error('offline'))],
    ['a second page', () => Promise.resolve(page([row(8)], { next_cursor: 8 }))],
  ])('re-reads on %s, then releases the held frames', async (_name, answer) => {
    const read = deferred<void>()
    getBoardEvents.mockReturnValue(read.promise.then(answer))
    const { result, log } = setup()
    act(() => { void result.current.start(7) })
    act(() => result.current.onEvent(frame(9)))
    await act(async () => { read.resolve() })
    expect(log).toEqual(['resync', 9])
  })

  it('re-reads when the feed does not answer in time', async () => {
    getBoardEvents.mockImplementation((_id, _params, { signal }: { signal: AbortSignal }) =>
      new Promise((_res, reject) => signal.addEventListener('abort', () => reject(new Error('canceled')))))
    const { result, log } = setup()
    act(() => { void result.current.start(7) })
    act(() => result.current.onEvent(frame(9)))
    await act(() => vi.advanceTimersByTimeAsync(REPLAY_TIMEOUT_MS - 1))
    expect(log).toEqual([])
    await act(() => vi.advanceTimersByTimeAsync(1))
    expect(log).toEqual(['resync', 9])
  })

  it('retries a held-back page once and applies the answer', async () => {
    getBoardEvents.mockResolvedValueOnce(page([], { held_back: true })).mockResolvedValueOnce(page([row(8)]))
    const { result, log } = setup()
    act(() => { void result.current.start(7) })
    await act(() => vi.advanceTimersByTimeAsync(HELD_BACK_RETRY_MS))
    expect(getBoardEvents).toHaveBeenCalledTimes(2)
    expect(log).toEqual([8])
  })

  it('re-reads when the page is still held back after the retry', async () => {
    getBoardEvents.mockResolvedValue(page([], { held_back: true }))
    const { result, log } = setup()
    act(() => { void result.current.start(7) })
    await act(() => vi.advanceTimersByTimeAsync(HELD_BACK_RETRY_MS))
    expect(getBoardEvents).toHaveBeenCalledTimes(2)
    expect(log).toEqual(['resync'])
  })

  it('drops the replay and its held frames when the board changes', async () => {
    const read = deferred<ReturnType<typeof page>>()
    getBoardEvents.mockReturnValue(read.promise)
    const { result, log, rerender } = setup(1)
    act(() => { void result.current.start(7) })
    act(() => result.current.onEvent(frame(9)))
    const signal = getBoardEvents.mock.calls[0][2].signal as AbortSignal
    rerender({ id: 2 })
    expect(signal.aborted).toBe(true)
    await act(async () => { read.resolve(page([row(8)])) })
    expect(log).toEqual([])
    act(() => result.current.onEvent(frame(20)))
    expect(log).toEqual([20])
  })

  it('does not retry a held-back page after the board view is gone', async () => {
    getBoardEvents.mockResolvedValue(page([], { held_back: true }))
    const { result, log, unmount } = setup()
    act(() => { void result.current.start(7) })
    await act(() => vi.advanceTimersByTimeAsync(HELD_BACK_RETRY_MS - 1))
    unmount()
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(REPLAY_TIMEOUT_MS)
    expect(getBoardEvents).toHaveBeenCalledTimes(1)
    expect(log).toEqual([])
  })

  it('releases the held frames on a reconnect and ignores the late answer', async () => {
    const read = deferred<ReturnType<typeof page>>()
    getBoardEvents.mockReturnValue(read.promise)
    const { result, log } = setup()
    act(() => { void result.current.start(7) })
    act(() => result.current.onEvent(frame(9)))
    act(() => result.current.giveUp())
    expect(log).toEqual([9])
    await act(async () => { read.resolve(page([row(8)])) })
    expect(log).toEqual([9])
    act(() => result.current.giveUp())
    expect(log).toEqual([9])
  })
})
