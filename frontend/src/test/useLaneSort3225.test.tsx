import { describe, it, expect } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useLaneSort } from '../hooks/useLaneSort'
import type { Card, Column, Swimlane } from '../types'

// #3225 — useLaneSort must hand the server numbers to the sort context, or the order silently follows the cards.
const lane = (id: number, name: string) =>
  ({ id, name, position: id, custom_field_values: [], wip_limit: null, limit_column_ids: null, effective_health_status: null }) as unknown as Swimlane
const card = (id: number, swimlane: number) =>
  ({ id, swimlane, column: 1, archived_at: null, weight: 0, custom_field_values: [] }) as unknown as Card
const columns = [{ id: 1, is_done: false }] as unknown as Column[]

describe('useLaneSort server values (#3225)', () => {
  const args = (serverValues?: Map<string, Map<number, number | null>>, serverWholeLane?: Set<string>) => ({
    swimlanes: [lane(1, 'A'), lane(2, 'B')],
    laneFieldDefs: [],
    cardFieldDefs: [],
    isAdmin: true,
    // Cards say A (2) > B (1); the server numbers say B (40) > A (2).
    cards: [card(1, 1), card(2, 1), card(3, 2)],
    columns,
    shownCardIds: null,
    serverValues,
    serverWholeLane,
    searchParams: new URLSearchParams('lsort=card_count'),
    setSearchParams: () => {},
  })

  it('orders by the server numbers, not the loaded cards, and exposes them on ctx', () => {
    const server = new Map([['card_count', new Map([[1, 2], [2, 40]])]])
    const { result } = renderHook(() => useLaneSort(args(server)))
    expect(result.current.sort?.key).toBe('card_count')
    expect(result.current.ordered.map((l) => l.name)).toEqual(['B', 'A'])
    expect(result.current.ctx.serverValues).toBe(server)
  })

  it('forwards serverWholeLane to ctx', () => {
    const whole = new Set(['card_count'])
    const { result } = renderHook(() => useLaneSort(args(undefined, whole)))
    expect(result.current.ctx.serverWholeLane).toBe(whole)
  })

  it('follows the cards while no server values are given', () => {
    const { result } = renderHook(() => useLaneSort(args(undefined)))
    expect(result.current.ordered.map((l) => l.name)).toEqual(['A', 'B'])
  })
})
