import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import client from '../api/client'
import { moveCard } from '../api/cards'
import { moveTargetState } from '../components/Card/cardChildren'
import { childDropForecast, resolveChildDrop } from '../utils/childDrag'
import { computeDropForecast, forecastKey, moveRefusalsFor, type ForecastBoard } from '../utils/dropForecast'
import { forgetOwnMoves, isOwnMoveBack, MOVE_BACK_OFFER_MS, recordOwnMove } from '../utils/ownMoves'
import type { Card, CardMovement, ChildrenViewBoard, Column, Swimlane } from '../types'

// #3651: the server lets a person take back their own last move past every limit, so no client surface may mark
// that cell as refusing, or hold the move back, before the request is sent.

const FULL = 1, DONE = 2, LANE = 10, OTHER_LANE = 11
const card = (over: Partial<Card> = {}) => ({
  id: 7, column: DONE, swimlane: LANE, weight: 2, gates_passed: 0, archived_at: null,
  custom_field_values: [{ field_definition: 5, value: 'Standard' }], ...over,
}) as unknown as Card
const movement = (over: Partial<CardMovement> = {}) => ({
  id: 70, from_column: FULL, from_swimlane: LANE, to_column: DONE, to_swimlane: LANE, notes: '', movement_type: 'move', ...over,
}) as unknown as CardMovement
const leave = (over: Partial<CardMovement> = {}) => recordOwnMove(7, { card: card(), movement: movement(over) })

beforeEach(() => { vi.useFakeTimers(); forgetOwnMoves() })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('isOwnMoveBack', () => {
  it('is the way back of this tab\'s own last move, and nothing else', () => {
    expect(isOwnMoveBack(card(), FULL, LANE)).toBe(false) // nothing recorded
    leave()
    expect(isOwnMoveBack(card(), FULL, LANE, 5)).toBe(true)
    expect(isOwnMoveBack(card({ id: 8 }), FULL, LANE)).toBe(false)
    expect(isOwnMoveBack(card(), FULL, OTHER_LANE)).toBe(false)
    expect(isOwnMoveBack(card(), 3, LANE)).toBe(false)
  })

  it('reads a stored negative weight as 0, as the server does (#3673)', () => {
    recordOwnMove(7, { card: card({ weight: -4 }), movement: movement() })
    expect(isOwnMoveBack(card({ weight: 0 }), FULL, LANE)).toBe(true)
    expect(isOwnMoveBack(card({ weight: 1 }), FULL, LANE)).toBe(false)
  })

  it('is not one once the card has changed place, sub-column, weight or class', () => {
    leave()
    expect(isOwnMoveBack(card({ column: 3 }), FULL, LANE)).toBe(false)
    expect(isOwnMoveBack(card({ swimlane: OTHER_LANE }), FULL, LANE)).toBe(false)
    expect(isOwnMoveBack(card({ gates_passed: 1 }), FULL, LANE)).toBe(false)
    expect(isOwnMoveBack(card({ weight: 3 }), FULL, LANE)).toBe(false)
    expect(isOwnMoveBack(card({ weight: 1 }), FULL, LANE)).toBe(true)
    const relabeled = card({ custom_field_values: [{ field_definition: 5, value: 'Expedite' }] as Card['custom_field_values'] })
    expect(isOwnMoveBack(relabeled, FULL, LANE, 5)).toBe(false)
    expect(isOwnMoveBack(relabeled, FULL, LANE, null)).toBe(true) // no class field, no class
  })

  it('ends before the server\'s 5 minutes do', () => {
    expect(MOVE_BACK_OFFER_MS).toBeLessThan(5 * 60_000)
    leave()
    vi.advanceTimersByTime(MOVE_BACK_OFFER_MS - 1)
    expect(isOwnMoveBack(card(), FULL, LANE)).toBe(true)
    vi.advanceTimersByTime(1)
    expect(isOwnMoveBack(card(), FULL, LANE)).toBe(false)
    recordOwnMove(8, { card: card({ id: 8 }), movement: movement() }) // drops the old one
  })

  it('is spent by a move back that went past a limit; a reorder in the cell changes nothing', () => {
    leave()
    recordOwnMove(7, { card: card(), movement: null })
    expect(isOwnMoveBack(card(), FULL, LANE)).toBe(true)
    recordOwnMove(7, { card: card({ column: FULL }), movement: movement({ from_column: DONE, to_column: FULL, notes: 'Moved back' }) })
    expect(isOwnMoveBack(card({ column: FULL }), DONE, LANE)).toBe(false)
  })

  it('is recorded from the move endpoint\'s own answer, whichever surface sent the move', async () => {
    vi.spyOn(client, 'post').mockResolvedValue({ data: { card: card(), movement: movement() } })
    await moveCard(1, 7, { column_id: DONE, position: 0 })
    expect(isOwnMoveBack(card(), FULL, LANE)).toBe(true)
  })

  it('is dropped when the server refuses the move, not when the request fails', async () => {
    leave()
    const post = vi.spyOn(client, 'post').mockRejectedValueOnce(new Error('offline'))
    await expect(moveCard(1, 7, { column_id: FULL, position: 0 })).rejects.toThrow('offline')
    expect(isOwnMoveBack(card(), FULL, LANE)).toBe(true)
    post.mockRejectedValueOnce({ response: { status: 409 } })
    await expect(moveCard(1, 7, { column_id: FULL, position: 0 })).rejects.toMatchObject({ response: { status: 409 } })
    expect(isOwnMoveBack(card(), FULL, LANE)).toBe(false)
  })
})

