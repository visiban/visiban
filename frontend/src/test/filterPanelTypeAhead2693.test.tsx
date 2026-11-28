import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import FilterPanel from '../components/Board/FilterPanel'
import { EMPTY_FILTER } from '../components/Board/FilterBar'
import type { FilterState } from '../components/Board/FilterBar'
import type { BoardFull } from '../types'
import { loadRecent } from '../utils/filterRecent'

const cv = (field_definition: number, value: string) => ({ field_definition, value })
const def = (id: number, name: string, choices: string[]) => ({ id, name, field_type: 'dropdown', choices, position: id, show_on_card: false })
const lane = (id: number, name: string, choices: string[]) => ({ id, uid: `u${id}`, name, field_type: 'dropdown', choices, position: id, show_on_row: false, is_admin_only: false, is_required: false, help_text: '', band_visibility: 'hidden' })

function board(): BoardFull {
  return {
    id: 7, uid: 'b7', name: 'B', columns: [], labels: [], members: [], current_user_role: 'admin',
    cards: Array.from({ length: 6 }, (_, i) => ({ id: i + 1, title: `card ${i}`, description: '', assignee: null, labels: [], custom_field_values: [cv(1, ['Expansion', 'Expansion', 'Renewal', 'Expansion Plus', 'Expansion Pro', 'Expansion Max'][i])] })) as never,
    swimlanes: [{ id: 1, name: 'Acme', custom_field_values: [cv(60, 'gold')] }] as never,
    custom_field_definitions: [def(1, 'Deal type', ['Expansion', 'Renewal', 'Expansion Plus', 'Expansion Pro', 'Expansion Max']), def(2, 'Expansion owner', ['Pat'])],
    swimlane_custom_field_definitions: [lane(60, 'Tier', ['gold', 'silver'])],
    lane_details_cap: 6,
  } as unknown as BoardFull
}

function Harness({ onChange }: { onChange: (f: FilterState) => void }) {
  const [filters, setFilters] = useState<FilterState>(EMPTY_FILTER)
  return (
    <FilterPanel
      board={board()} filters={filters} onChange={(f) => { onChange(f); setFilters(f) }} activeCount={0} icon={null}
      savedFilters={[]} activeFilterId={null} onLoadSaved={() => {}} filterBarShown={false} onToggleFilterBar={() => {}}
      onOpenLaneFilters={() => {}} currentUserId={3}
    />
  )
}

const box = () => screen.getByRole('textbox', { name: 'Search fields and values to filter' })
async function openPanel(u: ReturnType<typeof userEvent.setup>) {
  const onChange = vi.fn()
  render(<Harness onChange={onChange} />)
  await u.click(screen.getByRole('button', { name: /^Filters/ }))
  box().focus()
  return onChange
}

describe('Filter panel type-ahead (#2693)', () => {
  beforeEach(() => localStorage.clear())

  it('lists Values first (3 per field, 8 total), then Fields, then the text fallback', async () => {
    const u = userEvent.setup()
    await openPanel(u)
    await u.type(box(), 'expansion')
    const lists = screen.getAllByRole('list').map((l) => l.getAttribute('aria-label'))
    expect(lists.indexOf('Matching values')).toBeLessThan(lists.indexOf('Filterable fields'))
    expect(lists.indexOf('Filterable fields')).toBeLessThan(lists.indexOf('Text search'))
    // Deal type has four matching choices but shows three.
    expect(within(screen.getByRole('list', { name: 'Matching values' })).getAllByRole('button')).toHaveLength(3)
    expect(screen.getByText(/Title contains/)).toBeInTheDocument()
  })

  it('Enter applies the first value, clears the query, keeps the panel open and announces it', async () => {
    const u = userEvent.setup()
    const onChange = await openPanel(u)
    await u.type(box(), 'renew')
    expect(box()).toHaveAttribute('aria-activedescendant', expect.stringContaining('first-value'))
    expect(screen.getByText(/add Deal type: Renewal/)).toBeInTheDocument()
    await u.keyboard('{Enter}')
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(box()).toHaveValue('')
    expect(screen.getByTestId('filter-panel')).toBeInTheDocument()
    expect(screen.getByTestId('filter-added-note')).toHaveTextContent('Deal type: Renewal added. 1 of 6 cards.')
    expect(box()).not.toHaveAttribute('aria-activedescendant')
  })

  it('typing again clears the added note', async () => {
    const u = userEvent.setup()
    await openPanel(u)
    await u.type(box(), 'renew{Enter}')
    await u.type(box(), 'x')
    expect(screen.getByTestId('filter-added-note')).toHaveTextContent('')
  })

  it('Shift+Enter applies and closes the panel', async () => {
    const u = userEvent.setup()
    const onChange = await openPanel(u)
    await u.type(box(), 'renew')
    await u.keyboard('{Shift>}{Enter}{/Shift}')
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('filter-panel')).toBeNull()
  })

  it('field:value lists the field\'s values inline with counts, and a lane value announces without a card count', async () => {
    const u = userEvent.setup()
    await openPanel(u)
    await u.type(box(), 'tier:gold')
    const values = screen.getByRole('list', { name: 'Matching values' })
    expect(within(values).getByRole('button', { name: /Tier is gold/ })).toBeInTheDocument()
    expect(within(values).getByText('1 lane')).toBeInTheDocument()
    await u.keyboard('{Enter}')
    expect(screen.getByTestId('filter-added-note')).toHaveTextContent('Tier: gold added.')
    expect(screen.getByTestId('filter-added-note')).not.toHaveTextContent('cards')
  })

  it('records the applied value in Recent', async () => {
    const u = userEvent.setup()
    await openPanel(u)
    await u.type(box(), 'renew{Enter}')
    expect(loadRecent(7, 3)).toEqual([{ kind: 'cf', defId: 1, value: 'Renewal' }])
  })

  it('an empty result explains itself and Clear search empties the box', async () => {
    const u = userEvent.setup()
    await openPanel(u)
    await u.type(box(), 'tier:zzz')
    expect(screen.getByText(/Nothing matches .tier:zzz./)).toBeInTheDocument()
    await u.click(screen.getByRole('button', { name: 'Clear search' }))
    expect(box()).toHaveValue('')
    expect(box()).toHaveFocus()
  })

  it('clicking a value adds it and keeps the panel open', async () => {
    const u = userEvent.setup()
    const onChange = await openPanel(u)
    await u.type(box(), 'renew')
    await u.click(screen.getByRole('button', { name: /Deal type is Renewal/ }))
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('filter-panel')).toBeInTheDocument()
  })
})
