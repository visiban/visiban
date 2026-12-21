import { describe, expect, it, vi } from 'vitest'
import { act, render, renderHook, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { EMPTY_FILTER, type FilterState } from '../components/Board/FilterBar'
import YourViewIndicator, { LinkedViewAnnouncer } from '../components/Board/YourViewIndicator'
import { useFilterUndo, type BoardViewParams } from '../hooks/useFilterUndo'
import type { LaneFilter } from '../utils/laneFilter'
import { laneSortOptions, laneSortPhrase, newLaneSort, type LaneSort } from '../utils/laneSort'
import { describeBoardView, linkedView } from '../utils/boardViewDiff'
import type { SwimlaneCustomFieldDefinition } from '../types'

// #2711 — one "Your view" line for every reason this viewer's board differs from the shared one.

const def = (id: number, name: string, field_type: string, choices: string[] = []) =>
  ({ id, name, field_type, choices, is_admin_only: false }) as unknown as SwimlaneCustomFieldDefinition
const sortOptions = laneSortOptions([def(1, 'Seats total', 'number'), def(2, 'Region', 'text'), def(3, 'Tier', 'dropdown', ['Gold', 'Tin']), def(4, 'Renewal', 'date')], [], false)
const seats = newLaneSort('f:1')
const rule = (id: number, value: string | null = 'a') => ({ kind: 'rule' as const, id, join: 'and' as const, field: 2, op: 'is' as const, value })
const lanes = (...values: (string | null)[]) => ({ items: values.map((v, i) => rule(i + 1, v)) }) as unknown as LaneFilter
const f = (patch: Partial<FilterState>): FilterState => ({ ...EMPTY_FILTER, ...patch })
const two = f({ labelIds: [5], blockedOnly: true })
type Input = Parameters<typeof describeBoardView>[0]
const view = (patch: Partial<Input> = {}) => describeBoardView({ sort: null, sortOptions, filters: EMPTY_FILTER, quickFilters: [], ...patch })
const text = (patch: Partial<Input>) => view(patch)?.reasons.map((r) => r.text).join(' · ')

describe('describeBoardView (#2711)', () => {
  it('is null when nothing differs, and for things Clear leaves alone', () => {
    expect(view()).toBeNull()
    expect(view({ filters: f({ laneFilter: { items: [], hideUnmatched: true } }) })).toBeNull()
    // An unfinished lane rule filters nothing; "Match any" alone is not a filter; a count is not a reason.
    expect(view({ filters: f({ laneFilter: lanes('') }) })).toBeNull()
    expect(view({ filters: f({ cardJoin: 'or' }), phoneCount: { shown: 1, total: 2 } })).toBeNull()
    // A preset name with no filter left names nothing.
    expect(view({ savedFilter: { name: 'Mine', changed: false } })).toBeNull()
    // A sort on a field this board does not offer is not in effect.
    expect(view({ sort: newLaneSort('f:99') })).toBeNull()
  })

  it.each<[string, Partial<Input>, string, string, string, string]>([
    ['sort', { sort: seats }, 'sorted by Seats total, high to low', 'Clear sort', 'Sort cleared', 'lanes'],
    ['frozen sort', { sort: seats, frozenTime: '14:02' }, 'sorted by Seats total, high to low, order from 14:02', 'Clear sort', 'Sort cleared', 'lanes'],
    ['one filter', { filters: f({ labelIds: [5] }) }, '1 filter', 'Clear filters', '1 filter cleared', 'filters'],
    ['two filters', { filters: two }, '2 filters', 'Clear filters', '2 filters cleared', 'filters'],
    ['lane rules', { filters: f({ laneFilter: lanes('a', 'b', '') }) }, '2 lane rules', 'Clear filters', '2 filters cleared', 'filters'],
    ['one quick filter', { quickFilters: ['overdue'] }, 'Overdue', 'Clear filters', '1 filter cleared', 'filters'],
    ['two quick filters', { quickFilters: ['overdue', 'due_soon'] }, 'Overdue, Due soon', 'Clear filters', '2 filters cleared', 'filters'],
    ['three quick filters', { quickFilters: ['overdue', 'stale', 'due_soon'] }, '3 quick filters', 'Clear filters', '3 filters cleared', 'filters'],
    ['stale chip', { staleColumnName: 'Review' }, 'Stale in Review', 'Clear filters', '1 filter cleared', 'filters'],
    ['saved filter', { filters: two, savedFilter: { name: 'My open deals', changed: false } }, 'My open deals', 'Clear filters', '2 filters cleared', 'filters'],
    ['changed saved filter', { filters: two, savedFilter: { name: 'My open deals', changed: true } }, 'My open deals (changed)', 'Clear filters', '2 filters cleared', 'filters'],
    ['sort and filters', { sort: seats, filters: { ...two, laneFilter: lanes('a') } }, 'sorted by Seats total, high to low · 2 filters · 1 lane rule', 'Clear sort and filters', 'Sort and filters cleared', 'filters'],
    ['phone count last', { filters: two, quickFilters: ['stale'], staleColumnName: 'Review', phoneCount: { shown: 24, total: 61 } }, '2 filters · Stale · Stale in Review · 24 of 61 cards', 'Clear filters', '4 filters cleared', 'filters'],
    ['phone count of one', { filters: two, phoneCount: { shown: 1, total: 1 } }, '2 filters · 1 of 1 card', 'Clear filters', '2 filters cleared', 'filters'],
    ['no phone count without card filters', { quickFilters: ['stale'], phoneCount: { shown: 1, total: 9 } }, 'Stale', 'Clear filters', '1 filter cleared', 'filters'],
  ])('%s', (_name, input, reasons, clearLabel, undoMessage, focusTarget) => {
    expect(text(input)).toBe(reasons)
    expect(view(input)).toMatchObject({ clearLabel, undoMessage, focusTarget, fromLink: false })
  })

  it('writes the sort direction in words, never an arrow', () => {
    const phrase = (sort: LaneSort) => laneSortPhrase(sort, sortOptions)
    expect(phrase({ ...seats, reverse: true })).toBe('Seats total, low to high')
    expect(phrase(newLaneSort('f:2'))).toBe('Region, A to Z')
    expect(phrase({ ...newLaneSort('f:3'), reverse: true })).toBe('Tier, Tin to Gold')
    expect(phrase({ ...newLaneSort('f:4'), thenBy: 'name', pins: [3] })).toBe('Renewal, newest first +2')
  })
})

describe('linkedView (#2711)', () => {
  const at = (query: string, location = { key: 'default' } as { key?: string; state?: unknown }) => linkedView(new URLSearchParams(query), location)
  const none = { sort: false, filters: false, quick: false }

  it('reads a fresh link, and a sign-in that returned to one', () => {
    expect(at('lsort=f:1')).toEqual({ ...none, sort: true })
    expect(at('f_labels=5&show=overdue')).toEqual({ ...none, filters: true, quick: true })
    expect(at('lsort=f:1', { key: 'k3', state: { openedFromLink: true } })).toEqual({ ...none, sort: true })
  })

  it('is not a link after an edit, on a move inside the app, or for params that are not a view', () => {
    expect(at('lsort=f:1', { key: 'k3', state: null })).toEqual(none)
    expect(at('lsort=f:1', {})).toEqual(none)
    expect(at('f_join=or&f_label_join=or&show=children&card=3&focus=2')).toEqual(none)
  })

  it('a link says so only through a reason it carried, never through filters stored in this browser', () => {
    const linked = at('lsort=f:99')
    expect(view({ filters: two, linked })?.fromLink).toBe(false)
    expect(view({ sort: seats, filters: two, linked })).toMatchObject({
      fromLink: true,
      srText: 'Opened from a link. Your view differs from the shared board: sorted by Seats total, high to low, 2 filters.',
    })
    expect(view({ filters: f({ laneFilter: lanes('a') }), linked: at('f_lanes=1.[]') })?.fromLink).toBe(true)
    expect(view({ quickFilters: ['stale'], linked: at('show=stale') })?.fromLink).toBe(true)
  })
})

describe('YourViewIndicator (#2711)', () => {
  it('is a named group with the reasons as text, the full text as its title and one Clear', async () => {
    const onClear = vi.fn()
    render(<YourViewIndicator view={view({ sort: seats, filters: two })!} onClear={onClear} />)
    const group = screen.getByRole('group', { name: 'Your view' })
    expect(group).toHaveTextContent('Your view:sorted by Seats total, high to low · 2 filters')
    expect(screen.getByTestId('your-view-reasons')).toHaveAttribute('title', 'Your view: sorted by Seats total, high to low · 2 filters')
    const clear = screen.getByRole('button', { name: 'Clear sort and filters' })
    await userEvent.click(clear)
    expect(onClear).toHaveBeenCalledWith(clear)
    // The line itself is not a live region: the toast announces the clear.
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('names a saved filter and a stale column, and says "(changed)" in words', () => {
    render(<YourViewIndicator view={view({ filters: two, savedFilter: { name: 'My open deals', changed: true }, staleColumnName: 'Review' })!} onClear={vi.fn()} />)
    expect(screen.getByTestId('your-view-reasons')).toHaveTextContent('My open deals (changed) · Stale in Review')
    expect(screen.getByTestId('your-view-saved-filter')).toHaveClass('truncate')
  })

  it('says a link opened it', () => {
    render(<YourViewIndicator view={view({ sort: seats, linked: { sort: true, filters: false, quick: false } })!} onClear={vi.fn()} />)
    expect(screen.getByRole('group', { name: 'Opened from a link' })).toHaveTextContent('Opened from a link:sorted by')
  })
})

describe('LinkedViewAnnouncer (#2711)', () => {
  it('mounts empty, says the text once and clears it', () => {
    vi.useFakeTimers()
    try {
      const { rerender } = render(<LinkedViewAnnouncer text="Opened from a link." />)
      const region = screen.getByRole('status')
      expect(region).toBeEmptyDOMElement()
      act(() => { vi.advanceTimersByTime(100) })
      expect(region).toHaveTextContent('Opened from a link.')
      // A live board change while it is showing neither repeats it nor strands it.
      rerender(<LinkedViewAnnouncer text="Opened from a link. Something else." />)
      act(() => { vi.advanceTimersByTime(3000) })
      expect(region).toBeEmptyDOMElement()
      act(() => { vi.advanceTimersByTime(5000) })
      expect(region).toBeEmptyDOMElement()
    } finally { vi.useRealTimers() }
  })
})

describe('useFilterUndo with a sort and quick filters (#2711)', () => {
  const full: BoardViewParams = { sort: seats, showChips: ['overdue'] }
  const empty: BoardViewParams = { sort: null, showChips: [] }
  function setup() {
    const spies = { setFilters: vi.fn(), setActiveFilterId: vi.fn(), notify: vi.fn(), dismiss: vi.fn() }
    const hook = renderHook((p: { filters: FilterState; view: BoardViewParams }) => useFilterUndo({ ...p, ...spies, activeFilterId: 5 }), { initialProps: { filters: two, view: full } })
    const clear = () => act(() => hook.result.current.changeWithUndo(EMPTY_FILTER, 'Sort and filters cleared', { view: empty }))
    return { ...spies, hook, clear, undo: () => act(() => { spies.notify.mock.calls[0][0].action.onAction() }) }
  }

  it('clears and restores everything in one write each', () => {
    const t = setup()
    t.clear()
    expect(t.setFilters.mock.calls).toEqual([[EMPTY_FILTER, empty]])
    // The filters commit before the URL does: that render still has the old sort, and must not end the run.
    t.hook.rerender({ filters: EMPTY_FILTER, view: full })
    t.hook.rerender({ filters: EMPTY_FILTER, view: empty })
    expect(t.dismiss).not.toHaveBeenCalled()
    t.undo()
    expect(t.setFilters.mock.calls.slice(1)).toEqual([[two, full]])
    expect(t.setActiveFilterId).toHaveBeenCalledWith(5)
    expect(t.notify).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'View restored' }))
  })

  it.each<[string, BoardViewParams]>([
    ['sort', { sort: newLaneSort('f:2'), showChips: [] }],
    ['quick filter', { sort: null, showChips: ['stale'] }],
  ])('a later %s ends the run, so Undo cannot overwrite it', (_what, later) => {
    const t = setup()
    t.clear()
    t.hook.rerender({ filters: EMPTY_FILTER, view: empty })
    t.hook.rerender({ filters: EMPTY_FILTER, view: later })
    expect(t.dismiss).toHaveBeenCalledTimes(1)
    t.undo()
    expect(t.setFilters).toHaveBeenCalledTimes(1)
  })

  it('a filter-only change still writes and restores filters alone, but a sort ends its run', () => {
    const t = setup()
    act(() => t.hook.result.current.changeWithUndo(EMPTY_FILTER, '2 filters cleared'))
    expect(t.setFilters).toHaveBeenLastCalledWith(EMPTY_FILTER)
    t.hook.rerender({ filters: EMPTY_FILTER, view: full })
    expect(t.dismiss).not.toHaveBeenCalled()
    t.hook.rerender({ filters: EMPTY_FILTER, view: { ...full, sort: null } })
    expect(t.dismiss).toHaveBeenCalledTimes(1)
  })
})
