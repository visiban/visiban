import { describe, it, expect } from 'vitest'
import { boardCardNavTarget, type BoardCardNavKey } from '../utils/boardCardNav'
import { adjacentCardIds, type CardStepDrawn } from '../utils/cardSheetAdjacency'
import type { Card } from '../types'

// Arrow keys between the cards on the board (#3139).
const card = (id: number, column: number, swimlane: number | null, position: number, extra: Partial<Card> = {}) =>
  ({ id, column, swimlane, position, archived_at: null, ...extra }) as unknown as Card

// Given out of order: the util sorts columns by position.
const columns = [
  { id: 30, position: 2, sub_columns: [] },
  { id: 10, position: 0, sub_columns: [] },
  { id: 20, position: 1, sub_columns: [] },
]
const lanes = [{ id: 1 }, { id: 2 }]
const none: CardStepDrawn = { hiddenColumnIds: new Set(), collapsedColumnIds: new Set(), collapsedLaneIds: new Set(), showSubColumns: true }

//            col 10        col 20     col 30
// lane 1:    1, 2, 3       (empty)    7
// lane 2:    4             5, 6       (empty)
const cards = [
  card(2, 10, 1, 1), card(1, 10, 1, 0), card(3, 10, 1, 2),
  card(4, 10, 2, 0),
  card(5, 20, 2, 0), card(6, 20, 2, 1),
  card(7, 30, 1, 0),
]
const go = (id: number, key: BoardCardNavKey, opts: { visible?: Set<number> | null; drawn?: CardStepDrawn | null; cs?: Card[]; lanesIn?: { id: number }[] | undefined } = {}) =>
  boardCardNavTarget(opts.cs ?? cards, columns, 'lanesIn' in opts ? opts.lanesIn : lanes, { id }, key, opts.visible ?? null, opts.drawn ?? none)

