import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import ChildrenModeView from '../components/Board/ChildrenModeView'
import { ChildMovePopover } from '../components/Card/CardChildrenTab'
import { DEFAULT_CHILDREN_OPTIONS } from '../utils/childrenMode'
import { AxiosError, type AxiosResponse } from 'axios'
import { DndContext, type DragEndEvent, type DragStartEvent } from '@dnd-kit/core'
import { dragSensorsDisabled } from '../hooks/useDragSensors'
import { useChildrenDrag } from '../components/Board/useChildrenDrag'
import { moveBlockedFromError } from '../utils/moveFailure'
import type { ChildrenViewBoard, ChildrenViewRow } from '../types'
import type { ChildDragSource, ChildDropTarget } from '../utils/childDrag'

// Children mode drag and drop (#2960): the drop path, its optimistic overlay, rollback, and the live re-read
// that must not bounce a dropped card back.
const moveCard = vi.fn()
const getChildrenView = vi.fn()
vi.mock('../api/cards', () => ({ moveCard: (...a: unknown[]) => moveCard(...a), getChildrenView: (...a: unknown[]) => getChildrenView(...a) }))
// #3556: a Move picker or a drag start reads the child board for its class limits; it never answers here.
vi.mock('../api/boards', () => ({ getBoardFull: vi.fn(() => new Promise(() => {})) }))

const child = { id: 5, title: 'Scope', column_id: 30, swimlane_id: 12, position: 0, state: 'todo' as const, assignee: null, blocked: false, blocked_at: null, blocked_reason: null, planned: false }
const makeBoard = (over: Partial<ChildrenViewBoard> = {}): ChildrenViewBoard => ({
  id: 7, name: 'Delivery', role: 'member', enforce_wip_limits: true, enforce_wip_hard: false,
  columns: [
    { id: 30, name: 'To do', color: '', wip_limit: null, is_done: false, card_count: 9 },
    { id: 31, name: 'Doing', color: '', wip_limit: 5, is_done: false, card_count: 5 },
    { id: 32, name: 'Done', color: '', wip_limit: null, is_done: true, card_count: 3 },
  ],
  ...over,
})
const rows: ChildrenViewRow[] = [{
  id: 40, title: 'Alpha', swimlane_id: 3, column_id: 9, column_name: 'Discovery', assignee: null,
  rollup: { visible: true, total: 1, done: 0, doing: 0, todo: 1, blocked: 0, last_moved_at: null },
  in_progress: 1, folded: false, planned: 0, planned_only: false, child_board_id: 7, children: [child],
}]
const src: ChildDragSource = { child, rowId: 40, boardId: 7 }
const end = (target: ChildDropTarget | null) => ({
  active: { id: 'child:5', data: { current: src } },
  over: target ? { id: 'cell', data: { current: target } } : null,
}) as unknown as DragEndEvent
const axiosErr = (status: number, data: unknown) => new AxiosError('x', String(status), undefined, undefined, { status, data } as AxiosResponse)

function setup(board = makeBoard(), enabled = true) {
  const cbs = { onMoved: vi.fn(), onNeedsReason: vi.fn(), onOverlayChange: vi.fn() }
  const hook = renderHook(() => useChildrenDrag({ boards: new Map([[7, board]]), currentUserId: 1, enabled, ...cbs }))
  return { ...cbs, hook }
}

beforeEach(() => { moveCard.mockReset() })

