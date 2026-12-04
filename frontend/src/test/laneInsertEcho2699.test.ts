import { describe, it, expect, vi } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'
import { useMemo } from 'react'
vi.mock('react-router-dom', () => ({ useParams: () => ({ id: '1' }), useNavigate: () => vi.fn() }))
vi.mock('../api/boards', () => ({ getBoardFull: vi.fn(), reorderSwimlanes: vi.fn() }))
vi.mock('../api/cards', () => ({ moveCard: vi.fn(), getArchivedCards: vi.fn().mockResolvedValue({ results: [], count: 0 }) }))
import { getBoardFull, reorderSwimlanes } from '../api/boards'
import { useBoard } from '../hooks/useBoard'
import { laneFrameOrigin, useLiveLaneOrder } from '../hooks/useLiveLaneOrder'

const lane = (id: number) => ({ id, uid: `u${id}`, name: `L${id}`, position: id, custom_field_values: [] })
const board = { id: 1, uid: 'b', columns: [], cards: [], swimlanes: [lane(1), lane(2), lane(3)], labels: [], members: [], swimlane_custom_field_definitions: [], custom_field_definitions: [], current_user_role: 'admin' }
const created = lane(9)
const order = [1, 9, 2, 3]
const saved = () => order.map((id, i) => ({ ...lane(id), position: i }))

// #2699 — inserting a lane at a position reorders without `board_order`, so the echo of the
// viewer's own insert has no actor and reads as a teammate's frame. It stays silent only because
// reorderSwimlanes writes the order before the POST: the echo then changes nothing.
describe.each([false, true])('own lane insert, sort on: %s', (sortOn) => {
  it.each(['before', 'after', 'created-first'])('is neither held nor announced (echo: %s)', async (when) => {
    vi.mocked(getBoardFull).mockResolvedValue(structuredClone(board) as never)
    let resolve!: (v: unknown) => void
    vi.mocked(reorderSwimlanes).mockReturnValue(new Promise((r) => { resolve = r }) as never)
    const { result } = renderHook(() => {
      const b = useBoard()
      const lanes = useMemo(() => b.board?.swimlanes ?? [], [b.board])
      const ids = useMemo(() => lanes.map((l) => l.id), [lanes])
      const live = useLiveLaneOrder({ ordered: sortOn ? [...lanes].sort((x, y) => x.id - y.id) : lanes, sortOn, boardOrderIds: ids })
      return { b, live }
    })
    await waitFor(() => expect(result.current.b.board).toBeTruthy())
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' })) })
    const frame = () => act(() => {
      const ev = { event: 'swimlane.reordered', data: { swimlanes: saved() } }
      const o = laneFrameOrigin(ev, 7)
      if (o.remote) { result.current.live.noteRemote(); if (o.boardOrderAuthor !== undefined) result.current.live.noteBoardOrderChange(o.boardOrderAuthor) }
      result.current.b.applySwimlaneOrder(saved() as never)
    })
    if (when === 'created-first') act(() => { result.current.live.noteRemote(); result.current.b.addSwimlane(created as never) })
    act(() => { result.current.b.addSwimlane(created as never); void result.current.b.reorderSwimlanes(order) })
    if (when !== 'after') frame()
    await act(async () => { resolve(saved()) })
    if (when === 'after') frame()
    expect(result.current.live.displayed.map((l) => l.id)).toEqual(sortOn ? [1, 2, 3, 9] : order)
    expect(result.current.live.notice).toBeNull()
    expect(result.current.live.orderNotice).toBeNull()
    expect(result.current.live.announcement).toBe('')
  })
})
