import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { Profiler, memo, useEffect, useState } from 'react'
import { DndContext } from '@dnd-kit/core'
import { readFileSync } from 'node:fs'
import BoardCell, { type CellDrag } from '../components/Board/BoardCell'
import type { Column, Swimlane } from '../types'
import type { TrippedLimit } from '../utils/placementLimits'

vi.mock('../components/Card/CardItem', () => ({ default: () => <div /> }))

// #2945: a pointer move must not re-render every cell. The cells take the drag as props, so only
// the cell entering and the cell leaving the over state may commit; the real dnd-kit context is
// mounted so a cell that read it (useDndContext) would show up here as an extra commit.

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

// Memoized like SwimlaneRow's cell wrapper, so the Profiler fires only when the cell itself commits
// (a Profiler re-renders, and reports, whenever its parent hands it a new element).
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
        const id = `cell:${column.id}:${lane.id}`
        return <Probe key={column.id} column={column} over={overId === id ? overId : null} forecast={column.id === 3 ? tripped : undefined} />
      })}
    </DndContext>
  )
}

// Scope: this proves the props contract (a cell commits only when its own dragOverId prop changes).
// It does not run an active dnd-kit drag, so it cannot see the per-useDroppable re-render on an `over`
// change; that remainder is tracked in #2955.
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

  it('never reads the dnd-kit context', () => {
    const src = readFileSync('src/components/Board/BoardCell.tsx', 'utf8')
    expect(src).not.toMatch(/useDndContext\(/)
  })
})