describe('boardCardNavTarget (#3139)', () => {
  it('↑ / ↓ move within the column and cross into the same column of the next lane', () => {
    expect(go(1, 'ArrowDown')).toBe(2)
    expect(go(3, 'ArrowDown')).toBe(4)
    expect(go(4, 'ArrowUp')).toBe(3)
    expect(go(2, 'ArrowUp')).toBe(1)
  })

  it('↑ / ↓ stop at the column ends: never the next column, never a wrap', () => {
    expect(go(1, 'ArrowUp')).toBeNull()
    expect(go(4, 'ArrowDown')).toBeNull()
    expect(go(6, 'ArrowDown')).toBeNull()
    // Down from lane 1 of column 20 has nothing (lane 1 is empty there): 7 is in column 30.
    expect(go(7, 'ArrowDown')).toBeNull()
  })

  it('↑ / ↓ skip an empty cell in a lane between', () => {
    const three = [{ id: 1 }, { id: 2 }, { id: 3 }]
    const cs = [card(1, 10, 1, 0), card(9, 10, 3, 0)]
    expect(go(1, 'ArrowDown', { cs, lanesIn: three })).toBe(9)
    expect(go(9, 'ArrowUp', { cs, lanesIn: three })).toBe(1)
  })

  it('← / → stay in the lane, skip empty cells and keep the row index, clamped', () => {
    expect(go(1, 'ArrowRight')).toBe(7) // column 20 is empty in lane 1
    expect(go(3, 'ArrowRight')).toBe(7) // index 2, clamped to the one card
    expect(go(7, 'ArrowLeft')).toBe(1)
    expect(go(4, 'ArrowRight')).toBe(5)
    expect(go(6, 'ArrowLeft')).toBe(4) // index 1 clamped to 0
  })

  it('← / → stop at the lane edge and never change lanes', () => {
    expect(go(1, 'ArrowLeft')).toBeNull()
    expect(go(7, 'ArrowRight')).toBeNull()
    expect(go(5, 'ArrowRight')).toBeNull() // column 30 is empty in lane 2; lane 1's 7 is not taken
  })

  it('Home / End go to the ends of the cell, and do nothing there', () => {
    expect(go(2, 'Home')).toBe(1)
    expect(go(2, 'End')).toBe(3)
    expect(go(1, 'Home')).toBeNull()
    expect(go(3, 'End')).toBeNull()
  })

  it('skips cards the filter hides and archived cards, but the focused card always counts', () => {
    expect(go(1, 'ArrowDown', { visible: new Set([1, 3, 4]) })).toBe(3)
    expect(go(2, 'ArrowDown', { visible: new Set([1, 4]) })).toBe(4) // 2 itself is hidden but focused
    const cs = cards.map((c) => (c.id === 2 ? { ...c, archived_at: '2026-01-01T00:00:00Z' } : c)) as Card[]
    expect(go(1, 'ArrowDown', { cs })).toBe(3)
  })

  it('skips hidden and collapsed columns and collapsed lanes (lane focus collapses the rest)', () => {
    expect(go(4, 'ArrowRight', { drawn: { ...none, collapsedColumnIds: new Set([20]) } })).toBeNull()
    expect(go(1, 'ArrowRight', { drawn: { ...none, hiddenColumnIds: new Set([30]) } })).toBeNull()
    expect(go(3, 'ArrowDown', { drawn: { ...none, collapsedLaneIds: new Set([2]) } })).toBeNull()
  })

  it('follows the lane order it is given and leaves out lanes it is not given', () => {
    expect(go(4, 'ArrowDown', { lanesIn: [{ id: 2 }, { id: 1 }] })).toBe(1)
    expect(go(3, 'ArrowDown', { lanesIn: [{ id: 1 }] })).toBeNull()
  })

  it('treats each sub-column of a gated stage as its own column while sub-columns show', () => {
    const gated = [{ id: 10, position: 0, sub_columns: [{ name: 'Doing' }, { name: 'Done' }] }, { id: 20, position: 1, sub_columns: [] }] as never
    const cs = [
      card(1, 10, 1, 0, { gates_passed: 0 } as Partial<Card>),
      card(2, 10, 1, 1, { gates_passed: 1 } as Partial<Card>),
      card(3, 10, 1, 2, { gates_passed: 0 } as Partial<Card>),
      card(4, 20, 1, 0),
    ]
    const nav = (id: number, key: BoardCardNavKey, showSubColumns = true) =>
      boardCardNavTarget(cs, gated, lanes, { id }, key, null, { ...none, showSubColumns })
    expect(nav(1, 'ArrowDown')).toBe(3) // stays in sub-column "Doing"
    expect(nav(1, 'ArrowRight')).toBe(2) // "Done" is the next stack
    expect(nav(2, 'ArrowRight')).toBe(4)
    expect(nav(4, 'ArrowLeft')).toBe(2)
    // 'Show sub-columns' off: one flat cell in position order.
    expect(nav(1, 'ArrowDown', false)).toBe(2)
    expect(nav(1, 'ArrowRight', false)).toBe(4)
  })

  it('copes with a board without lanes and with cards that have no lane', () => {
    const flat = [card(1, 10, null, 1), card(2, 10, null, 0), card(3, 20, null, 0)]
    expect(go(2, 'ArrowDown', { cs: flat, lanesIn: undefined })).toBe(1)
    expect(go(2, 'ArrowRight', { cs: flat, lanesIn: undefined })).toBe(3)
    // With lanes, a lane-less card leads its column, as in the card sheet's order.
    const mixed = [card(1, 10, null, 0), card(2, 10, 1, 0)]
    expect(go(1, 'ArrowDown', { cs: mixed })).toBe(2)
  })

  it('in the compact layout (two cards a row) moves by what is on screen', () => {
    //            col 10          col 20
    // lane 1:    11 12           21 22
    //            13 14           23
    //            15
    // lane 2:    16
    const cs = [
      ...[11, 12, 13, 14, 15].map((id, i) => card(id, 10, 1, i)),
      card(16, 10, 2, 0),
      ...[21, 22, 23].map((id, i) => card(id, 20, 1, i)),
    ]
    const nav = (id: number, key: BoardCardNavKey) => boardCardNavTarget(cs, columns, lanes, { id }, key, null, none, 2)
    expect(nav(11, 'ArrowRight')).toBe(12) // the card beside it first
    expect(nav(12, 'ArrowRight')).toBe(21) // then the next column, same row, its left card
    expect(nav(14, 'ArrowRight')).toBe(23)
    expect(nav(15, 'ArrowRight')).toBe(23) // row 2 is past column 20's end: its last card
    expect(nav(21, 'ArrowLeft')).toBe(12) // the right card of the row going left
    expect(nav(12, 'ArrowLeft')).toBe(11)
    expect(nav(11, 'ArrowLeft')).toBeNull()
    expect(nav(11, 'ArrowDown')).toBe(13)
    expect(nav(12, 'ArrowDown')).toBe(14)
    expect(nav(14, 'ArrowDown')).toBe(15) // a short last row below: its last card
    expect(nav(15, 'ArrowDown')).toBe(16) // into the next lane
    expect(nav(13, 'ArrowUp')).toBe(11)
    expect(nav(16, 'ArrowUp')).toBe(15) // the last row of the cell above
    expect(nav(22, 'ArrowDown')).toBe(23)
    expect(nav(11, 'End')).toBe(15)
  })

  it('in the compact layout asks each cell how many sit across, at keypress time (#3317)', () => {
    //            col 10 (3 across)   col 20 (1 across)
    // lane 1:    11 12 13            21
    //            14 15               22
    // lane 2:    16 17
    const cs = [
      ...[11, 12, 13, 14, 15].map((id, i) => card(id, 10, 1, i)),
      card(16, 10, 2, 0), card(17, 10, 2, 1),
      ...[21, 22].map((id, i) => card(id, 20, 1, i)),
    ]
    const asked: number[] = []
    const across = (cell: { column: number; firstCardId: number }) => { asked.push(cell.firstCardId); return cell.column === 10 ? 3 : 1 }
    const nav = (id: number, key: BoardCardNavKey) => boardCardNavTarget(cs, columns, lanes, { id }, key, null, none, across)
    expect(nav(11, 'ArrowRight')).toBe(12)
    expect(nav(13, 'ArrowRight')).toBe(21) // row 0 of a one-across cell
    expect(nav(15, 'ArrowRight')).toBe(22)
    expect(nav(11, 'ArrowDown')).toBe(14)
    expect(nav(13, 'ArrowDown')).toBe(15) // a short last row below: its last card
    expect(nav(15, 'ArrowDown')).toBe(17) // into the next lane, same place in the row
    expect(nav(16, 'ArrowUp')).toBe(14) // the last row of the cell above
    expect(nav(21, 'ArrowLeft')).toBe(13) // the right card of the row going left
    expect(nav(21, 'ArrowDown')).toBe(22)
    expect(asked).toContain(11)
    // A cell that reports nothing counts as one across.
    expect(boardCardNavTarget(cs, columns, lanes, { id: 11 }, 'ArrowDown', null, none, () => 0)).toBe(12)
  })

  it('has no target for a card it cannot place (absent input)', () => {
    expect(go(404, 'ArrowDown')).toBeNull()
    expect(go(1, 'ArrowDown', { drawn: { ...none, collapsedColumnIds: new Set([10]) } })).toBeNull()
    expect(go(1, 'ArrowDown', { cs: [card(1, 99, 1, 0)] })).toBeNull()
  })

  it('reaches exactly the cards the card sheet steps through (same drawn rule)', () => {
    const drawn: CardStepDrawn = { ...none, collapsedColumnIds: new Set([30]) }
    const visible = new Set([1, 3, 4, 5, 6, 7])
    const sheetOrder: number[] = []
    let id: number | null = 1
    while (id != null) { sheetOrder.push(id); id = adjacentCardIds(cards, columns, lanes, { id }, visible, drawn).next }
    // Every card the grid keys reach from card 1, by a flood over all six keys.
    const seen = new Set([1])
    const queue = [1]
    while (queue.length) {
      const at = queue.shift()!
      for (const key of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'] as const) {
        const t = boardCardNavTarget(cards, columns, lanes, { id: at }, key, visible, drawn)
        if (t != null && !seen.has(t)) { seen.add(t); queue.push(t) }
      }
    }
    expect([...seen].sort()).toEqual([...sheetOrder].sort())
  })
})
