import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import FilterBar, { EMPTY_FILTER } from '../components/Board/FilterBar'
import { EscapeLowerHandlers } from './escapeSelectionProbe'
import type { FilterState } from '../components/Board/FilterBar'
import type { BoardFull, User } from '../types'
import { choiceColor } from '../utils/customFieldValue'

const fakeUser: User = {
  id: 1, username: 'jdoe', email: 'j@example.com', first_name: 'Jane',
  last_name: 'Doe', avatar_url: '', display_name: 'Jane Doe',
  is_site_admin: false, must_change_password: false, must_change_username: false,
}

function makeBoard(): BoardFull {
  return {
    health_status: null, effective_health_status: null, health_status_source: null, health_status_changed_at: null, health_status_changed_by: null, health_status_note: null, health_review_days: null, health_review_due_at: null, health_auto_enabled: false, health_off_track_cards: 3, computed_health_status: null, health_computed_at: null, health_computed_counts: null, health_status_origin: null, default_preset: null,
    swimlane_rollup_field: null,
    commitment_column_uid: null,
    time_zone: null,
    cards_can_have_children: false,
    default_child_board: null,
    parent_name_singular: "",
    parent_name_plural: "",
    id: 1, uid: 'boarduid0001', name: 'Test Board', description: '', group: null, group_name: null,
    archived_card_count: 0,
    columns: [], swimlanes: [], cards: [],
    labels: [{ id: 100, uid: 'lbluid000001', name: 'Bug', color: '#EF4444' }, { id: 101, uid: 'lbluid000002', name: 'Feature', color: '#3B82F6' }],
    members: [{ id: 1, user: fakeUser, role: 'admin', is_moderator: false, joined_at: '' }],
    staleness_threshold_days: 7, stale_warning_pct: 50, allowed_priorities: [],
    enforce_wip_limits: false, enforce_wip_hard: false, enforce_weight_limits: false, show_wip_at_limit: false, show_row_chip_field_names: true, lane_details_cap: 6, export_min_role: 'viewer', card_density: 'comfortable', is_starred: false, created_at: '', updated_at: '', current_user_role: 'admin',
    owner: fakeUser,
    capabilities: { movement_export: false },
    share_token: null,
    share_token_expires_at: null,
    share_link_active: false,
    custom_field_definitions: [],
    swimlane_custom_field_definitions: [],
  }
}

