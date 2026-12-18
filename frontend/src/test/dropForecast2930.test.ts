import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook } from '@testing-library/react'
import {
  cardPickupSentence, computeDropForecast, drawnForecastAxes, EMPTY_DROP_FORECAST, forecastChipLabel, forecastFullLabel, forecastKey,
  forecastPickupClause, moveRefusalVerdict, moveRefusalsFor, summarizeForecast, type DropForecast, type ForecastBoard,
} from '../utils/dropForecast'
import type { TrippedLimit } from '../utils/placementLimits'
import type { Card, Column, Swimlane } from '../types'

// Drop forecast (#2930): when a card drag starts, every drawn cell that would
// refuse the card is marked, and the keyboard pickup announcement counts them.

const computeSpy = vi.hoisted(() => ({ calls: 0 }))
vi.mock('../utils/dropForecast', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/dropForecast')>()
  return {
    ...actual,
    computeDropForecast: (...args: Parameters<typeof actual.computeDropForecast>) => {
      computeSpy.calls += 1
      return actual.computeDropForecast(...args)
    },
  }
})
// Imported after the mock so the hook sees the counting wrapper.
const { useDropForecast } = await import('../hooks/useDropForecast')

function col(id: number, name: string, overrides: Partial<Column> = {}): Column {
  return { id, uid: `c${id}`, name, position: id, color: '#000000', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null, ...overrides }
}

function lane(id: number, name: string, overrides: Partial<Swimlane> = {}): Swimlane {
  return {
    id, uid: `s${id}`, name, position: id, color: '#000000', is_collapsed: false, created_at: '',
    wip_limit: null, weight_limit: null, limit_enforcement: null, limit_column_ids: null, health_status: null, effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null, ...overrides,
  }
}

let nextId = 100
function card(column: number, swimlane: number, overrides: Partial<Card> = {}): Card {
  nextId += 1
  return {
    id: nextId, uid: `k${nextId}`, column, swimlane, title: 't', description: '', priority: 'medium',
    assignee: null, labels: [], due_date: null, weight: 1, position: 0,
    created_by: { id: 1, username: 'u', display_name: '', avatar_url: '' }, created_at: '', updated_at: '',
    last_moved_at: null, attachment_count: 0, checklist_total: 0, checklist_done: 0, is_stale: false,
    archived_at: null, version: 1, custom_field_values: [], blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    ...overrides,
  }
}

const flags = { enforce_wip_limits: true, enforce_wip_hard: false, enforce_weight_limits: true }

function board(columns: Column[], cards: Card[], extra: Partial<ForecastBoard> = {}): ForecastBoard {
  return { ...flags, columns, cards, custom_field_definitions: [], custom_field_sets: [], ...extra }
}

const t = (mode: 'hard' | 'block', kind: TrippedLimit['kind'] = 'wip', extra: Partial<TrippedLimit> = {}): TrippedLimit =>
  ({ scope: 'column', kind, mode, name: 'Doing', current: 5, limit: 5, cardWeight: 1, ...extra })

