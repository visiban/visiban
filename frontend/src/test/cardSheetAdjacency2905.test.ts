import { describe, it, expect } from 'vitest'
import { adjacentCardIds } from '../utils/cardSheetAdjacency'
import type { Card } from '../types'

// The order Previous / Next (Alt+↑ / Alt+↓) step through (#2905, #2893 § Keys).
const card = (id: number, column: number, swimlane: number | null, position: number, extra: Partial<Card> = {}) =>
  ({ id, column, swimlane, position, archived_at: null, ...extra }) as unknown as Card

const columns = [
  { id: 20, position: 1, sub_columns: [] },
  { id: 10, position: 0, sub_columns: [] },
]
// In the order the board draws them: the util follows the list it is given.
const lanes = [{ id: 1 }, { id: 2 }]

describe('adjacentCardIds (#2905)', () => {
  const cards = [
    card(5, 20, 1, 0),
    card(1, 10, 1, 0),
    card(3, 10, 2, 0),
    card(2, 10, 1, 1),
    card(4, 10, 2, 1, { archived_at: '2026-01-01T00:00:00Z' }),
    card(6, 99, 1, 0), // a column not on the board
  ]

  it('steps through a column top to bottom, lane by lane, then the next column', () => {
    expect(adjacentCardIds(cards, columns, lanes, { id: 1 })).toEqual({ previous: null, next: 2 })
    expect(adjacentCardIds(cards, columns, lanes, { id: 2 })).toEqual({ previous: 1, next: 3 })
    // Archived card 4 is skipped: 3 steps on to the next column.
    expect(adjacentCardIds(cards, columns, lanes, { id: 3 })).toEqual({ previous: 2, next: 5 })
    expect(adjacentCardIds(cards, columns, lanes, { id: 5 })).toEqual({ previous: 3, next: null })
  })

  it('skips cards the filter hides, but the open card always has its neighbors', () => {
    const visible = new Set([1, 5])
    expect(adjacentCardIds(cards, columns, lanes, { id: 1 }, visible)).toEqual({ previous: null, next: 5 })
    expect(adjacentCardIds(cards, columns, lanes, { id: 2 }, visible)).toEqual({ previous: 1, next: 5 })
  })

  it('has no neighbors for a card it cannot place, and copes with no swimlanes', () => {
    expect(adjacentCardIds(cards, columns, lanes, { id: 6 })).toEqual({ previous: null, next: null })
    expect(adjacentCardIds(cards, columns, lanes, { id: 404 })).toEqual({ previous: null, next: null })
    const flat = [card(1, 10, null, 1), card(2, 10, null, 0)]
    expect(adjacentCardIds(flat, columns, undefined, { id: 2 })).toEqual({ previous: null, next: 1 })
  })

  it('follows the lane order it is given (a lane sort) and skips cards in lanes it is not given (hidden lanes)', () => {
    expect(adjacentCardIds(cards, columns, [{ id: 2 }, { id: 1 }], { id: 3 })).toEqual({ previous: null, next: 1 })
    expect(adjacentCardIds(cards, columns, [{ id: 1 }], { id: 2 })).toEqual({ previous: 1, next: 5 })
    // The open card still has neighbors when its own lane is no longer drawn (it leads its column).
    expect(adjacentCardIds(cards, columns, [{ id: 1 }], { id: 3 })).toEqual({ previous: null, next: 1 })
  })

  it('orders a gated stage by sub-column inside a lane', () => {
    const gated = [{ id: 10, position: 0, sub_columns: [{ name: 'Doing' }, { name: 'Done' }] }] as never
    const a = card(1, 10, 1, 0, { gates_passed: 1 } as Partial<Card>)
    const b = card(2, 10, 1, 5, { gates_passed: 0 } as Partial<Card>)
    expect(adjacentCardIds([a, b], gated, lanes, { id: 2 })).toEqual({ previous: null, next: 1 })
  })
})
