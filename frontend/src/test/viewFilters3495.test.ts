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
const ROWS: [string, Partial<FilterState>][] = [
  ['search', { search: 'x' }],
  ['assignee', { assigneeIds: [1] }],
  ['labels', { labelIds: [1] }],
  ['priority', { priorities: ['high'] }],
  ['due date', { dueDate: 'overdue' }],
  ['due date', { dueRange: { from: '2026-01-01' } }],
  ['card fields', { customFields: { 1: { kind: 'text', value: 'x' } } as never }],
  ['blocked only', { blockedOnly: true }],
  ['sub-columns', { subColumnIds: [1] }],
  ['track states', { trackStates: ['done'] as never }],
  ['parent', { parentFilter: 'any' as never }],
  ['parent lane', { parentLaneFilter: 3 as never }],
  ['planned', { plannedFilter: 'planned' as never }],
  ['entry requirements', { entryFilter: 'unmet' as never }],
  ['lane filters', { laneFilter: { items: [{ kind: 'rule', field: 'name', op: 'contains', value: 'x' }] } as never }],
]

describe('ignoredFilterNames (#3495)', () => {
  it('is empty with no filter on, in every view', () => {
    for (const view of ['cards', 'children', 'matrix'] as const) expect(ignoredFilterNames(view, input())).toEqual([])
  })

  it('Cards view applies everything', () => {
    expect(ignoredFilterNames('cards', input({ search: 'x' }, { quickFilters: ['stale'], staleColumnName: 'Review' }))).toEqual([])
  })

  it.each(ROWS)('Children view names %s, for every filter the badge counts', (name, filter) => {
    const given = input(filter)
    const names = ignoredFilterNames('children', given)
    expect(names.length).toBe(countActiveFilters(given.filters))
    if (countActiveFilters(given.filters) > 0) expect(names).toEqual([name])
  })

  it('adds the quick filters and the column stale filter in Children and Matrix', () => {
    const given = input({}, { quickFilters: ['overdue', 'stale'], staleColumnName: 'Review (QA)' })
    const expected = ['quick filters (Overdue, Stale)', 'stale cards in Review (QA)']
    expect(ignoredFilterNames('children', given)).toEqual(expected)
    expect(ignoredFilterNames('matrix', given)).toEqual(expected)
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