describe('computeDropForecast', () => {
  const backlog = col(1, 'Backlog')
  const doing = col(2, 'Doing', { wip_limit: 1 })
  const review = col(3, 'Review', { entry_enforcement: 'block', entry_requirements: [{ uid: 'r1', field_uid: 'missing', field_set_uid: null, operator: 'filled', operand: null, position: 0 }] })
  const qa = col(4, 'QA', { entry_enforcement: 'warn', entry_requirements: [{ uid: 'r2', field_uid: 'missing', field_set_uid: null, operator: 'filled', operand: null, position: 0 }] })
  const shipped = col(5, 'Shipped', { allow_card_creation: false })
  const columns = [backlog, doing, review, qa, shipped]
  const a = lane(10, 'A')
  const b = lane(20, 'B')
  const moving = card(1, 10)
  const cards = [moving, card(2, 20)]

  it('marks blocked cells and leaves warn-mode and open cells out; allow_card_creation is not a drop constraint', () => {
    const map = computeDropForecast(board(columns, cards), moving.id, columns, [a, b])
    // Doing is at its WIP limit (block mode) in both lanes; Review's Block entry refuses.
    expect(map.get(forecastKey(2, 10))?.kind).toBe('wip')
    expect(map.get(forecastKey(2, 10))?.mode).toBe('block')
    expect(map.get(forecastKey(2, 20))?.kind).toBe('wip')
    expect(map.get(forecastKey(3, 10))?.kind).toBe('entry')
    // Warn mode, open cells and a column closed to new cards: nothing.
    expect(map.has(forecastKey(4, 10))).toBe(false)
    expect(map.has(forecastKey(5, 10))).toBe(false)
    expect(map.has(forecastKey(1, 20))).toBe(false)
  })

  it('keeps only the strictest limit, hard first', () => {
    const hardBoard = board(columns, cards, { enforce_wip_hard: true })
    expect(computeDropForecast(hardBoard, moving.id, columns, [a]).get(forecastKey(2, 10))?.mode).toBe('hard')
  })

  it('never marks the card\'s own cell', () => {
    // Its own cell is over a lane limit that would refuse any other card.
    const full = lane(10, 'A', { wip_limit: 1, limit_enforcement: 'hard' })
    const map = computeDropForecast(board(columns, cards), moving.id, [backlog], [full])
    expect(map.has(forecastKey(1, 10))).toBe(false)
    expect(map).toBe(EMPTY_DROP_FORECAST)
  })

  it('covers only the cells passed in: hidden or collapsed ones are not counted', () => {
    const axes = drawnForecastAxes(columns, [a, b], { hiddenColumnIds: new Set([3]), collapsedColumnIds: new Set([2]), collapsedLaneIds: new Set([20]) })
    expect(axes.columns.map((c) => c.id)).toEqual([1, 4, 5])
    expect(axes.lanes.map((l) => l.id)).toEqual([10])
    expect(computeDropForecast(board(columns, cards), moving.id, axes.columns, axes.lanes).size).toBe(0)
  })

  it('fails open to nothing when its input is absent: no card id, or one not on the board', () => {
    expect(computeDropForecast(board(columns, cards), null, columns, [a, b])).toBe(EMPTY_DROP_FORECAST)
    expect(computeDropForecast(board(columns, cards), undefined, columns, [a, b])).toBe(EMPTY_DROP_FORECAST)
    expect(computeDropForecast(board(columns, cards), 999_999, columns, [a, b])).toBe(EMPTY_DROP_FORECAST)
  })
})

describe('useDropForecast', () => {
  beforeEach(() => { computeSpy.calls = 0 })
  const columns = [col(1, 'Backlog'), col(2, 'Doing', { wip_limit: 1 })]
  const lanes = [lane(10, 'A')]
  const moving = card(1, 10)
  const b = board(columns, [moving, card(2, 10)])

  it('computes the map once per drag start for the same board, however often the view re-renders', () => {
    const { result, rerender } = renderHook(({ id }) => useDropForecast(b, id, columns, lanes), { initialProps: { id: moving.id as number | null } })
    const first = result.current
    expect(first.size).toBe(1)
    rerender({ id: moving.id })
    rerender({ id: moving.id })
    expect(computeSpy.calls).toBe(1)
    expect(result.current).toBe(first)
  })

  it('recomputes when the board changes mid-drag, and is the one empty map when idle', () => {
    const { result, rerender } = renderHook(({ board: bd, id }) => useDropForecast(bd, id, columns, lanes), { initialProps: { board: b, id: null as number | null } })
    expect(result.current).toBe(EMPTY_DROP_FORECAST)
    expect(computeSpy.calls).toBe(0)
    rerender({ board: b, id: moving.id })
    rerender({ board: { ...b, cards: [moving] }, id: moving.id })
    expect(computeSpy.calls).toBe(2)
    expect(result.current.size).toBe(0)
    rerender({ board: b, id: null })
    expect(result.current).toBe(EMPTY_DROP_FORECAST)
  })
})

