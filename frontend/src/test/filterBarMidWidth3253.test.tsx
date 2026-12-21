import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import FilterBar, { EMPTY_FILTER, type FilterState } from '../components/Board/FilterBar'
import FilterPanel from '../components/Board/FilterPanel'
import type { BoardFull } from '../types'

// #3253 — between 600 and 639px the app shell is a phone but the board toolbar is not: it keeps the desktop layout.
// This uses the real useIsPhoneViewport hook, answering matchMedia for the 639px query only.
const board = {
  id: 7, uid: 'b7', name: 'B', columns: [], swimlanes: [], members: [],
  cards: [{ id: 1, title: 'C1', description: '', priority: 'medium', assignee: null, labels: [], custom_field_values: [], blocked_by: [] }],
  labels: Array.from({ length: 6 }, (_, i) => ({ id: 100 + i, uid: `l${i}`, name: `Bug ${i + 1}`, color: '#EF4444' })),
  current_user_role: 'admin', custom_field_definitions: [], swimlane_custom_field_definitions: [],
} as unknown as BoardFull
const sixLabels: FilterState = { ...EMPTY_FILTER, labelIds: [100, 101, 102, 103, 104, 105] }

const realMatchMedia = window.matchMedia
function width(matching: (q: string) => boolean) {
  window.matchMedia = ((q: string) => ({
    matches: matching(q), media: q, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
}
afterEach(() => { window.matchMedia = realMatchMedia; vi.restoreAllMocks() })

const panelProps = {
  board, filters: sixLabels, onChange: vi.fn(), activeCount: 1, icon: null, savedFilters: [], activeFilterId: null,
  onLoadSaved: vi.fn(), filterBarShown: true, onToggleFilterBar: vi.fn(), onOpenLaneFilters: vi.fn(),
  resultCount: { shown: 0, total: 1 },
}

describe('board toolbar at 600-639px (#3253)', () => {
  it('the Filters button keeps its inline result count (desktop layout)', () => {
    width((q) => q === '(max-width: 639px)')
    render(<FilterPanel {...panelProps} />)
    expect(screen.getByTestId('filters-result-count')).toHaveTextContent('0 of 1 cards')
  })

  it('the filter bar folds chips into "+N more" (desktop layout)', () => {
    width((q) => q === '(max-width: 639px)')
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(100)
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(350)
    render(<FilterBar board={board} filters={sixLabels} onChange={vi.fn()} onEditChip={vi.fn()} />)
    expect(screen.getByRole('button', { name: /more active filter/ })).toHaveTextContent('+4 more')
  })

  it('below 600px both are the phone layout', () => {
    width((q) => q === '(max-width: 639px)' || q === '(max-width: 599px)')
    render(<FilterPanel {...panelProps} />)
    expect(screen.queryByTestId('filters-result-count')).not.toBeInTheDocument()
  })
})
