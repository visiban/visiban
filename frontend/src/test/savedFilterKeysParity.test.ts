import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { sanitizeLaneFilter, LANE_FILTER_OPS, LANE_BUILTIN_FIELDS, LANE_FILTER_MAX_ID, LANE_FILTER_MAX_ITEMS, LANE_FILTER_MAX_RULES, LANE_FILTER_MAX_STRING, LANE_FILTER_MAX_VALUES } from '../utils/laneFilter'
import { EMPTY_FILTER, type FilterState } from '../components/Board/FilterBar'
import { TRACK_STATES, STAGE_FILTER_MAX_IDS } from '../utils/stageFilter'
import { HEALTH_STATUS_VALUES } from '../constants/healthStatus'
import { NUMBER_FILTER_OPS } from '../utils/numberFilter'
import { CHOICE_FILTER_OPS, DATE_FILTER_OPS, DATE_RELATIVE_PRESETS, MULTI_FILTER_OPS, TEXT_FILTER_OPS } from '../utils/customFieldFilter'
import { PARENT_FILTER_MAX_ID } from '../utils/parentFilter'
import { loadCustomFields } from '../hooks/usePersistedFilters'
import { DIMENSION_FILTER_RESOLUTIONS } from '../utils/dimensionFilter'
import { DUE_RANGE_KEYS, sanitizeDueRange } from '../utils/dueRangeFilter'

// #2213 — the backend pins the same fixture against
// SavedFilterSerializer._STATE_V1_KEYS (test_saved_filters.py), so a
// FilterState key added without teaching the serializer fails CI on one side.
//
// #2205 — FilterState now has an optional key (laneFilter) that EMPTY_FILTER
// leaves out, so the list is pinned through a Record over keyof FilterState:
// adding a key to FilterState without listing it here is a type error, and
// tsc runs in CI.
const FILTER_STATE_KEYS: Record<keyof FilterState, true> = {
  search: true,
  assigneeIds: true,
  labelIds: true,
  priorities: true,
  dueDate: true,
  customFields: true,
  visibleCustomFieldFilterIds: true,
  blockedOnly: true,
  laneFilter: true,
  subColumnIds: true,
  trackStates: true,
  parentFilter: true,
  parentLaneFilter: true,
  plannedFilter: true,
  entryFilter: true,
  dueRange: true,
  cardJoin: true,
  labelJoin: true,
}

