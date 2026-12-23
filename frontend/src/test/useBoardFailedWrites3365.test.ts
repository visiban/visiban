import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import { useBoard } from '../hooks/useBoard'
import type { BoardFull } from '../types'

let mockParamId = '1'
vi.mock('react-router-dom', () => ({
  useParams: () => ({ id: mockParamId }),
  useNavigate: () => vi.fn(),
}))
const notify = vi.fn()
vi.mock('../contexts/useToast', () => ({ useToast: () => ({ notify, dismiss: vi.fn() }) }))
vi.mock('../api/boards', () => ({
  getBoardFull: vi.fn(), patchBoard: vi.fn(), reorderColumns: vi.fn(), reorderSwimlanes: vi.fn(),
  deleteSwimlane: vi.fn(), deleteColumn: vi.fn(),
}))
vi.mock('../api/cards', () => ({ moveCard: vi.fn(), getArchivedCards: vi.fn() }))

import { getBoardFull, patchBoard, reorderColumns, reorderSwimlanes, deleteSwimlane, deleteColumn } from '../api/boards'
const mGet = getBoardFull as ReturnType<typeof vi.fn>
const mReorderCols = reorderColumns as ReturnType<typeof vi.fn>
const mReorderLanes = reorderSwimlanes as ReturnType<typeof vi.fn>
const mDelLane = deleteSwimlane as ReturnType<typeof vi.fn>
const mDelCol = deleteColumn as ReturnType<typeof vi.fn>
const mPatch = patchBoard as ReturnType<typeof vi.fn>

const col = (id: number, position: number) => ({ id, uid: `coluid${id}`, name: `C${id}`, position, color: '#000', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null })
const lane = (id: number, position: number) => ({ id, uid: `laneuid${id}`, name: `L${id}`, position, color: '#000', is_collapsed: false })
function board(id: number, cols: number[], lanes: number[]): BoardFull {
  return {
    id, uid: `boarduid${id}`, name: `Board ${id}`, archived_card_count: 0, current_user_role: 'admin',
    columns: cols.map((c, i) => col(c, i)), swimlanes: lanes.map((l, i) => lane(l, i)),
    cards: [], labels: [], members: [], custom_field_definitions: [], swimlane_custom_field_definitions: [],
  } as unknown as BoardFull
}

