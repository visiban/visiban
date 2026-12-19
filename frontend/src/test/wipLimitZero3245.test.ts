import { describe, expect, it } from 'vitest'
import { activeWipLimit } from '../utils/wipLimit'
import { childColumnRulesLine, columnRulesLine } from '../utils/columnRulesLine'
import { laneLimitState, placementVerdict, type LimitFlags } from '../utils/placementLimits'
import { columnHeadCaption, columnMeterPct, columnOverLimit } from '../utils/childrenMode'
import { columnStatSentence, columnTooltipLines } from '../utils/columnTooltip'
import { moveTargetState } from '../components/Card/cardChildren'
import type { Card, Column, Swimlane } from '../types'

// #3245 (owner ruling 2026-12-18): a stored wip_limit of 0 means NO LIMIT, the same as null. The server
// stores a written 0 as null and never enforces a stored 0 (services/cards.py active_wip_limit), so every
// reader that shows or predicts a WIP limit agrees: no "WIP limit 0", no refusal, no meter.

const HARD: LimitFlags = { enforce_wip_limits: true, enforce_wip_hard: true, enforce_weight_limits: false }

function col(id: number, overrides: Partial<Column> = {}): Column {
  return { id, uid: `c${id}`, name: `C${id}`, position: id, color: '#000000', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null, ...overrides }
}

function lane(overrides: Partial<Swimlane> = {}): Swimlane {
  return {
    id: 1, uid: 's1', name: 'Lane', position: 0, color: '#000000', is_collapsed: false, created_at: '',
    wip_limit: null, weight_limit: null, limit_enforcement: null, limit_column_ids: null, health_status: null, effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null, ...overrides,
  }
}

function card(id: number, column: number): Card {
  return {
    id, uid: `k${id}`, column, swimlane: 1, title: 't', description: '', priority: 'medium',
    assignee: null, labels: [], due_date: null, weight: 1, position: 0,
    created_by: { id: 1, username: 'u', display_name: '', avatar_url: '' }, created_at: '', updated_at: '',
    last_moved_at: null, attachment_count: 0, checklist_total: 0, checklist_done: 0, is_stale: false,
    archived_at: null, version: 1, custom_field_values: [], blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
  } as Card
}

describe('activeWipLimit (#3245)', () => {
  it('reads 0, below 0, null, undefined and NaN as no limit, and a positive limit as itself', () => {
    expect(activeWipLimit(0)).toBeNull()
    expect(activeWipLimit(-2)).toBeNull()
    expect(activeWipLimit(null)).toBeNull()
    expect(activeWipLimit(undefined)).toBeNull()
    expect(activeWipLimit(Number.NaN)).toBeNull()
    expect(activeWipLimit(1)).toBe(1)
    expect(activeWipLimit(5)).toBe(5)
  })
})

describe('every WIP reader treats a limit of 0 as no limit (#3245)', () => {
  it('the Move rules line says nothing about WIP for 0, and still names a real limit', () => {
    const board = { staleness_threshold_days: 0, custom_field_definitions: [] }
    expect(columnRulesLine({ wip_limit: 0, is_done: false, effective_staleness_threshold_days: null }, board)).toBe('No rules')
    expect(columnRulesLine({ wip_limit: 1, is_done: false, effective_staleness_threshold_days: null }, board)).toBe('WIP limit 1')
    const child = { id: 1, name: 'Doing', color: '', is_done: false, wip_limit: 0, card_count: 2 } as never
    expect(childColumnRulesLine(child, [])).toBe('No rules')
  })

  it('the drag forecast never predicts a refusal for a 0 column, even in hard mode', () => {
    const zero = col(2, { wip_limit: 0 })
    const mover = card(10, 1)
    expect(placementVerdict({ flags: HARD, columns: [col(1), zero], cards: [mover, card(11, 2)], card: mover, column: zero, lane: lane() })).toEqual([])
    // Positive control: a limit of 1 with one card in it is refused.
    const one = col(2, { wip_limit: 1 })
    expect(placementVerdict({ flags: HARD, columns: [col(1), one], cards: [mover, card(11, 2)], card: mover, column: one, lane: lane() })).toHaveLength(1)
  })

  it('a swimlane limit of 0 (only from an older row) is no limit for the forecast and the lane line', () => {
    const mover = card(10, 1)
    const target = col(2)
    expect(placementVerdict({ flags: HARD, columns: [col(1), target], cards: [mover, card(11, 2)], card: mover, column: target, lane: { ...lane({ wip_limit: 0 }), id: 2 } })).toEqual([])
    expect(laneLimitState(lane({ wip_limit: 0 }), { count: 3, weight: 3 })).toBeNull()
  })

  it('the Children mode column head shows no limit, no "over" and no meter for 0', () => {
    expect(columnHeadCaption({ is_done: false, card_count: 4, wip_limit: 0 }, 2, 'Delivery', false)).toBe('2 of 4 on Delivery')
    expect(columnOverLimit({ card_count: 4, wip_limit: 0 })).toBe(false)
    expect(columnMeterPct({ card_count: 4, wip_limit: 0 })).toBeNull()
    expect(columnOverLimit({ card_count: 4, wip_limit: 3 })).toBe(true)
  })

  it('the column tooltip and screen-reader sentence show a plain count for 0', () => {
    const stats = { name: 'Doing', cardCount: 2, wipLimit: 0, totalWeight: 0, weightLimit: null }
    expect(columnTooltipLines(stats)).toEqual(['Doing', '2 cards'])
    expect(columnStatSentence(stats)).toBe('2 cards')
  })

  it('the Children Move picker leaves a 0 column open in every WIP mode', () => {
    const c = { id: 1, name: 'Doing', color: '', is_done: false, wip_limit: 0, card_count: 3 } as never
    for (const mode of [{ enforce_wip_hard: true }, { enforce_wip_limits: true }, {}]) {
      expect(moveTargetState(c, { role: 'member', ...mode })).toEqual({ disabled: false, reason: '', force: false })
    }
  })
})

describe('flow-metrics readers treat a stored negative limit as no limit (#3245)', () => {
  it('effectiveLimit and columnsOverLimit ignore 0 and negative limits', async () => {
    const { effectiveLimit } = await import('../components/Board/flowMetrics/flowRowData')
    const { columnsOverLimit } = await import('../components/Board/flowMetrics/flowFormat')
    expect(effectiveLimit(-2, false)).toBeNull()
    expect(effectiveLimit(0, false)).toBeNull()
    expect(effectiveLimit(4, false)).toBe(4)
    expect(effectiveLimit(4, true)).toBeNull()
    const wipAge = { columns: [{ column_uid: 'a', wip_count: 9 }], samples: [] } as never
    expect(columnsOverLimit(wipAge, [{ uid: 'a', wip_limit: -2 }])).toBe(0)
    expect(columnsOverLimit(wipAge, [{ uid: 'a', wip_limit: 0 }])).toBe(0)
    expect(columnsOverLimit(wipAge, [{ uid: 'a', wip_limit: 4 }])).toBe(1)
  })
})
