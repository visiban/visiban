import { describe, it, expect, vi } from 'vitest'
import { render, screen, act, fireEvent, cleanup } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { memo, useEffect, useMemo, useState, type ReactNode } from 'react'
import { DndContext, KeyboardSensor, useDraggable, useSensor, useSensors, type CollisionDetection } from '@dnd-kit/core'
import SwimlaneRow from '../components/Board/SwimlaneRow'
import BoardCell, { type CellDrag } from '../components/Board/BoardCell'
import { groupCardsByLane, groupLaneCardsByColumn, NO_CARDS } from '../utils/cardsByCell'
import type { Card, Column, Swimlane } from '../types'

// #2955, on the REAL grid: real SwimlaneRows rendering real BoardCells under a real dnd-kit keyboard
// drag. The parent re-renders every row on each target change, as BoardView does (its dragOverId is
// state), so a cell bails out only if every prop SwimlaneRow hands it is referentially stable. A cell
// rendered alone (boardCellRenderCount2945) cannot see a per-render `cards` array built in the row.

vi.mock('../components/Card/CardItem', () => ({ default: () => <div /> }))
vi.mock('../api/boards', () => ({ updateSwimlane: vi.fn(), patchSwimlane: vi.fn(), getSwimlaneDefaultTeamAccess: vi.fn().mockResolvedValue({ members: [] }) }))
vi.mock('../api/cards', () => ({ createCard: vi.fn() }))

// Counts each BoardCell's own renders by `col:lane`. The real component is a React.memo with the
// default (shallow) compare; this keeps that compare and calls the real render function, so a count
// goes up exactly when the real memo would not bail out.
const renders: Record<string, number> = {}
vi.mock('../components/Board/BoardCell', async (orig) => {
  const mod = await orig<typeof import('../components/Board/BoardCell')>()
  const real = mod.default as unknown as { type: (p: Record<string, unknown>) => ReactNode; compare: unknown }
  const Counting = memo(function Counting(p: Record<string, unknown>) {
    const key = `${(p.column as Column).id}:${(p.swimlane as Swimlane).id}`
    renders[key] = (renders[key] ?? 0) + 1
    return real.type(p)
  })
  return { ...mod, default: Counting, realCompare: real.compare }
})
const clear = () => { for (const k of Object.keys(renders)) delete renders[k] }

const colBase = { uid: 'c', position: 0, color: '#000000', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null }
const laneBase = { color: '#000000', is_collapsed: false, created_at: '', wip_limit: null, weight_limit: null, limit_enforcement: null, limit_column_ids: null, health_status: null, effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null }
const columns: Column[] = [1, 2, 3, 4].map((id) => ({ ...colBase, id, name: `Col ${id}`, position: id }) as Column)
const lanes: Swimlane[] = [20, 21, 22].map((id, i) => ({ ...laneBase, id, uid: `s${id}`, name: `Lane ${id}`, position: i }) as Swimlane)

function makeCard(id: number, column: number, swimlane: number, position: number): Card {
  return {
    id, uid: `card${id}`, column, swimlane, title: `Card ${id}`, description: '', priority: 'medium', assignee: null, labels: [],
    due_date: null, weight: 1, position, created_by: { id: 1, username: 'u', display_name: 'U', avatar_url: '' }, created_at: '', updated_at: '',
    last_moved_at: null, attachment_count: 0, checklist_total: 0, checklist_done: 0, is_stale: false, archived_at: null, version: 1,
    custom_field_values: [], blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
  } as Card
}
// Two cards in every cell, listed out of position order, so an unstable sort or filter would show.
const boardCards: Card[] = lanes.flatMap((l) => columns.flatMap((c) => [makeCard(c.id * 1000 + l.id * 10 + 1, c.id, l.id, 2), makeCard(c.id * 1000 + l.id * 10 + 2, c.id, l.id, 1)]))

const DRAG: CellDrag = { cardId: 99, height: 40 }
const NO_SELECTION = new Set<number>()
const NO_COLLAPSED = new Set<number>()
const noop = () => {}

