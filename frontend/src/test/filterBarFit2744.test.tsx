import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import SavedFilterTabs from '../components/Board/SavedFilterTabs'
import FilterBarReveal from '../components/Board/FilterBarReveal'
import FilterBar, { EMPTY_FILTER } from '../components/Board/FilterBar'
import FilterPanel from '../components/Board/FilterPanel'
import type { BoardFull, SavedFilter } from '../types'

const saved: SavedFilter[] = [1, 2, 3, 4].map((id) => ({ id, name: `View ${id}`, state_json: {}, state_version: 1, created_at: '' }))
const board = {
  id: 7, uid: 'b7', name: 'B', columns: [], swimlanes: [], cards: [], labels: [], members: [],
  current_user_role: 'admin', custom_field_definitions: [], swimlane_custom_field_definitions: [],
} as unknown as BoardFull

/** jsdom has no layout: give every element a width so the one-line fit has something to measure. */
function stubWidths(pill: number, line: number) {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(pill)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(line)
}
function stubMotion(reduce: boolean) {
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: reduce && query.includes('reduce'), media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })))
}
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

const tabs = (extra: Partial<Parameters<typeof SavedFilterTabs>[0]> = {}) => (
  <SavedFilterTabs savedFilters={saved} activeFilterId={null} onLoad={vi.fn()} onClearAll={vi.fn()} onSaveCurrentClick={vi.fn()} hasActiveFilters={false} {...extra} />
)

describe('saved pills move into the panel when the line is full (#2744)', () => {
  it('keeps one line and offers the rest behind "+N more"', async () => {
    stubWidths(100, 300)
    const user = userEvent.setup()
    const onShowMore = vi.fn()
    render(tabs({ onShowMore }))
    expect(screen.getByRole('group', { name: 'Saved filter presets' }).className).toContain('flex-nowrap')
    expect(screen.getByRole('button', { name: 'View 2' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'View 3' })).toBeNull()
    const more = screen.getByRole('button', { name: '2 more saved filters. Open the filter panel.' })
    await user.click(more)
    expect(onShowMore).toHaveBeenCalledWith(3, more)
  })

  it('keeps the applied preset visible', () => {
    stubWidths(100, 300)
    render(tabs({ activeFilterId: 4 }))
    expect(screen.getByRole('button', { name: 'View 4' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByRole('button', { name: 'View 2' })).toBeNull()
  })

  it('shows every pill when they fit', () => {
    stubWidths(50, 600)
    render(tabs())
    expect(screen.getByRole('button', { name: 'View 4' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /more saved filter/ })).toBeNull()
  })

  it('the panel opens on the first hidden preset and focuses its pill', () => {
    const props = { board, filters: EMPTY_FILTER, onChange: vi.fn(), activeCount: 0, icon: null, savedFilters: saved, activeFilterId: null, onLoadSaved: vi.fn(), filterBarShown: true, onToggleFilterBar: vi.fn(), onOpenLaneFilters: vi.fn() }
    const { rerender } = render(<FilterPanel {...props} />)
    // With nothing active the Saved row still lists the presets.
    rerender(<FilterPanel {...props} request={{ seq: 1, target: 'saved', rowId: '3', returnTo: null }} />)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'View 3' }))
  })
})

describe('the controls row is one line (#2744)', () => {
  it('does not wrap, and scrolls instead', () => {
    render(<FilterBar board={board} filters={EMPTY_FILTER} onChange={vi.fn()} />)
    const row = screen.getByTestId('filter-controls-row')
    expect(row.className).toContain('flex-nowrap')
    expect(row.className).toContain('min-[600px]:overflow-x-auto')
    expect(row.className.split(' ')).not.toContain('flex-wrap')
  })
})

describe('150ms hide and show animation (#2744)', () => {
  const view = (shown: boolean) => <FilterBarReveal shown={shown}><div role="search" aria-label="Board filters">bar</div></FilterBarReveal>
  const wrapper = () => screen.queryByTestId('filter-bar-reveal')

  it('does not animate a bar that is already shown', () => {
    stubMotion(false)
    render(view(true))
    expect(wrapper()!.className).toContain('grid-rows-[1fr]')
    expect(wrapper()!.firstElementChild!.className).not.toContain('overflow-clip')
  })

  it('grows on show, then stops clipping', () => {
    stubMotion(false)
    vi.useFakeTimers()
    const { rerender } = render(view(false))
    expect(wrapper()).toBeNull()
    rerender(view(true))
    expect(wrapper()!.className).toContain('grid-rows-[0fr]')
    expect(wrapper()!.className).toContain('motion-reduce:transition-none')
    act(() => { vi.advanceTimersByTime(40) })
    expect(wrapper()!.className).toContain('grid-rows-[1fr]')
    expect(wrapper()!.firstElementChild!.className).toContain('overflow-clip')
    act(() => { vi.advanceTimersByTime(150) })
    expect(wrapper()!.firstElementChild!.className).not.toContain('overflow-clip')
  })

  it('shrinks on hide, hidden from assistive tech, then unmounts after 150ms', () => {
    stubMotion(false)
    vi.useFakeTimers()
    const { rerender } = render(view(true))
    rerender(view(false))
    expect(wrapper()!.className).toContain('grid-rows-[0fr]')
    expect(wrapper()).toHaveAttribute('aria-hidden', 'true')
    expect(wrapper()).toHaveAttribute('inert')
    expect(screen.queryByRole('search')).toBeNull()
    act(() => { vi.advanceTimersByTime(149) })
    expect(wrapper()).not.toBeNull()
    act(() => { vi.advanceTimersByTime(1) })
    expect(wrapper()).toBeNull()
  })

  it('appears and disappears at once under reduced motion', () => {
    stubMotion(true)
    const { rerender } = render(view(false))
    rerender(view(true))
    expect(wrapper()!.className).toContain('grid-rows-[1fr]')
    rerender(view(false))
    expect(wrapper()).toBeNull()
  })
})