describe('FilterBar', () => {
  it('renders search input', () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} />)
    expect(screen.getByPlaceholderText('Search cards on this board…')).toBeInTheDocument()
  })

  it('does not render the built-in facet dropdowns at rest (#964)', () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} />)
    expect(screen.queryByText('Assignee')).not.toBeInTheDocument()
    expect(screen.queryByText('Label')).not.toBeInTheDocument()
    expect(screen.queryByText('Priority')).not.toBeInTheDocument()
    expect(screen.queryByText('Due date')).not.toBeInTheDocument()
  })

  it('renders the "+ Filter" trigger', () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} />)
    expect(screen.getByText('+ Filter')).toBeInTheDocument()
  })

  it('"+ Filter" menu lists all four built-in facets', async () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} />)
    await userEvent.setup().click(screen.getByText('+ Filter'))
    const menu = screen.getByRole('group', { name: '+ Filter' })
    expect(menu).toHaveTextContent('Assignee')
    expect(menu).toHaveTextContent('Label')
    expect(menu).toHaveTextContent('Priority')
    expect(menu).toHaveTextContent('Due date')
  })

  it('"+ Filter" does not offer a hidden section unless it is filtering (#2891)', async () => {
    const board = { ...makeBoard(), card_sections: { priority: false, due_date: false } } as unknown as BoardFull
    const { rerender } = render(<FilterBar board={board} filters={EMPTY_FILTER} onChange={vi.fn()} />)
    await userEvent.setup().click(screen.getByText('+ Filter'))
    const menu = () => screen.getByRole('group', { name: '+ Filter' })
    expect(menu()).toHaveTextContent('Assignee')
    expect(menu()).toHaveTextContent('Label')
    expect(menu()).not.toHaveTextContent('Blocked')
    expect(menu()).not.toHaveTextContent('Priority')
    expect(menu()).not.toHaveTextContent('Due date')
    rerender(<FilterBar board={board} filters={{ ...EMPTY_FILTER, priorities: ['high'], dueDate: 'overdue' }} onChange={vi.fn()} />)
    expect(menu()).toHaveTextContent('Priority')
    expect(menu()).toHaveTextContent('Due date')
  })

  it('"+ Custom fields" does not offer a dimension while Dimensions is off, unless its control is shown (#2891)', async () => {
    const field = (id: number, name: string, is_dimension: boolean) => ({ id, uid: `cf${id}`, name, field_type: 'dropdown', choices: ['A'], position: id, show_on_card: false, is_dimension })
    const board = { ...makeBoard(), custom_field_definitions: [field(1, 'Region', false), field(2, 'Security', true)], card_sections: { dimensions: false } } as unknown as BoardFull
    const { rerender } = render(<FilterBar board={board} filters={EMPTY_FILTER} onChange={vi.fn()} />)
    await userEvent.setup().click(screen.getByText('+ Custom fields'))
    const menu = () => screen.getByRole('group', { name: '+ Custom fields' })
    expect(menu()).toHaveTextContent('Region')
    expect(menu()).not.toHaveTextContent('Security')
    rerender(<FilterBar board={board} filters={{ ...EMPTY_FILTER, visibleCustomFieldFilterIds: [2] }} onChange={vi.fn()} />)
    expect(menu()).toHaveTextContent('Security')
  })

  it('picking Assignee from "+ Filter" reveals the Assignee control in Row 1 (two-click flow)', async () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} />)
    const user = userEvent.setup()
    await user.click(screen.getByText('+ Filter'))
    await user.click(screen.getByRole('checkbox', { name: 'Assignee' }))
    // The facet control is now revealed but its own menu is not auto-opened
    const assigneeTrigger = screen.getByRole('button', { name: /^Assignee/ })
    expect(assigneeTrigger).toBeInTheDocument()
    expect(assigneeTrigger).toHaveAttribute('aria-expanded', 'false')
    // Opening it shows its options
    await user.click(assigneeTrigger)
    expect(screen.getByText('Unassigned')).toBeInTheDocument()
    expect(screen.getByText('Jane Doe')).toBeInTheDocument()
  })

  describe('assignee who is not in the member list (#1714)', () => {
    const outsider = { id: 42, username: 'auditor', display_name: 'Audit Reader', avatar_url: '' }
    function boardWithOutsiderCards(): BoardFull {
      const board = makeBoard()
      // Two cards for the outsider and one for a member: each user is listed once.
      board.cards = [
        { id: 1, assignee: outsider },
        { id: 2, assignee: outsider },
        { id: 3, assignee: { id: 1, username: 'jdoe', display_name: 'Jane Doe', avatar_url: '' } },
        { id: 4, assignee: null },
      ] as unknown as BoardFull['cards']
      return board
    }

    it('offers the card assignee as an option after the members', async () => {
      const onChange = vi.fn()
      render(<FilterBar board={boardWithOutsiderCards()} filters={EMPTY_FILTER} onChange={onChange} />)
      const user = userEvent.setup()
      await user.click(screen.getByText('+ Filter'))
      await user.click(screen.getByRole('checkbox', { name: 'Assignee' }))
      await user.click(screen.getByRole('button', { name: /^Assignee/ }))
      expect(screen.getAllByText('Jane Doe')).toHaveLength(1)
      expect(screen.getAllByText('Audit Reader')).toHaveLength(1)
      await user.click(screen.getByText('Audit Reader'))
      expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ assigneeIds: [42] }))
    })

    it('shows a chip for that assignee when the filter is active', () => {
      render(<FilterBar board={boardWithOutsiderCards()} filters={{ ...EMPTY_FILTER, assigneeIds: [42] }} onChange={vi.fn()} />)
      expect(screen.getByText('Audit Reader')).toBeInTheDocument()
    })

    it('still omits a chip for an id that matches no member and no card', () => {
      render(<FilterBar board={makeBoard()} filters={{ ...EMPTY_FILTER, assigneeIds: [42] }} onChange={vi.fn()} />)
      expect(screen.queryByText('Audit Reader')).not.toBeInTheDocument()
    })
  })

  it('picking Due date from "+ Filter" reveals the Due date control and its options open on click', async () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} />)
    const user = userEvent.setup()
    await user.click(screen.getByText('+ Filter'))
    await user.click(screen.getByRole('checkbox', { name: 'Due date' }))
    await user.click(screen.getByRole('button', { name: /^Due date/ }))
    expect(screen.getByText('Overdue')).toBeInTheDocument()
    expect(screen.getByText('Today')).toBeInTheDocument()
    expect(screen.getByText('Due this week')).toBeInTheDocument()
    expect(screen.getByText('No due date')).toBeInTheDocument()
  })

  it('picking Label and Priority from "+ Filter" reveals both controls', async () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} />)
    const user = userEvent.setup()
    await user.click(screen.getByText('+ Filter'))
    await user.click(screen.getByRole('checkbox', { name: 'Label' }))
    await user.click(screen.getByRole('checkbox', { name: 'Priority' }))
    expect(screen.getByRole('button', { name: /^Label/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Priority/ })).toBeInTheDocument()
  })

  it('a facet with an active value shows a chip even when its control is collapsed', () => {
    const filters: FilterState = { ...EMPTY_FILTER, labelIds: [100] }
    render(<FilterBar board={makeBoard()} filters={filters} onChange={vi.fn()} />)
    // Control is collapsed (not in openFacetIds) — only the chip is visible
    expect(screen.queryByRole('button', { name: /^Label/ })).not.toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: 'Active filters' })).getByText('Bug')).toBeInTheDocument()
  })

  it('"+ Filter" shows an active-count badge reflecting facets with a value, not open facets', () => {
    const filters: FilterState = { ...EMPTY_FILTER, labelIds: [100], priorities: ['high'] }
    render(<FilterBar board={makeBoard()} filters={filters} onChange={vi.fn()} />)
    const trigger = screen.getByText('+ Filter').closest('button') as HTMLButtonElement
    expect(trigger).toHaveTextContent('2')
    expect(trigger).toHaveAttribute('aria-label', '+ Filter, 2 active')
  })

  it('"+ Filter" shows no badge when no built-in facet has a value', () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} />)
    const trigger = screen.getByText('+ Filter').closest('button') as HTMLButtonElement
    expect(trigger).not.toHaveAttribute('aria-label')
  })

  it('closing a facet control (Escape) collapses it out of Row 1 and returns focus to "+ Filter"', async () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} />)
    const user = userEvent.setup()
    await user.click(screen.getByText('+ Filter'))
    await user.click(screen.getByRole('checkbox', { name: 'Assignee' }))
    const assigneeTrigger = screen.getByRole('button', { name: /^Assignee/ })
    await user.click(assigneeTrigger)
    expect(screen.getByText('Unassigned')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    // The control's own control has already collapsed the facet out of Row 1
    expect(screen.queryByRole('button', { name: /^Assignee/ })).not.toBeInTheDocument()
    // Focus falls back to "+ Filter" on the next tick
    await vi.waitFor(() => {
      expect(screen.getByText('+ Filter').closest('button')).toHaveFocus()
    })
  })

  it('closing a facet control via outside click does NOT steal focus back to "+ Filter"', async () => {
    render(
      <div>
        <button>Outside target</button>
        <FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} />
      </div>
    )
    const user = userEvent.setup()
    await user.click(screen.getByText('+ Filter'))
    await user.click(screen.getByRole('checkbox', { name: 'Assignee' }))
    const assigneeTrigger = screen.getByRole('button', { name: /^Assignee/ })
    await user.click(assigneeTrigger)
    expect(screen.getByText('Unassigned')).toBeInTheDocument()
    const outsideTarget = screen.getByText('Outside target')
    await user.click(outsideTarget)
    // The facet control has collapsed out of Row 1 (outside click closes it, same as before)...
    expect(screen.queryByRole('button', { name: /^Assignee/ })).not.toBeInTheDocument()
    // ...but focus stays where the user's click intentionally sent it, not on "+ Filter"
    expect(outsideTarget).toHaveFocus()
    // Give the deferred focus-recovery tick a chance to run and confirm it
    // still didn't fire (regression guard for the Escape-only recovery path)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(outsideTarget).toHaveFocus()
  })

  it('closing a facet control by re-toggling its own trigger (not Escape, not outside click) collapses it out of Row 1 (#964)', async () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} />)
    const user = userEvent.setup()
    await user.click(screen.getByText('+ Filter'))
    await user.click(screen.getByRole('checkbox', { name: 'Assignee' }))
    const assigneeTrigger = screen.getByRole('button', { name: /^Assignee/ })
    await user.click(assigneeTrigger)
    expect(screen.getByText('Unassigned')).toBeInTheDocument()
    // Re-toggle: click the facet's own trigger a second time to close it (third close path)
    await user.click(assigneeTrigger)
    expect(screen.queryByRole('button', { name: /^Assignee/ })).not.toBeInTheDocument()
  })

  it('unchecking a facet in the "+ Filter" menu itself removes its control from Row 1, without ever opening the facet\'s own control (#964)', async () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} />)
    const user = userEvent.setup()
    await user.click(screen.getByText('+ Filter'))
    await user.click(screen.getByRole('checkbox', { name: 'Assignee' }))
    expect(screen.getByRole('button', { name: /^Assignee/ })).toBeInTheDocument()
    // Uncheck it again from the same "+ Filter" menu — the facet's own control is never opened
    await user.click(screen.getByRole('checkbox', { name: 'Assignee' }))
    expect(screen.queryByRole('button', { name: /^Assignee/ })).not.toBeInTheDocument()
  })

  it('two revealed facets close independently via different paths, without cross-contaminating each other\'s close (#964)', async () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} />)
    const user = userEvent.setup()
    await user.click(screen.getByText('+ Filter'))
    await user.click(screen.getByRole('checkbox', { name: 'Assignee' }))
    await user.click(screen.getByRole('checkbox', { name: 'Label' }))
    // Both facets are now revealed ("open") in Row 1 simultaneously
    expect(screen.getByRole('button', { name: /^Assignee/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Label/ })).toBeInTheDocument()

    // Close Assignee via Escape (its own popup opened, then Escape-closed)
    const assigneeTrigger = screen.getByRole('button', { name: /^Assignee/ })
    await user.click(assigneeTrigger)
    expect(screen.getByText('Unassigned')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('button', { name: /^Assignee/ })).not.toBeInTheDocument()
    // Label is untouched by Assignee's close — still revealed in Row 1
    const labelTrigger = screen.getByRole('button', { name: /^Label/ })
    expect(labelTrigger).toBeInTheDocument()
    // Focus returned to "+ Filter" after Assignee's Escape-close
    await vi.waitFor(() => {
      expect(screen.getByText('+ Filter').closest('button')).toHaveFocus()
    })

    // Label's own close (re-toggle, a different path) still works correctly
    // afterward — Assignee's earlier close didn't leave stale state (e.g. a
    // stuck escapeCloseRef) behind that would break Label's close.
    await user.click(labelTrigger)
    expect(screen.getByText('Bug')).toBeInTheDocument()
    await user.click(labelTrigger)
    expect(screen.queryByRole('button', { name: /^Label/ })).not.toBeInTheDocument()
  })

  it('"+ Filter" trigger text stays pinned to "+ Filter" with multiple facets open (#964 label-in-name fix)', async () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} />)
    const user = userEvent.setup()
    await user.click(screen.getByText('+ Filter'))
    await user.click(screen.getByRole('checkbox', { name: 'Assignee' }))
    await user.click(screen.getByRole('checkbox', { name: 'Label' }))
    const trigger = screen.getByRole('button', { name: '+ Filter' })
    expect(trigger).toHaveTextContent('+ Filter')
    expect(trigger.textContent).not.toContain('Assignee')
    expect(trigger.textContent).not.toContain('Label')
  })

  it('does not show clear all when no filters active', () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} />)
    expect(screen.queryByText('Clear all')).not.toBeInTheDocument()
  })

  it('shows clear all when filters are active', () => {
    const filters: FilterState = { ...EMPTY_FILTER, search: 'test' }
    render(<FilterBar board={makeBoard()} filters={filters} onChange={vi.fn()} />)
    expect(screen.getByText('Clear all')).toBeInTheDocument()
  })

  it('clicking clear all resets to EMPTY_FILTER', async () => {
    const onChange = vi.fn()
    const filters: FilterState = { ...EMPTY_FILTER, search: 'test' }
    render(<FilterBar board={makeBoard()} filters={filters} onChange={onChange} />)
    await userEvent.setup().click(screen.getByText('Clear all'))
    expect(onChange).toHaveBeenCalledWith(EMPTY_FILTER)
  })

  it('typing in search calls onChange', async () => {
    const onChange = vi.fn()
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={onChange} />)
    await userEvent.setup().type(screen.getByPlaceholderText('Search cards on this board…'), 'bug')
    expect(onChange).toHaveBeenCalled()
  })

  it('clicking label dropdown shows options (after revealing it via "+ Filter")', async () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} />)
    const user = userEvent.setup()
    await user.click(screen.getByText('+ Filter'))
    await user.click(screen.getByRole('checkbox', { name: 'Label' }))
    await user.click(screen.getByRole('button', { name: /^Label/ }))
    expect(screen.getByText('Bug')).toBeInTheDocument()
    expect(screen.getByText('Feature')).toBeInTheDocument()
  })

  it('clicking priority dropdown shows options (after revealing it via "+ Filter")', async () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} />)
    const user = userEvent.setup()
    await user.click(screen.getByText('+ Filter'))
    await user.click(screen.getByRole('checkbox', { name: 'Priority' }))
    await user.click(screen.getByRole('button', { name: /^Priority/ }))
    expect(screen.getByText('Low')).toBeInTheDocument()
    expect(screen.getByText('Medium')).toBeInTheDocument()
    expect(screen.getByText('High')).toBeInTheDocument()
    expect(screen.getByText('Urgent')).toBeInTheDocument()
  })

  it('Escape clears search and blurs the input', async () => {
    const onChange = vi.fn()
    const filters: FilterState = { ...EMPTY_FILTER, search: 'bug' }
    render(<FilterBar board={makeBoard()} filters={filters} onChange={onChange} />)
    const input = screen.getByPlaceholderText('Search cards on this board…')
    input.focus()
    await userEvent.setup().keyboard('{Escape}')
    expect(onChange).toHaveBeenCalledWith({ ...EMPTY_FILTER, search: '' })
  })
})