describe('useChildrenDrag drop (#2960)', () => {
  it('moves through the child board endpoint, shows the card in its new column at once, and reports the move', async () => {
    moveCard.mockResolvedValue({ data: {} })
    const { hook, onMoved, onOverlayChange } = setup()
    act(() => hook.result.current.onDragEnd(end({ rowId: 40, boardId: 7, columnId: 32 })))
    expect(moveCard).toHaveBeenCalledWith(7, 5, { column_id: 32, position: 9999 }, false)
    expect(hook.result.current.applyPending(rows)[0].children[0].column_id).toBe(32)
    expect(onOverlayChange).toHaveBeenCalledWith(src)
    await waitFor(() => expect(onMoved).toHaveBeenCalledWith(child, expect.objectContaining({ id: 32 }), 40))
  })

  it('a re-read that started before the move resolved does not bounce the card; a later one clears the overlay', async () => {
    let resolve!: (v: unknown) => void
    moveCard.mockReturnValue(new Promise((r) => { resolve = r }))
    const { hook, onMoved } = setup()
    const early = hook.result.current.readStarted()
    act(() => hook.result.current.onDragEnd(end({ rowId: 40, boardId: 7, columnId: 32 })))
    await act(async () => { resolve({ data: {} }) })
    await waitFor(() => expect(onMoved).toHaveBeenCalled())
    act(() => hook.result.current.readDone(early))
    expect(hook.result.current.applyPending(rows)[0].children[0].column_id).toBe(32)
    const late = hook.result.current.readStarted()
    act(() => hook.result.current.readDone(late))
    expect(hook.result.current.pending.size).toBe(0)
    expect(hook.result.current.applyPending(rows)).toBe(rows)
  })

  it('rolls back on a server refusal, raises the move toast, and its Move anyway retries with force', async () => {
    moveCard.mockRejectedValueOnce(axiosErr(409, { code: 'wip_hard_blocked', column_name: 'Done', current_count: 3, wip_limit: 3 }))
    const { hook, onMoved } = setup(makeBoard({ role: 'admin' }))
    act(() => hook.result.current.onDragEnd(end({ rowId: 40, boardId: 7, columnId: 32 })))
    await waitFor(() => expect(hook.result.current.blocked?.error.code).toBe('wip_hard_blocked'))
    expect(hook.result.current.applyPending(rows)[0].children[0].column_id).toBe(30)
    expect(hook.result.current.blocked?.eligibility.kind).toBe('admin')
    expect(onMoved).not.toHaveBeenCalled()
    moveCard.mockResolvedValueOnce({ data: {} })
    await act(async () => { await hook.result.current.blocked?.retry?.('because') })
    expect(moveCard).toHaveBeenLastCalledWith(7, 5, { column_id: 32, position: 9999, override_reason: 'because' }, true)
    expect(hook.result.current.blocked).toBeNull()
    act(() => hook.result.current.dismissBlocked())
  })

  it('refuses a drop in another row and announces it, with nothing sent', () => {
    const { hook } = setup()
    act(() => hook.result.current.onDragEnd(end({ rowId: 41, boardId: 7, columnId: 32 })))
    expect(moveCard).not.toHaveBeenCalled()
    expect(hook.result.current.blocked?.error).toEqual({ code: 'move_failed', detail: 'Scope stays in its row. A drag changes the column only; open the card to change its parent or lane.' })
  })

  it("refuses the picker's disabled column locally, with the limit copy and no override", () => {
    const { hook } = setup()
    act(() => hook.result.current.onDragEnd(end({ rowId: 40, boardId: 7, columnId: 31 })))
    expect(moveCard).not.toHaveBeenCalled()
    expect(hook.result.current.blocked).toMatchObject({ error: { code: 'wip_limit_exceeded', column_name: 'Doing', current_count: 5, wip_limit: 5 }, eligibility: { kind: 'none' } })
    const hard = setup(makeBoard({ enforce_wip_hard: true }))
    act(() => hard.hook.result.current.onDragEnd(end({ rowId: 40, boardId: 7, columnId: 31 })))
    expect(hard.hook.result.current.blocked?.error.code).toBe('wip_hard_blocked')
  })

  it('a drop in its own cell, outside any cell, or by a viewer does nothing', () => {
    const { hook } = setup()
    act(() => hook.result.current.onDragEnd(end({ rowId: 40, boardId: 7, columnId: 30 })))
    act(() => hook.result.current.onDragEnd(end(null)))
    const viewer = setup(makeBoard({ role: 'viewer' }))
    act(() => viewer.hook.result.current.onDragEnd(end({ rowId: 40, boardId: 7, columnId: 32 })))
    expect(moveCard).not.toHaveBeenCalled()
    expect(hook.result.current.blocked).toBeNull()
  })

  it('the assignee override opens Move on that column instead of sending', () => {
    const mine = { ...child, assignee: { id: 1 } as never, assigned_by: 2 }
    const { hook, onNeedsReason } = setup({ ...makeBoard(), allow_assignee_override: true } as ChildrenViewBoard)
    act(() => hook.result.current.onDragEnd({ active: { id: 'child:5', data: { current: { ...src, child: mine } } }, over: { id: 'c', data: { current: { rowId: 40, boardId: 7, columnId: 31 } } } } as unknown as DragEndEvent))
    expect(onNeedsReason).toHaveBeenCalledWith(expect.objectContaining({ rowId: 40 }), expect.objectContaining({ id: 31 }))
    expect(moveCard).not.toHaveBeenCalled()
  })

  it('tracks the picked-up card and its forecast, and clears both on cancel', () => {
    const { hook } = setup()
    act(() => hook.result.current.onDragStart({ active: { id: 'child:5', data: { current: src } } } as unknown as DragStartEvent))
    expect(hook.result.current.active).toEqual(src)
    expect([...hook.result.current.forecast]).toEqual([[31, 'WIP 5/5']])
    act(() => hook.result.current.onDragOver({ over: { data: { current: { rowId: 40, boardId: 7, columnId: 32 } } } } as never))
    expect(hook.result.current.over).toEqual({ rowId: 40, boardId: 7, columnId: 32 })
    act(() => hook.result.current.onDragCancel())
    expect(hook.result.current.active).toBeNull()
    expect(hook.result.current.over).toBeNull()
  })

  it('disables every sensor when disabled (phone, Move open, moves paused), keeping the list (#2963)', () => {
    const off = setup(makeBoard(), false).hook.result.current.sensors
    const on = setup().hook.result.current.sensors
    expect(on.length).toBeGreaterThan(0)
    expect(off.map((s) => s.sensor)).toEqual(on.map((s) => s.sensor))
    expect(dragSensorsDisabled(off)).toBe(true)
    expect(dragSensorsDisabled(on)).toBe(false)
  })

  it('turning drag off and on under a real DndContext never makes React warn (#2963)', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const cbs = { onMoved: vi.fn(), onNeedsReason: vi.fn(), onOverlayChange: vi.fn() }
    function Grid({ enabled }: { enabled: boolean }) {
      const drag = useChildrenDrag({ boards: new Map([[7, makeBoard()]]), currentUserId: 1, enabled, ...cbs })
      return <DndContext sensors={drag.sensors} collisionDetection={drag.collisionDetection}><div /></DndContext>
    }
    try {
      const { rerender } = render(<Grid enabled />)
      rerender(<Grid enabled={false} />)
      rerender(<Grid enabled />)
      expect(errors.mock.calls.flat().join(' ')).not.toMatch(/changed size between renders/)
    } finally {
      errors.mockRestore()
    }
  })

  it('a drag in progress when moves are paused does not land, and says so (#2325)', () => {
    const board = makeBoard()
    const cbs = { onMoved: vi.fn(), onNeedsReason: vi.fn(), onOverlayChange: vi.fn() }
    const hook = renderHook(({ enabled }) => useChildrenDrag({ boards: new Map([[7, board]]), currentUserId: 1, enabled, ...cbs }), { initialProps: { enabled: true } })
    act(() => hook.result.current.onDragStart({ active: { id: 'child:5', data: { current: src } } } as unknown as DragStartEvent))
    hook.rerender({ enabled: false })
    const drop = end({ rowId: 40, boardId: 7, columnId: 32 })
    act(() => hook.result.current.onDragEnd(drop))
    expect(moveCard).not.toHaveBeenCalled()
    expect(hook.result.current.active).toBeNull()
    expect(hook.result.current.pending.size).toBe(0)
    expect(hook.result.current.announcements.onDragEnd(drop as never)).toBe('Move canceled, moves are paused while the board is offline')
  })

  it('announces with card titles and column names, never dnd-kit ids', () => {
    const a = setup().hook.result.current.announcements
    const active = { id: 'child:5', data: { current: src } } as never
    const at = (t: ChildDropTarget) => ({ id: 'c', data: { current: t } }) as never
    expect(a.onDragStart({ active })).toBe('Card Scope picked up. 1 column in its row would refuse it.')
    expect(a.onDragOver({ active, over: at({ rowId: 40, boardId: 7, columnId: 32 }) } as never)).toBe('Scope is over Done.')
    expect(a.onDragOver({ active, over: at({ rowId: 41, boardId: 7, columnId: 32 }) } as never)).toBe('Done in another row: not allowed, a card stays in its own row.')
    expect(a.onDragOver({ active, over: null } as never)).toBeUndefined()
    expect(a.onDragEnd({ active, over: at({ rowId: 41, boardId: 7, columnId: 32 }) } as never)).toBe('Scope dropped outside its row. Not moved.')
    expect(a.onDragEnd({ active, over: null } as never)).toBe('Scope was dropped where it was.')
    expect(a.onDragEnd({ active, over: at({ rowId: 40, boardId: 7, columnId: 32 }) } as never)).toBeUndefined()
    expect(a.onDragCancel({ active, over: null } as never)).toBe('Drag canceled. Scope stays where it was.')
  })
})

