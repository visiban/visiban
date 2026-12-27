import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../api/flowMetrics', () => ({ getFlowAttention: vi.fn() }))

import { getFlowAttention } from '../api/flowMetrics'
import { ATTENTION_FRESH_MS, cardsFingerprint, resetAttentionQueueCache, useAttentionQueue } from '../hooks/useAttentionQueue'
import type { Card, FlowAttention } from '../types'

const get = vi.mocked(getFlowAttention)
const card = (id: number, over: Partial<Card> = {}) => ({ id, uid: `u${id}`, column: 1, blocked_at: null, blocker_count: 0, archived_at: null, position: id, ...over }) as Card
const answer = (tag: string) => ({ definition: tag, items: [], cards: [], items_total: 0 }) as unknown as FlowAttention
const refusal = (status: number, code: string) => ({ response: { status, data: { code }, headers: {} } })

let busy = false
let visibility: DocumentVisibilityState = 'visible'
const show = (state: DocumentVisibilityState) => act(async () => { visibility = state; document.dispatchEvent(new Event('visibilitychange')) })
const later = (ms: number) => { vi.setSystemTime(Date.now() + ms) }
const mount = (props: { boardId?: number; userId?: number | null; cards?: Card[] } = {}) =>
  renderHook((p: { boardId: number; userId: number | null; cards: Card[] }) => useAttentionQueue({ ...p, isBusy: () => busy }), {
    initialProps: { boardId: 1, userId: 5, cards: [card(1), card(2)], ...props },
  })
const settle = () => act(async () => { await Promise.resolve() })