describe('FilterBar — chip row', () => {
  it('shows chip row when assignee filter is active', () => {
    const filters: FilterState = { ...EMPTY_FILTER, assigneeIds: [1] }
    render(<FilterBar board={makeBoard()} filters={filters} onChange={vi.fn()} currentUser={fakeUser} />)
    expect(screen.getByRole('group', { name: 'Active filters' })).toBeInTheDocument()
    expect(screen.getByText('Jane Doe')).toBeInTheDocument()
  })

  it('shows chip row when label filter is active', () => {
    const filters: FilterState = { ...EMPTY_FILTER, labelIds: [100] }
    render(<FilterBar board={makeBoard()} filters={filters} onChange={vi.fn()} />)
    expect(screen.getByRole('group', { name: 'Active filters' })).toBeInTheDocument()
    // The chip label 'Bug' should appear (not inside the dropdown)
    expect(within(screen.getByRole('group', { name: 'Active filters' })).getByText('Bug')).toBeInTheDocument()
  })

  it('does not show chip row when no filters active', () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} />)
    expect(screen.queryByRole('group', { name: 'Active filters' })).not.toBeInTheDocument()
  })

  it('shows "N cards hidden" when hiddenCount > 0', () => {
    const filters: FilterState = { ...EMPTY_FILTER, labelIds: [100] }
    render(<FilterBar board={makeBoard()} filters={filters} onChange={vi.fn()} hiddenCount={5} />)
    expect(screen.getByRole('status')).toHaveTextContent('5 cards hidden')
  })

  it('shows singular "1 card hidden" when hiddenCount is 1', () => {
    const filters: FilterState = { ...EMPTY_FILTER, labelIds: [100] }
    render(<FilterBar board={makeBoard()} filters={filters} onChange={vi.fn()} hiddenCount={1} />)
    expect(screen.getByRole('status')).toHaveTextContent('1 card hidden')
  })

  it('does not show hidden count when hiddenCount is 0', () => {
    const filters: FilterState = { ...EMPTY_FILTER, labelIds: [100] }
    render(<FilterBar board={makeBoard()} filters={filters} onChange={vi.fn()} hiddenCount={0} />)
    // #2205 — the status region is always mounted so changes are announced; it is empty here.
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
  })

  it('clicking × on an assignee chip removes that filter value', async () => {
    const onChange = vi.fn()
    const filters: FilterState = { ...EMPTY_FILTER, assigneeIds: [1] }
    const { container } = render(<FilterBar board={makeBoard()} filters={filters} onChange={onChange} currentUser={fakeUser} />)
    // The × is an aria-hidden span inside the chip (#2839), not a second control
    const chipGroup = container.querySelector('[role="group"]') as HTMLElement
    const dismissBtn = chipGroup.querySelector('[data-chip-remove]') as HTMLElement
    await userEvent.setup().click(dismissBtn)
    expect(onChange).toHaveBeenCalledWith({ ...filters, assigneeIds: [] })
  })

  it('clicking × on a label chip removes that filter value', async () => {
    const onChange = vi.fn()
    const filters: FilterState = { ...EMPTY_FILTER, labelIds: [100] }
    const { container } = render(<FilterBar board={makeBoard()} filters={filters} onChange={onChange} />)
    const chipGroup = container.querySelector('[role="group"]') as HTMLElement
    const dismissBtn = chipGroup.querySelector('[data-chip-remove]') as HTMLElement
    await userEvent.setup().click(dismissBtn)
    expect(onChange).toHaveBeenCalledWith({ ...filters, labelIds: [] })
  })

  it('does not create a chip for search filter', () => {
    const filters: FilterState = { ...EMPTY_FILTER, search: 'bug' }
    render(<FilterBar board={makeBoard()} filters={filters} onChange={vi.fn()} />)
    expect(screen.queryByRole('group', { name: 'Active filters' })).not.toBeInTheDocument()
  })
})