const overRef: { id: string | null } = { id: null }
const seen: { rects: Set<string> } = { rects: new Set() }
const collisionDetection: CollisionDetection = ({ droppableRects }) => {
  seen.rects = new Set([...droppableRects.keys()].map(String))
  return overRef.id ? [{ id: overRef.id }] : []
}

function Handle() {
  const { setNodeRef, listeners, attributes } = useDraggable({ id: 'card:99' })
  return <button ref={setNodeRef} {...listeners} {...attributes}>handle</button>
}

const api: { addLane: () => void } = { addLane: () => {} }

// Mirrors BoardView's wiring: dragOverId is state, every row re-renders when it changes, each row
// gets its lane's cards from the board-level grouping, and the callbacks are stable.
function Grid() {
  const [overId, setOverId] = useState<string | null>(null)
  const [extraLane, setExtraLane] = useState(false)
  useEffect(() => { api.addLane = () => setExtraLane(true) }, [])
  const sensors = useSensors(useSensor(KeyboardSensor))
  const cardsByLane = useMemo(() => groupCardsByLane(boardCards), [])
  const shown = extraLane ? [...lanes, { ...lanes[0], id: 23, uid: 's23', name: 'Lane 23' }] : lanes
  return (
    <DndContext sensors={sensors} collisionDetection={collisionDetection} onDragOver={(e) => setOverId(e.over ? String(e.over.id) : null)}>
      <Handle />
      {shown.map((lane) => (
        <SwimlaneRow
          key={lane.id} swimlane={lane} columns={columns} cards={cardsByLane.get(lane.id) ?? []} boardId={1} isAdmin canEdit
          closeEditorOnEnter={false} collapsedColumnIds={NO_COLLAPSED} filteredCardIds={null} selectedCardIds={NO_SELECTION}
          onToggleCardSelection={noop} onCardClick={noop} onCardAdded={noop} onSwimlaneUpdated={noop} onSwimlaneDeleted={noop}
          collapsed={false} onToggleCollapse={noop} onFocus={noop} onExitFocus={noop} isFocused={false}
          drag={DRAG} dragOverId={overId}
        />
      ))}
    </DndContext>
  )
}

// dnd-kit starts the drag and publishes `over` asynchronously, so each step waits a beat.
const settle = () => new Promise((r) => setTimeout(r, 40))
const moveOver = async (id: string | null) => {
  overRef.id = id
  // A keyboard move recomputes collisions, which updates dnd-kit's `over`.
  await act(async () => { fireEvent.keyDown(document, { code: 'ArrowRight', key: 'ArrowRight' }); await settle() })
}
const startDrag = async () => {
  const handle = screen.getByText('handle')
  await act(async () => { handle.focus(); fireEvent.keyDown(handle, { code: 'Space', key: ' ' }); await settle() })
}