describe('the surfaces that forecast a refusal', () => {
  const columns = [{ id: FULL, name: 'Doing', position: 0, wip_limit: 1 }, { id: DONE, name: 'Done', position: 1, wip_limit: null }] as unknown as Column[]
  const lanes = [{ id: LANE, name: 'One' }, { id: OTHER_LANE, name: 'Two' }] as unknown as Swimlane[]
  const board = {
    enforce_wip_limits: true, enforce_wip_hard: true, enforce_weight_limits: false, columns, swimlanes: lanes,
    cards: [card(), card({ id: 8, column: FULL }), card({ id: 9, column: FULL })], custom_field_definitions: [],
  } as unknown as ForecastBoard & { swimlanes: Swimlane[] }

  it('drag and Move lists: the full column is marked, but not for the way back', () => {
    expect(computeDropForecast(board, 7, columns, lanes).has(forecastKey(FULL, LANE))).toBe(true)
    expect(moveRefusalsFor(board, card()).has(FULL)).toBe(true)
    leave()
    const forecast = computeDropForecast(board, 7, columns, lanes)
    expect(forecast.has(forecastKey(FULL, LANE))).toBe(false)
    expect(forecast.has(forecastKey(FULL, OTHER_LANE))).toBe(true)
    expect(moveRefusalsFor(board, card()).has(FULL)).toBe(false)
  })

  it('children: a drag or the Move picker sends the way back instead of refusing it, with no override', () => {
    const full = { id: FULL, name: 'Doing', wip_limit: 1, card_count: 2 }
    const child = { id: 7, title: 'Child', column_id: DONE, swimlane_id: LANE, assignee: null }
    const childBoard = { id: 3, columns: [full, { id: DONE, name: 'Done', wip_limit: null, card_count: 1 }] }
    const mover = { userId: 1 }
    const source = { child, rowId: 1, boardId: 3 } as never
    const drop = (b: object) => resolveChildDrop(source, { rowId: 1, boardId: 3, columnId: FULL }, b as ChildrenViewBoard, mover)
    const hard = { ...childBoard, role: 'member', enforce_wip_hard: true }
    const soft = { ...childBoard, role: 'admin', enforce_wip_limits: true }
    expect(drop(hard).kind).toBe('refused')
    expect(drop(soft)).toMatchObject({ kind: 'move', force: true })
    leave()
    expect(drop(hard)).toMatchObject({ kind: 'move', force: false })
    expect(drop(soft)).toMatchObject({ kind: 'move', force: false })
    expect(childDropForecast(source, hard as unknown as ChildrenViewBoard, mover).size).toBe(0)
    // A caller that cannot say which card it is keeps the limit.
    expect(moveTargetState(full as never, hard, { userId: 1, child: { assignee: null } }).disabled).toBe(true)
  })
})
