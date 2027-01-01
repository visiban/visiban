import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { DragEndEvent, DragStartEvent } from '@dnd-kit/core'
import CardChildrenTab, { ChildMovePopover } from '../components/Card/CardChildrenTab'
import { childClassLimit, moveTargetState, useChildClassBoard } from '../components/Card/cardChildren'
import { useChildrenDrag } from '../components/Board/useChildrenDrag'
import { childDropForecast, resolveChildDrop, type ChildDragSource } from '../utils/childDrag'
import { forgetOwnMoves, recordOwnMove } from '../utils/ownMoves'
import { moveCard } from '../api/cards'
import { getBoardFull } from '../api/boards'
import type { BoardFull, CardChildrenColumn, CardChildrenRead, ChildrenViewBoard } from '../types'

// #3556: the Move forecast of a child names the class of service limit of the column it would move to.
vi.mock('../api/cards', () => ({ getCardChildren: vi.fn(), moveCard: vi.fn() }))
vi.mock('../api/boards', () => ({ patchBoard: vi.fn(), getBoardFull: vi.fn() }))

const columns: CardChildrenColumn[] = [
  { id: 100, name: 'To do', color: '', wip_limit: null, is_done: false, card_count: 1 },
  { id: 101, name: 'Doing', color: '', wip_limit: 5, is_done: false, card_count: 1 },
]
const value = (v: string) => [{ field_definition: 9, value: v }]
/** The child (10) is Expedite; Doing holds one Expedite card and allows one. */
const classBoard = (over: Record<string, unknown> = {}) => ({
  id: 7,
  class_of_service_field: 9,
  custom_field_definitions: [{ id: 9, name: 'Class', field_type: 'dropdown', choices: ['Expedite', 'Standard'] }],
  columns: [{ id: 100 }, { id: 101, class_wip_limits: { field: 9, limits: { Expedite: 1 } } }],
  cards: [
    { id: 10, column: 100, archived_at: null, custom_field_values: value('Expedite') },
    { id: 11, column: 101, archived_at: null, custom_field_values: value('Expedite') },
  ],
  ...over,
}) as unknown as BoardFull

const flags = (enforce: boolean, hard: boolean, role = 'member') => ({ role, enforce_wip_limits: enforce, enforce_wip_hard: hard })
const limit = () => childClassLimit(classBoard(), 101, 10)

beforeEach(() => {
  vi.clearAllMocks()
  forgetOwnMoves()
  vi.mocked(getBoardFull).mockResolvedValue(classBoard())
  vi.mocked(moveCard).mockResolvedValue({ card: {} } as never)
})

describe('childClassLimit', () => {
  it('returns the row only when the move would exceed it', () => {
    expect(limit()).toMatchObject({ name: 'Expedite', count: 1, limit: 1 })
    expect(childClassLimit(classBoard(), 100, 10)).toBeNull()
  })

  it('does not count the child itself', () => {
    const board = classBoard({ cards: [{ id: 10, column: 101, archived_at: null, custom_field_values: value('Expedite') }] })
    expect(childClassLimit(board, 101, 10)).toBeNull()
  })

  it.each([
    ['no board read', null],
    ['no class field', classBoard({ class_of_service_field: null })],
    ['a child not on the read', classBoard({ cards: [] })],
    ['a child with no class', classBoard({ cards: [{ id: 10, column: 100, custom_field_values: [] }] })],
    ['a column not on the read', classBoard({ columns: [] })],
  ])('forecasts nothing with %s', (_why, board) => {
    expect(childClassLimit(board, 101, 10)).toBeNull()
  })
})

describe('moveTargetState with a class limit', () => {
  const doing = columns[1]
  it('off: shown and not enforced', () => {
    expect(moveTargetState(doing, flags(false, false), undefined, limit()))
      .toEqual({ disabled: false, reason: 'Expedite at its limit of 1 · not enforced', force: false })
  })
  it('block: refused for a member, forced for an admin', () => {
    expect(moveTargetState(doing, flags(true, false), undefined, limit()))
      .toEqual({ disabled: true, reason: 'Expedite at its limit of 1', force: false })
    expect(moveTargetState(doing, flags(true, false, 'admin'), undefined, limit()))
      .toEqual({ disabled: false, reason: 'Expedite at its limit of 1 · admin override', force: true })
  })
  it('hard: refused for every role', () => {
    expect(moveTargetState(doing, flags(true, true, 'site_admin'), undefined, limit()))
      .toEqual({ disabled: true, reason: 'Expedite at its limit of 1', force: false })
  })
  it('a full column is named over the class', () => {
    expect(moveTargetState({ ...doing, card_count: 5 }, flags(true, false), undefined, limit()).reason).toBe('At its limit of 5')
  })
})

