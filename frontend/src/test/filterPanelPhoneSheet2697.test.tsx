import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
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
    // The bar is the handle's only visual cue, so it uses the 3:1 boundary token, not border-line-strong (2.56:1).
    expect(handle().querySelector('span')).toHaveClass('bg-line-boundary')
  })

  it('has a 44px Close in the heading row (#3126) that closes the sheet and returns focus to the trigger', async () => {
    const { trigger } = setup()
    await userEvent.click(trigger)
    const close = within(screen.getByTestId('filter-panel-header')).getByRole('button', { name: 'Close' })
    expect(close).toHaveClass('min-h-11', 'min-w-11')
    await userEvent.click(close)
    expect(screen.queryByTestId('filter-panel')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })

  it('the full-width Filter bar switch has no F shortcut hint on a phone, the desktop one keeps it', async () => {
    const { trigger } = setup()
    await userEvent.click(trigger)
    const sw = within(screen.getByTestId('filter-panel')).getByRole('button', { name: /filter bar/i })
    expect(sw).not.toHaveAttribute('aria-keyshortcuts')
    await userEvent.hover(sw)
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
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
    expect(screen.queryByTestId('filter-sheet-close')).not.toBeInTheDocument()
    expect(within(screen.getByTestId('filter-panel-header')).getByRole('button', { name: 'Filter bar' })).toHaveAttribute('aria-keyshortcuts', 'f')
  })

  describe('visual viewport (soft keyboard)', () => {
    let vv: EventTarget & { height: number; width: number; offsetTop: number; offsetLeft: number }
    beforeEach(() => {
      vv = Object.assign(new EventTarget(), { height: window.innerHeight, width: window.innerWidth, offsetTop: 0, offsetLeft: 0 })
      Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv })
    })
    afterEach(() => { Object.defineProperty(window, 'visualViewport', { configurable: true, value: undefined }) })

    it('the sheet bottom and height follow the visual viewport when the keyboard opens', async () => {
      const { trigger } = setup()
      await userEvent.click(trigger)
      await userEvent.click(handle()) // full height
      expect(sheet().style.bottom).toBe('0px')
      act(() => { vv.height = window.innerHeight - 300; vv.dispatchEvent(new Event('resize')) })
      expect(sheet().style.bottom).toBe('300px')
      expect(sheet().style.height).toBe(`${window.innerHeight - 300}px`)
      act(() => { vv.offsetTop = 40; vv.height = window.innerHeight - 340; vv.dispatchEvent(new Event('scroll')) })
      expect(sheet().style.bottom).toBe('300px')
    })

    it('a window scroll (the browser panning to a focused input) does not close the sheet on a phone', async () => {
      const { trigger } = setup()
      await userEvent.click(trigger)
      fireEvent.scroll(document.body)
      expect(sheet()).toBeInTheDocument()
    })

    it('a window scroll still closes the anchored panel on a larger screen', async () => {
      phone.value = false
      const { trigger } = setup()
      await userEvent.click(trigger)
      // The panel ignores scrolls for one animation frame after the filters change (#3122); wait it out so this
      // test is not a race against that frame (it failed intermittently on main too).
      await act(async () => { await new Promise((r) => requestAnimationFrame(() => r(null))) })
      fireEvent.scroll(document.body)
      expect(screen.queryByTestId('filter-panel')).not.toBeInTheDocument()
    })
  })
})