describe('FilterState keys parity with backend', () => {
  const fixture = JSON.parse(
    readFileSync(resolve(__dirname, '../../../backend/boards/tests/fixtures/filter_state_keys.json'), 'utf8'),
  ) as { keys: string[]; dimensionFilterResolutions: string[]; dimensionFilterValidEntries: Record<string, unknown>[]; numberFilterOps: string[]; numberFilterValidEntries: Record<string, unknown>[]; cardJoinValues: string[]; dateFilterOps: string[]; dateRelativePresets: string[]; textFilterOps: string[]; choiceFilterOps: string[]; multiFilterOps: string[]; dateFilterValidEntries: Record<string, unknown>[]; textFilterValidEntries: Record<string, unknown>[]; listFilterValidEntries: Record<string, unknown>[]; laneFilterKeys: string[]; trackStates: string[]; stageFilterMaxIds: number; laneBuiltinFields: string[]; healthStatusValues: string[]; laneFilterOps: string[]; laneFilterLimits: { maxItems: number; maxRules: number; maxString: number; maxId: number; maxValues: number } }

  it('every FilterState key matches the shared fixture', () => {
    expect(Object.keys(FILTER_STATE_KEYS).sort()).toEqual([...fixture.keys].sort())
  })

  it('EMPTY_FILTER carries every required key and nothing outside FilterState', () => {
    for (const k of Object.keys(EMPTY_FILTER)) expect(fixture.keys).toContain(k)
    expect(Object.keys(EMPTY_FILTER)).not.toContain('laneFilter')
  })

  it('stage filter enum and bound match the shared fixture (#2367)', () => {
    expect([...TRACK_STATES].sort()).toEqual([...fixture.trackStates].sort())
    expect(STAGE_FILTER_MAX_IDS).toBe(fixture.stageFilterMaxIds)
  })

  it('parent filter id bound matches the shared fixture (#2209)', () => {
    const f = JSON.parse(readFileSync(resolve(__dirname, '../../../backend/boards/tests/fixtures/filter_state_keys.json'), 'utf8')) as { parentFilterMaxId: number }
    expect(PARENT_FILTER_MAX_ID).toBe(f.parentFilterMaxId)
  })

  it('lane filter limits match the shared fixture (#2205)', () => {
    expect({
      maxItems: LANE_FILTER_MAX_ITEMS,
      maxRules: LANE_FILTER_MAX_RULES,
      maxString: LANE_FILTER_MAX_STRING,
      maxId: LANE_FILTER_MAX_ID,
      maxValues: LANE_FILTER_MAX_VALUES,
    }).toEqual(fixture.laneFilterLimits)
  })

  it('lane built-in fields match the shared fixture (#2336)', () => {
    expect(LANE_BUILTIN_FIELDS.map((b) => b.key).sort()).toEqual([...fixture.laneBuiltinFields].sort())
  })

  it('health status values match the backend HealthStatus via the shared fixture', () => {
    expect([...HEALTH_STATUS_VALUES].sort()).toEqual([...fixture.healthStatusValues].sort())
  })

  it('lane rule ops match the server _LANE_OPS via the shared fixture', () => {
    expect([...LANE_FILTER_OPS].sort()).toEqual([...fixture.laneFilterOps].sort())
  })

  it('sanitizeLaneFilter keeps exactly the laneFilter keys in the shared fixture (#2214)', () => {
    const out = sanitizeLaneFilter({ items: [], hideUnmatched: true, bogus: 1 })
    expect(Object.keys(out ?? {}).sort()).toEqual([...fixture.laneFilterKeys].sort())
    expect(out).not.toHaveProperty('bogus')
  })

  // #2357 — the number operator enum and every entry the serializer accepts
  // must survive the client's own load validation.
  it('pins the number filter operators and valid entries', () => {
    expect([...NUMBER_FILTER_OPS].sort()).toEqual([...fixture.numberFilterOps].sort())
    const raw = Object.fromEntries(fixture.numberFilterValidEntries.map((e, i) => [String(i + 1), e]))
    expect(loadCustomFields(raw)).toEqual(raw)
  })

  // #1847 — the date / text / choice / multi-select operator enums and every
  // entry the serializer accepts (legacy shapes included) survive the client's load.
  it('pins the custom-field operator enums and valid entries', () => {
    expect([...DATE_FILTER_OPS].sort()).toEqual(fixture.dateFilterOps)
    expect([...DATE_RELATIVE_PRESETS].sort()).toEqual(fixture.dateRelativePresets)
    expect([...TEXT_FILTER_OPS].sort()).toEqual(fixture.textFilterOps)
    expect([...CHOICE_FILTER_OPS].sort()).toEqual(fixture.choiceFilterOps)
    expect([...MULTI_FILTER_OPS].sort()).toEqual(fixture.multiFilterOps)
    const entries = [...fixture.dateFilterValidEntries, ...fixture.textFilterValidEntries, ...fixture.listFilterValidEntries]
    const raw = Object.fromEntries(entries.map((e, i) => [String(i + 1), e]))
    expect(loadCustomFields(raw)).toEqual(raw)
  })

  // #1309 — the card join enum; the TS union is "and" | "or".
  it('pins the card join values', () => {
    const values: Record<NonNullable<FilterState['cardJoin']>, true> = { and: true, or: true }
    expect(Object.keys(values).sort()).toEqual(fixture.cardJoinValues)
  })

  // #2653 — the dimension Resolution enum and every choice entry the serializer
  // accepts (pre-1.3 {kind, values} included) must survive the client's load.
  it('pins the dimension filter resolutions and valid entries', () => {
    expect([...DIMENSION_FILTER_RESOLUTIONS].sort()).toEqual([...fixture.dimensionFilterResolutions].sort())
    const raw = Object.fromEntries(fixture.dimensionFilterValidEntries.map((e, i) => [String(i + 1), e]))
    expect(loadCustomFields(raw)).toEqual(raw)
  })

  // #2742 — the Custom range keys and every range the serializer accepts must survive the client's load.
  it('pins the due range keys and valid entries', () => {
    const f = JSON.parse(readFileSync(resolve(__dirname, '../../../backend/boards/tests/fixtures/filter_state_keys.json'), 'utf8')) as { dueRangeKeys: string[]; dueRangeValidEntries: Record<string, string>[] }
    expect([...DUE_RANGE_KEYS].sort()).toEqual([...f.dueRangeKeys].sort())
    for (const entry of f.dueRangeValidEntries) expect(sanitizeDueRange(entry)).toEqual(entry)
  })

  it('drops a choice entry with malformed dimension keys', () => {
    const out = loadCustomFields({
      '1': { kind: 'choice', values: [], resolutions: ['satisfied'] },
      '2': { kind: 'choice', values: [], unassigned: 'yes' },
      '3': { kind: 'choice', values: [], stale: 1 },
      '4': { kind: 'choice', values: [], resolutions: 'open' },
      '5': { kind: 'choice', values: [], resolutions: ['open'], stale: true },
    })
    expect(Object.keys(out)).toEqual(['5'])
  })
})
