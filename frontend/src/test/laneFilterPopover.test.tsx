import { describe, it, expect, vi, afterEach } from 'vitest'
import { useState } from 'react'
import { render, screen, within, act, waitFor, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import FilterBar, { EMPTY_FILTER, countActiveFilters, type FilterState } from '../components/Board/FilterBar'
import type { BoardFull, Swimlane, SwimlaneCustomFieldDefinition, User } from '../types'
import type { LaneFilter } from '../utils/laneFilter'

// #2205 — the Lanes trigger, popover rule builder, and lane chips in FilterBar.

const fakeUser: User = {
  id: 1, username: 'jdoe', email: 'j@example.com', first_name: 'Jane',
  last_name: 'Doe', avatar_url: '', display_name: 'Jane Doe',
  is_site_admin: false, must_change_password: false, must_change_username: false,
}

const def = (id: number, name: string, field_type: SwimlaneCustomFieldDefinition['field_type'], extra: Partial<SwimlaneCustomFieldDefinition> = {}): SwimlaneCustomFieldDefinition => ({
  id, uid: `slf${id}`, name, field_type, choices: [], position: id, show_on_row: false, threshold_direction: '' as const, threshold_warn: null, threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, is_admin_only: false,
  is_required: false, help_text: '', number_prefix: '', number_suffix: '', number_decimals: null, number_style: 'plain' as const, choice_colors: {},
  created_at: '', ...extra,
})
const AE = def(1, 'AE', 'dropdown', { choices: ['Priya', 'Sam'] })
const DEAL = def(2, 'Deal value', 'number')
const MARGIN = def(3, 'Margin', 'number', { is_admin_only: true })
const NOTES = def(4, 'Notes', 'text')
const SIGNED = def(5, 'Signed', 'checkbox')
const SITE = def(6, 'Site', 'url')
const REGIONS = def(7, 'Pricing regions', 'multi_select', { choices: ['EMEA', 'APAC'] })

const swimlane = (id: number, vals: Record<number, string>): Swimlane => ({
  id, uid: `sl${id}`, name: `Lane ${id}`, position: id, color: '', is_collapsed: false, created_at: '',
  wip_limit: null, weight_limit: null, limit_enforcement: null, limit_column_ids: null,
  custom_field_values: Object.entries(vals).map(([k, v]) => ({ field_definition: Number(k), value: v })),
} as Swimlane)
const withLanes = (board: BoardFull, lanes: Swimlane[]): BoardFull => ({ ...board, swimlanes: lanes })

function makeBoard(defs: SwimlaneCustomFieldDefinition[] = [AE, DEAL, MARGIN], role: BoardFull['current_user_role'] = 'admin'): BoardFull {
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
    archived_card_count: 0, columns: [], swimlanes: [], cards: [], labels: [],
    members: [{ id: 1, user: fakeUser, role: 'admin', is_moderator: false, joined_at: '' }],
    staleness_threshold_days: 7, stale_warning_pct: 50, allowed_priorities: [],
    enforce_wip_limits: false, enforce_wip_hard: false, enforce_weight_limits: false, show_wip_at_limit: false,
    show_row_chip_field_names: true, lane_details_cap: 6, export_min_role: 'viewer', card_density: 'comfortable', is_starred: false,
    created_at: '', updated_at: '', current_user_role: role, owner: fakeUser, capabilities: { movement_export: false },
    share_token: null, share_token_expires_at: null, share_link_active: false,
    custom_field_definitions: [], swimlane_custom_field_definitions: defs,
  }
}

const rule = (id: number, field: number | null, op: 'is' | 'is_not' | 'between' | 'contains', extra: Record<string, unknown> = {}) =>
  ({ kind: 'rule' as const, id, join: 'and' as const, field, op, ...extra })

function Harness({ initial, board = makeBoard(), onState, barProps }: { initial?: LaneFilter; board?: BoardFull; onState?: (f: FilterState) => void; barProps?: Partial<React.ComponentProps<typeof FilterBar>> }) {
  const [filters, setFilters] = useState<FilterState>(initial ? { ...EMPTY_FILTER, laneFilter: initial } : EMPTY_FILTER)
  return (
    <FilterBar
      board={board}
      filters={filters}
      onChange={(f) => { setFilters(f); onState?.(f) }}
      hiddenLaneCount={2}
      hiddenCount={3}
      {...barProps}
    />
  )
}

const openPopover = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole('button', { name: /^Lane filters(, \d+ active)?$/ }))
  return screen.findByRole('dialog', { name: 'Lane filters' })
}

describe('Lanes trigger', () => {
  it('is hidden when the viewer can rule on no swimlane field (admin-only ones hidden)', () => {
    render(<Harness board={makeBoard([MARGIN], 'member')} />)
    expect(screen.queryByRole('button', { name: /^Lane filters(, \d+ active)?$/ })).not.toBeInTheDocument()
  })

  // #2336 — the built-ins are always rulable, so the gate is laneFilterAvailable.
  it('is shown without custom fields once the board has two lanes or a lane filter', () => {
    const { unmount } = render(<Harness board={withLanes(makeBoard([], 'member'), [swimlane(1, {})])} />)
    expect(screen.queryByRole('button', { name: /^Lane filters(, \d+ active)?$/ })).not.toBeInTheDocument()
    unmount()
    const two = render(<Harness board={withLanes(makeBoard([], 'member'), [swimlane(1, {}), swimlane(2, {})])} />)
    expect(screen.getByRole('button', { name: 'Lane filters' })).toBeInTheDocument()
    two.unmount()
    const lf: LaneFilter = { items: [{ kind: 'rule', id: 1, join: 'and', field: 'name', op: 'is', value: 'Lane 1' }] }
    render(<Harness initial={lf} board={withLanes(makeBoard([], 'member'), [swimlane(1, {})])} />)
    expect(screen.getByRole('button', { name: 'Lane filters, 1 active' })).toBeInTheDocument()
    // A real space before the badge keeps the visible text a whole-word match for the name (#2467).
    expect(screen.getByRole('button', { name: 'Lane filters, 1 active' }).textContent).toBe('Lane filters 1')
  })

  it('names the active rule count and counts lane rules as one filter dimension', () => {
    const lf: LaneFilter = { items: [rule(1, 1, 'is', { value: 'Priya' }), rule(2, 2, 'between', { min: '5' }), rule(3, null, 'is')] }
    render(<Harness initial={lf} />)
    const trigger = screen.getByRole('button', { name: 'Lane filters, 2 active' })
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(countActiveFilters({ ...EMPTY_FILTER, laneFilter: lf })).toBe(1)
    expect(screen.getByRole('button', { name: 'Clear all' })).toBeInTheDocument()
  })

  it('shows lane and card counts in the always-mounted status', () => {
    render(<Harness />)
    expect(screen.getByRole('status', { name: '' })).toHaveTextContent('2 lanes hidden · 3 cards hidden')
  })
})

