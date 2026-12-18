import { describe, expect, it, vi } from 'vitest'
import type { Card, Column, ComputedValueDefinition, ComputedValueResult, CustomFieldDefinition, Swimlane, SwimlaneCustomFieldDefinition } from '../types'
import {
  laneSortAccessibleName,
  laneSortBandMeter,
  laneSortBandValue,
  noValueGroupLabel,
  noValueGroupPlacement,
  laneSortValue,
  laneSortOptions,
  laneSortRuleText,
  laneSortSummary,
  newLaneSort,
  parseLaneSortParams,
  serverLaneSortValues,
  wholeLaneSortKeys,
  computedValueSortKey,
  sortLanes,
  writeLaneSortParams,
  type LaneSort,
  type LaneSortContext,
} from '../utils/laneSort'

// #2698 — the lane sort comparator, URL state and summary text.

const lane = (id: number, name: string, extra: Partial<Swimlane> = {}): Swimlane =>
  ({ id, name, position: id, custom_field_values: [], wip_limit: null, limit_column_ids: null, effective_health_status: null, ...extra }) as Swimlane
const val = (field: number, value: string) => ({ field_definition: field, value })
const laneField = (id: number, name: string, field_type: string, extra: Partial<SwimlaneCustomFieldDefinition> = {}) =>
  ({ id, name, field_type, choices: [], is_admin_only: false, ...extra }) as SwimlaneCustomFieldDefinition
const cardField = (id: number, name: string, field_type = 'number') => ({ id, name, field_type }) as CustomFieldDefinition
const card = (id: number, swimlane: number, extra: Partial<Card> = {}) =>
  ({ id, swimlane, column: 1, archived_at: null, weight: 0, custom_field_values: [], ...extra }) as Card
const columns = [{ id: 1, is_done: false }, { id: 2, is_done: true }] as Column[]
const ctx = (cards: Card[] = [], shown: Set<number> | null = null): LaneSortContext => ({ cards, columns, shownCardIds: shown })

const fields = [
  laneField(10, 'Tier', 'text'),
  laneField(11, 'Seats', 'number'),
  laneField(12, 'Renewal', 'date'),
  laneField(13, 'Priority', 'dropdown', { choices: ['Critical', 'High', 'Low'] }),
  laneField(14, 'Regions', 'multi_select', { choices: ['EMEA', 'APAC', 'AMER'] }),
  laneField(15, 'Strategic', 'checkbox'),
  laneField(16, 'Secret', 'text', { is_admin_only: true }),
]
const options = laneSortOptions(fields, [cardField(30, 'Points'), cardField(31, 'Notes', 'text')], true)
const names = (ls: Swimlane[]) => ls.map((l) => l.name)
const by = (key: string, extra: Partial<LaneSort> = {}): LaneSort => ({ ...newLaneSort(key), ...extra })

describe('laneSortOptions (#2698)', () => {
  it('groups Lane, Custom fields and Computed, with Sum only for number card fields', () => {
    expect(options.map((o) => `${o.group}:${o.label}`)).toEqual([
      'Lane:Name', 'Lane:Health',
      'Custom fields:Tier', 'Custom fields:Seats', 'Custom fields:Renewal', 'Custom fields:Priority', 'Custom fields:Regions', 'Custom fields:Strategic', 'Custom fields:Secret',
      'Computed:Card count', 'Computed:WIP usage', 'Computed:Sum of Points',
    ])
  })
  it('leaves out an admin-only field for a member', () => {
    expect(laneSortOptions(fields, [], false).some((o) => o.label === 'Secret')).toBe(false)
  })
  it('labels directions by type', () => {
    const dirs = Object.fromEntries(options.map((o) => [o.label, o.directions]))
    expect(dirs.Name).toEqual(['A → Z', 'Z → A'])
    expect(dirs.Seats).toEqual(['Highest first', 'Lowest first'])
    expect(dirs.Renewal).toEqual(['Newest first', 'Oldest first'])
    expect(dirs.Priority).toEqual(['Critical → Low', 'Low → Critical'])
    expect(dirs.Regions).toEqual(['Option order', 'Reverse option order'])
    expect(dirs.Strategic).toEqual(['Checked first', 'Unchecked first'])
    expect(dirs.Health).toEqual(['Off track → On track', 'On track → Off track'])
    expect(dirs['Card count']).toEqual(['Most first', 'Fewest first'])
    expect(dirs['WIP usage']).toEqual(['Fullest first', 'Emptiest first'])
    expect(dirs['Sum of Points']).toEqual(['Highest first', 'Lowest first'])
  })
})

