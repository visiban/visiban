import { describe, it, expect, vi } from 'vitest'
import { render, screen, act, fireEvent } from '@testing-library/react'
import { Profiler, memo, useEffect, useState } from 'react'
import { DndContext, KeyboardSensor, useDraggable, useSensor, useSensors, type CollisionDetection } from '@dnd-kit/core'
import { readFileSync } from 'node:fs'
import { cellOverId } from '../utils/dropForecast'
import BoardCell, { type CellDrag } from '../components/Board/BoardCell'
import type { Column, Swimlane } from '../types'
import type { TrippedLimit } from '../utils/placementLimits'

vi.mock('../components/Card/CardItem', () => ({ default: () => <div /> }))

// BoardCell calls stageSubColumns(column) once per render, so this counts the cell's own renders.
// A Profiler cannot: it also reports commits of any descendant, such as the DropRegistrar leaf
// that is allowed to re-render on every target change (#2955).
const cellRenders: Record<number, number> = {}
vi.mock('../utils/stages', async (orig) => {
  const mod = await orig<typeof import('../utils/stages')>()
  return { ...mod, stageSubColumns: (column: { id: number }) => { cellRenders[column.id] = (cellRenders[column.id] ?? 0) + 1; return mod.stageSubColumns(column as never) } }
})
const clearRenders = () => { for (const k of Object.keys(cellRenders)) delete cellRenders[Number(k)] }

// #2945: a pointer move must not re-render every cell. The cells take the drag as props, so only
// the cell entering and the cell leaving the over state may commit. This proves the props contract
// (a cell commits only when its own dragOverId changes) using the real `cellOverId` filter;
// it starts no drag, so a cell reading useDndContext is guarded by the source test at the bottom.

const base = { uid: 'c', position: 0, color: '#000000', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null }
const lane: Swimlane = { id: 20, uid: 's20', name: 'Payouts', position: 0, color: '#000000', is_collapsed: false, created_at: '', wip_limit: null, weight_limit: null, limit_enforcement: null, limit_column_ids: null, health_status: null, effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null }
const columns: Column[] = [1, 2, 3, 4].map((id) => ({ ...base, id, name: `Col ${id}` }) as Column)
const DRAG: CellDrag = { cardId: 7, height: 40 }
const tripped: TrippedLimit = { scope: 'swimlane', kind: 'wip', mode: 'block', name: 'Payouts', current: 5, limit: 5, cardWeight: 1 }
const noop = vi.fn()
const NO_SELECTION = new Set<number>()
const NO_CARDS: never[] = []

let commits: Record<number, number> = {}
const api = { setOver: (_id: string | null) => {} }
const setOver = (id: string | null) => api.setOver(id)

// A test-only memo wrapper (SwimlaneRow has none; BoardCell is itself memo), so the Profiler fires
// only when the cell itself commits (a Profiler re-renders, and reports, whenever its parent hands
// it a new element). On the real grid that holds only while every BoardCell prop is stable; see
// boardGridRenderCount2955.test.tsx.
const Probe = memo(function Probe({ column, over, forecast }: { column: Column; over: string | null; forecast?: TrippedLimit }) {
  return (
    <Profiler id={String(column.id)} onRender={() => { commits[column.id] = (commits[column.id] ?? 0) + 1 }}>
      <BoardCell
        column={column} swimlane={lane} cards={NO_CARDS} boardId={1} canEdit closeEditorOnEnter={false}
        filteredCardIds={null} selectedCardIds={NO_SELECTION} onToggleCardSelection={noop}
        onCardClick={noop} onCardAdded={noop}
        drag={DRAG} dragOverId={over} forecast={forecast}
      />
    </Profiler>
  )
})

function Harness() {
  const [overId, setOverId] = useState<string | null>(null)
  useEffect(() => { api.setOver = setOverId }, [])
  return (
    <DndContext>
      {columns.map((column) => {
        return <Probe key={column.id} column={column} over={cellOverId(overId, column.id, lane.id)} forecast={column.id === 3 ? tripped : undefined} />
      })}
    </DndContext>
  )
}

