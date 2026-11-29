import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import FilterPanel from '../components/Board/FilterPanel'
import { EMPTY_FILTER } from '../components/Board/FilterBar'
import type { BoardFull, SavedFilter } from '../types'

// #2697 — below 640px the Filter panel is a bottom sheet.
const phone = vi.hoisted(() => ({ value: true }))
vi.mock('../hooks/useIsPhoneViewport', () => ({ useIsPhoneViewport: () => phone.value }))

const board = {
  id: 1, uid: 'b1', name: 'B', cards: [], columns: [], swimlanes: [], labels: [], members: [],
  current_user_role: 'admin', custom_field_definitions: [], swimlane_custom_field_definitions: [],
} as unknown as BoardFull
const saved: SavedFilter[] = [{ id: 5, name: 'My open work', state_json: {}, state_version: 1, created_at: '' }]

function setup(filterBarShown = false) {
  const onToggleFilterBar = vi.fn()
  render(
    <FilterPanel
      board={board} filters={{ ...EMPTY_FILTER, priorities: ['high'] }} onChange={vi.fn()} activeCount={1} icon={null}
      savedFilters={saved} activeFilterId={null} onLoadSaved={vi.fn()} filterBarShown={filterBarShown}
      onToggleFilterBar={onToggleFilterBar} onOpenLaneFilters={vi.fn()}
    />,
  )
  return { onToggleFilterBar, trigger: screen.getByRole('button', { name: /^Filters/ }) }
}

const sheet = () => screen.getByTestId('filter-panel')
const handle = () => screen.getByTestId('filter-sheet-handle')
const swipe = (dy: number) => {
  fireEvent.touchStart(handle(), { touches: [{ clientX: 0, clientY: 400 }] })
  fireEvent.touchEnd(handle(), { changedTouches: [{ clientX: 0, clientY: 400 + dy }] })
}

describe('Filter panel phone bottom sheet (#2697)', () => {
  beforeEach(() => { phone.value = true })

  it('opens as a bottom sheet at 82% height with a scrim, a grab handle and pinned header and footer', async () => {
    const { trigger } = setup()
    await userEvent.click(trigger)
    expect(sheet()).toHaveAttribute('data-sheet', 'open')
    expect(sheet().style.bottom).toBe('0px')
    expect(sheet().style.height).toBe(`calc(${0.82 * window.innerHeight}px)`)
    expect(sheet()).toHaveAttribute('aria-modal', 'true')
    expect(screen.getByTestId('filter-sheet-scrim')).toBeInTheDocument()
    expect(within(screen.getByTestId('filter-panel-header')).getByTestId('filter-sheet-handle')).toBeInTheDocument()
    expect(within(screen.getByTestId('filter-panel-footer')).getByRole('button', { name: 'Done' })).toBeInTheDocument()
    expect(handle()).toHaveClass('min-h-11')
  })

  it('the handle expands to full height and back; a drag up expands, a drag down shrinks then closes', async () => {
    const { trigger } = setup()
    await userEvent.click(trigger)
    await userEvent.click(handle())
    expect(sheet()).toHaveAttribute('data-sheet', 'full')
    expect(handle()).toHaveAccessibleName('Shrink the Filters sheet')
    await userEvent.click(handle())
    expect(sheet()).toHaveAttribute('data-sheet', 'open')
    swipe(-120)
    expect(sheet()).toHaveAttribute('data-sheet', 'full')
    swipe(120)
    expect(sheet()).toHaveAttribute('data-sheet', 'open')
    swipe(20) // too short to count
    expect(sheet()).toBeInTheDocument()
    swipe(120)
    expect(screen.queryByTestId('filter-panel')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })

  it('typing grows the sheet to full height and hides the saved row', async () => {
    const { trigger } = setup()
    await userEvent.click(trigger)
    expect(screen.getByTestId('filter-panel-saved')).toBeInTheDocument()
    await userEvent.type(screen.getByRole('textbox', { name: 'Search fields and values to filter' }), 'pri')
    expect(sheet()).toHaveAttribute('data-sheet', 'full')
    expect(screen.queryByTestId('filter-panel-saved')).not.toBeInTheDocument()
  })

  it('Done and the scrim close the sheet and return focus to the Filters button', async () => {
    const { trigger } = setup()
    await userEvent.click(trigger)
    await userEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.queryByTestId('filter-panel')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
    await userEvent.click(trigger)
    fireEvent.mouseDown(screen.getByTestId('filter-sheet-scrim'))
    expect(sheet()).toBeInTheDocument() // a press on the scrim is not a generic outside press
    fireEvent.click(screen.getByTestId('filter-sheet-scrim'))
    expect(screen.queryByTestId('filter-panel')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })

  it('has a full-width "Show filter bar" switch row with the same state as the desktop switch', async () => {
    const { trigger, onToggleFilterBar } = setup(true)
    await userEvent.click(trigger)
    const row = within(screen.getByTestId('filter-panel-footer')).getByRole('button', { name: 'Show filter bar' })
    expect(row).toHaveAttribute('aria-pressed', 'true')
    expect(row).toHaveClass('w-full', 'min-h-11')
    expect(within(screen.getByTestId('filter-panel-header')).queryByRole('button', { name: /filter bar/i })).not.toBeInTheDocument()
    await userEvent.click(row)
    expect(onToggleFilterBar).toHaveBeenCalledTimes(1)
  })

  it('keeps focus inside the sheet: Tab from the last control wraps to the first', async () => {
    const { trigger } = setup()
    await userEvent.click(trigger)
    const done = screen.getByRole('button', { name: 'Done' })
    done.focus()
    await userEvent.tab()
    expect(sheet()).toContainElement(document.activeElement as HTMLElement)
  })

  it('on a larger screen it stays the anchored panel, with no scrim, handle or Done', async () => {
    phone.value = false
    const { trigger } = setup()
    await userEvent.click(trigger)
    expect(sheet()).not.toHaveAttribute('data-sheet')
    expect(sheet().style.width).toBe('520px')
    expect(screen.queryByTestId('filter-sheet-scrim')).not.toBeInTheDocument()
    expect(screen.queryByTestId('filter-sheet-handle')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Done' })).not.toBeInTheDocument()
    expect(within(screen.getByTestId('filter-panel-header')).getByRole('button', { name: 'Filter bar' })).toBeInTheDocument()
  })
})