describe('FilterBar — Clear all button styling', () => {
  it('Clear all button has border styling', () => {
    const filters: FilterState = { ...EMPTY_FILTER, search: 'test' }
    render(<FilterBar board={makeBoard()} filters={filters} onChange={vi.fn()} />)
    const btn = screen.getByText('Clear all')
    expect(btn).toHaveClass('border')
    expect(btn).toHaveClass('rounded')
  })
})

describe('FilterBar — dropdown ARIA attributes', () => {
  async function revealFacet(facetLabel: string) {
    const user = userEvent.setup()
    await user.click(screen.getByText('+ Filter'))
    await user.click(screen.getByRole('checkbox', { name: facetLabel }))
    return user
  }

  it('"+ Filter" trigger has aria-expanded and no aria-haspopup (its panel is a group, #1482)', () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} />)
    const trigger = screen.getByText('+ Filter').closest('button') as HTMLButtonElement
    expect(trigger).not.toHaveAttribute('aria-haspopup')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
  })

  it('SingleSelectDropdown trigger (Due date) has aria-haspopup and aria-expanded once revealed', async () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} />)
    await revealFacet('Due date')
    const trigger = screen.getByRole('button', { name: /^Due date/ }) as HTMLButtonElement
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
  })

  it('SingleSelectDropdown trigger aria-expanded becomes true when open', async () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} />)
    const user = await revealFacet('Due date')
    const trigger = screen.getByRole('button', { name: /^Due date/ }) as HTMLButtonElement
    await user.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
  })

  it('CheckboxDropdown trigger (Assignee) has aria-expanded and no aria-haspopup once revealed', async () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} />)
    await revealFacet('Assignee')
    const trigger = screen.getByRole('button', { name: /^Assignee/ }) as HTMLButtonElement
    expect(trigger).not.toHaveAttribute('aria-haspopup')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
  })

  it('Tab-out of a facet menu keeps the facet mounted so its trigger takes focus (#1482)', async () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} />)
    const user = await revealFacet('Assignee')
    fireEvent.mouseDown(document.body) // close the "+ Filter" menu
    const trigger = screen.getByRole('button', { name: /^Assignee/ }) as HTMLButtonElement
    await user.click(trigger)
    const first = screen.getAllByRole('checkbox')[0]
    expect(first).toHaveFocus()
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true })
    const after = screen.getByRole('button', { name: /^Assignee/ })
    expect(after).toHaveAttribute('aria-expanded', 'false')
    expect(after).toHaveFocus()
    // An outside click still collapses the facet, as before.
    await user.click(after)
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('button', { name: /^Assignee/ })).not.toBeInTheDocument()
  })

  it('CheckboxDropdown trigger aria-expanded becomes true when open', async () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} />)
    const user = await revealFacet('Assignee')
    const trigger = screen.getByRole('button', { name: /^Assignee/ }) as HTMLButtonElement
    await user.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
  })

  it('keyboard navigation: ArrowDown from open SingleSelectDropdown moves focus to first menu item', async () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} />)
    await revealFacet('Due date')
    const trigger = screen.getByRole('button', { name: /^Due date/ }) as HTMLButtonElement
    trigger.focus()
    // Open the menu
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    // ArrowDown from trigger moves focus into the menu items
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    const items = screen.getAllByRole('menuitem')
    // First menu item should have received focus
    expect(document.activeElement).toBe(items[0])
  })
})