const child = { id: 10, title: 'Scope', column_id: 100, swimlane_id: 12, position: 0, state: 'todo' as const, assignee: null, blocked: false, blocked_at: null, blocked_reason: null, planned: false }
const source: ChildDragSource = { child, rowId: 40, boardId: 7 }
const target = { rowId: 40, boardId: 7, columnId: 101 }
const viewBoard = (hard = false, role = 'member'): ChildrenViewBoard => ({ id: 7, name: 'Delivery', ...flags(true, hard, role), role: role as never, columns })

describe('Children mode drag with a class limit', () => {
  it('lets a move back past the class limit, with no override (#3651)', () => {
    recordOwnMove(10, {
      card: { id: 10, column: 100, swimlane: 12 } as never,
      movement: { from_column: 101, from_swimlane: 12, to_column: 100, to_swimlane: 12, notes: '' } as never,
    })
    expect(moveTargetState(columns[1], flags(true, true), { userId: 1, child }, limit()))
      .toEqual({ disabled: false, reason: '', force: false })
    expect(resolveChildDrop(source, target, viewBoard(true), { userId: 1 }, classBoard())).toMatchObject({ kind: 'move', force: false })
    expect(childDropForecast(source, viewBoard(true), { userId: 1 }, classBoard()).size).toBe(0)
  })

  it('forecasts and refuses the column, naming the class', () => {
    expect(childDropForecast(source, viewBoard(), { userId: 1 }, classBoard()).get(101)).toBe('Expedite 1/1')
    expect(resolveChildDrop(source, target, viewBoard(), { userId: 1 }, classBoard()))
      .toMatchObject({ kind: 'refused', reason: 'Expedite at its limit of 1' })
    expect(resolveChildDrop(source, target, viewBoard(false, 'admin'), { userId: 1 }, classBoard())).toMatchObject({ kind: 'move', force: true })
    expect(childDropForecast(source, viewBoard(), { userId: 1 }).size).toBe(0)
  })

  it('a full column keeps its WIP chip', () => {
    const full = { ...viewBoard(), columns: [columns[0], { ...columns[1], card_count: 5 }] }
    expect(childDropForecast(source, full, { userId: 1 }, classBoard()).get(101)).toBe('WIP 5/5')
  })

  it.each([[false, 'class_wip_limit_exceeded'], [true, 'class_wip_hard_blocked']])('reads the board on drag start and refuses the drop with the class (hard %s)', async (hard, code) => {
    const board = viewBoard(hard)
    const boards = new Map([[7, board]])
    const hook = renderHook(() => useChildrenDrag({ boards, currentUserId: 1, enabled: true, onMoved: vi.fn(), onNeedsReason: vi.fn(), onOverlayChange: vi.fn() }))
    expect(getBoardFull).not.toHaveBeenCalled()
    const active = { id: 'child:10', data: { current: source } }
    act(() => hook.result.current.onDragStart({ active } as unknown as DragStartEvent))
    await waitFor(() => expect(hook.result.current.forecast.get(101)).toBe('Expedite 1/1'))
    act(() => hook.result.current.onDragEnd({ active, over: { id: 'cell', data: { current: target } } } as unknown as DragEndEvent))
    expect(hook.result.current.blocked?.error).toMatchObject({ code, class_name: 'Expedite', current_count: 1, wip_limit: 1 })
    expect(moveCard).not.toHaveBeenCalled()
  })
})

describe('useChildClassBoard', () => {
  it('reads nothing without a board, and stays null after a failed read', async () => {
    renderHook(() => useChildClassBoard(null))
    expect(getBoardFull).not.toHaveBeenCalled()
    vi.mocked(getBoardFull).mockRejectedValue(new Error('404'))
    const hook = renderHook(() => useChildClassBoard(7))
    await waitFor(() => expect(getBoardFull).toHaveBeenCalledWith(7))
    expect(hook.result.current).toBeNull()
  })

  it('never hands one board the data of another', async () => {
    const hook = renderHook(({ id }) => useChildClassBoard(id), { initialProps: { id: 7 } })
    await waitFor(() => expect(hook.result.current).not.toBeNull())
    vi.mocked(getBoardFull).mockReturnValue(new Promise(() => {}))
    hook.rerender({ id: 8 })
    expect(hook.result.current).toBeNull()
  })
})

