/**
 * #3495: the one list of active filters each view will not apply.
 */
import { describe, it, expect } from 'vitest'
import { EMPTY_FILTER, countActiveFilters, type FilterState } from '../components/Board/FilterBar'
import { ignoredFilterNames, isQuickFilterName, shortFilterName, type ViewFilterInput } from '../utils/viewFilters'

const input = (filters: Partial<FilterState> = {}, over: Partial<ViewFilterInput> = {}): ViewFilterInput => ({
  filters: { ...EMPTY_FILTER, ...filters }, defs: [], laneFilterApplied: true, quickFilters: [], staleColumnName: null, ...over,
})

// One case per Filter panel row.
// `matrix`: the name Matrix view gives it, or null where the endpoint applies it.
const BROWSER_ONLY = '(works only in Cards)'
const PARENT_ACCESS = '(depends on which boards you can open)'
const ROWS: [string, Partial<FilterState>, matrix: string | null][] = [
  ['search', { search: 'x' }, null],
  ['assignee', { assigneeIds: [1] }, null],
  ['labels', { labelIds: [1] }, null],
  ['priority', { priorities: ['high'] }, null],
  ['due date', { dueDate: 'overdue' }, null],
  ['due date', { dueRange: { from: '2026-01-01' } }, null],
  ['card fields', { customFields: { 1: { kind: 'text', query: 'x' } } }, 'card fields (this condition works only in Cards)'],
  ['blocked only', { blockedOnly: true }, null],
  ['sub-columns', { subColumnIds: [1] }, `sub-columns ${BROWSER_ONLY}`],
  ['column checks', { trackStates: ['done'] }, `column checks ${BROWSER_ONLY}`],
  ['parent', { parentFilter: 'any' }, `parent ${PARENT_ACCESS}`],
  ['parent', { parentFilter: 'none' }, `parent ${PARENT_ACCESS}`],
  ['parent', { parentFilter: 9 }, `parent ${PARENT_ACCESS}`],
  ['parent lane', { parentLaneFilter: 3 }, `parent lane ${PARENT_ACCESS}`],
  ['planned', { plannedFilter: 'only' }, null],
  ['entry requirements', { entryFilter: 'unmet' }, `entry requirements ${BROWSER_ONLY}`],
  ['lane filters', { laneFilter: { items: [{ kind: 'rule', field: 'builtin:health', op: 'is', values: ['on_track'] }] } as never }, null],
]

describe('ignoredFilterNames (#3495)', () => {
  it('is empty with no filter on, in every view', () => {
    for (const view of ['cards', 'children', 'matrix', 'relations'] as const) expect(ignoredFilterNames(view, input())).toEqual([])
  })

  it('Cards view applies everything', () => {
    expect(ignoredFilterNames('cards', input({ search: 'x' }, { quickFilters: ['stale'], staleColumnName: 'Review' }))).toEqual([])
  })

  it.each(ROWS)('Children view names %s, for every filter the badge counts', (name, filter) => {
    const given = input(filter)
    const names = ignoredFilterNames('children', given)
    // Each row must really be on, or the case proves nothing.
    expect(countActiveFilters(given.filters)).toBe(1)
    expect(names).toEqual([name])
  })

  it.each(ROWS)('Matrix view applies %s or names it with the reason (%j)', (_name, filter, matrix) => {
    expect(ignoredFilterNames('matrix', input(filter))).toEqual(matrix === null ? [] : [matrix])
  })

  it.each(ROWS)('Relations view applies %s (#3550)', (_name, filter) => {
    expect(ignoredFilterNames('relations', input(filter))).toEqual([])
  })

  it('the table has a case for every filter key', () => {
    // Every key of FilterState but the ones that filter nothing alone: the joins and the open-controls list.
    type Key = Exclude<keyof FilterState, 'cardJoin' | 'labelJoin' | 'visibleCustomFieldFilterIds'>
    // A new FilterState key fails tsc here until it is listed, and the assertion until it has a row.
    const keys: Record<Key, true> = {
      search: true, assigneeIds: true, labelIds: true, priorities: true, dueDate: true, dueRange: true, customFields: true,
      blockedOnly: true, subColumnIds: true, trackStates: true, parentFilter: true, parentLaneFilter: true,
      plannedFilter: true, entryFilter: true, laneFilter: true,
    }
    expect([...new Set(ROWS.flatMap(([, f]) => Object.keys(f)))].sort()).toEqual(Object.keys(keys).sort())
  })

  it('adds the quick filters and the column stale filter in Children, Matrix and Relations', () => {
    const given = input({}, { quickFilters: ['overdue', 'stale'], staleColumnName: 'Review (QA)' })
    const expected = ['quick filters (Overdue, Stale)', 'stale cards in Review (QA)']
    expect(ignoredFilterNames('children', given)).toEqual(expected)
    expect(ignoredFilterNames('matrix', given)).toEqual(expected)
    expect(ignoredFilterNames('relations', given)).toEqual(expected)
    expect(expected.every(isQuickFilterName)).toBe(true)
  })

  it('Matrix names only what it cannot apply, with reasons', () => {
    const names = ignoredFilterNames('matrix', input({ search: 'x', subColumnIds: [1] }))
    expect(names).toEqual(['sub-columns (works only in Cards)'])
  })

  it('shortens names for Show as, keeping a column name whole', () => {
    expect(shortFilterName('sub-columns (works only in Cards)')).toBe('sub-columns')
    expect(shortFilterName('quick filters (Stale)')).toBe('quick filters')
    expect(shortFilterName('card fields (this condition works only in Cards)')).toBe('some card field conditions')
    expect(shortFilterName('stale cards in Review (QA)')).toBe('stale cards in Review (QA)')
  })
})