describe('sortLanes by field type (#2698)', () => {
  it('sorts text naturally, ignoring case and accents', () => {
    const ls = [lane(1, 'Team 10'), lane(2, 'team 2'), lane(3, 'Émile'), lane(4, 'alpha')]
    expect(names(sortLanes(ls, by('name'), options, ctx()).ordered)).toEqual(['alpha', 'Émile', 'team 2', 'Team 10'])
    expect(names(sortLanes(ls, by('name', { reverse: true }), options, ctx()).ordered)).toEqual(['Team 10', 'team 2', 'Émile', 'alpha'])
  })
  it('sorts numbers highest first, dates newest first', () => {
    const ls = [lane(1, 'A', { custom_field_values: [val(11, '5'), val(12, '2026-01-01')] }), lane(2, 'B', { custom_field_values: [val(11, '50'), val(12, '2026-06-01')] })]
    expect(names(sortLanes(ls, by('f:11'), options, ctx()).ordered)).toEqual(['B', 'A'])
    expect(names(sortLanes(ls, by('f:11', { reverse: true }), options, ctx()).ordered)).toEqual(['A', 'B'])
    expect(names(sortLanes(ls, by('f:12'), options, ctx()).ordered)).toEqual(['B', 'A'])
  })
  it('sorts single select in option order and multi-select by its first selected option', () => {
    const ls = [
      lane(1, 'A', { custom_field_values: [val(13, 'Low'), val(14, '["AMER"]')] }),
      lane(2, 'B', { custom_field_values: [val(13, 'Critical'), val(14, '["AMER","APAC"]')] }),
      lane(3, 'C', { custom_field_values: [val(13, 'High'), val(14, '["EMEA"]')] }),
    ]
    expect(names(sortLanes(ls, by('f:13'), options, ctx()).ordered)).toEqual(['B', 'C', 'A'])
    expect(names(sortLanes(ls, by('f:14'), options, ctx()).ordered)).toEqual(['C', 'B', 'A'])
  })
  it('sorts checkbox checked first and health worst first (no status = no value)', () => {
    const ls = [
      lane(1, 'A', { custom_field_values: [val(15, 'false')], effective_health_status: 'on_track' }),
      lane(2, 'B', { custom_field_values: [val(15, 'true')], effective_health_status: null }),
      lane(3, 'C', { effective_health_status: 'off_track' }),
    ]
    expect(names(sortLanes(ls, by('f:15'), options, ctx()).ordered)).toEqual(['B', 'A', 'C'])
    const health = sortLanes(ls, by('health'), options, ctx())
    expect(names(health.ordered)).toEqual(['C', 'A', 'B'])
    expect([...health.noValueIds]).toEqual([2])
  })
  it('counts shown cards for Card count and Sum while a card filter is on; zero cards is 0, not no value', () => {
    const ls = [lane(1, 'A'), lane(2, 'B'), lane(3, 'Empty')]
    const pts = (n: string) => ({ custom_field_values: [val(30, n)] })
    const cards = [card(1, 1, pts('1')), card(2, 1, pts('1')), card(3, 1, pts('1')), card(4, 2, pts('8')), card(5, 2)]
    expect(laneSortBandValue(ls[0], options.find((o) => o.key === 'sum:30'), ctx(cards))).toBe('Points: 3')
    expect(names(sortLanes(ls, by('card_count'), options, ctx(cards)).ordered)).toEqual(['A', 'B', 'Empty'])
    // With a filter showing only B's cards, B outranks A, matching what the band shows.
    const shown = new Set([4, 5])
    expect(names(sortLanes(ls, by('card_count'), options, ctx(cards, shown)).ordered)).toEqual(['B', 'A', 'Empty'])
    const sum = sortLanes(ls, by('sum:30'), options, ctx(cards))
    expect(names(sum.ordered)).toEqual(['B', 'A', 'Empty'])
    expect([...sum.noValueIds]).toEqual([3])
    const opt = options.find((o) => o.key === 'card_count')
    expect(laneSortBandValue(ls[0], opt, ctx(cards))).toBe('3 cards')
    expect(laneSortBandValue(ls[1], opt, ctx(cards, shown))).toBe('2 cards shown')
    expect(laneSortBandValue(ls[2], opt, ctx(cards))).toBe('0 cards')
    expect(laneSortBandValue(ls[0], options.find((o) => o.key === 'name'), ctx(cards))).toBeNull()
  })
  it('sums exactly with strict parsing and no magnitude bound; skips only 1e400 (#3016)', () => {
    const ls = [lane(1, 'A'), lane(2, 'B'), lane(3, 'Empty')]
    const pts = (n: string) => ({ custom_field_values: [val(30, n)] })
    const sumOpt = options.find((o) => o.key === 'sum:30')!
    // 0x10 is not a number; 0.1 + 0.2 is exactly 0.3; 2e15 and a value past
    // 2^53 are summed (floats read 11007199254740996); 1e400 is skipped as before.
    const strict = [
      card(1, 1, pts('0x10')), card(2, 1, pts('0.1')), card(3, 1, pts('0.2')),
      card(4, 2, pts('9007199254740993')), card(5, 2, pts('2e15')), card(6, 2, pts('1e400')), card(7, 2, pts('5')),
    ]
    expect(laneSortValue(ls[0], sumOpt, ctx(strict))).toBe('0.3')
    expect(laneSortValue(ls[1], sumOpt, ctx(strict))).toBe('11007199254740998')
    expect(laneSortValue(ls[2], sumOpt, ctx(strict))).toBeNull()
    expect(laneSortValue(ls[0], sumOpt, ctx([card(1, 1, pts('1e400'))]))).toBeNull()
    expect(laneSortBandValue(ls[1], sumOpt, ctx(strict))).toBe('Points: 11,007,199,254,740,998')
  })

  it('ranks sums past 2^53 exactly: a one-unit difference is not a tie (#3016)', () => {
    const ls = [lane(1, 'Low'), lane(2, 'High')]
    const pts = (n: string) => ({ custom_field_values: [val(30, n)] })
    // As floats both lanes read 9007199254740992 and kept board order.
    const cards = [card(1, 1, pts('9007199254740992')), card(2, 2, pts('9007199254740993'))]
    expect(names(sortLanes(ls, by('sum:30'), options, ctx(cards)).ordered)).toEqual(['High', 'Low'])
    expect(names(sortLanes(ls, by('sum:30', { reverse: true }), options, ctx(cards)).ordered)).toEqual(['Low', 'High'])
  })

  it('shows the band sum en-US for everyone, exact, at most 3 places (#3016)', () => {
    const ls = [lane(1, 'A')]
    const pts = (n: string) => ({ custom_field_values: [val(30, n)] })
    const band = (...v: string[]) => laneSortBandValue(ls[0], options.find((o) => o.key === 'sum:30'), ctx(v.map((x, i) => card(i + 1, 1, pts(x)))))
    // Simulate a German browser: the toLocaleString() this replaced read "3.000" there.
    const spy = vi.spyOn(Number.prototype, 'toLocaleString').mockImplementation(function (this: number) {
      return new Intl.NumberFormat('de-DE').format(this)
    })
    try {
      expect(band('1000', '2000')).toBe('Points: 3,000')
    } finally {
      spy.mockRestore()
    }
    // Floats read 9007199254740992 here: the + 1 was lost.
    expect(band('9007199254740993', '1')).toBe('Points: 9,007,199,254,740,994')
    // At most 3 places, half away from zero, trailing zeros trimmed, as before.
    expect(band('1.23456')).toBe('Points: 1.235')
    expect(band('-1.0005')).toBe('Points: -1.001')
    expect(band('2.50')).toBe('Points: 2.5')
  })

  it('sorts WIP usage on the whole lane, no limit = no value', () => {
    const ls = [lane(1, 'Half', { wip_limit: 4 }), lane(2, 'Full', { wip_limit: 2 }), lane(3, 'None')]
    const cards = [card(1, 1), card(2, 1), card(3, 2), card(4, 2), card(5, 2, { column: 2 })]
    // A card filter does not change WIP usage.
    const r = sortLanes(ls, by('wip'), options, ctx(cards, new Set([1])))
    expect(names(r.ordered)).toEqual(['Full', 'Half', 'None'])
    expect([...r.noValueIds]).toEqual([3])
  })
})