describe('useBoard failed writes and board switches (#3365, #3369)', () => {
  beforeEach(() => { vi.clearAllMocks(); mockParamId = '1'; mGet.mockResolvedValue(board(1, [10, 11], [20, 21])) })

  it.each([
    ['column delete', 'Column not deleted', (r: ReturnType<typeof useBoard>) => r.removeColumn(10), mDelCol],
    ['swimlane delete', 'Swimlane not deleted', (r: ReturnType<typeof useBoard>) => r.removeSwimlane(20), mDelLane],
    ['column reorder', 'Columns not reordered', (r: ReturnType<typeof useBoard>) => r.reorderColumns([11, 10]), mReorderCols],
    ['swimlane reorder', 'Swimlanes not reordered', (r: ReturnType<typeof useBoard>) => r.reorderSwimlanes([21, 20]), mReorderLanes],
  ])('toasts when a %s fails', async (_n, title, run, mock) => {
    mock.mockRejectedValue(new Error('boom'))
    const { result } = renderHook(() => useBoard())
    await waitFor(() => expect(result.current.board).not.toBeNull())
    await act(async () => { await run(result.current) })
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ variant: 'danger', title, message: expect.stringContaining('network error') }))
    expect(notify.mock.calls.at(-1)![0].message).toMatch(/The board was restored\.$/)
  })

  it.each([
    ['columns', (r: ReturnType<typeof useBoard>) => r.reorderColumns([11, 10]), mReorderCols, [{ ...col(11, 0) }, { ...col(10, 1) }], (b: BoardFull) => b.columns.map((c) => c.id)],
    ['swimlanes', (r: ReturnType<typeof useBoard>) => r.reorderSwimlanes([21, 20]), mReorderLanes, [{ ...lane(21, 0) }, { ...lane(20, 1) }], (b: BoardFull) => b.swimlanes.map((s) => s.id)],
  ])('ignores a late %s reorder response after switching boards', async (_n, run, mock, response, ids) => {
    let resolve: (v: unknown) => void = () => {}
    mock.mockReturnValue(new Promise((r) => { resolve = r }))
    const { result, rerender } = renderHook(() => useBoard())
    await waitFor(() => expect(result.current.board).not.toBeNull())
    let pending: Promise<unknown> = Promise.resolve()
    act(() => { pending = run(result.current) as Promise<unknown> })

    mockParamId = '2'
    mGet.mockResolvedValue(board(2, [30, 31], [40, 41]))
    rerender()
    await waitFor(() => expect(result.current.board!.id).toBe(2))

    await act(async () => { resolve(response); await pending })
    expect(ids(result.current.board!)).toEqual(ids(board(2, [30, 31], [40, 41])))
  })

  it('does not reload or roll back board B when board A\'s failed reorder settles late', async () => {
    let reject: (e: unknown) => void = () => {}
    mReorderCols.mockReturnValue(new Promise((_r, j) => { reject = j }))
    const { result, rerender } = renderHook(() => useBoard())
    await waitFor(() => expect(result.current.board).not.toBeNull())
    let pending: Promise<unknown> = Promise.resolve()
    act(() => { pending = result.current.reorderColumns([11, 10]) })
    mockParamId = '2'
    mGet.mockResolvedValue(board(2, [30, 31], [40]))
    rerender()
    await waitFor(() => expect(result.current.board!.id).toBe(2))
    const loads = mGet.mock.calls.length
    await act(async () => { reject(new Error('x')); await pending })
    expect(mGet.mock.calls.length).toBe(loads)
    expect(result.current.board!.columns.map((c) => c.id)).toEqual([30, 31])
  })

  // Each structural write that fails after the user switched to board B must not reload board A
  // over B (#3369), and its toast names board A rather than saying B "was restored" (#3365).
  it.each([
    ['column delete', 'Column not deleted', (r: ReturnType<typeof useBoard>) => r.removeColumn(10), mDelCol],
    ['swimlane delete', 'Swimlane not deleted', (r: ReturnType<typeof useBoard>) => r.removeSwimlane(20), mDelLane],
    ['column reorder', 'Columns not reordered', (r: ReturnType<typeof useBoard>) => r.reorderColumns([11, 10]), mReorderCols],
    ['swimlane reorder', 'Swimlanes not reordered', (r: ReturnType<typeof useBoard>) => r.reorderSwimlanes([21, 20]), mReorderLanes],
    ['settings save', null, (r: ReturnType<typeof useBoard>) => r.updateBoardSettings({ name: 'Renamed' }), mPatch],
  ])('a %s that fails after a board switch neither reloads board A nor touches board B', async (_n, title, run, mock) => {
    let reject: (e: unknown) => void = () => {}
    mock.mockReturnValue(new Promise((_r, j) => { reject = j }))
    const { result, rerender } = renderHook(() => useBoard())
    await waitFor(() => expect(result.current.board).not.toBeNull())
    let pending: Promise<unknown> = Promise.resolve()
    act(() => { pending = run(result.current) as Promise<unknown> })
    mockParamId = '2'
    mGet.mockResolvedValue(board(2, [30, 31], [40, 41]))
    rerender()
    await waitFor(() => expect(result.current.board!.id).toBe(2))
    const boardOneLoads = () => mGet.mock.calls.filter((c) => c[0] === 1).length
    const before = boardOneLoads()
    await act(async () => { reject(new Error('boom')); await pending })
    expect(boardOneLoads()).toBe(before)
    expect(result.current.board!.id).toBe(2)
    expect(result.current.board!.columns.map((c) => c.id)).toEqual([30, 31])
    expect(result.current.board!.swimlanes.map((s) => s.id)).toEqual([40, 41])
    if (title) {
      const toast = notify.mock.calls.at(-1)![0]
      expect(toast.title).toBe(title)
      expect(toast.message).toMatch(/Nothing changed on Board 1\.$/)
      expect(toast.message).not.toMatch(/restored/)
    }
  })
})
