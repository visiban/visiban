import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createElement } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import type { DragEndEvent } from '@dnd-kit/core'
import ChildrenModeView from '../components/Board/ChildrenModeView'
import { DEFAULT_CHILDREN_OPTIONS } from '../utils/childrenMode'
import type { ChildrenViewBoard, ChildrenViewRow } from '../types'

// #2960: after a drop, the live re-read of Children mode is what clears the card's optimistic entry
// (`readDone`); without it the card stays pending and can never be dragged again.
const moveCard = vi.fn()
const getChildrenView = vi.fn()
vi.mock('../api/cards', () => ({ moveCard: (...a: unknown[]) => moveCard(...a), getChildrenView: (...a: unknown[]) => getChildrenView(...a) }))

// Capture DndContext's props so a test can drive the drop jsdom cannot produce with a pointer.
const dnd = vi.hoisted(() => ({ onDragEnd: null as null | ((e: unknown) => void) }))
vi.mock('@dnd-kit/core', async (orig) => {
  const m = await orig<typeof import('@dnd-kit/core')>()
  return { ...m, DndContext: (p: { onDragEnd: (e: unknown) => void }) => { dnd.onDragEnd = p.onDragEnd; return createElement(m.DndContext as never, p as never) } }
})

const child = { id: 5, title: 'Scope', column_id: 30, swimlane_id: 12, position: 0, state: 'todo' as const, assignee: null, blocked: false, blocked_at: null, blocked_reason: null, planned: false }
const board: ChildrenViewBoard = {
  id: 7, name: 'Delivery', role: 'member', enforce_wip_limits: true, enforce_wip_hard: false,
  columns: [
    { id: 30, name: 'To do', color: '', wip_limit: null, is_done: false, card_count: 9 },
    { id: 32, name: 'Done', color: '', wip_limit: null, is_done: true, card_count: 3 },
  ],
}
const rows: ChildrenViewRow[] = [{
  id: 40, title: 'Alpha', swimlane_id: 3, column_id: 9, column_name: 'Discovery', assignee: null,
  rollup: { visible: true, total: 1, done: 0, doing: 0, todo: 1, blocked: 0, last_moved_at: null },
  in_progress: 1, folded: false, planned: 0, planned_only: false, child_board_id: 7, children: [child],
}]
const view = {
  board_total: { in_progress: 1, total: 1, blocked: 0, hidden: 0, planned: 0 },
  lanes: [{ id: 3, name: 'Acme Corp', position: 0, parents: 1, child_boards: 1, total: 1, in_progress: 1, done: 0, doing: 0, todo: 1, blocked: 0, hidden: 0, folded: 0, planned_only: 0, planned: 0, last_moved_at: null }],
  rows, child_boards: [board], next_cursor: null,
}

describe('Children mode drop then re-read (#2960)', () => {
  beforeEach(() => { moveCard.mockReset(); getChildrenView.mockReset() })

  it('a dropped card is draggable again once the re-read after the move resolves', async () => {
    getChildrenView.mockResolvedValue(view)
    let resolveMove!: (v: unknown) => void
    moveCard.mockReturnValue(new Promise((r) => { resolveMove = r }))
    render(<ChildrenModeView options={DEFAULT_CHILDREN_OPTIONS} onOptionsChange={vi.fn()} onOpenParent={vi.fn()} boardId={4} laneId={null} currentUserId={1} />)
    expect(await screen.findByRole('link', { name: /Scope/ })).toHaveAttribute('data-child-drag')
    const src = { child, rowId: 40, boardId: 7 }
    act(() => dnd.onDragEnd!({ active: { id: 'child:5', data: { current: src } }, over: { id: 'cell', data: { current: { rowId: 40, boardId: 7, columnId: 32 } } } } as unknown as DragEndEvent))
    expect(document.querySelector('[data-child-drag]')).toBeNull()
    getChildrenView.mockClear()
    await act(async () => { resolveMove({ data: {} }) })
    await waitFor(() => expect(getChildrenView).toHaveBeenCalled())
    await waitFor(() => expect(document.querySelector('[data-child-drag]')).not.toBeNull())
  })
})
