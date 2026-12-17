import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import FilterPanel from '../components/Board/FilterPanel'
import { EMPTY_FILTER, type FilterState } from '../components/Board/FilterBar'
import type { BoardFull } from '../types'

// #3176 — Advanced (custom fields, Lane filters, tracks, sub-columns) opens at once here; its closed default is tested in filterPanelAdvanced3176.test.tsx.
beforeEach(() => { sessionStorage.setItem("visiban:filter-panel-advanced-open", "1"); });

// #2748 — the Filter panel's Lanes row has an Edit rules control beside it. It opens the Lane filters
// popover over the panel and focus returns to it when the popover closes.
const lane = (id: number, name: string) => ({ id, uid: `lane${id}`, name, position: id, is_collapsed: false, custom_field_values: [] })
const board = {
  id: 1, uid: 'b1', name: 'B', cards: [], columns: [], labels: [], members: [],
  swimlanes: [lane(1, 'Alpha'), lane(2, 'Beta')],
  current_user_role: 'admin', custom_field_definitions: [],
  swimlane_custom_field_definitions: [{ id: 7, uid: 'slf7', name: 'Region', field_type: 'text', choices: [], position: 0, show_on_row: false, is_admin_only: false }],
} as unknown as BoardFull

function setup(filters: FilterState = EMPTY_FILTER) {
  const onChange = vi.fn()
  const onOpenLaneFilters = vi.fn()
  render(
    <FilterPanel
      board={board} filters={filters} onChange={onChange} activeCount={0} icon={null}
      savedFilters={[]} activeFilterId={null} onLoadSaved={vi.fn()} filterBarShown={false}
      onToggleFilterBar={vi.fn()} onOpenLaneFilters={onOpenLaneFilters}
      laneCardFilterActive ignoredLaneRuleCount={0}
    />,
  )
  return { onChange, onOpenLaneFilters }
}


// #3199 — Priority, Parent, custom fields, Sub-column, Track state and Lane filters sit behind Advanced; open it when closed.
const openAdvanced = async () => {
  const b = screen.queryByRole('button', { name: /^Advanced/ })
  if (b && b.getAttribute('aria-expanded') === 'false') await userEvent.click(b)
}
const openPanel = async () => { await userEvent.click(screen.getByRole('button', { name: /^Filters/ })); await openAdvanced() }
const editRules = () => within(screen.getByTestId('filter-panel')).getByRole('button', { name: 'Edit rules' })
const lanePopover = () => screen.queryByRole('dialog', { name: 'Lane filters' })