describe('FilterBar — search scope toggle (#852)', () => {
  it('renders placeholder "Search cards on this board…" (exact copy)', () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} />)
    expect(screen.getByPlaceholderText('Search cards on this board…')).toBeInTheDocument()
  })

  it('does not render the scope toggle when onScopeChange is not provided', () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} />)
    expect(screen.queryByText('This board')).not.toBeInTheDocument()
    expect(screen.queryByText('Everywhere')).not.toBeInTheDocument()
  })

  it('renders the scope toggle with "This board" trigger label when onScopeChange is provided', () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} scope="board" onScopeChange={vi.fn()} />)
    expect(screen.getByText('This board')).toBeInTheDocument()
  })

  it('opens the scope toggle menu and shows both options', async () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} scope="board" onScopeChange={vi.fn()} />)
    await userEvent.setup().click(screen.getByText('This board'))
    const menu = screen.getByRole('menu')
    expect(menu).toHaveTextContent('This board')
    expect(menu).toHaveTextContent('Everywhere')
  })

  it('selecting "Everywhere" calls onScopeChange("all") and dispatches visiban:open-palette', async () => {
    const onScopeChange = vi.fn()
    const paletteListener = vi.fn()
    window.addEventListener('visiban:open-palette', paletteListener)
    try {
      render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} scope="board" onScopeChange={onScopeChange} />)
      await userEvent.setup().click(screen.getByText('This board'))
      await userEvent.setup().click(screen.getByRole('menuitem', { name: 'Everywhere' }))
      expect(onScopeChange).toHaveBeenCalledWith('all')
      expect(paletteListener).toHaveBeenCalledOnce()
    } finally {
      window.removeEventListener('visiban:open-palette', paletteListener)
    }
  })

  it('selecting "This board" does NOT dispatch visiban:open-palette', async () => {
    const onScopeChange = vi.fn()
    const paletteListener = vi.fn()
    window.addEventListener('visiban:open-palette', paletteListener)
    try {
      render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} scope="all" onScopeChange={onScopeChange} />)
      // Trigger label reads "Everywhere" when scope=all
      await userEvent.setup().click(screen.getByText('Everywhere'))
      await userEvent.setup().click(screen.getByRole('menuitem', { name: 'This board' }))
      expect(onScopeChange).toHaveBeenCalledWith('board')
      expect(paletteListener).not.toHaveBeenCalled()
    } finally {
      window.removeEventListener('visiban:open-palette', paletteListener)
    }
  })

  it('disables the search input when scope=all', () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} scope="all" onScopeChange={vi.fn()} />)
    const input = screen.getByPlaceholderText('Search cards on this board…') as HTMLInputElement
    expect(input.disabled).toBe(true)
  })

  it('search input is enabled when scope=board (default)', () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} scope="board" onScopeChange={vi.fn()} />)
    const input = screen.getByPlaceholderText('Search cards on this board…') as HTMLInputElement
    expect(input.disabled).toBe(false)
  })

  it('shows helper text "Searching across all your boards" when scope=all', () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} scope="all" onScopeChange={vi.fn()} />)
    expect(screen.getByText('Searching across all your boards')).toBeInTheDocument()
  })

  it('hides helper text when scope=board', () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} scope="board" onScopeChange={vi.fn()} />)
    expect(screen.queryByText('Searching across all your boards')).not.toBeInTheDocument()
  })

  it('search input retains its value when scope flips to all (disabled but not cleared)', () => {
    const filters: FilterState = { ...EMPTY_FILTER, search: 'keep me' }
    render(<FilterBar board={makeBoard()} filters={filters} onChange={vi.fn()} scope="all" onScopeChange={vi.fn()} />)
    const input = screen.getByPlaceholderText('Search cards on this board…') as HTMLInputElement
    expect(input.value).toBe('keep me')
    expect(input.disabled).toBe(true)
  })

  it('renders the 🔍 icon inside the scope toggle trigger', () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} scope="board" onScopeChange={vi.fn()} />)
    const trigger = screen.getByText('This board').closest('button') as HTMLButtonElement
    expect(trigger.textContent).toContain('🔍')
  })
})