// Scope: the tests above prove the props contract with no active drag. The ACTIVE-drag describe at
// the bottom (#2955) runs a real dnd-kit keyboard drag, where every useDroppable would re-render on
// an `over` change, and proves only the entering and leaving cells commit.
describe('BoardCell re-renders during a card drag (#2945)', () => {
  it('re-renders only the cells whose over state changed', async () => {
    commits = {}
    const { act } = await import('@testing-library/react')
    render(<Harness />)
    commits = {}
    // Pointer enters column 1, moves within it (the parent sets the same value), then crosses to 2.
    act(() => setOver('cell:1:20'))
    expect(commits).toEqual({ 1: 1 })
    commits = {}
    act(() => setOver('cell:1:20'))
    act(() => setOver('cell:1:20'))
    expect(commits).toEqual({})
    act(() => setOver('cell:2:20'))
    expect(commits).toEqual({ 1: 1, 2: 1 })
    commits = {}
    act(() => setOver(null))
    expect(commits).toEqual({ 2: 1 })
  })

  it('keeps the drop treatments: the hovered refusing cell shows its verdict, the ambient chip yields', async () => {
    const { act } = await import('@testing-library/react')
    render(<Harness />)
    expect(screen.getAllByTestId('cell-drop-blocked')).toHaveLength(1)
    expect(screen.getByTestId('cell-drop-blocked')).toHaveAttribute('data-forecast', 'ahead')
    act(() => setOver('cell:3:20'))
    expect(screen.getByTestId('cell-drop-blocked')).not.toHaveAttribute('data-forecast')
  })

  it('puts the ambient chip on the cell edge, below the card area (#2947)', () => {
    render(<Harness />)
    const cls = screen.getByTestId('cell-drop-blocked').className
    expect(cls).toContain('-bottom-2')
    expect(cls).not.toContain('top-1')
  })

  it('cellOverId passes only its own cell and sub-columns of it (SwimlaneRow filter)', () => {
    expect(cellOverId('cell:2:20', 2, 20)).toBe('cell:2:20')
    expect(cellOverId('cell:2:20:5', 2, 20)).toBe('cell:2:20:5')
    expect(cellOverId('cell:2:20', 1, 20)).toBeNull()
    expect(cellOverId('cell:2:200', 2, 20)).toBeNull()
    expect(cellOverId('cell:2:21', 2, 20)).toBeNull()
    expect(cellOverId(null, 2, 20)).toBeNull()
  })

  it('never reads the dnd-kit context', () => {
    const src = readFileSync('src/components/Board/BoardCell.tsx', 'utf8')
    expect(src).not.toMatch(/useDndContext\(/)
  })
})

// #2955: a real dnd-kit drag. useDroppable reads a context that carries `over`, so a cell calling it
// directly commits on every target change. The registration lives in a leaf, so only the cells whose
// dragOverId prop changed commit.
describe('BoardCell re-renders during an ACTIVE dnd-kit drag (#2955)', () => {
  const overRef: { id: string | null } = { id: null }
  const collisionDetection: CollisionDetection = () => (overRef.id ? [{ id: overRef.id }] : [])

  function Handle() {
    const { setNodeRef, listeners, attributes } = useDraggable({ id: 'card:7' })
    return <button ref={setNodeRef} {...listeners} {...attributes}>handle</button>
  }

  function ActiveHarness() {
    const [overId, setOverId] = useState<string | null>(null)
    const sensors = useSensors(useSensor(KeyboardSensor))
    return (
      <DndContext sensors={sensors} collisionDetection={collisionDetection} onDragOver={(e) => setOverId(e.over ? String(e.over.id) : null)}>
        <Handle />
        {columns.map((column) => (
          <Probe key={column.id} column={column} over={cellOverId(overId, column.id, lane.id)} forecast={column.id === 3 ? tripped : undefined} />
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

  it('commits only the entering and leaving cells when the target changes', async () => {
    overRef.id = null
    render(<ActiveHarness />)
    const handle = screen.getByText('handle')
    await act(async () => { handle.focus(); fireEvent.keyDown(handle, { code: 'Space', key: ' ' }); await settle() })
    clearRenders()
    await moveOver('cell:1:20')
    expect(cellRenders).toEqual({ 1: 1 })
    clearRenders()
    await moveOver('cell:2:20')
    expect(cellRenders).toEqual({ 1: 1, 2: 1 })
    clearRenders()
    await moveOver('cell:4:20')
    expect(cellRenders).toEqual({ 2: 1, 4: 1 })
    clearRenders()
    await moveOver(null)
    expect(cellRenders).toEqual({ 4: 1 })
  })
})