describe('sortLanes rules (#2698)', () => {
  const ls = [
    lane(1, 'One', { custom_field_values: [val(13, 'High')] }),
    lane(2, 'Two'),
    lane(3, 'Three', { custom_field_values: [val(13, 'High')] }),
    lane(4, 'Four', { custom_field_values: [val(13, 'Critical')] }),
    lane(5, 'Five'),
  ]
  it('keeps no-value lanes last in both directions, in board order', () => {
    expect(names(sortLanes(ls, by('f:13'), options, ctx()).ordered)).toEqual(['Four', 'One', 'Three', 'Two', 'Five'])
    expect(names(sortLanes(ls, by('f:13', { reverse: true }), options, ctx()).ordered)).toEqual(['One', 'Three', 'Four', 'Two', 'Five'])
  })
  it('puts no-value lanes first when asked, but below pins', () => {
    expect(names(sortLanes(ls, by('f:13', { emptyFirst: true, pins: [3] }), options, ctx()).ordered)).toEqual(['Three', 'Two', 'Five', 'Four', 'One'])
  })
  it('breaks ties with the tie-breaker in its default direction, then board order', () => {
    expect(names(sortLanes(ls, by('f:13', { thenBy: 'name' }), options, ctx()).ordered)).toEqual(['Four', 'One', 'Three', 'Two', 'Five'])
    expect(names(sortLanes(ls, by('f:13', { thenBy: 'name', reverse: true }), options, ctx()).ordered).slice(0, 2)).toEqual(['One', 'Three'])
    const t = [lane(1, 'B', { custom_field_values: [val(13, 'High')] }), lane(2, 'A', { custom_field_values: [val(13, 'High')] })]
    expect(names(sortLanes(t, by('f:13', { thenBy: 'name' }), options, ctx()).ordered)).toEqual(['A', 'B'])
    expect(names(sortLanes(t, by('f:13'), options, ctx()).ordered)).toEqual(['B', 'A'])
  })
  it('keeps pinned lanes on top in board order, ignoring the sort', () => {
    expect(names(sortLanes(ls, by('f:13', { pins: [5, 2] }), options, ctx()).ordered)).toEqual(['Two', 'Five', 'Four', 'One', 'Three'])
  })
  it('reports a field no lane has a value for', () => {
    const r = sortLanes(ls, by('f:11'), options, ctx())
    expect(r.noValuesYet).toBe(true)
    expect(names(r.ordered)).toEqual(names(ls))
  })
  it('leaves the order alone for an unknown key and never mutates positions', () => {
    const before = ls.map((l) => l.position)
    expect(names(sortLanes(ls, by('f:999'), options, ctx()).ordered)).toEqual(names(ls))
    sortLanes(ls, by('name'), options, ctx())
    expect(ls.map((l) => l.position)).toEqual(before)
  })
})

