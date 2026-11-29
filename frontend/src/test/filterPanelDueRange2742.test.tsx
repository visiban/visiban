import { describe, it, expect, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import FilterPanel from '../components/Board/FilterPanel'
import { EMPTY_FILTER, type FilterState } from '../components/Board/FilterBar'
import type { BoardFull } from '../types'

// #2742 — a Custom due range in the Filter panel: the Due date row reads the range when no preset is set, and the
// Active row's remove control clears the range along with the preset.
const board = {
  id: 1, uid: 'b1', name: 'B', cards: [], columns: [], labels: [], members: [], swimlanes: [],
  current_user_role: 'admin', custom_field_definitions: [], swimlane_custom_field_definitions: [],
} as unknown as BoardFull

function setup(filters: FilterState) {
  const onChange = vi.fn()
  render(
    <FilterPanel
      board={board} filters={filters} onChange={onChange} activeCount={1} icon={null}
      savedFilters={[]} activeFilterId={null} onLoadSaved={vi.fn()} filterBarShown={false}
      onToggleFilterBar={vi.fn()} onOpenLaneFilters={vi.fn()}
    />,
  )
  return { onChange }
}
const openPanel = () => userEvent.click(screen.getByRole('button', { name: /^Filters/ }))
const ranged: FilterState = { ...EMPTY_FILTER, dueRange: { from: '2026-03-01', to: '2026-03-31' } }

describe('Filter panel Due date row with a Custom range (#2742)', () => {
  it('shows the range as the Due date row value when no preset is set', async () => {
    setup(ranged)
    await openPanel()
    expect(within(screen.getByTestId('filter-panel-active')).getByText('Mar 1, 2026 – Mar 31, 2026')).toBeInTheDocument()
  })

  it('an open-ended range reads "From …"', async () => {
    setup({ ...EMPTY_FILTER, dueRange: { from: '2026-03-01' } })
    await openPanel()
    expect(within(screen.getByTestId('filter-panel-active')).getByText('From Mar 1, 2026')).toBeInTheDocument()
  })

  it("the Active row's remove control clears the range and the preset", async () => {
    const { onChange } = setup(ranged)
    await openPanel()
    await userEvent.click(within(screen.getByTestId('filter-panel-active')).getByRole('button', { name: 'Remove Due date filter' }))
    const next = onChange.mock.calls.at(-1)![0] as FilterState
    expect(next.dueDate).toBeNull()
    expect(next).not.toHaveProperty('dueRange')
  })
})