describe('moveBlockedFromError (#2960)', () => {
  it('classifies a refusal as useBoard.moveCard does, without board-state work', () => {
    expect(moveBlockedFromError(axiosErr(403, { detail: 'No.' }))).toEqual({ code: 'permission_denied', detail: 'No.' })
    expect(moveBlockedFromError(axiosErr(403, {})).code).toBe('permission_denied')
    expect(moveBlockedFromError(axiosErr(503, { code: 'maintenance_mode' }))).toEqual({ code: 'maintenance_mode', detail: 'Maintenance mode is active.' })
    expect(moveBlockedFromError(axiosErr(409, { code: 'wip_limit_exceeded', column_name: 'Doing', current_count: 5, wip_limit: 5, also: ['x'] }))).toEqual({ code: 'wip_limit_exceeded', column_name: 'Doing', current_count: 5, wip_limit: 5 })
    expect(moveBlockedFromError(axiosErr(409, { code: 'version_conflict', detail: 'd', current_version: 2 })).code).toBe('version_conflict')
    expect(moveBlockedFromError(axiosErr(409, { code: 'entry_requirements_unmet', detail: 'd', column_name: 'Done', mode: 'block', unmet: [] })).code).toBe('entry_requirements_unmet')
    expect(moveBlockedFromError(axiosErr(404, {}))).toEqual({ code: 'move_failed', detail: 'The card or board no longer exists.' })
    expect(moveBlockedFromError(new Error('offline'))).toEqual({ code: 'move_failed', detail: 'A network error occurred.' })
  })
})

