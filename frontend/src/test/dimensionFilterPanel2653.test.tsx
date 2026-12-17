import { describe, it, expect, vi, beforeEach } from "vitest";
import { useState } from 'react'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import FilterPanel from '../components/Board/FilterPanel'
import FilterBar, { EMPTY_FILTER, countActiveFilters } from '../components/Board/FilterBar'
import type { FilterState } from '../components/Board/FilterBar'
import { buildFilterChips } from '../components/Board/filterChips'
import type { BoardFull } from '../types'

// #3176 — Advanced (custom fields, Lane filters, tracks, sub-columns) opens at once here; its closed default is tested in filterPanelAdvanced3176.test.tsx.
beforeEach(() => { sessionStorage.setItem("visiban:filter-panel-advanced-open", "1"); });

// #2653 — a dimension field's Resolution / Unassigned / Stale controls and chips.
const board = {
  id: 1, uid: 'b1', name: 'B', cards: [], columns: [], swimlanes: [], labels: [], members: [],
  current_user_role: 'admin', staleness_threshold_days: 10, swimlane_custom_field_definitions: [],
  custom_field_definitions: [
    { id: 5, name: 'Security review', field_type: 'dropdown', is_dimension: true, choices: ['Requested', 'Approved'], choice_resolutions: { Approved: 'satisfied' }, position: 0, show_on_card: false },
    { id: 7, name: 'Region', field_type: 'dropdown', choices: ['EMEA'], position: 1, show_on_card: false },
  ],
} as unknown as BoardFull

function Panel({ initial = EMPTY_FILTER, spy }: { initial?: FilterState; spy: (f: FilterState) => void }) {
  const [filters, setFilters] = useState(initial)
  const onChange = (f: FilterState) => { spy(f); setFilters(f) }
  return (
    <FilterPanel board={board} filters={filters} onChange={onChange} activeCount={countActiveFilters(filters)} icon={null}
      savedFilters={[]} activeFilterId={null} onLoadSaved={vi.fn()} filterBarShown={false} onToggleFilterBar={vi.fn()} onOpenLaneFilters={vi.fn()} />
  )
}

const last = (spy: ReturnType<typeof vi.fn>) => (spy.mock.calls.at(-1)![0] as FilterState).customFields[5]