describe('summarizeForecast and the pickup clause', () => {
  const C = [{ id: 1 }, { id: 2 }, { id: 3 }]
  const L = [{ id: 10 }, { id: 20 }]
  const origin = { column: 1, swimlane: 10 }
  const mapOf = (keys: Array<[number, number]>, limit: TrippedLimit = t('block')): DropForecast =>
    new Map(keys.map(([c, l]) => [forecastKey(c, l), limit]))
  const clause = (map: DropForecast, canOverride = false) => forecastPickupClause(summarizeForecast(map, C, L, origin), map, canOverride)

  it('says nothing when nothing refuses: never "0 columns"', () => {
    expect(clause(EMPTY_DROP_FORECAST)).toBe('')
    expect(cardPickupSentence('Fix login', '')).toBe("Card 'Fix login' picked up.")
  })

  it('counts whole columns, singular and plural', () => {
    expect(clause(mapOf([[2, 10], [2, 20]]))).toBe(' 1 column will refuse it.')
    expect(clause(mapOf([[2, 10], [2, 20], [3, 10], [3, 20]]))).toBe(' 2 columns will refuse it.')
    expect(cardPickupSentence('Fix login', clause(mapOf([[2, 10], [2, 20]])))).toBe("Card 'Fix login' picked up. 1 column will refuse it.")
  })

  // #3174: the announcement names every unmet field.
  it('names the one refusing column and every unmet field', () => {
    const review = t('block', 'entry', { name: 'Review', current: 2, limit: 2, fields: ['Design link', 'Estimate'] })
    expect(clause(mapOf([[2, 10], [2, 20]], review))).toBe(' Review will refuse it: needs Design link, Estimate.')
    expect(clause(mapOf([[2, 10], [2, 20]], review), true)).toBe(' Review will refuse it: needs Design link, Estimate. You can override.')
    const both = new Map([...mapOf([[2, 10], [2, 20]], review), ...mapOf([[3, 10], [3, 20]], { ...review, name: 'QA', fields: ['Estimate', 'Owner'] })])
    expect(clause(both)).toBe(' 2 columns will refuse it. Unmet: Design link, Estimate, Owner.')
    expect(cardPickupSentence('Logo lockup', clause(mapOf([[2, 10], [2, 20]], review)))).toBe("Card 'Logo lockup' picked up. Review will refuse it: needs Design link, Estimate.")
  })

  it('the origin cell does not keep its own column or lane from counting', () => {
    // Column 1 is refused everywhere but the card's own cell.
    expect(clause(mapOf([[1, 20]]))).toBe(' 1 column will refuse it.')
    // Lane 10 is refused everywhere but the card's own cell.
    expect(clause(mapOf([[2, 10], [3, 10]]))).toBe(' 1 swimlane will refuse it.')
  })

  it('counts swimlanes, and columns and swimlanes together', () => {
    // Every cell refused but the origin: whole columns cover it, no lane is left to count.
    // The origin column's one other cell is just lane 20, so it is not a third column.
    expect(clause(mapOf([[1, 20], [2, 20], [3, 20], [2, 10], [3, 10]]))).toBe(' 2 columns and 1 swimlane will refuse it.')
    const L3 = [{ id: 10 }, { id: 20 }, { id: 30 }]
    const both = mapOf([[2, 10], [2, 20], [2, 30], [3, 10], [3, 20], [3, 30], [1, 20]])
    expect(forecastPickupClause(summarizeForecast(both, C, L3, origin), both, false)).toBe(' 2 columns and 1 swimlane will refuse it.')
    const map = mapOf([[2, 10], [3, 10], [1, 20], [2, 20], [3, 20]])
    expect(forecastPickupClause(summarizeForecast(map, C, L3, origin), map, false)).toBe(' 2 swimlanes will refuse it.')
  })

  it('a two-lane board reports one refusing lane as 1 swimlane, never also a column', () => {
    expect(clause(mapOf([[1, 20], [2, 20], [3, 20]]))).toBe(' 1 swimlane will refuse it.')
    expect(summarizeForecast(mapOf([[1, 20], [2, 20], [3, 20]]), C, L, origin)).toEqual({ columns: 0, lanes: 1, cells: 0, refusedCellCount: 3 })
  })

  it('a two-lane board reports one refusing column as 1 column', () => {
    expect(clause(mapOf([[2, 10], [2, 20]]))).toBe(' 1 column will refuse it.')
    expect(summarizeForecast(mapOf([[2, 10], [2, 20]]), C, L, origin)).toEqual({ columns: 1, lanes: 0, cells: 0, refusedCellCount: 2 })
  })

  it('any leftover cell switches the whole count to cells', () => {
    expect(clause(mapOf([[2, 10]]))).toBe(' 1 cell will refuse it.')
    expect(clause(mapOf([[2, 10], [2, 20], [3, 20]]))).toBe(' 3 cells will refuse it.')
    expect(summarizeForecast(mapOf([[2, 10], [2, 20], [3, 20]]), C, L, origin)).toEqual({ columns: 1, lanes: 0, cells: 1, refusedCellCount: 3 })
  })

  it('adds "You can override." only for a viewer who can and only when every refusal is a block', () => {
    const blocks = mapOf([[2, 10], [2, 20]])
    expect(clause(blocks, true)).toBe(' 1 column will refuse it. You can override.')
    expect(clause(blocks, false)).toBe(' 1 column will refuse it.')
    const mixed: DropForecast = new Map([[forecastKey(2, 10), t('block')], [forecastKey(2, 20), t('hard')]])
    expect(clause(mixed, true)).toBe(' 1 column will refuse it.')
  })

  describe('one lane (every board template starts with one)', () => {
    const L1 = [{ id: 10 }]
    const one = (map: DropForecast, o: { column: number; swimlane: number } | null, cols: Array<{ id: number }> = C) =>
      forecastPickupClause(summarizeForecast(map, cols, L1, o), map, false)

    it('names columns, never the lone lane, when the other columns refuse', () => {
      expect(one(mapOf([[2, 10], [3, 10]]), origin)).toBe(' 2 columns will refuse it.')
    })

    it('counts every column when there is no origin', () => {
      expect(one(mapOf([[1, 10], [2, 10], [3, 10]]), null)).toBe(' 3 columns will refuse it.')
    })

    it('reads "1 column" whether or not the other column is the only one drawn', () => {
      const two = [{ id: 1 }, { id: 2 }]
      expect(one(mapOf([[2, 10]]), origin, two)).toBe(' 1 column will refuse it.')
    })

    it('adds no clause for a single drawn column and one lane', () => {
      expect(one(EMPTY_DROP_FORECAST, origin, [{ id: 1 }])).toBe('')
    })
  })
})