describe('Children mode drag gate in the view (#2960)', () => {
  const view = (role: string) => ({
    board_total: { in_progress: 1, total: 1, blocked: 0, hidden: 0, planned: 0 },
    lanes: [{ id: 3, name: 'Acme Corp', position: 0, parents: 1, child_boards: 1, total: 1, in_progress: 1, done: 0, doing: 0, todo: 1, blocked: 0, hidden: 0, folded: 0, planned_only: 0, planned: 0, last_moved_at: null }],
    rows, child_boards: [makeBoard({ role: role as never })], next_cursor: null,
  })
  const base = { options: DEFAULT_CHILDREN_OPTIONS, onOptionsChange: vi.fn(), onOpenParent: vi.fn(), boardId: 4, laneId: null }
  beforeEach(() => { getChildrenView.mockReset() })

  it('a member gets a drag source with no native link drag; every cell is a drop target', async () => {
    getChildrenView.mockResolvedValue(view('member'))
    render(<ChildrenModeView {...base} />)
    const card = await screen.findByRole('link', { name: /Scope/ })
    expect(card).toHaveAttribute('data-child-drag')
    expect(card).toHaveAttribute('draggable', 'false')
    // dnd-kit's attributes are never spread: the card stays a link in the roving order.
    expect(card).not.toHaveAttribute('role')
    expect(card).not.toHaveAttribute('aria-roledescription')
    expect(document.querySelectorAll('[data-cell]').length).toBe(3)
    expect(screen.queryByTestId('cell-drop-blocked')).toBeNull()
  })

  it('a viewer, a phone and paused moves get no drag source and no disabled look', async () => {
    getChildrenView.mockResolvedValue(view('viewer'))
    const { unmount } = render(<ChildrenModeView {...base} />)
    const card = await screen.findByRole('link', { name: /Scope/ })
    expect(card).not.toHaveAttribute('data-child-drag')
    expect(card).not.toHaveAttribute('draggable')
    expect(card.className).not.toMatch(/opacity|cursor-not-allowed/)
    unmount()
    getChildrenView.mockResolvedValue(view('member'))
    const paused = render(<ChildrenModeView {...base} movesPaused />)
    expect(await screen.findByRole('link', { name: /Scope/ })).not.toHaveAttribute('data-child-drag')
    paused.unmount()
    render(<ChildrenModeView {...base} phone />)
    expect(await screen.findByRole('link', { name: /Scope/ })).not.toHaveAttribute('data-child-drag')
  })

  it('no card is a drag source while the host has a card panel open (dragDisabled)', async () => {
    getChildrenView.mockResolvedValue(view('member'))
    render(<ChildrenModeView {...base} dragDisabled />)
    expect(await screen.findByRole('link', { name: /Scope/ })).not.toHaveAttribute('data-child-drag')
    expect(document.querySelector('[data-child-drag]')).toBeNull()
  })

  it('drag turns off while the Move picker is open', async () => {
    getChildrenView.mockResolvedValue(view('member'))
    render(<ChildrenModeView {...base} />)
    expect(await screen.findByRole('link', { name: /Scope/ })).toHaveAttribute('data-child-drag')
    fireEvent.click(screen.getByRole('button', { name: 'Move Scope' }))
    await waitFor(() => expect(document.querySelector('[data-child-drag]')).toBeNull())
  })

  it('Move opened from a drop starts on the dropped column', () => {
    render(<ChildMovePopover child={{ ...child, due_date: null }} boardName="Delivery" columns={makeBoard().columns} board={makeBoard()} currentUserId={1} error={null} onMove={vi.fn()} onClose={vi.fn()} initialColumnId={32} />)
    expect(screen.getByRole('radio', { name: /Done/ })).toBeChecked()
  })
})