describe('lane sort URL state (#2698)', () => {
  it('round-trips and never writes defaults', () => {
    expect(writeLaneSortParams(new URLSearchParams('view=board'), by('name')).toString()).toBe('view=board&lsort=name')
    const full = by('f:13', { reverse: true, thenBy: 'name', emptyFirst: true, pins: [3, 1], keepSorted: false })
    const p = writeLaneSortParams(new URLSearchParams(), full)
    expect(parseLaneSortParams(p)).toEqual(full)
    expect(p.get("lsort_then")).toBe("name") // #2727: the shared-link param name is unchanged by the thenBy rename
    expect(writeLaneSortParams(p, null).toString()).toBe('')
  })
  it('ignores unknown and malformed values', () => {
    expect(parseLaneSortParams(new URLSearchParams('lsort=drop table'))).toBeNull()
    expect(parseLaneSortParams(new URLSearchParams('lsort=name&lsort_dir=sideways&lsort_then=name&lsort_empty=x&lsort_pins=1,x,1,2'))).toEqual(
      { ...by('name'), pins: [1, 2] },
    )
  })
})

describe('lane sort summary and accessible name (#2698)', () => {
  it('reads Board order with no sort', () => {
    expect(laneSortSummary(null, options, 0)).toBe('Lanes: Board order')
    expect(laneSortAccessibleName(null, options, 0)).toBe('Lanes: Board order. Change lane order')
  })
  it('uses arrows, A→Z for text, and +N for the extra rules', () => {
    expect(laneSortSummary(by('f:13'), options, 0)).toBe('Lanes: Sorted by Priority ↓')
    expect(laneSortSummary(by('f:13', { reverse: true }), options, 0)).toBe('Lanes: Sorted by Priority ↑')
    expect(laneSortSummary(by('name'), options, 0)).toBe('Lanes: Sorted by Name A→Z')
    expect(laneSortSummary(by('f:13', { thenBy: 'name' }), options, 1)).toBe('Lanes: Sorted by Priority ↓ +2')
    expect(laneSortSummary(by('f:13', { thenBy: 'name', emptyFirst: true }), options, 3)).toBe('Lanes: Sorted by Priority ↓ +3')
    // Name always has a value, so "no value first" is not a rule there.
    expect(laneSortSummary(by('name', { emptyFirst: true }), options, 0)).toBe('Lanes: Sorted by Name A→Z')
  })
  it('spells the full rule, reading → as "to"', () => {
    const s = by('f:13', { thenBy: 'name' })
    expect(laneSortRuleText(s, options, 1)).toBe('Priority, Critical → Low. Then Name, A → Z. 1 lane pinned. Lanes with no value last.')
    expect(laneSortAccessibleName(s, options, 1)).toBe(
      'Lanes: Sorted by Priority, Critical to Low. Then Name, A to Z. 1 lane pinned. Lanes with no value last. Change lane order',
    )
    expect(laneSortRuleText(by('card_count'), options, 2)).toBe('Card count, Most first. 2 lanes pinned.')
  })
})