describe('Children tab Move picker with a class limit', () => {
  const read = (role: string): CardChildrenRead => ({
    count: 1, visible: true, offset: 0, limit: 50,
    results: [{ id: 10, title: 'Scope', board_id: 7, column_id: 100, column_name: 'To do', swimlane_id: 50, swimlane_name: 'Lane', archived: false, position: 0, assignee: null, blocked: false, blocked_at: null, priority: 'low', due_date: null, labels: [] }],
    board: { id: 7, name: 'Delivery', ...flags(true, false, role), role: role as never, columns },
  })
  const open = async (role: string) => {
    render(<CardChildrenTab board={{ id: 1, name: 'P', cards_can_have_children: true, current_user_role: 'member' }} cardId={5} cardTitle="Parent" state={{ data: read(role), error: false, loading: false, reload: vi.fn() }} onExitToTabs={vi.fn()} />)
    expect(getBoardFull).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Move Scope' }))
    return screen.getByRole('radiogroup', { name: 'Column on Delivery' })
  }

  it('disables the column for a member, with the class in the reason', async () => {
    const group = await open('member')
    expect(await within(group).findByText('Expedite at its limit of 1')).toBeInTheDocument()
    expect(within(group).getByRole('radio', { name: /Doing/ })).toBeDisabled()
  })

  it('sends force for an admin', async () => {
    const group = await open('admin')
    await within(group).findByText('Expedite at its limit of 1 · admin override')
    await userEvent.click(within(group).getByRole('radio', { name: /Doing/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Move' }))
    expect(moveCard).toHaveBeenCalledWith(7, 10, { column_id: 101, position: 9999 }, true)
  })
})

describe('the Move picker while the child board is read', () => {
  const move = vi.fn()
  const picker = (loadedBoard?: BoardFull) => render(<ChildMovePopover child={{ ...child, due_date: null }} boardName="Delivery" columns={columns} board={{ id: 7, ...flags(true, false) }} currentUserId={1} error={null} onMove={move} onClose={vi.fn()} loadedBoard={loadedBoard} />)

  it('disables Move when the limits arrive and refuse the column already chosen', async () => {
    let answer: (b: BoardFull) => void = () => {}
    vi.mocked(getBoardFull).mockReturnValue(new Promise((r) => { answer = r }))
    picker()
    expect(screen.getByText('Checking class limits…')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('radio', { name: /Doing/ }))
    expect(screen.getByRole('button', { name: 'Move' })).toBeEnabled()
    await act(async () => answer(classBoard()))
    expect(screen.getByRole('button', { name: 'Move' })).toBeDisabled()
    expect(screen.queryByText('Checking class limits…')).toBeNull()
    expect(screen.getByTestId('child-move-class-read')).toBeEmptyDOMElement()
  })

  it('says so when the read fails, and still lets the server decide', async () => {
    vi.mocked(getBoardFull).mockRejectedValue(new Error('500'))
    picker()
    expect(await screen.findByText("Class limits couldn't be checked.")).toBeInTheDocument()
    await userEvent.click(screen.getByRole('radio', { name: /Doing/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Move' }))
    expect(move).toHaveBeenCalled()
  })

  it('adds nothing for a board already loaded', () => {
    picker(classBoard())
    expect(screen.queryByTestId('child-move-class-read')).toBeNull()
    expect(getBoardFull).not.toHaveBeenCalled()
  })
})

describe('a child on the board already loaded', () => {
  it('is forecast from the loaded cards, with no read', () => {
    const hook = renderHook(() => useChildClassBoard(7, classBoard()))
    expect(childClassLimit(hook.result.current, 101, 10)).toMatchObject({ name: 'Expedite', count: 1, limit: 1 })
    expect(getBoardFull).not.toHaveBeenCalled()
  })

  it.each([
    ['another board', classBoard({ id: 1 })],
    ['a board with no cards', classBoard({ cards: undefined })],
    ['no board', null],
  ])('reads the child board when what is loaded is %s', async (_why, loaded) => {
    renderHook(() => useChildClassBoard(7, loaded))
    await waitFor(() => expect(getBoardFull).toHaveBeenCalledWith(7))
  })

  it('a drag on the loaded board forecasts at once and reads nothing', () => {
    const boards = new Map([[7, viewBoard()]])
    const loadedBoard = classBoard()
    const hook = renderHook(() => useChildrenDrag({ boards, loadedBoard, currentUserId: 1, enabled: true, onMoved: vi.fn(), onNeedsReason: vi.fn(), onOverlayChange: vi.fn() }))
    act(() => hook.result.current.onDragStart({ active: { id: 'child:10', data: { current: source } } } as unknown as DragStartEvent))
    expect(hook.result.current.forecast.get(101)).toBe('Expedite 1/1')
    expect(getBoardFull).not.toHaveBeenCalled()
  })
})