describe('LaneFilterPopover', () => {
  it('opens on the empty state with focus on + Add filter, and Escape closes to the trigger', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const dialog = await openPopover(user)
    expect(within(dialog).getByText('No lane filters yet.')).toBeInTheDocument()
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '+ Add filter' })).toHaveFocus())
    expect(screen.getByText('Reads as: all lanes shown')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Lane filters(, \d+ active)?$/ })).toHaveFocus()
  })

  it('builds a rule from the keyboard; it applies live and the Reads-as line follows', async () => {
    const user = userEvent.setup()
    const onState = vi.fn()
    render(<Harness onState={onState} />)
    const dialog = await openPopover(user)
    await user.click(within(dialog).getByRole('button', { name: '+ Add filter' }))
    const fieldTrigger = within(dialog).getByRole('button', { name: /Filter 1 field$/ })
    await waitFor(() => expect(fieldTrigger).toHaveFocus())
    expect(screen.getByText('Reads as: all lanes shown · 1 incomplete filter ignored')).toBeInTheDocument()
    await user.click(fieldTrigger)
    // Admin sees the admin-only field, marked with the padlock.
    const margin = within(dialog).getByRole('menuitem', { name: /Margin/ })
    expect(within(margin).getByRole('img', { name: 'Admin-only field' })).toBeInTheDocument()
    await user.click(within(dialog).getByRole('menuitem', { name: 'AE' }))
    await user.click(within(dialog).getByRole('button', { name: /Filter 1 value/ }))
    await user.click(within(dialog).getByRole('menuitem', { name: 'Priya' }))
    expect(screen.getByText('Reads as: AE is Priya')).toBeInTheDocument()
    expect(onState.mock.calls.at(-1)![0].laneFilter.items[0]).toMatchObject({ field: 1, op: 'is', value: 'Priya' })
    await user.click(within(dialog).getByRole('button', { name: /Filter 1 operator$/ }))
    await user.click(within(dialog).getByRole('menuitem', { name: 'is not' }))
    expect(screen.getByText('Reads as: AE is not Priya')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Done' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Lane filters, 1 active' })).toHaveFocus()
  })

  it('builds a checkbox rule with Yes or No and a multi-select rule with an entry (#2438)', async () => {
    const user = userEvent.setup()
    const onState = vi.fn()
    render(<Harness board={makeBoard([SIGNED, REGIONS], 'member')} onState={onState} />)
    const dialog = await openPopover(user)
    await user.click(within(dialog).getByRole('button', { name: '+ Add filter' }))
    await user.click(within(dialog).getByRole('button', { name: /Filter 1 field$/ }))
    await user.click(within(dialog).getByRole('menuitem', { name: 'Signed' }))
    await user.click(within(dialog).getByRole('button', { name: /Filter 1 value/ }))
    await user.click(within(dialog).getByRole('menuitem', { name: 'Yes' }))
    expect(screen.getByText('Reads as: Signed: Yes')).toBeInTheDocument()
    expect(onState.mock.calls.at(-1)![0].laneFilter.items[0]).toMatchObject({ field: 5, op: 'is', value: 'true' })
    await user.click(within(dialog).getByRole('button', { name: /Filter 1 field$/ }))
    await user.click(within(dialog).getByRole('menuitem', { name: 'Pricing regions' }))
    await user.click(within(dialog).getByRole('button', { name: /Filter 1 operator$/ }))
    await user.click(within(dialog).getByRole('menuitem', { name: 'is not' }))
    // 44px touch target on phones (#2659).
    expect(within(dialog).getByRole('button', { name: /Filter 1 value/ })).toHaveClass('max-sm:min-h-11')
    await user.click(within(dialog).getByRole('button', { name: /Filter 1 value/ }))
    await user.click(within(dialog).getByRole('checkbox', { name: 'EMEA' }))
    expect(screen.getByText('Reads as: Pricing regions: not EMEA')).toBeInTheDocument()
    expect(onState.mock.calls.at(-1)![0].laneFilter.items[0]).toMatchObject({ field: 7, op: 'is_not', value: 'EMEA' })
    // One value keeps the one-value shape (#2659).
    expect(JSON.parse(JSON.stringify(onState.mock.calls.at(-1)![0].laneFilter.items[0]))).not.toHaveProperty('values')
  })

  it('a multi-select rule picks several values with the checklist, in choice order (#2659)', async () => {
    const user = userEvent.setup()
    const onState = vi.fn()
    const MANY = def(7, 'Pricing regions', 'multi_select', { choices: ['EMEA', 'APAC', 'AMER'] })
    render(<Harness board={makeBoard([MANY], 'member')} onState={onState} />)
    const dialog = await openPopover(user)
    await user.click(within(dialog).getByRole('button', { name: '+ Add filter' }))
    await user.click(within(dialog).getByRole('button', { name: /Filter 1 field$/ }))
    await user.click(within(dialog).getByRole('menuitem', { name: 'Pricing regions' }))
    const trigger = within(dialog).getByRole('button', { name: 'Choose values, Filter 1 value' })
    await user.click(trigger)
    // The checklist stays inside the popover, so picking in it never closes the popover.
    const menu = within(dialog).getByRole('group', { name: 'Filter 1 values' })
    await user.click(within(menu).getByRole('checkbox', { name: 'APAC' }))
    await user.click(within(menu).getByRole('checkbox', { name: 'EMEA' }))
    expect(screen.getByRole('dialog', { name: 'Lane filters' })).toBeInTheDocument()
    expect(screen.getByText('Reads as: Pricing regions: EMEA, APAC')).toBeInTheDocument()
    const saved = onState.mock.calls.at(-1)![0].laneFilter.items[0]
    expect(saved).toMatchObject({ field: 7, op: 'is', values: ['EMEA', 'APAC'] })
    expect(JSON.parse(JSON.stringify(saved))).not.toHaveProperty('value')
    expect(within(dialog).getByRole('button', { name: 'EMEA, APAC, Filter 1 value' })).toBeInTheDocument()
    // Escape closes only the checklist.
    await user.keyboard('{Escape}')
    expect(within(dialog).queryByRole('group', { name: 'Filter 1 values' })).not.toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Lane filters' })).toBeInTheDocument()
    // Unticking back to one value returns to the one-value shape.
    await user.click(within(dialog).getByRole('button', { name: /Filter 1 value/ }))
    await user.click(within(dialog).getByRole('checkbox', { name: 'APAC' }))
    expect(onState.mock.calls.at(-1)![0].laneFilter.items[0]).toMatchObject({ value: 'EMEA' })
    expect(JSON.parse(JSON.stringify(onState.mock.calls.at(-1)![0].laneFilter.items[0]))).not.toHaveProperty('values')
    // Unticking the last one leaves a half-built rule that filters nothing.
    await user.click(within(dialog).getByRole('checkbox', { name: 'EMEA' }))
    expect(onState.mock.calls.at(-1)![0].laneFilter.items[0]).toMatchObject({ value: '' })
    expect(screen.getByText(/1 incomplete filter ignored/)).toBeInTheDocument()
  })

  it('refuses a tick past the values cap and still allows unticking (#2659)', async () => {
    const user = userEvent.setup()
    const onState = vi.fn()
    const choices = Array.from({ length: 101 }, (_, i) => `r${i}`)
    const WIDE = def(7, 'Pricing regions', 'multi_select', { choices })
    const lf: LaneFilter = { items: [rule(1, 7, 'is', { values: choices.slice(0, 100) })] }
    render(<Harness initial={lf} board={makeBoard([WIDE], 'member')} onState={onState} />)
    const dialog = await openPopover(user)
    await user.click(within(dialog).getByRole('button', { name: /Filter 1 value/ }))
    await user.click(within(dialog).getByRole('checkbox', { name: 'r100' }))
    expect(onState).not.toHaveBeenCalled()
    expect(within(dialog).getByRole('checkbox', { name: 'r100' })).not.toBeChecked()
    await user.click(within(dialog).getByRole('checkbox', { name: 'r0' }))
    expect(onState.mock.calls.at(-1)![0].laneFilter.items[0].values).toHaveLength(99)
  })

  it('shows a several-value lane rule as one Lane filters chip, and keeps a stored value that is no longer a choice (#2659)', async () => {
    const user = userEvent.setup()
    const lf: LaneFilter = { items: [rule(1, 7, 'is_not', { values: ['EMEA', 'LATAM'] })] }
    render(<Harness initial={lf} board={makeBoard([REGIONS], 'member')} />)
    const chip = document.querySelector('[data-lane-chip]') as HTMLElement
    expect(chip).toHaveTextContent('Pricing regions: none of EMEA, LATAM')
    const dialog = await openPopover(user)
    const trigger = within(dialog).getByRole('button', { name: 'EMEA, LATAM (not a choice), Filter 1 value' })
    // A truncated list stays readable from the trigger's title.
    expect(trigger.querySelector('span[title]')).toHaveAttribute('title', 'EMEA, LATAM (not a choice)')
    await user.click(trigger)
    expect(within(dialog).getByRole('checkbox', { name: 'LATAM (not a choice)' })).toBeChecked()
    expect(within(dialog).getByRole('checkbox', { name: 'APAC' })).not.toBeChecked()
    // Tab off the last checkbox closes the inline checklist; the popover stays open.
    within(dialog).getByRole('checkbox', { name: 'LATAM (not a choice)' }).focus()
    await user.tab()
    expect(within(dialog).queryByRole('group', { name: 'Filter 1 values' })).not.toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Lane filters' })).toBeInTheDocument()
    // Moving between checkboxes inside it does not close it.
    await user.click(within(dialog).getByRole('button', { name: /Filter 1 value/ }))
    within(dialog).getByRole('checkbox', { name: 'EMEA' }).focus()
    await user.tab()
    expect(within(dialog).getByRole('group', { name: 'Filter 1 values' })).toBeInTheDocument()
  })

  it('shows a checkbox lane rule as a Lane filters chip', () => {
    const lf: LaneFilter = { items: [rule(1, 5, 'is', { value: 'true' })] }
    render(<Harness initial={lf} board={makeBoard([SIGNED], 'member')} />)
    const chip = document.querySelector('[data-lane-chip]') as HTMLElement
    expect(chip).toHaveTextContent('Lane filters')
    expect(chip).toHaveTextContent('Signed: Yes')
  })

  it('does not offer admin-only fields to a non-admin', async () => {
    const user = userEvent.setup()
    render(<Harness board={makeBoard([AE, MARGIN], 'member')} />)
    const dialog = await openPopover(user)
    await user.click(within(dialog).getByRole('button', { name: '+ Add filter' }))
    await user.click(within(dialog).getByRole('button', { name: /Filter 1 field$/ }))
    expect(within(dialog).getByRole('menuitem', { name: 'AE' })).toBeInTheDocument()
    expect(within(dialog).queryByRole('menuitem', { name: /Margin/ })).not.toBeInTheDocument()
  })

  it('And/Or connectors are pressed buttons named for the pair they join', async () => {
    const user = userEvent.setup()
    const lf: LaneFilter = { items: [rule(1, 1, 'is', { value: 'Priya' }), rule(2, 2, 'between', { min: '50000' }), { kind: 'group', id: 3, join: 'or', rules: [rule(4, 1, 'is', { value: 'Sam' })] }] }
    render(<Harness initial={lf} />)
    const dialog = await openPopover(user)
    const first = within(dialog).getByRole('group', { name: 'Join filter 1 and filter 2' })
    expect(within(first).getByRole('button', { name: 'And' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(first).getByRole('button', { name: 'Or' })).toHaveAttribute('aria-pressed', 'false')
    // #2877: only the pressed half draws the check; the idle half pads by the slot's room.
    expect(within(within(first).getByRole('button', { name: 'And' })).getByTestId('active-mark')).toBeInTheDocument()
    expect(within(first).getByRole('button', { name: 'Or' }).querySelector('[aria-hidden="true"]')).toBeNull()
    expect(within(first).getByRole('button', { name: 'And' })).toHaveClass('px-2')
    expect(within(first).getByRole('button', { name: 'Or' })).toHaveClass('px-[1rem]')
    expect(within(dialog).getByRole('group', { name: 'Join filter 2 and group 1' })).toBeInTheDocument()
    expect(screen.getByText('Reads as: (AE is Priya and Deal value 50,000 or more) or (AE is Sam)')).toBeInTheDocument()
    await user.click(within(first).getByRole('button', { name: 'Or' }))
    expect(within(first).getByRole('button', { name: 'Or' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(within(first).getByRole('button', { name: 'Or' })).getByTestId('active-mark')).toBeInTheDocument()
    expect(within(first).getByRole('button', { name: 'And' }).querySelector('[aria-hidden="true"]')).toBeNull()
    expect(screen.getByText('Reads as: AE is Priya or Deal value 50,000 or more or (AE is Sam)')).toBeInTheDocument()
  })

  it('removing a rule focuses the next row, then the previous, then + Add filter', async () => {
    const user = userEvent.setup()
    const lf: LaneFilter = { items: [rule(1, 1, 'is', { value: 'Priya' }), rule(2, 2, 'between', { min: '5' })] }
    render(<Harness initial={lf} />)
    const dialog = await openPopover(user)
    await user.click(within(dialog).getByRole('button', { name: 'Remove filter 1: AE is Priya' }))
    await waitFor(() => expect(within(dialog).getByRole('button', { name: /Filter 1 field$/ })).toHaveFocus())
    await user.click(within(dialog).getByRole('button', { name: 'Remove filter 1: Deal value 5 or more' }))
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '+ Add filter' })).toHaveFocus())
    expect(within(dialog).getByText('No lane filters yet.')).toBeInTheDocument()
  })

  it('adds a group, a filter to it, and removes the group', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const dialog = await openPopover(user)
    await user.click(within(dialog).getByRole('button', { name: '+ Add group' }))
    expect(within(dialog).getByText('Group 1')).toBeInTheDocument()
    await waitFor(() => expect(within(dialog).getByRole('button', { name: /Filter 1 field$/ })).toHaveFocus())
    await user.click(within(dialog).getByRole('button', { name: '+ Add filter to group' }))
    await waitFor(() => expect(within(dialog).getByRole('button', { name: /Filter 2 field$/ })).toHaveFocus())
    expect(within(dialog).getByRole('group', { name: 'Join filter 1 and filter 2' })).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Remove group 1' }))
    expect(within(dialog).queryByText('Group 1')).not.toBeInTheDocument()
  })

  it('edits a number range with Any placeholders', async () => {
    const user = userEvent.setup()
    render(<Harness initial={{ items: [rule(1, 2, 'between')] }} />)
    const dialog = await openPopover(user)
    const from = within(dialog).getByRole('textbox', { name: 'Filter 1 Deal value from' })
    expect(from).toHaveAttribute('placeholder', 'Any')
    await user.type(within(dialog).getByRole('textbox', { name: 'Filter 1 Deal value to' }), '900')
    expect(screen.getByText('Reads as: Deal value up to 900')).toBeInTheDocument()
  })

  it('text field: is offers the lanes\' values sorted, is not and contains follow (#2226)', async () => {
    const user = userEvent.setup()
    const onState = vi.fn()
    const board = withLanes(makeBoard([AE, NOTES]), [
      swimlane(1, { 4: 'Olivia Grant' }), swimlane(2, { 4: ' Ethan Ross ' }), swimlane(3, { 4: 'ethan ross' }), swimlane(4, {}),
    ])
    render(<Harness board={board} onState={onState} />)
    const dialog = await openPopover(user)
    await user.click(within(dialog).getByRole('button', { name: '+ Add filter' }))
    await user.click(within(dialog).getByRole('button', { name: /Filter 1 field$/ }))
    await user.click(within(dialog).getByRole('menuitem', { name: 'Notes' }))
    await user.click(within(dialog).getByRole('button', { name: /Filter 1 value/ }))
    const menu = within(dialog).getAllByRole('menuitem').map((m) => m.textContent)
    expect(menu).toEqual(['Ethan Ross', 'Olivia Grant'])
    await user.click(within(dialog).getByRole('menuitem', { name: 'Ethan Ross' }))
    expect(screen.getByText('Reads as: Notes is Ethan Ross')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: /Filter 1 operator$/ }))
    expect(within(dialog).getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['is', 'is not', 'contains', 'does not contain', 'matches wildcard'])
    await user.click(within(dialog).getByRole('menuitem', { name: 'is not' }))
    expect(screen.getByText('Reads as: Notes is not Ethan Ross')).toBeInTheDocument()
    // Switching to contains carries the value into the text box.
    await user.click(within(dialog).getByRole('button', { name: /Filter 1 operator$/ }))
    await user.click(within(dialog).getByRole('menuitem', { name: 'contains' }))
    const box = within(dialog).getByRole('textbox', { name: 'Filter 1 Notes contains' })
    expect(box).toHaveValue('Ethan Ross')
    expect(box).toHaveAttribute('maxLength', '500')
    await user.clear(box)
    expect(screen.getByText('Reads as: all lanes shown · 1 incomplete filter ignored')).toBeInTheDocument()
    await user.type(box, 'ross')
    expect(screen.getByText('Reads as: Notes contains ross')).toBeInTheDocument()
    expect(onState.mock.calls.at(-1)![0].laneFilter.items[0]).toMatchObject({ field: 4, op: 'contains', value: 'ross' })
    // #2227: the typed operators share the input; wildcard adds a hint.
    await user.click(within(dialog).getByRole('button', { name: /Filter 1 operator$/ }))
    await user.click(within(dialog).getByRole('menuitem', { name: 'matches wildcard' }))
    const wbox = within(dialog).getByRole('textbox', { name: 'Filter 1 Notes matches wildcard' })
    expect(wbox).toHaveValue('ross')
    expect(wbox).toHaveAccessibleDescription(/for any text.*matches any part of the value/)
    expect(screen.getByText('Reads as: Notes matches wildcard ross')).toBeInTheDocument()
    expect(onState.mock.calls.at(-1)![0].laneFilter.items[0]).toMatchObject({ op: 'wildcard', value: 'ross' })
    await user.click(within(dialog).getByRole('button', { name: /Filter 1 operator$/ }))
    await user.click(within(dialog).getByRole('menuitem', { name: 'does not contain' }))
    expect(screen.getByText('Reads as: Notes does not contain ross')).toBeInTheDocument()
    expect(within(dialog).queryByText(/for any text/)).not.toBeInTheDocument()
    // Back to is: typed text that names no lane value is dropped.
    await user.click(within(dialog).getByRole('button', { name: /Filter 1 operator$/ }))
    await user.click(within(dialog).getByRole('menuitem', { name: 'is' }))
    expect(onState.mock.calls.at(-1)![0].laneFilter.items[0].value).toBeUndefined()
    expect(within(dialog).getByRole('button', { name: /Filter 1 value/ })).toHaveTextContent('Choose a value')
  })

  it('contains back to is keeps typed text that names a lane value, in its spelling', async () => {
    const user = userEvent.setup()
    const onState = vi.fn()
    const board = withLanes(makeBoard([SITE]), [swimlane(1, { 6: 'https://A.example' })])
    render(<Harness board={board} onState={onState} initial={{ items: [rule(1, 6, 'contains', { value: ' https://a.example' })] }} />)
    const dialog = await openPopover(user)
    await user.click(within(dialog).getByRole('button', { name: /Filter 1 operator$/ }))
    await user.click(within(dialog).getByRole('menuitem', { name: 'is not' }))
    expect(onState.mock.calls.at(-1)![0].laneFilter.items[0]).toMatchObject({ op: 'is_not', value: 'https://A.example' })
    expect(screen.getByText('Reads as: Site is not https://A.example')).toBeInTheDocument()
  })

  it('a stored text value no lane carries stays selectable; no values at all says so', async () => {
    const user = userEvent.setup()
    const board = withLanes(makeBoard([NOTES]), [swimlane(1, { 4: 'Olivia Grant' })])
    const { unmount } = render(<Harness board={board} initial={{ items: [rule(1, 4, 'is', { value: 'Zed' })] }} />)
    let dialog = await openPopover(user)
    const value = within(dialog).getByRole('button', { name: /Filter 1 value/ })
    expect(value).toHaveTextContent('Zed (no lane has this)')
    await user.click(value)
    expect(within(dialog).getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Olivia Grant', 'Zed (no lane has this)'])
    unmount()
    render(<Harness board={makeBoard([NOTES])} initial={{ items: [rule(1, 4, 'is')] }} />)
    dialog = await openPopover(user)
    expect(within(dialog).getByText('No lane has a value yet. Use contains or matches wildcard to match text.')).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: /Filter 1 value/ })).not.toBeInTheDocument()
  })

  it('Escape inside an open inner menu closes only that menu', async () => {
    const user = userEvent.setup()
    render(<Harness initial={{ items: [rule(1, null, 'is')] }} />)
    const dialog = await openPopover(user)
    await user.click(within(dialog).getByRole('button', { name: /Filter 1 field$/ }))
    expect(within(dialog).getByRole('menuitem', { name: 'AE' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(within(dialog).queryByRole('menuitem', { name: 'AE' })).not.toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Lane filters' })).toBeInTheDocument()
  })

  // #2231 — inner menus are in-flow, so an open one needs room in the scrolling list.
  describe('reserves room for an open inner menu (#2231)', () => {
    const listOf = (dialog: HTMLElement) => dialog.querySelector('.overflow-y-auto') as HTMLElement

    it('field menu on a short list: reserved min-height while open, dropped on close', async () => {
      const user = userEvent.setup()
      render(<Harness initial={{ items: [rule(1, 1, 'is', { value: 'Priya' }), rule(2, null, 'is')] }} />)
      const dialog = await openPopover(user)
      expect(listOf(dialog).style.minHeight).toBe('')
      await user.click(within(dialog).getByRole('button', { name: /Filter 2 field$/ }))
      expect(listOf(dialog).style.minHeight).toMatch(/^min\(\d+px, /)
      await user.keyboard('{Escape}')
      expect(listOf(dialog).style.minHeight).toBe('')
    })

    it('covers the operator and value menus, and rows inside a group', async () => {
      const user = userEvent.setup()
      const lf: LaneFilter = { items: [{ kind: 'group' as const, id: 9, join: 'and' as const, rules: [rule(1, 1, 'is', { value: 'Priya' })] }] }
      render(<Harness initial={lf} />)
      const dialog = await openPopover(user)
      for (const name of [/Filter 1 operator$/, /Filter 1 value/, /Filter 1 field$/]) {
        await user.click(within(dialog).getByRole('button', { name }))
        expect(listOf(dialog).style.minHeight).toMatch(/^min\(\d+px, /)
        await user.keyboard('{Escape}')
        expect(listOf(dialog).style.minHeight).toBe('')
      }
    })

    it('stays reserved until the last of two open menus closes', async () => {
      const user = userEvent.setup()
      render(<Harness initial={{ items: [rule(1, 1, 'is', { value: 'Priya' }), rule(2, null, 'is')] }} />)
      const dialog = await openPopover(user)
      await user.click(within(dialog).getByRole('button', { name: /Filter 2 field$/ }))
      // fireEvent skips the mousedown a real click sends, so the first menu stays open.
      fireEvent.click(within(dialog).getByRole('button', { name: /Filter 1 value/ }))
      expect(listOf(dialog).style.minHeight).toMatch(/^min\(\d+px, /)
      await user.keyboard('{Escape}')
      expect(listOf(dialog).style.minHeight).toMatch(/^min\(\d+px, /)
      await user.keyboard('{Escape}')
      expect(listOf(dialog).style.minHeight).toBe('')
    })

    it('does not stay reserved when the row of an open menu is removed', async () => {
      const user = userEvent.setup()
      render(<Harness initial={{ items: [rule(1, 1, 'is', { value: 'Priya' }), rule(2, null, 'is')] }} />)
      const dialog = await openPopover(user)
      await user.click(within(dialog).getByRole('button', { name: /Filter 2 field$/ }))
      expect(listOf(dialog).style.minHeight).toMatch(/^min\(\d+px, /)
      fireEvent.click(within(dialog).getByRole('button', { name: 'Remove filter 2: incomplete' }))
      await waitFor(() => expect(within(dialog).queryByRole('button', { name: /Filter 2 field$/ })).not.toBeInTheDocument())
      expect(listOf(dialog).style.minHeight).toBe('')
    })
  })

  it('stops single-key board shortcuts from firing inside the dialog', async () => {
    const user = userEvent.setup()
    const docKey = vi.fn()
    document.addEventListener('keydown', docKey)
    render(<Harness />)
    await openPopover(user)
    await waitFor(() => expect(screen.getByRole('button', { name: '+ Add filter' })).toHaveFocus())
    await user.keyboard('f')
    expect(docKey).not.toHaveBeenCalled()
    document.removeEventListener('keydown', docKey)
  })

  it('clears every lane rule from the footer', async () => {
    const user = userEvent.setup()
    const onState = vi.fn()
    render(<Harness initial={{ items: [rule(1, 1, 'is', { value: 'Priya' })] }} onState={onState} />)
    const dialog = await openPopover(user)
    await user.click(within(dialog).getByRole('button', { name: 'Clear lane filters' }))
    expect(onState.mock.calls.at(-1)![0]).not.toHaveProperty('laneFilter')
  })

  it('an outside click closes without moving focus to the trigger', async () => {
    const user = userEvent.setup()
    render(<><Harness /><button>elsewhere</button></>)
    await openPopover(user)
    await user.click(screen.getByRole('button', { name: 'elsewhere' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Lane filters(, \d+ active)?$/ })).not.toHaveFocus()
  })
})

describe('lane chips', () => {
  it('render after card chips with a Lane filters tag, join words, and the "{label}, remove" name', () => {
    const lf: LaneFilter = { items: [rule(1, 1, 'is', { value: 'Priya' }), { kind: 'group', id: 2, join: 'or', rules: [rule(3, 1, 'is', { value: 'Sam' })] }] }
    render(<Harness initial={lf} />)
    const group = screen.getByRole('group', { name: 'Active filters' })
    expect(within(group).getAllByRole('button', { name: 'Lane filters: AE is Priya, remove' }).length).toBeGreaterThan(0)
    expect(within(group).getAllByRole('button', { name: 'Lane filters: (AE is Sam), remove' }).length).toBeGreaterThan(0)
    expect(within(group).getByText('or')).toBeInTheDocument()
  })

  it('dismissing a chip removes that item and moves focus to the next chip, else the trigger', async () => {
    const user = userEvent.setup()
    const lf: LaneFilter = { items: [rule(1, 1, 'is', { value: 'Priya' }), rule(2, 2, 'between', { min: '5' })] }
    render(<Harness initial={lf} />)
    const chip = () => screen.getAllByRole('button', { name: /^Lane filters: / })[0]
    act(() => chip().focus())
    await user.keyboard('{Delete}')
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('Lane filters: Deal value 5 or more, remove'))
    await user.keyboard('{Delete}')
    await waitFor(() => expect(screen.getByRole('button', { name: /^Lane filters(, \d+ active)?$/ })).toHaveFocus())
    expect(screen.queryByRole('group', { name: 'Active filters' })).not.toBeInTheDocument()
  })
})

describe('lane chips: edit and undo (#2696)', () => {
  it('a lane chip opens the Lanes row on click and its removal goes through the undo callback', async () => {
    const user = userEvent.setup()
    const onEdit = vi.fn()
    const undoable = vi.fn()
    const lf: LaneFilter = { items: [rule(1, 1, 'is', { value: 'Priya' }), rule(2, 2, 'between', { min: '5' })] }
    render(<Harness initial={lf} barProps={{ onEditChip: onEdit, onChangeUndoable: undoable }} />)
    const chip = screen.getByRole('button', { name: 'Lane filters: AE is Priya. Enter to edit, Delete to remove.' })
    await user.click(chip)
    expect(onEdit).toHaveBeenCalledWith('lanes', chip, 'lanes')
    act(() => chip.focus())
    await user.keyboard('{Delete}')
    expect(undoable).toHaveBeenCalledWith(expect.objectContaining({ laneFilter: expect.anything() }), 'Lane filters: AE is Priya removed')
  })
})

describe('LaneFilterPopover — built-in fields (#2336)', () => {
  const LANES = [
    { ...swimlane(1, { 4: 'gold' }), name: 'Acme Corp', contact_email: 'pat@acme.com' },
    { ...swimlane(2, {}), name: 'Globex', contact_email: '' },
  ] as Swimlane[]
  const fieldMenu = async (user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement) => {
    await user.click(within(dialog).getByRole('button', { name: '+ Add filter' }))
    await user.click(within(dialog).getByRole('button', { name: /Filter 1 field$/ }))
    return within(dialog).getByRole('menu')
  }

  it('lists Lane name and Contact email under Built-in, then custom fields, for an admin', async () => {
    const user = userEvent.setup()
    render(<Harness board={withLanes(makeBoard([NOTES, MARGIN]), LANES)} />)
    const menu = await fieldMenu(user, await openPopover(user))
    expect(within(menu).getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Lane name', 'Contact email', 'Health', 'Lane', 'Margin', 'Notes'].map((n) => expect.stringContaining(n)))
    const builtIn = within(menu).getByRole('group', { name: 'Built-in' })
    expect(within(builtIn).getAllByRole('menuitem')).toHaveLength(4)
    expect(within(menu).getByRole('group', { name: 'Custom fields' })).toBeInTheDocument()
    expect(within(within(menu).getByRole('menuitem', { name: /Contact email/ })).getByRole('img', { name: 'Admin-only field' })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: 'Contact email Admin-only field' })).toBeInTheDocument()
  })

  it('shows no headings and no Contact email to a member without custom fields', async () => {
    const user = userEvent.setup()
    render(<Harness board={withLanes(makeBoard([], 'member'), LANES)} />)
    const menu = await fieldMenu(user, await openPopover(user))
    expect(within(menu).getAllByRole('menuitem').map((m) => m.textContent)).toEqual([expect.stringContaining('Lane name'), expect.stringContaining('Health'), expect.stringContaining('Lane')])
    expect(within(menu).queryByRole('group')).not.toBeInTheDocument()
    expect(within(menu).queryByText('Built-in')).not.toBeInTheDocument()
  })

  it('Health offers the status values with is / is not / is set / is empty and hides the value for presence ops (#2247)', async () => {
    const user = userEvent.setup()
    const lanes = [
      { ...swimlane(1, {}), name: 'Acme', effective_health_status: 'at_risk' },
      { ...swimlane(2, {}), name: 'Globex', effective_health_status: null },
    ] as Swimlane[]
    render(<Harness board={withLanes(makeBoard([], 'member'), lanes)} />)
    const dialog = await openPopover(user)
    const menu = await fieldMenu(user, dialog)
    await user.click(within(menu).getByRole('menuitem', { name: 'Health' }))
    await user.click(within(dialog).getByRole('button', { name: /Filter 1 value/ }))
    expect(within(within(dialog).getByRole('menu')).getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['On track', 'At risk', 'Off track'])
    await user.click(within(dialog).getByRole('menuitem', { name: 'At risk' }))
    expect(dialog).toHaveTextContent('Reads as: Health is At risk')
    await user.click(within(dialog).getByRole('button', { name: /Filter 1 operator$/ }))
    expect(within(within(dialog).getByRole('menu')).getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['is', 'is not', 'is set', 'is empty'])
    await user.click(within(dialog).getByRole('menuitem', { name: 'is empty' }))
    expect(dialog).toHaveTextContent('Reads as: Health is empty')
    expect(within(dialog).queryByRole('button', { name: /Filter 1 value/ })).not.toBeInTheDocument()
  })

  it('picking a built-in starts at is; Contact email typed ops use the @acme.com placeholder', async () => {
    const user = userEvent.setup()
    const onState = vi.fn()
    render(<Harness board={withLanes(makeBoard([NOTES]), LANES)} onState={onState} />)
    const dialog = await openPopover(user)
    const menu = await fieldMenu(user, dialog)
    await user.click(within(menu).getByRole('menuitem', { name: /Contact email/ }))
    expect(onState.mock.calls.at(-1)![0].laneFilter.items[0]).toMatchObject({ field: 'contact_email', op: 'is' })
    await user.click(within(dialog).getByRole('button', { name: /Filter 1 value/ }))
    await user.click(within(dialog).getByRole('menuitem', { name: 'pat@acme.com' }))
    expect(screen.getByText('Reads as: Contact email is pat@acme.com')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: /Filter 1 operator$/ }))
    await user.click(within(dialog).getByRole('menuitem', { name: 'contains' }))
    const input = within(dialog).getByRole('textbox', { name: 'Filter 1 Contact email contains' })
    expect(input).toHaveAttribute('placeholder', 'e.g. @acme.com')
    // Lane name keeps the generic placeholder.
    await user.click(within(dialog).getByRole('button', { name: /Filter 1 field$/ }))
    await user.click(within(dialog).getByRole('menuitem', { name: 'Lane name' }))
    await user.click(within(dialog).getByRole('button', { name: /Filter 1 operator$/ }))
    await user.click(within(dialog).getByRole('menuitem', { name: 'contains' }))
    expect(within(dialog).getByRole('textbox', { name: 'Filter 1 Lane name contains' })).toHaveAttribute('placeholder', 'Text to match')
  })

  it('suffixes a built-in whose name a custom field shares, in the picker, trigger, chip and Reads as', async () => {
    const user = userEvent.setup()
    const CLASH = def(7, 'Lane Name', 'text')
    const lf: LaneFilter = { items: [{ kind: 'rule', id: 1, join: 'and', field: 'name', op: 'is', value: 'Globex' }] }
    render(<Harness initial={lf} board={withLanes(makeBoard([CLASH]), LANES)} />)
    expect(within(screen.getByRole('group', { name: 'Active filters' })).getAllByRole('button', { name: 'Lane filters: Lane name (built-in) is Globex, remove' }).length).toBeGreaterThan(0)
    const dialog = await openPopover(user)
    expect(within(dialog).getByText('Reads as: Lane name (built-in) is Globex')).toBeInTheDocument()
    const trigger = within(dialog).getByRole('button', { name: /Filter 1 field$/ })
    expect(trigger).toHaveTextContent('Lane name (built-in)')
    // The w-40 trigger truncates, so the full name is on the title (#2336).
    expect(trigger).toHaveAttribute('title', 'Lane name (built-in)')
    await user.click(trigger)
    expect(within(dialog).getByRole('menuitem', { name: 'Lane Name' })).toBeInTheDocument()
  })
})

describe('Hide lanes with no matching cards (#2214) and ignored rules (#2337)', () => {
  function Harness2({ initial, cardFilterActive = false, ignored = 0, onState }: { initial?: LaneFilter; cardFilterActive?: boolean; ignored?: number; onState?: (f: FilterState) => void }) {
    const [filters, setFilters] = useState<FilterState>(initial ? { ...EMPTY_FILTER, laneFilter: initial } : EMPTY_FILTER)
    return (
      <FilterBar
        board={makeBoard()}
        filters={filters}
        onChange={(f) => { setFilters(f); onState?.(f) }}
        cardFilterActive={cardFilterActive}
        ignoredLaneRuleCount={ignored}
      />
    )
  }

  it('is off and disabled while no card filter or chip is active, with the reason', async () => {
    const user = userEvent.setup()
    render(<Harness2 />)
    const dialog = await openPopover(user)
    const box = within(dialog).getByRole('checkbox', { name: 'Hide lanes with no matching cards' })
    expect(box).not.toBeChecked()
    expect(box).toBeDisabled()
    expect(box).toHaveAccessibleDescription('While a card filter or Show chip is active.')
  })

  it('turns on as a setting, not a rule, and survives clearing the rules', async () => {
    const user = userEvent.setup()
    const onState = vi.fn()
    render(<Harness2 cardFilterActive initial={{ items: [rule(1, 1, 'is', { value: 'Priya' })] }} onState={onState} />)
    const dialog = await openPopover(user)
    await user.click(within(dialog).getByRole('checkbox', { name: 'Hide lanes with no matching cards' }))
    expect(onState).toHaveBeenLastCalledWith(expect.objectContaining({ laneFilter: { items: [expect.objectContaining({ id: 1 })], hideUnmatched: true } }))
    await user.click(within(dialog).getByRole('button', { name: 'Clear lane filters' }))
    expect(onState.mock.calls.at(-1)?.[0].laneFilter).toEqual({ items: [], hideUnmatched: true })
    expect(within(dialog).getByRole('checkbox', { name: 'Hide lanes with no matching cards' })).toBeChecked()
    await user.click(within(dialog).getByRole('checkbox', { name: 'Hide lanes with no matching cards' }))
    expect(onState.mock.calls.at(-1)?.[0].laneFilter).toBeUndefined()
  })

  it('says how many rules were ignored, in the popover and in Reads as', async () => {
    const user = userEvent.setup()
    render(<Harness2 ignored={2} />)
    const dialog = await openPopover(user)
    expect(within(dialog).getByTestId('lane-filter-ignored')).toHaveTextContent('2 filters ignored: you cannot use these fields')
    expect(within(dialog).getByRole('status')).toHaveTextContent('Reads as: all lanes shown · 2 filters ignored: you cannot use these fields')
  })

  it('shows no ignored line when nothing was ignored', async () => {
    const user = userEvent.setup()
    render(<Harness2 />)
    const dialog = await openPopover(user)
    expect(within(dialog).queryByTestId('lane-filter-ignored')).not.toBeInTheDocument()
  })
})

// #3005 — the popover opened, then jumped above its trigger, then pinned to the viewport
// bottom as rules were added. It now keeps the side it opened on, capped to the room
// there, and the rule list scrolls inside: the anchored edge never moves.
describe('LaneFilterPopover keeps its side as rules are added (#3005)', () => {
  afterEach(() => { vi.restoreAllMocks() })
  const CHROME = 150
  const ROW = 50
  const isList = (el: HTMLElement) =>
    el.classList.contains('overflow-y-auto') && el.parentElement?.parentElement?.matches('[data-lane-filter-popover]') === true
  // jsdom has no layout: the panel's natural height is its chrome plus ROW per rule row,
  // and an open inner menu is 200px tall. (jsdom viewport: 768px, no visualViewport.)
  // With `wrapAt`, Reads-as also wraps every `wrapAt` characters, adding LINE per extra line.
  const LINE = 20
  const mockLayout = (wrapAt?: number) => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      const panel = this.closest('[data-lane-filter-popover]')
      const rows = panel ? panel.querySelectorAll('[data-lane-row]').length * ROW : 0
      const readsAs = panel?.querySelector('[id$="-reads-as"]')?.textContent ?? ''
      const wrapped = wrapAt ? (Math.max(1, Math.ceil(readsAs.length / wrapAt)) - 1) * LINE : 0
      if (this.getAttribute('role') === 'menu') return 200
      if (this.matches('[data-lane-filter-popover]')) return CHROME + rows + wrapped
      if (isList(this)) return rows
      return 0
    })
  }
  const openAt = async (user: ReturnType<typeof userEvent.setup>, triggerTop: number) => {
    const trigger = screen.getByRole('button', { name: /^Lane filters(, \d+ active)?$/ })
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({
      top: triggerTop, bottom: triggerTop + 30, left: 10, right: 110, width: 100, height: 30, x: 10, y: triggerTop, toJSON: () => ({}),
    } as DOMRect)
    return openPopover(user)
  }
  // The rendered panel is min(natural, cap) tall.
  const edges = (dialog: HTMLElement) => {
    const top = parseFloat(dialog.style.top)
    const cap = parseFloat(dialog.style.maxHeight)
    return { top, cap, bottom: top + Math.min(dialog.offsetHeight, cap) }
  }

  it('opened below a trigger near the top: the top edge stays put and the panel caps', async () => {
    mockLayout()
    const user = userEvent.setup()
    render(<Harness />)
    const dialog = await openAt(user, 40)
    // Below the trigger (40 + 30 + 4), capped to the room there: 768 - 8 - 74.
    expect(edges(dialog)).toMatchObject({ top: 74, cap: 686 })
    for (let i = 0; i < 15; i++) {
      fireEvent.click(within(dialog).getByRole('button', { name: '+ Add filter' }))
      expect(edges(dialog)).toMatchObject({ top: 74, cap: 686 })
    }
    // 15 rows outgrow the room: the panel is capped and the list (min-h-0) scrolls inside it.
    expect(dialog.offsetHeight).toBeGreaterThan(686)
    expect(dialog.querySelector('.overflow-y-auto')).toHaveClass('min-h-0')
    expect(within(dialog).getByRole('button', { name: 'Done' })).toBeInTheDocument()
  })

  it('opened above a trigger near the bottom: the bottom edge stays at the trigger', async () => {
    mockLayout()
    const user = userEvent.setup()
    render(<Harness />)
    const dialog = await openAt(user, 680)
    // 150px does not fit below (714 + 150 > 760), so it opens above: bottom at 680 - 4.
    expect(edges(dialog)).toEqual({ top: 526, cap: 668, bottom: 676 })
    for (let i = 0; i < 15; i++) {
      fireEvent.click(within(dialog).getByRole('button', { name: '+ Add filter' }))
      const e = edges(dialog)
      expect(e.bottom).toBe(676)
      expect(e.cap).toBe(668)
    }
    expect(parseFloat(dialog.style.top)).toBe(8)
  })

  // A typed value (number, date, text) changes no rule or item count, so Reads-as is the
  // only re-measure: without it the panel above grows downward over its trigger.
  it('opened above: Reads-as wrapping as a typed value completes keeps the bottom edge at the trigger', async () => {
    mockLayout(34)
    const user = userEvent.setup()
    render(<Harness initial={{ items: [rule(1, 2, 'between', { min: '5' })] }} />)
    const dialog = await openAt(user, 680)
    const opened = edges(dialog)
    expect(opened.bottom).toBe(676)
    await user.type(within(dialog).getByRole('textbox', { name: 'Filter 1 Deal value to' }), '123456789')
    const readsAs = dialog.querySelector('[id$="-reads-as"]') as HTMLElement
    expect(readsAs.textContent).toMatch(/^Reads as: Deal value .*5.*123,?456,?789$/)
    // Reads-as now wraps to more lines than it opened with: the panel is taller, its top
    // moved up, and its bottom edge has not moved.
    expect(dialog.offsetHeight).toBeGreaterThan(opened.bottom - opened.top)
    expect(parseFloat(dialog.style.top)).toBeLessThan(opened.top)
    expect(edges(dialog).bottom).toBe(676)
  })

  it('keeps the open-menu reserve inside the cap', async () => {
    mockLayout()
    const user = userEvent.setup()
    render(<Harness initial={{ items: [rule(1, null, 'is')] }} />)
    const dialog = await openAt(user, 500)
    // Below at 534 with 226px of room; the chrome takes 150, leaving the list 76px.
    expect(edges(dialog)).toMatchObject({ top: 534, cap: 226 })
    await user.click(within(dialog).getByRole('button', { name: /Filter 1 field$/ }))
    // The menu wants 208px (its 200 plus 8); the list gets the 76 it has and scrolls.
    expect((dialog.querySelector('.overflow-y-auto') as HTMLElement).style.minHeight).toMatch(/^min\(76px, /)
    expect(edges(dialog)).toMatchObject({ top: 534, cap: 226 })
  })
})