describe('FilterBar — MyCardsButton', () => {
  it('does not render My cards button when currentUser is not provided', () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} />)
    expect(screen.queryByText('My cards')).not.toBeInTheDocument()
  })

  it('does not render My cards button when currentUser is null', () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} currentUser={null} />)
    expect(screen.queryByText('My cards')).not.toBeInTheDocument()
  })

  it('renders My cards button when currentUser is provided', () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} currentUser={fakeUser} />)
    expect(screen.getByText('My cards')).toBeInTheDocument()
  })

  it('clicking My cards sets assigneeIds to currentUser.id', async () => {
    const onChange = vi.fn()
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={onChange} currentUser={fakeUser} />)
    await userEvent.setup().click(screen.getByText('My cards'))
    expect(onChange).toHaveBeenCalledWith({ ...EMPTY_FILTER, assigneeIds: [fakeUser.id] })
  })

  it('clicking My cards again clears assigneeIds', async () => {
    const onChange = vi.fn()
    const activeFilters: FilterState = { ...EMPTY_FILTER, assigneeIds: [fakeUser.id] }
    render(<FilterBar board={makeBoard()} filters={activeFilters} onChange={onChange} currentUser={fakeUser} />)
    await userEvent.setup().click(screen.getByText('My cards'))
    expect(onChange).toHaveBeenCalledWith({ ...activeFilters, assigneeIds: [] })
  })

  it('My cards button has aria-pressed=true when filter is active', () => {
    const activeFilters: FilterState = { ...EMPTY_FILTER, assigneeIds: [fakeUser.id] }
    render(<FilterBar board={makeBoard()} filters={activeFilters} onChange={vi.fn()} currentUser={fakeUser} />)
    const btn = screen.getByText('My cards').closest('button')
    expect(btn).toHaveAttribute('aria-pressed', 'true')
  })

  it('My cards shows the active mark only while active (#2185)', () => {
    const { rerender } = render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} currentUser={fakeUser} />)
    const btn = screen.getByText('My cards').closest('button') as HTMLElement
    expect(within(btn).queryByTestId('active-mark')).not.toBeInTheDocument()
    expect(btn).toHaveAttribute('aria-pressed', 'false')
    rerender(<FilterBar board={makeBoard()} filters={{ ...EMPTY_FILTER, assigneeIds: [fakeUser.id] }} onChange={vi.fn()} currentUser={fakeUser} />)
    expect(within(btn).getByTestId('active-mark')).toBeInTheDocument()
    expect(btn).toHaveAttribute('aria-pressed', 'true')
  })

  it('My cards and Blocked only hold the check\'s room as symmetric idle padding (#2673)', () => {
    const idle = render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} currentUser={fakeUser} />)
    const my = screen.getByText('My cards').closest('button') as HTMLElement
    const blocked = screen.getByRole('button', { name: /^Blocked only/ })
    // #3021: the Blocked only button draws the shared filled circle
    expect(blocked.querySelector('[data-status-icon="blocked-filled"]')).not.toBeNull()
    for (const b of [my, blocked]) {
      expect(within(b).queryByTestId('active-mark')).toBeNull()
      expect(b.className).toContain('px-[1.0625rem]')
      expect(b.className).not.toMatch(/\bpx-2\b/)
    }
    idle.rerender(<FilterBar board={makeBoard()} filters={{ ...EMPTY_FILTER, assigneeIds: [fakeUser.id], blockedOnly: true }} onChange={vi.fn()} currentUser={fakeUser} />)
    for (const b of [my, screen.getByRole('button', { name: /^Blocked only/ })]) {
      expect(within(b).getByTestId('active-mark')).toBeInTheDocument()
      expect(b.className).toMatch(/\bpx-2\b/)
      expect(b.className).not.toContain('px-[1.0625rem]')
    }
  })

  it('My cards button has aria-pressed=false when filter is not active', () => {
    render(<FilterBar board={makeBoard()} filters={EMPTY_FILTER} onChange={vi.fn()} currentUser={fakeUser} />)
    const btn = screen.getByText('My cards').closest('button')
    expect(btn).toHaveAttribute('aria-pressed', 'false')
  })

  it('My cards button is not active when multiple assignees are selected', () => {
    const multiFilters: FilterState = { ...EMPTY_FILTER, assigneeIds: [fakeUser.id, 99] }
    render(<FilterBar board={makeBoard()} filters={multiFilters} onChange={vi.fn()} currentUser={fakeUser} />)
    const btn = screen.getByText('My cards').closest('button')
    expect(btn).toHaveAttribute('aria-pressed', 'false')
  })
})

describe('FilterBar — URL custom fields (#1390)', () => {
  it('gives a url field a text "contains" filter, not an empty choice dropdown', () => {
    const board = makeBoard()
    board.custom_field_definitions = [{
      id: 7, uid: 'cfuid007', name: 'Docs', field_type: 'url', choices: [], position: 0,
      show_on_card: true, is_required: false, help_text: '', number_prefix: '', number_suffix: '', number_decimals: null, number_style: 'plain' as const, choice_colors: {}, threshold_direction: '', threshold_warn: null, threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, created_at: '',
    }]
    const onChange = vi.fn()
    render(
      <FilterBar
        board={board}
        filters={{ ...EMPTY_FILTER, visibleCustomFieldFilterIds: [7] }}
        onChange={onChange}
      />
    )
    const input = screen.getByRole('textbox', { name: 'Docs' })
    fireEvent.change(input, { target: { value: 'wiki' } })
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({
      customFields: { 7: { kind: 'text', query: 'wiki' } },
    }))
  })
})

