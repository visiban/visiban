import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import FilterBar, { EMPTY_FILTER, type FilterState } from '../components/Board/FilterBar'
import FilterPanel from '../components/Board/FilterPanel'
import type { BoardFull } from '../types'

// #2697 — on a phone the filter bar is one sideways-scrolling line: every chip shows (none folds into "+N more"),
// and the result count leaves the toolbar for its own line (BoardView's "Your view" line, #2711; see board-phone.spec.ts).
const phone = vi.hoisted(() => ({ value: true }))
vi.mock('../hooks/useIsPhoneViewport', () => ({ useIsPhoneViewport: () => phone.value }))

const board = {
  id: 7, uid: 'b7', name: 'B', columns: [], swimlanes: [], members: [],
  cards: [{ id: 1, title: 'C1', description: '', priority: 'medium', assignee: null, labels: [], custom_field_values: [], blocked_by: [] }],
  labels: Array.from({ length: 6 }, (_, i) => ({ id: 100 + i, uid: `l${i}`, name: `Bug ${i + 1}`, color: '#EF4444' })),
  current_user_role: 'admin', custom_field_definitions: [], swimlane_custom_field_definitions: [],
} as unknown as BoardFull
const sixLabels: FilterState = { ...EMPTY_FILTER, labelIds: [100, 101, 102, 103, 104, 105] }

/** jsdom has no layout: a 350px line holds two 100px chips, so a desktop bar would fold four into "+4 more". */
function stubWidths(chip: number, line: number) {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(chip)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(line)
}
afterEach(() => { vi.restoreAllMocks(); phone.value = true })

describe('phone filter bar is one scrolling line (#2697)', () => {
  it('shows every chip with no "+N more", and lays the controls and chips out as one unwrapped line', () => {
    stubWidths(100, 350)
    const { container } = render(<FilterBar board={board} filters={sixLabels} onChange={vi.fn()} onEditChip={vi.fn()} />)
    const group = screen.getByRole('group', { name: 'Active filters' })
    expect(within(group).getAllByRole('button', { name: /Enter to edit/ })).toHaveLength(6)
    expect(screen.queryByRole('button', { name: /more active filter/ })).not.toBeInTheDocument()
    const root = container.firstElementChild as HTMLElement
    expect(root.className).toContain('max-[599px]:flex-row')
    expect((root.firstElementChild as HTMLElement).className).toContain('max-[599px]:flex-nowrap')
    expect(group.className).toContain('max-[599px]:overflow-visible')
  })

  it('still folds chips into "+N more" on a desktop', () => {
    phone.value = false
    stubWidths(100, 350)
    render(<FilterBar board={board} filters={sixLabels} onChange={vi.fn()} onEditChip={vi.fn()} />)
    expect(screen.getByRole('button', { name: /more active filter/ })).toHaveTextContent('+4 more')
  })

  it('the Filters button carries no inline result count on a phone (it is a line under the toolbar)', () => {
    const props = {
      board, filters: sixLabels, onChange: vi.fn(), activeCount: 1, icon: null, savedFilters: [], activeFilterId: null,
      onLoadSaved: vi.fn(), filterBarShown: true, onToggleFilterBar: vi.fn(), onOpenLaneFilters: vi.fn(),
      resultCount: { shown: 0, total: 1 },
    }
    const { rerender } = render(<FilterPanel {...props} />)
    expect(screen.queryByTestId('filters-result-count')).not.toBeInTheDocument()
    phone.value = false
    rerender(<FilterPanel {...props} />)
    expect(screen.getByTestId('filters-result-count')).toHaveTextContent('0 of 1 cards')
  })
})
