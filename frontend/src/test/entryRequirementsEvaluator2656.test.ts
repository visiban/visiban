import { describe, expect, it } from 'vitest'
import cases from './fixtures/entry-requirements-cases.json'
import {
  appliesInLane, boardHasEntryRequirements, cardEntryUnmetCount, conditionMet, entryFaceText, entryHeaderLine,
  entryMode, isFilled, isForwardMove, requirementLaneIds, unmetRequirements,
} from '../utils/entryRequirements'
import type { Column, ColumnEntryRequirement, CustomFieldDefinition, CustomFieldSet, Swimlane } from '../types'

type Case = {
  name: string; expected: 'met' | 'unmet' | 'not_applicable'; operator: string; operand?: string | null
  field_type?: string | null; value?: string | null; choice_resolutions?: Record<string, 'open' | 'satisfied' | 'not_applicable'>
  lane_not_applicable?: boolean; set_values?: [string, string | null][]; set_scope?: string | null
  set_lane_ids?: string[]; lane_id?: string
}

describe('shared case table (#2582): client evaluator matches the server', () => {
  const rows = (cases as unknown as { cases: Case[] }).cases
  it('reads every row (pinned like the server test)', () => {
    expect(rows).toHaveLength(53)
  })
  it.each(rows.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    const lane = c.lane_id ?? 'lane'
    if (!appliesInLane({ set_scope: c.set_scope ?? null, set_lane_ids: c.set_lane_ids ?? [], lane_id: lane })) {
      expect(c.expected).toBe('not_applicable')
      return
    }
    const met = conditionMet({
      operator: c.operator, operand: c.operand ?? null, field_type: c.field_type ?? null, value: c.value ?? null,
      choice_resolutions: c.choice_resolutions ?? {}, lane_not_applicable: c.lane_not_applicable ?? false,
      set_values: c.set_values ?? [],
    })
    expect(met ? 'met' : 'unmet').toBe(c.expected)
  })
})

const def = (over: Partial<CustomFieldDefinition>): CustomFieldDefinition => ({
  id: 1, uid: 'amt', name: 'Amount', field_type: 'number', choices: [], position: 0, show_on_card: true,
  is_required: false, help_text: '', number_prefix: '', number_suffix: '', number_decimals: null, number_style: 'plain' as const, choice_colors: {},
  threshold_direction: '', threshold_warn: null, threshold_alert: null, threshold_warn_days: null,
  threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null,
  threshold_warn_date: null, threshold_alert_date: null, created_at: '', field_set: null, ...over,
})
const set = (over: Partial<CustomFieldSet>): CustomFieldSet => ({
  id: 10, uid: 'deal', name: 'Deal', description: null, position: 0, default_size: 'expanded', scope: 'swimlanes',
  swimlanes: [100], field_ids: [], created_at: '', ...over,
})
const req = (over: Partial<ColumnEntryRequirement>): ColumnEntryRequirement => ({
  uid: 'r1', field_uid: 'amt', field_set_uid: null, operator: 'gt', operand: '50000', position: 0, ...over,
})
const column = (over: Partial<Column> = {}): Column => ({
  id: 2, uid: 'c2', name: 'Proposal', position: 1, color: '', wip_limit: null, weight_limit: null,
  allow_card_creation: true, is_done: false, policy: null, entry_enforcement: 'block',
  entry_requirements: [req({})], ...over,
})
const lane = (id: number, name: string, position = 0): Swimlane => ({ id, name, position, not_applicable_field_ids: [] } as unknown as Swimlane)
const card = (values: Record<number, string>, extra: Record<string, unknown> = {}) => ({
  column: 2, swimlane: 100,
  custom_field_values: Object.entries(values).map(([k, v]) => ({ field_definition: Number(k), value: v })), ...extra,
})