describe('Board grid re-renders during an ACTIVE drag (#2955, real SwimlaneRow + BoardCell)', () => {
  it('counts through the real memo compare', async () => {
    const mod = await import('../components/Board/BoardCell') as unknown as { realCompare: unknown }
    // A custom compare on BoardCell would make the counting wrapper above unfaithful.
    expect(mod.realCompare ?? null).toBeNull()
    expect(BoardCell).toBeTruthy()
  })

  it('renders only the entering and leaving cells on each target change, in a 3 x 4 grid', async () => {
    overRef.id = null
    render(<Grid />)
    expect(Object.keys(renders)).toHaveLength(12)
    await startDrag()
    const counts: number[] = []
    clear()
    await moveOver('cell:1:20')
    counts.push(Object.keys(renders).length)
    expect(renders).toEqual({ '1:20': 1 })
    clear()
    await moveOver('cell:2:20')
    counts.push(Object.keys(renders).length)
    expect(renders).toEqual({ '1:20': 1, '2:20': 1 })
    clear()
    await moveOver('cell:4:22')
    counts.push(Object.keys(renders).length)
    expect(renders).toEqual({ '2:20': 1, '4:22': 1 })
    clear()
    await moveOver(null)
    counts.push(Object.keys(renders).length)
    expect(renders).toEqual({ '4:22': 1 })
    expect(counts).toEqual([1, 2, 2, 1])
    cleanup()
  })

  it('groups once per card list: lanes in board order, cells sorted by position with ties stable', () => {
    const lane20 = groupCardsByLane(boardCards).get(20)!
    expect(lane20.slice(0, 2).map((c) => c.id)).toEqual([1201, 1202])
    const tie = [makeCard(1, 1, 20, 5), makeCard(2, 2, 20, 0), makeCard(3, 1, 20, 1), makeCard(4, 1, 20, 5)]
    const byColumn = groupLaneCardsByColumn(tie)
    expect(byColumn.get(1)!.inOrder.map((c) => c.id)).toEqual([1, 3, 4])
    expect(byColumn.get(1)!.byPosition.map((c) => c.id)).toEqual([3, 1, 4])
    expect(byColumn.get(2)!.byPosition.map((c) => c.id)).toEqual([2])
    expect(byColumn.has(3)).toBe(false)
    expect(Object.isFrozen(NO_CARDS)).toBe(true)
  })

  it('keeps the previous array for every lane and column a card event did not touch (#3373)', () => {
    const before = groupCardsByLane(boardCards)
    const changed = boardCards.map((c) => (c.id === 1201 ? { ...c, title: 'Renamed' } : c))
    const after = groupCardsByLane(changed, before)
    expect([...after].filter(([lane, list]) => before.get(lane) !== list).map(([lane]) => lane)).toEqual([20])
    const columnsBefore = groupLaneCardsByColumn(before.get(20)!)
    const columnsAfter = groupLaneCardsByColumn(after.get(20)!, columnsBefore)
    expect([...columnsAfter].filter(([col, g]) => columnsBefore.get(col) !== g).map(([col]) => col)).toEqual([1])
    expect(columnsAfter.get(1)!.byPosition.some((c) => c.title === 'Renamed')).toBe(true)
    // The same cards in another order are not the same list.
    expect(groupCardsByLane([...boardCards].reverse(), before).get(20)).not.toBe(before.get(20))
    expect(groupCardsByLane([], before).size).toBe(0)
  })

  // The harness above stands in for BoardView's wiring; these keep BoardView itself on it. A per-render
  // lane filter or an unmemoized click handler re-renders every cell on each drag target change.
  it('BoardView hands the rows memoized lane cards and a stable card click handler', () => {
    const src = readFileSync('src/components/Board/BoardView.tsx', 'utf8')
    expect(src).not.toMatch(/cards=\{board\.cards\.filter\(\(c\) => c\.swimlane === swimlane\.id\)/)
    expect(src).toMatch(/cards=\{cardsByLane\.get\(swimlane\.id\) \?\? NO_CARDS\}/)
    expect(src).toMatch(/const handleCardClick = useCallback\(/)
    const row = readFileSync('src/components/Board/SwimlaneRow.tsx', 'utf8')
    expect(row).not.toMatch(/cards=\{cellCards\.sort\(/)
  })

  // dnd-kit measures droppables when its container list changes. A cell that mounts during a drag must
  // hand dnd-kit its node at commit, before that measure, or it has no rect (and is never a collision
  // candidate) for the rest of the drag.
  it('measures a cell that mounts mid-drag', async () => {
    overRef.id = null
    render(<Grid />)
    await startDrag()
    await moveOver(null)
    expect(seen.rects.has('cell:1:20')).toBe(true)
    expect(seen.rects.has('cell:1:23')).toBe(false)
    await act(async () => { api.addLane(); await settle() })
    await moveOver('cell:1:23')
    expect(seen.rects.has('cell:1:23')).toBe(true)
    expect(seen.rects.has('cell:4:23')).toBe(true)
    cleanup()
  })
})