describe('FilterBar — number operator entries (#2357)', () => {
  const numberBoard = () => {
    const board = makeBoard()
    board.custom_field_definitions = [{
      id: 9, uid: 'cfuid009', name: 'Estimate', field_type: 'number', choices: [], position: 0,
      show_on_card: true, is_required: false, help_text: '', number_prefix: '', number_suffix: '', number_decimals: null, number_style: 'plain' as const, choice_colors: {}, threshold_direction: '', threshold_warn: null, threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, created_at: '',
    }]
    return board
  }

  it('shows a non-equals operator read-only instead of a blank, editable box', () => {
    const onChange = vi.fn()
    render(
      <FilterBar
        board={numberBoard()}
        filters={{ ...EMPTY_FILTER, visibleCustomFieldFilterIds: [9], customFields: { 9: { kind: 'number', equals: '', op: 'between', min: '3', max: '8' } } }}
        onChange={onChange}
      />
    )
    const box = screen.getByRole('textbox', { name: 'Estimate filter' })
    expect(box).toHaveValue('3–8')
    expect(box).toHaveAttribute('readonly')
    expect(screen.queryByRole('textbox', { name: 'Estimate' })).toBeNull()
  })

  it.each([[0, '1,234'], [2, '1,234'], [null, '1234']])('number box with decimals %s shows 1234 as %s', (decimals, shown) => {
    const board = numberBoard()
    board.custom_field_definitions[0].number_decimals = decimals as number | null
    render(
      <FilterBar
        board={board}
        filters={{ ...EMPTY_FILTER, visibleCustomFieldFilterIds: [9], customFields: { 9: { kind: 'number', equals: '1234' } } }}
        onChange={vi.fn()}
      />
    )
    expect(screen.getByRole('textbox', { name: 'Estimate' })).toHaveValue(shown)
    expect(screen.getByRole('textbox', { name: 'Estimate' })).toHaveAttribute('inputmode', 'decimal')
  })

  it('keeps an inactive blank range as an editable box', () => {
    render(
      <FilterBar
        board={numberBoard()}
        filters={{ ...EMPTY_FILTER, visibleCustomFieldFilterIds: [9], customFields: { 9: { kind: 'number', equals: '', op: 'between', min: '', max: '' } } }}
        onChange={vi.fn()}
      />
    )
    expect(screen.getByRole('textbox', { name: 'Estimate' })).not.toHaveAttribute('readonly')
    expect(screen.queryByRole('textbox', { name: 'Estimate filter' })).toBeNull()
  })

  it('read-only range box is cursor-default and wide enough for the text', () => {
    render(
      <FilterBar
        board={numberBoard()}
        filters={{ ...EMPTY_FILTER, visibleCustomFieldFilterIds: [9], customFields: { 9: { kind: 'number', equals: '', op: 'between', min: '1000', max: '50000' } } }}
        onChange={vi.fn()}
      />
    )
    const box = screen.getByRole('textbox', { name: 'Estimate filter' })
    expect(box).toHaveClass('cursor-default')
    expect(box).toHaveAttribute('title', expect.stringContaining('Filter panel'))
    expect(parseInt(box.style.width, 10)).toBeGreaterThanOrEqual((box as HTMLInputElement).value.length)
  })

  it('keeps the editable equals box for an equals entry', () => {
    const onChange = vi.fn()
    render(
      <FilterBar
        board={numberBoard()}
        filters={{ ...EMPTY_FILTER, visibleCustomFieldFilterIds: [9], customFields: { 9: { kind: 'number', equals: '4', op: 'eq' } } }}
        onChange={onChange}
      />
    )
    fireEvent.change(screen.getByRole('textbox', { name: 'Estimate' }), { target: { value: '5' } })
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ customFields: { 9: { kind: 'number', equals: '5' } } }))
  })
})

describe('FilterBar — multi-select custom fields (#1391)', () => {
  function msBoard() {
    const board = makeBoard()
    board.custom_field_definitions = [{
      id: 8, uid: 'cfuid008', name: 'Platforms', field_type: 'multi_select',
      choices: ['web', 'ios'], position: 0, show_on_card: true, is_required: false,
      help_text: '', number_prefix: '', number_suffix: '', number_decimals: null, number_style: 'plain' as const, choice_colors: {}, threshold_direction: '', threshold_warn: null, threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, created_at: '',
    }]
    return board
  }

  it('renders a checkbox dropdown of the choices that sets a multi_choice filter', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(
      <FilterBar
        board={msBoard()}
        filters={{ ...EMPTY_FILTER, visibleCustomFieldFilterIds: [8] }}
        onChange={onChange}
      />
    )
    await user.click(screen.getByRole('button', { name: /^Platforms/ }))
    await user.click(screen.getByRole('checkbox', { name: 'ios' }))
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({
      customFields: { 8: { kind: 'multi_choice', values: ['ios'] } },
    }))
  })

  it('shows an active filter chip labeled with the picked entries', () => {
    render(
      <FilterBar
        board={msBoard()}
        filters={{
          ...EMPTY_FILTER,
          visibleCustomFieldFilterIds: [8],
          customFields: { 8: { kind: 'multi_choice', values: ['web', 'ios'] } },
        }}
        onChange={vi.fn()}
      />
    )
    expect(screen.getByText('Platforms: web, ios')).toBeInTheDocument()
  })
})

describe('FilterBar — choice color dots (#1391)', () => {
  // jsdom normalizes a hex backgroundColor to rgb(); compare like for like.
  function rgb(hex: string): string {
    const probe = document.createElement('span')
    probe.style.backgroundColor = hex
    return probe.style.backgroundColor
  }
  function dotFor(name: string): HTMLElement | null {
    const label = screen.getByRole('checkbox', { name }).closest('label')!
    return label.querySelector<HTMLElement>('span.rounded-full')
  }
  function board(fieldType: 'dropdown' | 'multi_select') {
    const b = makeBoard()
    b.custom_field_definitions = [{
      id: 9, uid: 'cfuid009', name: 'Severity', field_type: fieldType,
      choices: ['Low', 'High'], position: 0, show_on_card: true, is_required: false,
      help_text: '', number_prefix: '', number_suffix: '', number_decimals: null, number_style: 'plain' as const,
      choice_colors: { High: 'red' }, threshold_direction: '', threshold_warn: null, threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, created_at: '',
    }]
    return b
  }

  it('a dropdown option uses the explicit palette base, else the unchanged hash dot', async () => {
    const user = userEvent.setup()
    render(<FilterBar board={board('dropdown')} filters={{ ...EMPTY_FILTER, visibleCustomFieldFilterIds: [9] }} onChange={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: /^Severity/ }))
    expect(dotFor('High')!.style.backgroundColor).toBe(rgb('#EF4444'))
    expect(dotFor('Low')!.style.backgroundColor).toBe(rgb(choiceColor('Low')))
  })

  it('a multi-select option has no dot, colored or not', async () => {
    const user = userEvent.setup()
    render(<FilterBar board={board('multi_select')} filters={{ ...EMPTY_FILTER, visibleCustomFieldFilterIds: [9] }} onChange={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: /^Severity/ }))
    expect(dotFor('High')).toBeNull()
    expect(dotFor('Low')).toBeNull()
  })
})