describe('unmetRequirements', () => {
  const ctx = { customFieldDefinitions: [def({})], customFieldSets: [] }

  it('lists an unmet requirement and drops a met one', () => {
    expect(unmetRequirements(card({}), column(), lane(100, 'Ent'), ctx).map((r) => r.uid)).toEqual(['r1'])
    expect(unmetRequirements(card({ 1: '60000' }), column(), lane(100, 'Ent'), ctx)).toEqual([])
  })

  it('evaluates nothing when the column has no mode (switched off with rows kept)', () => {
    expect(unmetRequirements(card({}), column({ entry_enforcement: null }), lane(100, 'Ent'), ctx)).toEqual([])
    expect(entryMode(column({ entry_requirements: [] }))).toBeNull()
    expect(entryMode(column({ entry_enforcement: 'warn' }))).toBe('warn')
  })

  it('follows the field set lane scope: not applied in an unlisted lane', () => {
    const scoped = { customFieldDefinitions: [def({ field_set: 10 })], customFieldSets: [set({})] }
    expect(unmetRequirements(card({}), column(), lane(100, 'Ent'), scoped)).toHaveLength(1)
    expect(unmetRequirements(card({}), column(), lane(200, 'SMB'), scoped)).toHaveLength(0)
    expect(unmetRequirements(card({}), column(), null, scoped)).toHaveLength(0)
    expect(requirementLaneIds(req({}), scoped)).toEqual([100])
    expect(requirementLaneIds(req({}), ctx)).toBeNull()
  })

  it('set_complete reads every field of the set, ignoring checkboxes', () => {
    const defs = [
      def({ id: 1, uid: 'a', field_type: 'text', field_set: 10 }),
      def({ id: 2, uid: 'b', field_type: 'checkbox', field_set: 10 }),
    ]
    const sctx = { customFieldDefinitions: defs, customFieldSets: [set({ scope: 'all', swimlanes: [] })] }
    const col = column({ entry_requirements: [req({ field_uid: null, field_set_uid: 'deal', operator: 'set_complete', operand: null })] })
    expect(unmetRequirements(card({}), col, lane(100, 'Ent'), sctx)).toHaveLength(1)
    expect(unmetRequirements(card({ 1: 'x' }), col, lane(100, 'Ent'), sctx)).toHaveLength(0)
  })

  it('a lane marked not applicable satisfies a dimension requirement', () => {
    const dim = def({ id: 3, uid: 'dim', field_type: 'dropdown', is_dimension: true, choice_resolutions: { Done: 'satisfied' } })
    const col = column({ entry_requirements: [req({ field_uid: 'dim', operator: 'satisfied', operand: null })] })
    const dctx = { customFieldDefinitions: [dim] }
    expect(unmetRequirements(card({}), col, lane(100, 'Ent'), dctx)).toHaveLength(1)
    const na = { ...lane(100, 'Ent'), not_applicable_field_ids: [3] }
    expect(unmetRequirements(card({}), col, na, dctx)).toHaveLength(0)
    expect(unmetRequirements(card({ 3: 'Done' }), col, lane(100, 'Ent'), dctx)).toHaveLength(0)
  })

  it('a requirement whose field is gone from the payload fails closed', () => {
    expect(unmetRequirements(card({}), column({ entry_requirements: [req({ field_uid: 'gone' })] }), lane(100, 'Ent'), ctx)).toHaveLength(1)
  })

  it('cardEntryUnmetCount uses the card\'s own column and lane', () => {
    expect(cardEntryUnmetCount(card({}), [column()], [lane(100, 'Ent')], ctx)).toBe(1)
    expect(cardEntryUnmetCount(card({}, { column: 9 }), [column()], [lane(100, 'Ent')], ctx)).toBe(0)
    expect(cardEntryUnmetCount(card({}), [column({ entry_enforcement: null })], [lane(100, 'Ent')], ctx)).toBe(0)
  })
})