describe('Filter panel Lanes row Edit rules (#2748)', () => {
  it('sits beside the Lanes row, is 44px on phones, and opens the Lane filters popover over the open panel', async () => {
    const { onOpenLaneFilters } = setup()
    await openPanel()
    const btn = editRules()
    expect(btn).toHaveClass('max-sm:min-h-11')
    expect(btn).toHaveAttribute('aria-haspopup', 'dialog')
    expect(btn).toHaveAttribute('aria-expanded', 'false')
    expect(btn.parentElement).toContainElement(screen.getByRole('button', { name: /^Lane filters/ }))
    await userEvent.click(btn)
    expect(lanePopover()).toBeInTheDocument()
    expect(btn).toHaveAttribute('aria-expanded', 'true')
    expect(btn).toHaveAttribute('aria-controls', lanePopover()!.id)
    // The popover is portaled into the panel's own host, so the panel stays a modal dialog while it is open.
    expect(screen.getByTestId('filter-panel')).toContainElement(lanePopover())
    expect(screen.getByTestId('filter-panel')).toHaveAttribute('aria-modal', 'true')
    // It does not hand off to the bar's popover, and the panel stays open.
    expect(onOpenLaneFilters).not.toHaveBeenCalled()
    expect(screen.getByTestId('filter-panel')).toBeInTheDocument()
    // A click inside the portaled popover is not an outside click for the panel.
    fireEvent.mouseDown(within(lanePopover()!).getByRole('button', { name: 'Done' }))
    expect(screen.getByTestId('filter-panel')).toBeInTheDocument()
  })

  it('keeps focus inside the panel: the Filters button is never focused on open, and Tab cycles inside the popover', async () => {
    setup()
    await openPanel()
    const trigger = screen.getByRole('button', { name: /^Filters/ })
    const onTriggerFocus = vi.fn()
    trigger.addEventListener('focus', onTriggerFocus)
    await userEvent.click(editRules())
    expect(onTriggerFocus).not.toHaveBeenCalled()
    const pop = lanePopover()!
    expect(pop).toContainElement(document.activeElement as HTMLElement)
    // Tab from the popover's last control (Done) wraps to its first, not out of the panel or the document.
    within(pop).getByRole('button', { name: 'Done' }).focus()
    await userEvent.tab()
    expect(pop).toContainElement(document.activeElement as HTMLElement)
    expect(lanePopover()).toBeInTheDocument()
    expect(screen.getByTestId('filter-panel')).toHaveAttribute('aria-modal', 'true')
    // Shift+Tab from the first control wraps back to Done.
    await userEvent.tab({ shift: true })
    expect(within(pop).getByRole('button', { name: 'Done' })).toHaveFocus()
    expect(onTriggerFocus).not.toHaveBeenCalled()
  })

  it('a height-only resize (soft keyboard) keeps the panel and popover open while focus is in the popover; a width change closes them', async () => {
    setup()
    await openPanel()
    await userEvent.click(editRules())
    expect(lanePopover()).toContainElement(document.activeElement as HTMLElement)
    fireEvent(window, new Event('resize'))
    expect(lanePopover()).toBeInTheDocument()
    expect(screen.getByTestId('filter-panel')).toBeInTheDocument()
    const width = window.innerWidth
    try {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width + 100 })
      fireEvent(window, new Event('resize'))
      expect(lanePopover()).not.toBeInTheDocument()
      expect(screen.queryByTestId('filter-panel')).not.toBeInTheDocument()
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
    }
  })

  it('Escape closes only the popover and returns focus to Edit rules; a second Escape closes the panel', async () => {
    setup()
    await openPanel()
    await userEvent.click(editRules())
    expect(lanePopover()).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    expect(lanePopover()).not.toBeInTheDocument()
    expect(screen.getByTestId('filter-panel')).toHaveAttribute('aria-modal', 'true')
    expect(screen.getByTestId('filter-panel')).toBeInTheDocument()
    expect(editRules()).toHaveFocus()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByTestId('filter-panel')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Filters/ })).toHaveFocus()
  })

  it('Done returns focus to Edit rules; clicking it again toggles the popover shut', async () => {
    setup()
    await openPanel()
    await userEvent.click(editRules())
    await userEvent.click(within(lanePopover()!).getByRole('button', { name: 'Done' }))
    expect(lanePopover()).not.toBeInTheDocument()
    expect(editRules()).toHaveFocus()
    await userEvent.click(editRules())
    expect(lanePopover()).toBeInTheDocument()
    fireEvent.click(editRules())
    expect(lanePopover()).not.toBeInTheDocument()
  })

  it('edits the lane filter through the panel onChange, dropping the key when the rules are cleared', async () => {
    const laneFilter = { items: [{ kind: 'rule' as const, id: 1, join: 'and' as const, field: 7, op: 'contains' as const, value: 'west' }] }
    const { onChange } = setup({ ...EMPTY_FILTER, laneFilter } as FilterState)
    await openPanel()
    await userEvent.click(editRules())
    await userEvent.click(within(lanePopover()!).getByRole('button', { name: 'Clear lane filters' }))
    expect(onChange).toHaveBeenCalled()
    expect(onChange.mock.calls.at(-1)![0]).not.toHaveProperty('laneFilter')
  })

  it('closing the panel closes the popover with it', async () => {
    setup()
    await openPanel()
    await userEvent.click(editRules())
    // The panel's own close paths (the Filters button) unmount the popover too.
    fireEvent.mouseDown(document.body)
    expect(lanePopover()).not.toBeInTheDocument()
  })
})