describe('FilterBar — Escape in the search input (#1860)', () => {
  it('clears the search and blurs without reaching the selection-clear handler', async () => {
    const user = userEvent.setup()
    const onLower = vi.fn()
    const onChange = vi.fn()
    render(<><EscapeLowerHandlers onLower={onLower} /><FilterBar board={makeBoard()} filters={{ ...EMPTY_FILTER, search: 'abc' }} onChange={onChange} /></>)
    const input = screen.getByPlaceholderText('Search cards on this board…')
    await user.click(input)
    await user.keyboard('{Escape}')
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ search: '' }))
    expect(input).not.toHaveFocus()
    expect(onLower).not.toHaveBeenCalled()
    await user.keyboard('{Escape}')
    expect(onLower).toHaveBeenCalled()
  })
})

// #3050 — the toolbar's read-only box for a filter it cannot edit opens that filter's editor, and the
// "Matching any" chip opens the Filter panel at the And/Or switch; the chip's × still removes it.
describe('FilterBar — read-only boxes and the Matching any chip open their editors (#3050)', () => {
  const defs = () => [
    { id: 9, uid: 'cfuid009', name: 'Estimate', field_type: 'number', choices: [], position: 0, show_on_card: true, is_required: false, help_text: '', number_prefix: '', number_suffix: '', number_decimals: null, number_style: 'plain' as const, choice_colors: {}, threshold_direction: '', threshold_warn: null, threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, created_at: '' },
    { id: 4, uid: 'cfuid004', name: 'Security', field_type: 'dropdown', choices: ['A'], position: 1, show_on_card: false, is_dimension: true },
  ]
  const boardWith = () => ({ ...makeBoard(), custom_field_definitions: defs() }) as unknown as BoardFull
  const filters = (extra: Partial<typeof EMPTY_FILTER> = {}) => ({
    ...EMPTY_FILTER,
    visibleCustomFieldFilterIds: [9, 4],
    customFields: { 9: { kind: 'number' as const, equals: '', op: 'between' as const, min: '3', max: '8' }, 4: { kind: 'choice' as const, values: [], unassigned: true } },
    ...extra,
  })

  it('the number-operator box is a button named from its visible text that opens the field editor', async () => {
    const onEditChip = vi.fn()
    render(<FilterBar board={boardWith()} filters={filters()} onChange={vi.fn()} onEditChip={onEditChip} />)
    const box = screen.getByRole('button', { name: '3–8, Estimate filter' })
    expect(box).toHaveTextContent('3–8')
    expect(box).toHaveAttribute('aria-expanded', 'false')
    expect(box.className).toContain('max-[599px]:min-h-11')
    await userEvent.setup().click(box)
    expect(onEditChip).toHaveBeenCalledWith('cf:9', box, 'cf:9')
  })

  it('the dimension box shows its field label, opens its editor from the keyboard, and reports it expanded', async () => {
    const onEditChip = vi.fn()
    render(<FilterBar board={boardWith()} filters={filters()} onChange={vi.fn()} onEditChip={onEditChip} editingChipKey="cf:4" />)
    const box = screen.getByRole('button', { name: /, Security filter$/ })
    // The field label is the box's own caption: the text label associated with the box, not stray text elsewhere
    expect(box).toHaveAttribute('aria-label', expect.stringMatching(/^.*, Security filter$/))
    const caption = screen.getAllByText('Security').find((n) => n.closest('[data-chip-field], label, [data-filter-field]') || n.parentElement?.contains(box))
    expect(caption).toBeDefined()
    expect(caption!.parentElement).toContainElement(box)
    expect(box).toHaveAttribute('aria-expanded', 'true')
    box.focus()
    await userEvent.setup().keyboard('{Enter}')
    expect(onEditChip).toHaveBeenCalledWith('cf:4', box, 'cf:4')
  })

  it('without an editor the box stays a read-only input', () => {
    render(<FilterBar board={boardWith()} filters={filters()} onChange={vi.fn()} />)
    expect(screen.getByRole('textbox', { name: 'Estimate filter' })).toHaveAttribute('readonly')
    expect(screen.getByRole('textbox', { name: 'Security filter' })).toHaveAttribute('readonly')
  })

  const joined = { ...EMPTY_FILTER, priorities: ['high'], dueDate: 'overdue', cardJoin: 'or' as const } as typeof EMPTY_FILTER

  it('clicking the Matching any chip body asks to open the join switch; its x still removes it', async () => {
    const onOpenJoin = vi.fn()
    const onChange = vi.fn()
    render(<FilterBar board={makeBoard()} filters={joined} onChange={onChange} onOpenJoin={onOpenJoin} />)
    const chip = screen.getByRole('button', { name: /^Matching any/ })
    await userEvent.setup().click(chip)
    expect(onOpenJoin).toHaveBeenCalledWith(chip)
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.click(chip.querySelector('[data-chip-remove]') as HTMLElement)
    expect(onChange).toHaveBeenCalledWith(expect.not.objectContaining({ cardJoin: 'or' }))
    expect(onOpenJoin).toHaveBeenCalledTimes(1)
  })

  it('without an opener the Matching any chip keeps its remove-only behavior', async () => {
    const onChange = vi.fn()
    render(<FilterBar board={makeBoard()} filters={joined} onChange={onChange} />)
    await userEvent.setup().click(screen.getByRole('button', { name: /Matching any/ }))
    expect(onChange).toHaveBeenCalledWith(expect.not.objectContaining({ cardJoin: 'or' }))
  })
})