describe('sorted value on the band, and the no-value group label (#2714)', () => {
  const opt = (key: string) => options.find((o) => o.key === key)!
  const band = (fieldIds: number[] = [], wipShown = false) => ({ fieldIds: new Set(fieldIds), wipShown, fieldDefs: fields })

  it('shows a lane field hidden behind +N once, formatted by its type', () => {
    const l = lane(1, 'A', { custom_field_values: [val(11, '1200'), val(15, 'true')] })
    expect(laneSortBandValue(l, opt('f:11'), ctx(), band())).toBe('Seats: 1200')
    expect(laneSortBandValue(l, opt('f:15'), ctx(), band())).toBe('Strategic: Yes')
  })

  it('shows nothing for a field the band draws, a lane with no value, Name or Health', () => {
    const l = lane(1, 'A', { custom_field_values: [val(11, '5')] })
    expect(laneSortBandValue(l, opt('f:11'), ctx(), band([11]))).toBeNull()
    expect(laneSortBandValue(lane(2, 'B'), opt('f:11'), ctx(), band())).toBeNull()
    expect(laneSortBandValue(l, opt('name'), ctx(), band())).toBeNull()
    expect(laneSortBandValue(l, opt('health'), ctx(), band())).toBeNull()
  })

  it('without band knowledge a field key shows nothing (the pre-#2714 behavior)', () => {
    expect(laneSortBandValue(lane(1, 'A', { custom_field_values: [val(11, '5')] }), opt('f:11'), ctx())).toBeNull()
  })

  it('shows the WIP reading only when the band has no WIP line, and not for a lane with no limit', () => {
    const l = lane(1, 'A', { wip_limit: 2 })
    const cs = ctx([card(1, 1), card(2, 1), card(3, 1)])
    expect(laneSortBandValue(l, opt('wip'), cs, band([], false))).toBe('WIP 3 / 2')
    expect(laneSortBandValue(l, opt('wip'), cs, band([], true))).toBeNull()
    expect(laneSortBandValue(lane(2, 'B'), opt('wip'), cs, band())).toBeNull()
  })

  it('still shows the WIP usage reading on a lane whose band line is the over-weight one', () => {
    // SwimlaneRow reports wipShown only for a violated WIP metric, so an over-weight lane arrives with false.
    const l = lane(1, 'A', { wip_limit: 5 })
    expect(laneSortBandValue(l, opt('wip'), ctx([card(1, 1)]), band([], false))).toBe('WIP 1 / 5')
  })

  it('builds the WIP meter only for a WIP sort and a limited lane', () => {
    const l = lane(1, 'A', { wip_limit: 4 })
    expect(laneSortBandMeter(l, opt('wip'), ctx([card(1, 1)]))).toEqual({ count: 1, limit: 4 })
    expect(laneSortBandMeter(l, opt('card_count'), ctx())).toBeNull()
    expect(laneSortBandMeter(lane(2, 'B'), opt('wip'), ctx())).toBeNull()
    expect(laneSortBandMeter(l, undefined, ctx())).toBeNull()
  })

  it('words the no-value group as "No [field] (N) · shown last / first"', () => {
    expect(noValueGroupLabel(opt('f:13'), 2, false)).toBe('No priority (2) · shown last')
    expect(noValueGroupLabel(opt('f:13'), 1, true)).toBe('No priority (1) · shown first')
  })

  it('uses explicit copy for WIP usage, a Sum and Health, never a lower-cased option label', () => {
    expect(noValueGroupLabel(opt('wip'), 2, false)).toBe('No WIP limit (2) · shown last')
    expect(noValueGroupLabel(opt('sum:30'), 2, false)).toBe('No Points values (2) · shown last')
    expect(noValueGroupLabel(opt('health'), 3, true)).toBe('No health status (3) · shown first')
  })

  it('places the no-value group, skipping pinned lanes, and returns null when it is split or empty', () => {
    expect(noValueGroupPlacement([1, 2, 3, 4], new Set([3, 4]), [], false)).toEqual({ firstIdx: 2, count: 2 })
    expect(noValueGroupPlacement([1, 2, 3, 4], new Set([1, 3, 4]), [1], false)).toEqual({ firstIdx: 2, count: 2 })
    expect(noValueGroupPlacement([3, 4, 1], new Set([3, 4]), [], true)).toEqual({ firstIdx: 0, count: 2 })
    expect(noValueGroupPlacement([9, 3, 4, 1], new Set([3, 4]), [9], true)).toEqual({ firstIdx: 1, count: 2 })
    // A frozen order left lane 2 between group members 1 and 3: no label rather than a wrong one.
    expect(noValueGroupPlacement([1, 2, 3], new Set([1, 3]), [], false)).toBeNull()
    expect(noValueGroupPlacement([1, 2], new Set(), [], false)).toBeNull()
  })

  it('draws no label when a frozen order left the group where the label would be wrong', () => {
    // [A, B, NV1, NV2] and NV2 later gains a value: the lone no-value lane is not last.
    expect(noValueGroupPlacement([1, 2, 3, 4], new Set([3]), [], false)).toBeNull()
    // "Shown first" with a valued lane above the group.
    expect(noValueGroupPlacement([3, 4, 1], new Set([4]), [], true)).toBeNull()
  })

  it('shows a Sum or Card count the band already draws as a swimlane value once, and a collapsed band still shows it', () => {
    const l = lane(1, 'A')
    const cards = [card(1, 1)]
    const drawn = { ...band(), valueKeysShown: new Set(['card_count', 'sum:30']) }
    expect(laneSortBandValue(l, opt('card_count'), ctx(cards), drawn)).toBeNull()
    expect(laneSortBandValue(l, opt('sum:30'), ctx(cards), drawn)).toBeNull()
    const folded = { ...band(), valueKeysShown: new Set<string>() }
    expect(laneSortBandValue(l, opt('card_count'), ctx(cards), folded)).toBe('1 card')
  })

  it('shows the health status word only when the band does not write it (a collapsed band draws the shape)', () => {
    const l = lane(1, 'A', { effective_health_status: 'at_risk' })
    expect(laneSortBandValue(l, opt('health'), ctx(), { ...band(), healthWordShown: true })).toBeNull()
    expect(laneSortBandValue(l, opt('health'), ctx(), { ...band(), healthWordShown: false })).toBe('Health: At risk')
    expect(laneSortBandValue(lane(2, 'B'), opt('health'), ctx(), { ...band(), healthWordShown: false })).toBeNull()
  })

  it('has no group label for a key that always has a value, no lanes without one, or no option', () => {
    expect(noValueGroupLabel(opt('name'), 3, false)).toBeNull()
    expect(noValueGroupLabel(opt('card_count'), 3, false)).toBeNull()
    expect(noValueGroupLabel(opt('f:13'), 0, false)).toBeNull()
    expect(noValueGroupLabel(undefined, 2, false)).toBeNull()
  })
})

