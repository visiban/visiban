import { describe, it, expect } from 'vitest'
import { canDragChild, childCellId, childDragId, childDropForecast, otherRowMessage, refusedMessage, resolveChildDrop, type ChildDragSource } from '../utils/childDrag'
import type { ChildrenViewBoard } from '../types'

// Children mode drag and drop (#2960): the drop resolution and its gate, the Move picker's own rule.
const child = { id: 5, title: 'Scope', column_id: 30, swimlane_id: 12, position: 0, state: 'todo' as const, assignee: null, blocked: false, blocked_at: null, blocked_reason: null, planned: false }
const board = (over: Partial<ChildrenViewBoard> = {}): ChildrenViewBoard => ({
  id: 7, name: 'Delivery', role: 'member', enforce_wip_limits: true, enforce_wip_hard: false,
  columns: [
    { id: 30, name: 'To do', color: '', wip_limit: null, is_done: false, card_count: 9 },
    { id: 31, name: 'Doing', color: '', wip_limit: 5, is_done: false, card_count: 5 },
    { id: 32, name: 'Done', color: '', wip_limit: null, is_done: true, card_count: 3 },
  ],
  ...over,
})
const src: ChildDragSource = { child, rowId: 40, boardId: 7 }
const me = { userId: 1 }

describe('Children mode drag gate (#2960)', () => {
  it('lets MEMBER+ on the child board drag, never a viewer', () => {
    expect(canDragChild({ role: 'member' })).toBe(true)
    expect(canDragChild({ role: 'admin' })).toBe(true)
    expect(canDragChild({ role: 'site_admin' })).toBe(true)
    expect(canDragChild({ role: 'viewer' })).toBe(false)
  })
  it('a viewer drop resolves to nothing, so nothing is sent', () => {
    expect(resolveChildDrop(src, { rowId: 40, boardId: 7, columnId: 32 }, board({ role: 'viewer' }), me)).toEqual({ kind: 'none' })
  })
  it('names the drag and the cells by child, and by board, row and column', () => {
    expect(childDragId(5)).toBe('child:5')
    expect(childCellId(7, 40, 31)).toBe('child-cell:7:40:31')
  })
})

describe('resolveChildDrop (#2960)', () => {
  it('fails closed on a missing source, target or board', () => {
    expect(resolveChildDrop(null, { rowId: 40, boardId: 7, columnId: 32 }, board(), me)).toEqual({ kind: 'none' })
    expect(resolveChildDrop(src, null, board(), me)).toEqual({ kind: 'none' })
    expect(resolveChildDrop(src, { rowId: 40, boardId: 7, columnId: 32 }, undefined, me)).toEqual({ kind: 'none' })
  })
  it('refuses another row or another child board', () => {
    expect(resolveChildDrop(src, { rowId: 41, boardId: 7, columnId: 32 }, board(), me)).toEqual({ kind: 'other-row' })
    expect(resolveChildDrop(src, { rowId: 40, boardId: 8, columnId: 32 }, board(), me)).toEqual({ kind: 'other-row' })
  })
  it('does nothing in its own column or an unknown column', () => {
    expect(resolveChildDrop(src, { rowId: 40, boardId: 7, columnId: 30 }, board(), me)).toEqual({ kind: 'none' })
    expect(resolveChildDrop(src, { rowId: 40, boardId: 7, columnId: 99 }, board(), me)).toEqual({ kind: 'none' })
  })
  it('moves into an open column without force', () => {
    const r = resolveChildDrop(src, { rowId: 40, boardId: 7, columnId: 32 }, board(), me)
    expect(r).toMatchObject({ kind: 'move', force: false })
    expect(r.kind === 'move' && r.column.name).toBe('Done')
  })
  it('refuses an enforced limit for a member, with the picker reason', () => {
    expect(resolveChildDrop(src, { rowId: 40, boardId: 7, columnId: 31 }, board(), me)).toMatchObject({ kind: 'refused', reason: 'At its limit of 5' })
    expect(resolveChildDrop(src, { rowId: 40, boardId: 7, columnId: 31 }, board({ enforce_wip_hard: true, role: 'admin' }), me)).toMatchObject({ kind: 'refused' })
  })
  it('an admin forces past an enforced (not hard) limit, as Move does', () => {
    expect(resolveChildDrop(src, { rowId: 40, boardId: 7, columnId: 31 }, board({ role: 'admin' }), me)).toMatchObject({ kind: 'move', force: true })
  })
  it('a limit that is not enforced moves without force', () => {
    expect(resolveChildDrop(src, { rowId: 40, boardId: 7, columnId: 31 }, board({ enforce_wip_limits: false }), me)).toMatchObject({ kind: 'move', force: false })
  })
  it('the assignee override needs a reason, which only Move asks for', () => {
    const mine = { ...src, child: { ...child, assignee: { id: 1, username: 'me', display_name: 'Me' } as never, assigned_by: 2 } }
    const b = { ...board(), allow_assignee_override: true } as ChildrenViewBoard
    expect(resolveChildDrop(mine, { rowId: 40, boardId: 7, columnId: 31 }, b, me)).toMatchObject({ kind: 'needs-reason' })
  })
})

describe('childDropForecast (#2960, #2930)', () => {
  it('marks only the columns the picker would disable, never the card column', () => {
    expect([...childDropForecast(src, board(), me)]).toEqual([[31, '⚠ WIP 5/5']])
    expect([...childDropForecast(src, board({ enforce_wip_hard: true, role: 'admin' }), me)]).toEqual([[31, '⛔ WIP 5/5']])
    expect(childDropForecast(src, board({ role: 'admin' }), me).size).toBe(0)
    expect(childDropForecast(src, board({ role: 'viewer' }), me).size).toBe(0)
    expect(childDropForecast(null, board(), me).size).toBe(0)
  })
  it('words the refusals', () => {
    expect(otherRowMessage('Scope')).toBe('Scope stays in its row. A drag changes the column only; open the card to change its parent or lane.')
    expect(refusedMessage('Scope', 'Doing', 'At its limit of 5')).toBe("Scope can't move to Doing: at its limit of 5.")
  })
})