describe('LaneFilterPopover closed by a resize (#3593)', () => {
  const width = window.innerWidth
  afterEach(() => { window.innerWidth = width })
  const resize = () => act(() => {
    window.innerWidth = width - 100
    window.dispatchEvent(new Event('resize'))
  })

  it('returns focus it held to the Lane filters trigger', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const dialog = await openPopover(user)
    act(() => within(dialog).getByRole('button', { name: '+ Add filter' }).focus())
    resize()
    expect(screen.queryByRole('dialog', { name: 'Lane filters' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Lane filters' })).toHaveFocus()
  })

  it('leaves focus that is elsewhere alone', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await openPopover(user)
    act(() => (document.activeElement as HTMLElement).blur())
    resize()
    expect(screen.queryByRole('dialog', { name: 'Lane filters' })).not.toBeInTheDocument()
    expect(document.body).toHaveFocus()
  })
})

describe('LaneFilterPopover closed by an outside scroll (#3630)', () => {
  const scroll = () => act(() => { document.body.dispatchEvent(new Event('scroll')) })

  it('returns focus it held to the Lane filters trigger', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const dialog = await openPopover(user)
    act(() => within(dialog).getByRole('button', { name: '+ Add filter' }).focus())
    scroll()
    expect(screen.queryByRole('dialog', { name: 'Lane filters' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Lane filters' })).toHaveFocus()
  })

  it('leaves focus that is elsewhere alone', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await openPopover(user)
    act(() => (document.activeElement as HTMLElement).blur())
    scroll()
    expect(document.body).toHaveFocus()
  })
})

describe('switching a rule to a person field (#1392)', () => {
  it('starts the rule at Me', async () => {
    const user = userEvent.setup()
    const onState = vi.fn()
    render(<Harness initial={{ items: [rule(1, AE.id, 'is', { value: 'Priya' })] }} board={makeBoard([AE, def(8, 'Owner', 'person')])} onState={onState} />)
    await openPopover(user)
    await user.click(screen.getByRole('button', { name: /Filter 1 field/ }))
    await user.click(screen.getByRole('menuitem', { name: 'Owner' }))
    expect(onState.mock.calls.at(-1)![0].laneFilter.items[0]).toMatchObject({ field: 8, value: 'me' })
  })
})