// #3225 — a Card count or Sum sort reads the number the band draws (the server's), not the loaded cards.
describe('server computed values in the lane sort (#3225)', () => {
  const def = (id: number, aggregate: string, field: number | null) => ({ id, aggregate, field }) as ComputedValueDefinition
  const result = (id: number, lanes: [number, number | null][]) =>
    ({ id, lanes: lanes.map(([swimlane_id, value]) => ({ swimlane_id, value })) }) as unknown as ComputedValueResult
  const withServer = (cards: Card[], server: LaneSortContext['serverValues']): LaneSortContext => ({ ...ctx(cards), serverValues: server })
  const pts = (v: string) => ({ custom_field_values: [val(30, v)] })

  it('maps only a Sum of a field and a plain Card count to a sort key', () => {
    expect(computedValueSortKey(def(1, 'sum', 30))).toBe('sum:30')
    expect(computedValueSortKey(def(2, 'count', null))).toBe('card_count')
    expect(computedValueSortKey(def(3, 'average', 30))).toBeNull()
    expect(computedValueSortKey(def(4, 'count', 30))).toBeNull()
  })
  it('is undefined while results load, and the first value in band order wins a key', () => {
    expect(serverLaneSortValues([def(1, 'sum', 30)], null)).toBeUndefined()
    const m = serverLaneSortValues([def(1, 'sum', 30), def(2, 'sum', 30), def(3, 'average', 30)], new Map([[1, result(1, [[1, 5]])], [2, result(2, [[1, 99]])], [3, result(3, [[1, 7]])]]))!
    expect([...m.keys()]).toEqual(['sum:30'])
    expect(m.get('sum:30')!.get(1)).toBe(5)
  })
  it('orders a whole-lane Sum by the server number when the loaded cards sum differently', () => {
    const ls = [lane(1, 'A'), lane(2, 'B')]
    // Client sums say A (9) > B (1); the whole-lane server numbers say B (500) > A (20).
    const cards = [card(1, 1, pts('9')), card(2, 2, pts('1'))]
    expect(names(sortLanes(ls, by('sum:30'), options, ctx(cards)).ordered)).toEqual(['A', 'B'])
    const server = serverLaneSortValues([def(1, 'sum', 30)], new Map([[1, result(1, [[1, 20], [2, 500]])]]))
    expect(names(sortLanes(ls, by('sum:30'), options, withServer(cards, server)).ordered)).toEqual(['B', 'A'])
  })
  it('orders Card count by the server number', () => {
    const ls = [lane(1, 'A'), lane(2, 'B')]
    const cards = [card(1, 1), card(2, 1), card(3, 2)]
    const server = serverLaneSortValues([def(1, 'count', null)], new Map([[1, result(1, [[1, 2], [2, 40]])]]))
    expect(names(sortLanes(ls, by('card_count'), options, withServer(cards, server)).ordered)).toEqual(['B', 'A'])
  })
  it('a null server Sum is a no-value lane; a lane the read lacks falls back to its cards', () => {
    const ls = [lane(1, 'A'), lane(2, 'B'), lane(3, 'C')]
    const cards = [card(1, 1, pts('100')), card(2, 3, pts('3'))]
    const server = serverLaneSortValues([def(1, 'sum', 30)], new Map([[1, result(1, [[1, null], [2, 8]])]]))
    const r = sortLanes(ls, by('sum:30'), options, withServer(cards, server))
    expect(names(r.ordered)).toEqual(['B', 'C', 'A'])
    expect([...r.noValueIds]).toEqual([1])
  })
  it('keeps the loaded cards while results are absent', () => {
    const ls = [lane(1, 'A'), lane(2, 'B')]
    const cards = [card(1, 1, pts('9')), card(2, 2, pts('1'))]
    expect(names(sortLanes(ls, by('sum:30'), options, withServer(cards, undefined)).ordered)).toEqual(['A', 'B'])
  })
  it('the first definition in band order claims a key even with no result yet; the cards stand in, never a later definition', () => {
    const ls = [lane(1, 'A'), lane(2, 'B')]
    const cards = [card(1, 1, pts('9')), card(2, 2, pts('1'))]
    const server = serverLaneSortValues([def(1, 'sum', 30), def(2, 'sum', 30)], new Map([[2, result(2, [[1, 1], [2, 500]])]]))!
    expect(server.has('sum:30')).toBe(false)
    expect(names(sortLanes(ls, by('sum:30'), options, withServer(cards, server)).ordered)).toEqual(['A', 'B'])
  })
  it('wholeLaneSortKeys follows the claiming definition only', () => {
    const wl = (id: number, mode: string) => ({ ...def(id, 'count', null), filter_mode: mode }) as ComputedValueDefinition
    expect([...wholeLaneSortKeys([wl(1, 'follow'), wl(2, 'whole_lane')])]).toEqual([])
    expect([...wholeLaneSortKeys([wl(1, 'whole_lane'), wl(2, 'follow')])]).toEqual(['card_count'])
  })
  it('a whole-lane Card count under a card filter reads the whole-lane number with no "shown"; follow mode keeps it', () => {
    const l = lane(1, 'A')
    const o = options.find((x) => x.key === 'card_count')
    const base = { cards: [card(1, 1)], columns, shownCardIds: new Set([1]), serverValues: new Map([['card_count', new Map([[1, 7]])]]) }
    expect(laneSortBandValue(l, o, { ...base, serverWholeLane: new Set(['card_count']) }, { fieldIds: new Set(), wipShown: false, valueKeysShown: new Set() })).toBe('7 cards')
    expect(laneSortBandValue(l, o, base, { fieldIds: new Set(), wipShown: false, valueKeysShown: new Set() })).toBe('7 cards shown')
  })
})