describe('forecastChipLabel', () => {
  it('is short, numbers only, with the hard glyph for hard', () => {
    expect(forecastChipLabel(t('block'), true)).toBe('WIP 5/5')
    expect(forecastChipLabel(t('hard'), true)).toBe('WIP 5/5')
    expect(forecastChipLabel(t('block', 'weight', { current: 7, limit: 8, cardWeight: 2 }), true)).toBe('Weight 9/8')
    expect(forecastChipLabel(t('block', 'entry', { current: 2, limit: 3 }), true)).toBe('2 unmet, can override')
    expect(forecastChipLabel(t('hard', 'entry', { current: 2, limit: 3 }), true)).toBe('Will refuse: 2 unmet')
  })

  // #3174: the field is named when exactly one requirement is unmet and the name fits.
  it('names the one unmet field, by who may override', () => {
    const one = t('block', 'entry', { current: 1, limit: 2, fields: ['Design link'] })
    expect(forecastChipLabel(one, true)).toBe('Will refuse unless overridden: needs Design link')
    expect(forecastChipLabel(one, false)).toBe('Will refuse: needs Design link')
    expect(forecastChipLabel(t('hard', 'entry', { current: 1, limit: 2, fields: ['Design link'] }), true)).toBe('Will refuse: needs Design link')
    expect(forecastChipLabel(t('block', 'entry', { current: 1, limit: 2, fields: ['A field name far too long for a chip'] }), true)).toBe('1 unmet, can override')
    expect(forecastChipLabel(t('block', 'entry', { current: 2, limit: 2, fields: ['Design link', 'Estimate'] }), false)).toBe('Will refuse: 2 unmet')
  })
})

