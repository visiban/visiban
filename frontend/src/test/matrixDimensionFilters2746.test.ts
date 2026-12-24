import { describe, it, expect } from 'vitest'
import { matrixDimensionFilters, matrixIgnoredFilterNames, matrixLockedDimensionIds, matrixUnappliedCardFields, setDimensionKeys, toggleDimensionResolution } from '../utils/matrixDimensionFilters'
import { EMPTY_FILTER, type FilterState } from '../components/Board/FilterBar'

const defs = [
  { id: 11, field_type: 'dropdown', is_dimension: true },
  { id: 12, field_type: 'dropdown', is_dimension: true },
  { id: 13, field_type: 'text', is_dimension: false },
] as never

describe('matrix dimension filters (#2746)', () => {
  it('toggles a resolution on the shared entry in display order and drops the key when empty', () => {
    const a = toggleDimensionResolution(EMPTY_FILTER, 11, 'done')
    const b = toggleDimensionResolution(a, 11, 'open')
    expect(b.customFields[11]).toMatchObject({ kind: 'choice', resolutions: ['open', 'done'] })
    const c = toggleDimensionResolution(toggleDimensionResolution(b, 11, 'open'), 11, 'done')
    expect(c.customFields[11]).toEqual({ kind: 'choice', values: [] })
  })

  it('sets only the dimension keys, in display order, and keeps exact choices', () => {
    const f = { ...EMPTY_FILTER, customFields: { 11: { kind: 'choice' as const, values: ['Passed'], resolutions: ['open' as const], stale: true } } }
    expect(setDimensionKeys(f, 11, { resolutions: [], unassigned: false, stale: false }).customFields[11]).toEqual({ kind: 'choice', values: ['Passed'] })
    expect(setDimensionKeys(f, 11, { resolutions: ['done', 'open'], unassigned: false, stale: true }).customFields[11])
      .toEqual({ kind: 'choice', values: ['Passed'], resolutions: ['open', 'done'], stale: true })
    expect(setDimensionKeys(EMPTY_FILTER, 12, { resolutions: [], unassigned: true, stale: false }).customFields[12]).toEqual({ kind: 'choice', values: [], unassigned: true })
    const text = { ...EMPTY_FILTER, customFields: { 13: { kind: 'text' as const, query: 'x' } } }
    expect(setDimensionKeys(text, 13, { resolutions: ['open'], unassigned: false, stale: false })).toBe(text)
  })

  it('locks dimension fields whose entry has exact choices or another operator', () => {
    const cf = {
      11: { kind: 'choice' as const, values: ['Pending'], resolutions: ['done' as const] },
      12: { kind: 'choice' as const, values: [], op: 'not_in' as const, operands: ['x'] },
      13: { kind: 'text' as const, query: 'abc' },
    }
    expect(matrixLockedDimensionIds(cf as never, defs)).toEqual([11, 12])
    expect(matrixLockedDimensionIds({ 11: { kind: 'choice', values: [], resolutions: ['open'] } }, defs)).toEqual([])
    expect(matrixLockedDimensionIds({}, defs)).toEqual([])
  })

  it('names the Entry requirements filter among the filters the matrix ignores', () => {
    expect(matrixIgnoredFilterNames(EMPTY_FILTER, defs)).toEqual([])
    expect(matrixIgnoredFilterNames({ ...EMPTY_FILTER, entryFilter: 'unmet' }, defs)).toEqual(['entry requirements (works only in Cards)'])
    // #3075: blocked only, planned, due date and match any are applied by the endpoint now.
    expect(matrixIgnoredFilterNames({ ...EMPTY_FILTER, blockedOnly: true, plannedFilter: 'only', dueDate: 'overdue', cardJoin: 'or', labelJoin: 'or', assigneeIds: [1], labelIds: [2, 3], entryFilter: 'overridden' }, defs))
      .toEqual(['entry requirements (works only in Cards)'])
  })

  it('names the Needs reassignment assignee value among the filters the matrix ignores (#3203)', () => {
    expect(matrixIgnoredFilterNames({ ...EMPTY_FILTER, assigneeIds: [-2] }, defs)).toEqual(['needs reassignment (works only in Cards)'])
    expect(matrixIgnoredFilterNames({ ...EMPTY_FILTER, assigneeIds: [1, -1] }, defs)).toEqual([])
  })

  it('keeps the filters it cannot apply, each with its reason (#3075)', () => {
    const lanes = { items: [{ kind: 'rule', field: 'builtin:health', op: 'is', values: ['on_track'] }] } as unknown as NonNullable<FilterState['laneFilter']>
    const f: FilterState = { ...EMPTY_FILTER, subColumnIds: [4], trackStates: ['open'], parentFilter: 9, parentLaneFilter: 3, laneFilter: lanes, customFields: { 13: { kind: 'text', query: 'abc' } } }
    expect(matrixIgnoredFilterNames(f, defs)).toEqual([
      'card fields (this condition works only in Cards)', 'sub-columns (works only in Cards)', 'column checks (works only in Cards)',
      'parent (depends on which boards you can open)', 'parent lane (depends on which boards you can open)',
    ])
    expect(matrixIgnoredFilterNames(f, defs, { laneFilterApplied: false })).toContain('lane filter (keeps more than 100 lanes)')
    // "any" is Any parent (has a parent), a real filter; no filter is undefined (#3495).
    for (const parentFilter of ['any', 'none', 9] as const)
      expect(matrixIgnoredFilterNames({ ...EMPTY_FILTER, parentFilter }, defs)).toEqual(['parent (depends on which boards you can open)'])
    expect(matrixIgnoredFilterNames({ ...EMPTY_FILTER, parentFilter: undefined }, defs)).toEqual([])
  })

  it('applies plain dimension keys and leaves exact choices, other operators and other fields unapplied', () => {
    const cf = {
      11: { kind: 'choice' as const, values: [], resolutions: ['open' as const], unassigned: true },
      12: { kind: 'choice' as const, values: ['Pending'], resolutions: ['done' as const] },
      13: { kind: 'text' as const, query: 'abc' },
    }
    expect(matrixDimensionFilters(cf, defs)).toEqual({ 11: { resolutions: ['open'], unassigned: true, stale: false } })
    expect(matrixUnappliedCardFields(cf, defs)).toBe(true)
    expect(matrixUnappliedCardFields({ 11: cf[11] }, defs)).toBe(false)
    expect(matrixUnappliedCardFields({ 11: { kind: 'choice', values: [], op: 'not_in', operands: ['x'], resolutions: ['open'] } }, defs)).toBe(true)
    expect(matrixUnappliedCardFields({}, defs)).toBe(false)
  })
})
