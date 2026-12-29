/** The Matrix read shares the analytics request limits: a busy server is asked again without disturbing the view (#3607). */
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const getDimensionMatrix = vi.hoisted(() => vi.fn())
vi.mock('../api/boards', () => ({ getDimensionMatrix }))

import { RETRY_JITTER_MS, useDimensionMatrix } from '../hooks/useDimensionMatrix'
import { BOARD_ORDER } from '../utils/dimensionMatrix'

const query = { sort: BOARD_ORDER, group: 'none' as const, seg: {} }
const refusal = (code: string, headers = {}) => ({ response: { status: 503, data: { code }, headers } })
const busy = refusal('analytics_busy', { 'retry-after': '10' })
const page = (from: number, n: number, cursor: string | null = null, title = 'Card') => ({
  dims: [11], counts: {}, groups: [], total: 500, next_cursor: cursor,
  rows: Array.from({ length: n }, (_, i) => ({ id: from + i, title: `${title} ${from + i}`, dimensions: {} })),
})
const flush = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const mount = () => renderHook(({ k }) => useDimensionMatrix(1, query, k), { initialProps: { k: 0 } })

describe('useDimensionMatrix on a busy server', () => {
  beforeEach(() => { vi.useFakeTimers(); getDimensionMatrix.mockReset(); vi.spyOn(Math, 'random').mockReturnValue(0) })
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

  it('stays loading on the first read and shows the rows once the retry answers', async () => {
    getDimensionMatrix.mockRejectedValueOnce(busy).mockResolvedValueOnce(page(1, 2))
    const { result } = mount()
    await flush(9_999)
    expect(result.current.status).toBe('loading')
    expect(getDimensionMatrix).toHaveBeenCalledTimes(1)
    await flush(1)
    expect(result.current.status).toBe('ready')
    expect(result.current.rows).toHaveLength(2)
  })

  it('adds a random delay on top of Retry-After', async () => {
    vi.mocked(Math.random).mockReturnValue(0.5)
    getDimensionMatrix.mockRejectedValueOnce(busy).mockResolvedValueOnce(page(1, 2))
    mount()
    await flush(10_000 + RETRY_JITTER_MS / 2 - 1)
    expect(getDimensionMatrix).toHaveBeenCalledTimes(1)
    await flush(1)
    expect(getDimensionMatrix).toHaveBeenCalledTimes(2)
  })

  it('marks the kept rows as possibly out of date until a read succeeds', async () => {
    getDimensionMatrix.mockResolvedValueOnce(page(1, 2))
    const { result, rerender } = mount()
    await flush()
    getDimensionMatrix.mockRejectedValue(busy)
    rerender({ k: 1 })
    await flush(5_000)
    expect(result.current.stale).toBe(false)
    await flush(5_000)
    expect(result.current.stale).toBe(true)
    getDimensionMatrix.mockResolvedValue(page(1, 2))
    rerender({ k: 2 })
    await flush()
    expect(result.current.stale).toBe(false)
  })

  it('offers the error state after a second refusal, or at once past the time limit', async () => {
    getDimensionMatrix.mockRejectedValue(busy)
    const first = mount()
    await flush(10_000)
    expect(first.result.current.status).toBe('error')
    expect(getDimensionMatrix).toHaveBeenCalledTimes(2)
    first.unmount()
    getDimensionMatrix.mockReset()
    getDimensionMatrix.mockRejectedValue(refusal('analytics_timeout'))
    const second = mount()
    await flush()
    expect(second.result.current.status).toBe('error')
    await flush(60_000)
    expect(getDimensionMatrix).toHaveBeenCalledTimes(1)
  })

  it.each([['busy', busy, 2], ['past the time limit', refusal('analytics_timeout'), 1]])(
    'keeps the last rows when a live re-read is %s', async (_name, reason, calls) => {
      getDimensionMatrix.mockResolvedValueOnce(page(1, 2))
      const { result, rerender } = mount()
      await flush()
      const before = result.current.rows
      getDimensionMatrix.mockReset()
      getDimensionMatrix.mockRejectedValue(reason)
      rerender({ k: 1 })
      await flush(60_000)
      expect(getDimensionMatrix).toHaveBeenCalledTimes(calls)
      expect(result.current.status).toBe('ready')
      expect(result.current.rows).toBe(before)
    })

  it('updates the rows quietly when the retried re-read answers', async () => {
    getDimensionMatrix.mockResolvedValueOnce(page(1, 2))
    const { result, rerender } = mount()
    await flush()
    getDimensionMatrix.mockRejectedValueOnce(busy).mockResolvedValueOnce(page(1, 2, null, 'Renamed'))
    rerender({ k: 1 })
    await flush(5_000)
    expect(result.current.status).toBe('ready')
    expect(result.current.rows[0].title).toBe('Card 1')
    await flush(5_000)
    expect(result.current.status).toBe('ready')
    expect(result.current.rows[0].title).toBe('Renamed 1')
  })

  it('keeps a page that loaded while the re-read was waiting', async () => {
    getDimensionMatrix.mockResolvedValueOnce(page(1, 50, 'c1'))
    const { result, rerender } = mount()
    await flush()
    getDimensionMatrix.mockRejectedValueOnce(busy).mockResolvedValueOnce(page(51, 50, 'c2'))
    rerender({ k: 1 })
    await flush()
    act(() => result.current.loadMore())
    await flush()
    expect(result.current.rows).toHaveLength(100)
    getDimensionMatrix.mockResolvedValueOnce(page(1, 100, 'c-re'))
    await flush(10_000)
    expect((getDimensionMatrix.mock.lastCall![1] as URLSearchParams).get('page_size')).toBe('100')
    expect(result.current.rows).toHaveLength(100)
  })

  it('a newer change replaces a waiting re-read, so only one is sent', async () => {
    getDimensionMatrix.mockResolvedValueOnce(page(1, 2))
    const { rerender } = mount()
    await flush()
    getDimensionMatrix.mockRejectedValueOnce(busy).mockResolvedValue(page(1, 2))
    rerender({ k: 1 })
    await flush(5_000)
    rerender({ k: 2 })
    await flush(60_000)
    expect(getDimensionMatrix).toHaveBeenCalledTimes(3)
  })

  describe('after the query changes with rows on screen', () => {
    const sorted = { ...query, group: 'column' as const }
    const mountLoaded = async () => {
      getDimensionMatrix.mockResolvedValueOnce(page(1, 2))
      const view = renderHook(({ q, k }) => useDimensionMatrix(1, q, k), { initialProps: { q: query as typeof query | typeof sorted, k: 0 } })
      await flush()
      expect(view.result.current.status).toBe('ready')
      return view
    }

    it('a live update during the wait reads the new query in full and shows its rows', async () => {
      const { result, rerender } = await mountLoaded()
      getDimensionMatrix.mockRejectedValueOnce(busy).mockResolvedValueOnce(page(7, 1, null, 'New'))
      rerender({ q: sorted, k: 0 })
      await flush(5_000)
      expect(result.current.status).toBe('loading')
      rerender({ q: sorted, k: 1 })
      await flush(60_000)
      expect(result.current.status).toBe('ready')
      expect(result.current.rows.map((r) => r.title)).toEqual(['New 7'])
      expect(getDimensionMatrix).toHaveBeenCalledTimes(3)
      expect((getDimensionMatrix.mock.lastCall![1] as URLSearchParams).get('page_size')).toBe('50')
    })

    it('a live update during the wait ends in the error state when that read fails too', async () => {
      const { result, rerender } = await mountLoaded()
      getDimensionMatrix.mockRejectedValue(busy)
      rerender({ q: sorted, k: 0 })
      await flush(5_000)
      rerender({ q: sorted, k: 1 })
      await flush(10_000)
      expect(result.current.status).toBe('error')
      expect(result.current.errorKind).toBe('busy')
    })

    it('a live update after the new query failed leaves the error state once it answers', async () => {
      const { result, rerender } = await mountLoaded()
      getDimensionMatrix.mockRejectedValueOnce(refusal('analytics_timeout')).mockResolvedValueOnce(page(7, 1, null, 'New'))
      rerender({ q: sorted, k: 0 })
      await flush()
      expect(result.current.status).toBe('error')
      rerender({ q: sorted, k: 1 })
      await flush()
      expect(result.current.status).toBe('ready')
      expect(result.current.rows.map((r) => r.title)).toEqual(['New 7'])
    })

    it('going back to the first query during the wait reads it in full', async () => {
      const { result, rerender } = await mountLoaded()
      getDimensionMatrix.mockRejectedValueOnce(busy).mockResolvedValueOnce(page(1, 2, null, 'Back'))
      rerender({ q: sorted, k: 0 })
      await flush(5_000)
      rerender({ q: query, k: 0 })
      await flush(60_000)
      expect(result.current.status).toBe('ready')
      expect(result.current.rows[0].title).toBe('Back 1')
    })
  })

  it('asks for a further page once more, and drops it when the view is left', async () => {
    getDimensionMatrix.mockResolvedValueOnce(page(1, 50, 'c1'))
    const { result, unmount } = mount()
    await flush()
    getDimensionMatrix.mockRejectedValueOnce(busy).mockResolvedValueOnce(page(51, 50, 'c2')).mockRejectedValueOnce(busy)
    act(() => result.current.loadMore())
    await flush(5_000)
    expect(result.current.moreStatus).toBe('loading')
    await flush(5_000)
    expect(result.current.moreStatus).toBe('idle')
    expect(result.current.rows).toHaveLength(100)
    act(() => result.current.loadMore())
    await flush()
    const sent = getDimensionMatrix.mock.calls.length
    unmount()
    await flush(60_000)
    expect(getDimensionMatrix).toHaveBeenCalledTimes(sent)
  })
})