describe('useAttentionQueue (#1358)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: Date.parse('2026-12-27T10:00:00Z') })
    resetAttentionQueueCache()
    get.mockReset()
    get.mockResolvedValue(answer('a'))
    busy = false
    visibility = 'visible'
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
  })
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

  it('asks once on mount, for 90 days and at most 25 cards', async () => {
    const { result } = mount()
    expect(result.current.loading).toBe('auto')
    await settle()
    expect(result.current.data).toEqual(answer('a'))
    expect(get).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledWith(1, { days: 90, swimlaneId: null, labelId: null }, 25, { signal: undefined })
  })

  it('sends nothing for 100 card changes: it only marks the answer out of date', async () => {
    const { result, rerender } = mount()
    await settle()
    // Old enough that a mount or a visible tab would ask: card changes still must not.
    later(ATTENTION_FRESH_MS + 1)
    for (let i = 0; i < 100; i++) rerender({ boardId: 1, userId: 5, cards: [card(1, { column: 2 + i }), card(2)] })
    await settle()
    expect(get).toHaveBeenCalledTimes(1)
    expect(result.current.outOfDate).toBe(true)
    rerender({ boardId: 1, userId: 5, cards: [card(1), card(2)] })
    expect(result.current.outOfDate).toBe(false)
  })

  it('sends nothing on a remount within 15 minutes, and one request after', async () => {
    const first = mount()
    await settle()
    first.unmount()
    later(ATTENTION_FRESH_MS)
    const second = mount()
    await settle()
    expect(get).toHaveBeenCalledTimes(1)
    expect(second.result.current.data).toEqual(answer('a'))
    second.unmount()
    later(1)
    mount()
    await settle()
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('shares one request between a mount, an unmount and a mount while it runs', async () => {
    mount().unmount()
    const { result } = mount()
    await settle()
    expect(get).toHaveBeenCalledTimes(1)
    expect(result.current.data).toEqual(answer('a'))
  })

  it('asks when a hidden tab becomes visible after 15 minutes, never while hidden or before', async () => {
    mount()
    await settle()
    await show('hidden')
    await show('visible')
    expect(get).toHaveBeenCalledTimes(1)
    later(ATTENTION_FRESH_MS + 1)
    await show('hidden')
    expect(get).toHaveBeenCalledTimes(1)
    await show('visible')
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('waits for a tab opened in the background to be seen', async () => {
    visibility = 'hidden'
    mount()
    await settle()
    expect(get).not.toHaveBeenCalled()
    await show('visible')
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('holds an automatic refresh while the viewer is on the list, then runs it once', async () => {
    const { result } = mount()
    await settle()
    act(() => result.current.release())
    later(ATTENTION_FRESH_MS + 1)
    // Leaving the list is not itself a reason to ask.
    act(() => result.current.release())
    expect(get).toHaveBeenCalledTimes(1)
    busy = true
    await show('visible')
    expect(get).toHaveBeenCalledTimes(1)
    busy = false
    await act(async () => { result.current.release(); result.current.release() })
    expect(get).toHaveBeenCalledTimes(2)
  })

  describe('an answer in flight when the viewer moves onto the list', () => {
    const rows = (tag: string) => ({ ...answer(tag), items: [{ card_uid: 'u1' }] }) as unknown as FlowAttention
    let deliver: (value: FlowAttention) => void
    const pending = () => get.mockReturnValueOnce(new Promise<FlowAttention>((resolve) => { deliver = resolve }) as never)
    const arrive = (tag: string) => act(async () => { deliver(rows(tag)) })
    const autoInFlight = async () => {
      get.mockResolvedValueOnce(rows('a'))
      const hook = mount()
      await settle()
      later(ATTENTION_FRESH_MS + 1)
      pending()
      await show('visible')
      busy = true
      return hook
    }
    const leave = (release: () => void) => { busy = false; act(release) }

    it('is held until they leave', async () => {
      const { result } = await autoInFlight()
      await arrive('b')
      expect(result.current).toMatchObject({ data: rows('a'), loading: null })
      // The pointer left but focus stayed.
      act(() => result.current.release())
      expect(result.current.data).toEqual(rows('a'))
      leave(result.current.release)
      expect(result.current.data).toEqual(rows('b'))
      expect(get).toHaveBeenCalledTimes(2)
    })

    it('is held for a strip mounted again while it ran', async () => {
      const first = await autoInFlight()
      first.unmount()
      const { result } = mount()
      await arrive('b')
      expect(result.current.data).toEqual(rows('a'))
      leave(result.current.release)
      expect(result.current.data).toEqual(rows('b'))
    })

    it('is shown at once when there are no rows to move', async () => {
      pending()
      const { result } = mount()
      busy = true
      await arrive('b')
      expect(result.current.data).toEqual(rows('b'))
    })

    it('gives way to Update, which applies at once', async () => {
      const { result } = await autoInFlight()
      await arrive('b')
      get.mockResolvedValueOnce(rows('c'))
      await act(async () => { result.current.refresh() })
      expect(result.current.data).toEqual(rows('c'))
      leave(result.current.release)
      expect(result.current.data).toEqual(rows('c'))
    })

    it.each([
      ['board', { boardId: 2, userId: 5 }],
      ['user', { boardId: 1, userId: 6 }],
    ])('is dropped when the %s changes', async (_, other) => {
      const { result, rerender } = await autoInFlight()
      await arrive('b')
      busy = false
      rerender({ ...other, cards: [card(1), card(2)] })
      await settle()
      rerender({ boardId: 1, userId: 5, cards: [card(1), card(2)] })
      act(() => result.current.release())
      expect(result.current.data).toEqual(rows('a'))
    })
  })

  it('does not retry an automatic load the server refuses as busy, and remembers the refusal', async () => {
    get.mockRejectedValue(refusal(503, 'analytics_busy'))
    const first = mount()
    await settle()
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(get).toHaveBeenCalledTimes(1)
    expect(first.result.current.errorKind).toBe('busy')
    first.unmount()
    const second = mount()
    await settle()
    expect(get).toHaveBeenCalledTimes(1)
    expect(second.result.current.errorKind).toBe('busy')
  })

  it('waits out a busy server once when the viewer pressed, and takes one press at a time', async () => {
    const { result } = mount()
    await settle()
    get.mockRejectedValueOnce(refusal(503, 'analytics_busy')).mockResolvedValueOnce(answer('b'))
    act(() => { result.current.refresh(); result.current.refresh() })
    await settle()
    expect(result.current.loading).toBe('user')
    expect(get).toHaveBeenCalledTimes(2)
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(get).toHaveBeenCalledTimes(3)
    expect(result.current.data).toEqual(answer('b'))
  })

  it('drops the wait before a busy retry when the strip goes away', async () => {
    const { result, unmount } = mount()
    await settle()
    get.mockRejectedValueOnce(refusal(503, 'analytics_busy'))
    act(() => result.current.refresh())
    await settle()
    unmount()
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(get).toHaveBeenCalledTimes(2)
    const again = mount()
    expect(again.result.current).toMatchObject({ data: answer('a'), errorKind: null, loading: null })
  })

  it('counts a canceled press as an attempt, so coming back at once does not ask again', async () => {
    const { result, unmount } = mount()
    await settle()
    later(ATTENTION_FRESH_MS + 5 * 60_000)
    get.mockRejectedValueOnce(refusal(503, 'analytics_busy'))
    act(() => result.current.refresh())
    await settle()
    unmount()
    await settle()
    mount()
    await settle()
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('keeps the last answer when an update fails', async () => {
    const { result } = mount()
    await settle()
    get.mockRejectedValueOnce(new Error('offline'))
    act(() => result.current.refresh())
    await settle()
    expect(result.current).toMatchObject({ data: answer('a'), errorKind: 'other', loading: null })
  })

  it("never shows another user's or another board's answer", async () => {
    const { result, rerender } = mount()
    await settle()
    get.mockReturnValue(new Promise(() => {}))
    rerender({ boardId: 1, userId: 6, cards: [card(1), card(2)] })
    expect(result.current.data).toBeNull()
    rerender({ boardId: 2, userId: 5, cards: [card(1), card(2)] })
    expect(result.current.data).toBeNull()
    rerender({ boardId: 1, userId: 5, cards: [card(1), card(2)] })
    expect(result.current.data).toEqual(answer('a'))
  })
})

describe('cardsFingerprint', () => {
  const base = [card(1), card(2, { column: 2 })]
  it('changes with a column, a block, a new card or a removed one', () => {
    const at = cardsFingerprint(base)
    expect(cardsFingerprint([card(1, { column: 2 }), base[1]])).not.toBe(at)
    expect(cardsFingerprint([card(1, { column: 2 }), card(2, { column: 1 })])).not.toBe(at)
    expect(cardsFingerprint([card(1, { blocked_at: '2026-12-01T00:00:00Z' }), base[1]])).not.toBe(at)
    expect(cardsFingerprint([card(1, { blocker_count: 1 }), base[1]])).not.toBe(at)
    expect(cardsFingerprint([...base, card(3)])).not.toBe(at)
    expect(cardsFingerprint([base[0]])).not.toBe(at)
  })
  it('changes when a blocked card is given a waiting date (#1842)', () => {
    const blocked = { blocked_at: '2026-12-01T00:00:00Z' }
    const at = cardsFingerprint([card(1, blocked)])
    expect(cardsFingerprint([card(1, { ...blocked, blocked_until: '2999-01-01' })])).not.toBe(at)
    // A date that has come is not a wait.
    expect(cardsFingerprint([card(1, { ...blocked, blocked_until: '2000-01-01' })])).toBe(at)
  })
  it('ignores order, position, text and archived cards', () => {
    const at = cardsFingerprint(base)
    expect(cardsFingerprint([base[1], card(1, { position: 9, title: 'Renamed' })])).toBe(at)
    expect(cardsFingerprint([...base, card(3, { archived_at: '2026-12-01T00:00:00Z' })])).toBe(at)
  })
})