describe('forecastFullLabel and moveRefusalVerdict (#3174)', () => {
  it('lists every unmet field, or the limit', () => {
    expect(forecastFullLabel(t('block', 'entry', { current: 2, limit: 2, fields: ['Design link', 'Estimate'] }), true)).toBe('Will refuse unless overridden: needs Design link, Estimate · Doing')
    expect(forecastFullLabel(t('hard', 'entry', { current: 2, limit: 2 }), true)).toBe('Will refuse: 2 entry requirements unmet · Doing')
    expect(forecastFullLabel(t('block'), false)).toMatch(/^Will refuse: WIP limit 5\/5/)
    expect(moveRefusalVerdict(t('block'), true)).toBe('Will refuse unless overridden')
    expect(moveRefusalVerdict(t('block'), false)).toBe('Will refuse')
    expect(moveRefusalVerdict(t('hard'), true)).toBe('Will refuse')
  })
})

// Drag-start cost on the nightly-load-test board shape (#2930): ~2.4k cards,
// 10 columns x 8 lanes = 80 cells. Logged for the MR and board-grid.md; the
// bound is loose so a slow CI runner does not flake.
describe('drag-start cost', () => {
  it('computes an 80-cell forecast over 2,400 cards well inside one frame budget', () => {
    const columns = Array.from({ length: 10 }, (_, i) => col(i + 1, `C${i + 1}`, { wip_limit: i % 2 === 0 ? 30 : null, weight_limit: i % 3 === 0 ? 90 : null }))
    const lanes = Array.from({ length: 8 }, (_, i) => lane(100 + i, `L${i}`, { wip_limit: i % 2 === 0 ? 300 : null, weight_limit: 600 }))
    const cards = Array.from({ length: 2400 }, (_, i) => card(columns[i % 10].id, lanes[i % 8].id, { weight: (i % 5) + 1 }))
    const bd = board(columns, cards)
    computeDropForecast(bd, cards[0].id, columns, lanes) // warm up
    const runs = 5
    const start = performance.now()
    let size = 0
    for (let i = 0; i < runs; i++) size = computeDropForecast(bd, cards[i].id, columns, lanes).size
    const ms = (performance.now() - start) / runs
    console.info(`[#2930] computeDropForecast: 2400 cards x 80 cells = ${ms.toFixed(1)} ms per drag start (${size} refusing cells)`)
    expect(size).toBeGreaterThan(0)
    expect(ms).toBeLessThan(500)
  })
})

// #2946: the phone Move submenu marks refused destinations from the same forecast, one lane (the card's own).
describe('moveRefusalsFor (#2946)', () => {
  const backlog = col(1, 'Backlog')
  const doing = col(2, 'Doing', { wip_limit: 1 })
  const review = col(3, 'Review', { entry_enforcement: 'block', entry_requirements: [{ uid: 'r1', field_uid: 'missing', field_set_uid: null, operator: 'filled', operand: null, position: 0 }] })
  const qa = col(4, 'QA', { entry_enforcement: 'warn', entry_requirements: [{ uid: 'r2', field_uid: 'missing', field_set_uid: null, operator: 'filled', operand: null, position: 0 }] })
  const columns = [backlog, doing, review, qa, col(5, 'Done')]
  const a = lane(10, 'A')
  const moving = card(1, 10)
  const full = (cards: Card[]) => ({ ...board(columns, cards), swimlanes: [a] })

  it('lists blocked destinations by column id and leaves warn and open ones out', () => {
    const refusals = moveRefusalsFor(full([moving, card(2, 10)]), moving)
    expect(refusals.get(2)?.kind).toBe('wip')
    expect(refusals.get(3)?.kind).toBe('entry')
    expect(forecastChipLabel(refusals.get(2)!, true)).toBe('WIP 1/1')
    expect(refusals.has(4)).toBe(false)
    expect(refusals.has(5)).toBe(false)
    expect(refusals.has(1)).toBe(false)
  })

  it('shows nothing for an unknown card or lane (fails open)', () => {
    expect(moveRefusalsFor(full([moving, card(2, 10)]), { id: 99999, swimlane: 10 }).size).toBe(0)
    expect(moveRefusalsFor(full([moving, card(2, 10)]), { id: moving.id, swimlane: 404 }).size).toBe(0)
  })
})