describe('Dimension filter editor (#2653)', () => {
  it('offers Resolution, Unassigned and Stale, with exact states collapsed', async () => {
    const u = userEvent.setup()
    const spy = vi.fn()
    render(<Panel spy={spy} />)
    await u.click(screen.getByRole('button', { name: /^Filters/ }))
    await u.click(screen.getByRole('button', { name: /^Security review/ }))
    const group = screen.getByRole('group', { name: 'Security review' })
    const res = within(group).getByRole('group', { name: 'Resolution' })
    expect(within(res).getAllByRole('checkbox').map((c) => c.closest('label')!.textContent)).toEqual(['Open', 'Not set', 'Done', 'Not applicable'])
    expect(screen.getByRole('checkbox', { name: 'Stale' })).toHaveAccessibleDescription('Open or not set, unchanged for 10 days or more')
    expect(screen.getByRole('checkbox', { name: 'Unassigned' })).toHaveAccessibleDescription('Open or not set, with no plan owner')
    const disclosure = screen.getByRole('button', { name: /Pick exact states/ })
    expect(disclosure).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('checkbox', { name: 'Requested' })).toBeNull()

    await u.click(screen.getByRole('checkbox', { name: 'Open' }))
    await u.click(screen.getByRole('checkbox', { name: 'Not set' }))
    expect(last(spy)).toEqual({ kind: 'choice', values: [], resolutions: ['open', 'not_set'] })
    await u.click(screen.getByRole('checkbox', { name: 'Unassigned' }))
    await u.click(screen.getByRole('checkbox', { name: 'Stale' }))
    expect(last(spy)).toMatchObject({ unassigned: true, stale: true })
    await u.click(disclosure)
    expect(disclosure).toHaveAttribute('aria-expanded', 'true')
    await u.click(screen.getByRole('checkbox', { name: 'Approved' }))
    expect(last(spy)).toMatchObject({ values: ['Approved'], resolutions: ['open', 'not_set'] })

    // Unchecking the last box of a key leaves it absent, so the entry saves in the pre-1.3 shape.
    await u.click(screen.getByRole('checkbox', { name: 'Open' }))
    await u.click(screen.getByRole('checkbox', { name: 'Not set' }))
    await u.click(screen.getByRole('checkbox', { name: 'Unassigned' }))
    await u.click(screen.getByRole('checkbox', { name: 'Stale' }))
    expect(last(spy)).toEqual({ kind: 'choice', values: ['Approved'], resolutions: undefined, unassigned: undefined, stale: undefined })
  })

  it('opens the exact states when a loaded filter has some, and summarizes the row', async () => {
    const u = userEvent.setup()
    render(<Panel spy={vi.fn()} initial={{ ...EMPTY_FILTER, customFields: { 5: { kind: 'choice', values: ['Requested'], resolutions: ['not_set'], stale: true } } }} />)
    await u.click(screen.getByRole('button', { name: /^Filters/ }))
    expect(screen.getByRole('button', { name: /^Security review/ })).toHaveTextContent('not set, Requested · stale')
    await u.click(screen.getByRole('button', { name: /^Security review/ }))
    expect(screen.getByRole('button', { name: /Pick exact states/ })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('checkbox', { name: 'Requested' })).toBeChecked()
  })

  it('keeps a non-dimension dropdown a plain choice list', async () => {
    const u = userEvent.setup()
    render(<Panel spy={vi.fn()} />)
    await u.click(screen.getByRole('button', { name: /^Filters/ }))
    await u.click(screen.getByRole('button', { name: /^Region/ }))
    expect(screen.queryByRole('group', { name: 'Resolution' })).toBeNull()
    expect(screen.getByRole('checkbox', { name: 'EMEA' })).toBeInTheDocument()
  })
})

describe('Dimension filter chips (#2653)', () => {
  it('reads "<field>: open, not set", "<field>: unassigned", "<field>: stale", each dismissed alone', () => {
    const onChange = vi.fn()
    const entry = { kind: 'choice' as const, values: [], resolutions: ['open' as const, 'not_set' as const], unassigned: true, stale: true }
    const filters = { ...EMPTY_FILTER, customFields: { 5: entry } }
    const chips = buildFilterChips(board, filters, onChange, 'MM/DD/YYYY')
    expect(chips.map((c) => c.label)).toEqual(['Security review: open, not set', 'Security review: unassigned', 'Security review: stale'])
    chips[0].onDismiss()
    expect(onChange.mock.calls[0][0].customFields[5]).toEqual({ ...entry, values: [], resolutions: undefined })
    chips[1].onDismiss()
    expect(onChange.mock.calls[1][0].customFields[5]).toEqual({ ...entry, unassigned: undefined })
    chips[2].onDismiss()
    expect(onChange.mock.calls[2][0].customFields[5]).toEqual({ ...entry, stale: undefined })
  })

  it('keeps the plain choice chip for exact states only', () => {
    const chips = buildFilterChips(board, { ...EMPTY_FILTER, customFields: { 5: { kind: 'choice', values: ['Approved'] } } }, vi.fn(), 'MM/DD/YYYY')
    expect(chips.map((c) => c.label)).toEqual(['Security review: Approved'])
  })
})

describe('Dimension filter in the filter bar (#2653)', () => {
  it('shows an active dimension filter read-only in the toolbar', () => {
    render(
      <FilterBar board={board} filters={{ ...EMPTY_FILTER, visibleCustomFieldFilterIds: [5], customFields: { 5: { kind: 'choice', values: [], stale: true } } }}
        onChange={vi.fn()} searchRef={{ current: null }} isSearching={false} currentUser={null} />,
    )
    const box = screen.getByRole('textbox', { name: 'Security review filter' })
    expect(box).toHaveAttribute('readonly')
    expect(box).toHaveValue('stale')
  })
})
