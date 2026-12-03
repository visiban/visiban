import { describe, expect, it } from 'vitest'
import { act, render, renderHook, screen } from '@testing-library/react'
import { EMPTY_FILTER, type FilterState } from '../components/Board/FilterBar'
import FilterResultCount from '../components/Board/FilterResultCount'
import { useAppliedSavedFilter } from '../hooks/useAppliedSavedFilter'
import { filterMatchKey } from '../utils/savedFilterMatch'
import { parseLaneFilterParam, serializeLaneFilterParam, type LaneFilter } from '../utils/laneFilter'
import type { SavedFilter } from '../types'

const f = (patch: Partial<FilterState>): FilterState => ({ ...EMPTY_FILTER, ...patch })
const saved = (id: number, name: string, state: Partial<FilterState>): SavedFilter => ({ id, name, state_json: state as Record<string, unknown>, state_version: 1, created_at: '' })
const toFilters = (s: SavedFilter) => f(s.state_json as Partial<FilterState>)

describe('filterMatchKey (#2706)', () => {
  it('ignores field order, selection order, empty values and which controls the bar shows', () => {
    const a = f({ assigneeIds: [1, 2], priorities: ['high'] })
    const b: FilterState = {
      visibleCustomFieldFilterIds: [4], priorities: ['high'], assigneeIds: [2, 1], labelIds: [], search: '', dueDate: null,
      blockedOnly: false, subColumnIds: [], customFields: { 4: { kind: 'text', query: '' }, 5: { kind: 'number', equals: '' } },
    }
    expect(filterMatchKey(a)).toBe(filterMatchKey(b))
  })

  it('tells different values apart, including a parent lane of 0 and an active card field', () => {
    expect(filterMatchKey(f({ priorities: ['high'] }))).not.toBe(filterMatchKey(f({ priorities: ['low'] })))
    expect(filterMatchKey(f({ parentLaneFilter: 0 }))).not.toBe(filterMatchKey(f({})))
    expect(filterMatchKey(f({ customFields: { 4: { kind: 'text', query: 'x' } } }))).not.toBe(filterMatchKey(f({})))
  })

  it('keeps the order of lane filter rules and compares them by content', () => {
    const rules = (a: string, b: string) => f({ laneFilter: { items: [{ kind: 'rule', field: 1, op: 'is', value: a }, { kind: 'rule', field: 2, op: 'is', value: b }] } as never })
    expect(filterMatchKey(rules('a', 'b'))).toBe(filterMatchKey(rules('a', 'b')))
    expect(filterMatchKey(rules('a', 'b'))).not.toBe(filterMatchKey(rules('b', 'a')))
  })

  it('matches a lane preset after the URL codec has renumbered its rule and group ids', () => {
    const preset: LaneFilter = { items: [
      { kind: 'rule', id: 7, join: 'and', field: 1, op: 'is', value: 'a' },
      { kind: 'group', id: 12, join: 'or', rules: [
        { kind: 'rule', id: 4, join: 'and', field: 'name', op: 'contains', value: 'x' },
        { kind: 'rule', id: 9, join: 'or', field: 2, op: 'is', value: 'b' },
      ] },
    ] }
    const fromUrl = parseLaneFilterParam(serializeLaneFilterParam(preset))!
    expect(fromUrl.items.map((i) => i.id)).not.toEqual(preset.items.map((i) => i.id))
    expect(filterMatchKey(f({ laneFilter: fromUrl }))).toBe(filterMatchKey(f({ laneFilter: preset })))
  })
})

describe('useAppliedSavedFilter (#2706)', () => {
  const mine = saved(1, 'My open deals', { priorities: ['high'] })
  const twin = saved(2, 'Hot', { priorities: ['high'] })
  const setup = (initial: FilterState, list = [mine]) => renderHook(
    ({ filters, list: l }) => useAppliedSavedFilter(filters, l, toFilters),
    { initialProps: { filters: initial, list } },
  )

  it('names the preset only on an exact match, and marks it changed only after one', () => {
    const { result, rerender } = setup(f({ priorities: ['low'] }))
    expect(result.current.display).toBeNull()
    rerender({ filters: f({ priorities: ['high'] }), list: [mine] })
    expect(result.current.display).toEqual({ name: 'My open deals', changed: false })
    expect(result.current.activeFilterId).toBe(1)
    rerender({ filters: f({ priorities: ['high'], blockedOnly: true }), list: [mine] })
    expect(result.current.display).toEqual({ name: 'My open deals', changed: true })
    expect(result.current.activeFilterId).toBeNull()
    rerender({ filters: f({ priorities: ['high'] }), list: [mine] })
    expect(result.current.display).toEqual({ name: 'My open deals', changed: false })
  })

  it('forgets the preset once no filter is left, or when it is deleted', () => {
    const { result, rerender } = setup(f({ priorities: ['high'] }))
    rerender({ filters: f({}), list: [mine] })
    expect(result.current.display).toBeNull()
    rerender({ filters: f({ priorities: ['low'] }), list: [mine] })
    expect(result.current.display).toBeNull()
    rerender({ filters: f({ priorities: ['high'] }), list: [mine] })
    rerender({ filters: f({ priorities: ['low'] }), list: [] })
    expect(result.current.display).toBeNull()
  })

  it('keeps the picked name when two presets hold the same filters', () => {
    const { result } = setup(f({ priorities: ['high'] }), [mine, twin])
    expect(result.current.display?.name).toBe('My open deals')
    act(() => result.current.setAppliedId(2))
    expect(result.current.display?.name).toBe('Hot')
  })
})

describe('FilterResultCount (#2706)', () => {
  const count = { shown: 24, total: 61 }

  it('reads the count alone with no preset', () => {
    render(<FilterResultCount resultCount={count} />)
    expect(screen.getByTestId('filters-result-count')).toHaveTextContent('24 of 61 cards')
    expect(screen.queryByRole('group')).toBeNull()
    expect(screen.queryByTestId('applied-filter-name')).toBeNull()
  })

  it('names the preset before the count, without a dot while unchanged', () => {
    render(<FilterResultCount resultCount={count} preset={{ name: 'My open deals', changed: false }} />)
    const group = screen.getByRole('group', { name: 'Saved filter My open deals, 24 of 61 cards' })
    expect(group).toHaveTextContent('My open deals·24 of 61 cards')
    expect(screen.queryByTestId('applied-filter-changed')).toBeNull()
    // The name gives way before the count does.
    expect(screen.getByTestId('applied-filter-name').className).toContain('truncate')
    expect(screen.getByText('24 of 61 cards').className).toContain('shrink-0')
  })

  it('names the preset without a count or separator when no card count applies', () => {
    const { rerender } = render(<FilterResultCount resultCount={null} preset={{ name: 'EMEA lanes', changed: false }} />)
    expect(screen.getByRole('group', { name: 'Saved filter EMEA lanes' }).textContent).toBe('EMEA lanes')
    rerender(<FilterResultCount resultCount={null} />)
    expect(screen.queryByTestId('filters-result-count')).toBeNull()
  })

  it('adds a focusable "Changed since saved" dot and says so in the accessible name', () => {
    render(<FilterResultCount resultCount={count} preset={{ name: 'My open deals', changed: true }} />)
    expect(screen.getByRole('group', { name: 'Saved filter My open deals, changed since saved, 24 of 61 cards' })).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Changed since saved' })).toHaveAttribute('tabindex', '0')
  })
})