describe('helpers', () => {
  it('isFilled treats blanks and empty arrays as unset', () => {
    expect(isFilled('text', ' ')).toBe(false)
    expect(isFilled('multi_select', '[]')).toBe(false)
    expect(isFilled('multi_select', 'not json')).toBe(false)
    expect(isFilled('number', '0')).toBe(true)
    expect(isFilled('text', undefined)).toBe(false)
  })

  it('numbers use decimal syntax only', () => {
    expect(conditionMet({ operator: 'gt', operand: '0', value: '0x10' })).toBe(false)
    expect(conditionMet({ operator: 'gt', operand: '0', value: ' 1e3 ' })).toBe(true)
    expect(conditionMet({ operator: 'gt', operand: null, value: '5' })).toBe(false)
    expect(conditionMet({ operator: 'min_count', operand: 'x', value: '["a"]' })).toBe(false)
    expect(conditionMet({ operator: 'min_count', operand: '1', value: null })).toBe(false)
  })

  it('compares exactly above 2^53, as the server\'s Decimal does (#3016)', () => {
    // Both strings are the same float: 9007199254740992.
    const low = '9007199254740992'
    const high = '9007199254740993'
    expect(conditionMet({ operator: 'gt', operand: low, value: high })).toBe(true)
    expect(conditionMet({ operator: 'gte', operand: high, value: low })).toBe(false)
    expect(conditionMet({ operator: 'lt', operand: high, value: low })).toBe(true)
    expect(conditionMet({ operator: 'lte', operand: low, value: high })).toBe(false)
  })

  it('isForwardMove: only into a column further right', () => {
    const cols = [{ id: 1, position: 0 }, { id: 2, position: 1 }]
    expect(isForwardMove(cols, 1, cols[1])).toBe(true)
    expect(isForwardMove(cols, 2, cols[0])).toBe(false)
    expect(isForwardMove(cols, 2, cols[1])).toBe(false)
    expect(isForwardMove(cols, 99, cols[1])).toBe(true)
  })

  it('boardHasEntryRequirements needs a mode and rows', () => {
    expect(boardHasEntryRequirements([column({ entry_enforcement: null })])).toBe(false)
    expect(boardHasEntryRequirements([column({ entry_enforcement: null }), column()])).toBe(true)
  })

  it('entryHeaderLine: lane suffix rules', () => {
    const lanes = [lane(100, 'Enterprise', 0), lane(200, 'Mid-market', 1), lane(300, 'SMB', 2), lane(400, 'Gov', 3)]
    const scoped = (ids: number[]) => ({ customFieldDefinitions: [def({ field_set: 10 })], customFieldSets: [set({ swimlanes: ids })] })
    expect(entryHeaderLine(column(), lanes, { customFieldDefinitions: [def({})] })?.text).toBe('Entry: Block')
    expect(entryHeaderLine(column(), lanes, scoped([200, 100]))?.text).toBe('Entry: Block · Enterprise, Mid-market')
    expect(entryHeaderLine(column(), lanes, scoped([100, 200, 300]))?.text).toBe('Entry: Block · 3 lanes')
    expect(entryHeaderLine(column(), lanes, scoped([100, 200, 300, 400]))?.text).toBe('Entry: Block')
    expect(entryHeaderLine(column({ entry_enforcement: 'hard' }), lanes, scoped([]))?.text).toBe('Entry: Hard')
    expect(entryHeaderLine(column({ entry_enforcement: null }), lanes, scoped([]))).toBeNull()
  })

  it('entryFaceText', () => {
    expect(entryFaceText(1, false, false)).toBe('1 requirement unmet')
    expect(entryFaceText(2, false, false)).toBe('2 requirements unmet')
    expect(entryFaceText(2, true, false)).toBe('Overridden · 2 unmet')
    expect(entryFaceText(2, true, true)).toBe('2 unmet')
  })
})

describe('2,000-card board (#2656 perf smoke)', () => {
  // A smoke bound, not a benchmark: it catches an accidental O(n^2) (a per-card
  // index rebuild, a per-card column scan) without flaking on a slow runner.
  it('evaluates 3 requirements on 2,000 cards and filters them well under 200 ms', async () => {
    const { filterCards } = await import('../utils/filterCards')
    const { EMPTY_FILTER } = await import('../components/Board/FilterBar')
    const defs = [
      { id: 1, uid: 'amt', name: 'Amount', field_type: 'number', field_set: null },
      { id: 2, uid: 'own', name: 'Owner', field_type: 'text', field_set: null },
      { id: 3, uid: 'due', name: 'Close', field_type: 'date', field_set: null },
    ] as unknown as CustomFieldDefinition[]
    const reqs: ColumnEntryRequirement[] = [
      { uid: 'r1', field_uid: 'amt', field_set_uid: null, operator: 'gt', operand: '1000', position: 0 },
      { uid: 'r2', field_uid: 'own', field_set_uid: null, operator: 'filled', operand: null, position: 1 },
      { uid: 'r3', field_uid: 'due', field_set_uid: null, operator: 'filled', operand: null, position: 2 },
    ] as unknown as ColumnEntryRequirement[]
    const columns = [{ id: 1, position: 0, entry_enforcement: 'block', entry_requirements: reqs }] as unknown as Column[]
    const lanes = [{ id: 1, not_applicable_field_ids: [] }] as unknown as Swimlane[]
    const cards = Array.from({ length: 2000 }, (_, i) => ({
      id: i + 1, column: 1, swimlane: 1, archived_at: null, title: `Card ${i}`, labels: [], custom_field_values:
        i % 2 === 0 ? [{ field_definition: 1, value: String(i) }] : [{ field_definition: 2, value: 'me' }],
    })) as never[]
    const ctx = { customFieldDefinitions: defs, customFieldSets: [] }

    const t0 = performance.now()
    const byCard = new Map<number, number>()
    for (const c of cards as { id: number }[]) {
      const n = cardEntryUnmetCount(c as never, columns, lanes, ctx)
      if (n > 0) byCard.set(c.id, n)
    }
    const kept = filterCards(cards, { ...EMPTY_FILTER, entryFilter: 'unmet' }, null, undefined, undefined, undefined, undefined, undefined, byCard)
    const elapsed = performance.now() - t0

    expect(byCard.size).toBe(2000)
    expect(kept).toHaveLength(2000)
    expect(elapsed).toBeLessThan(200)
  })
})
