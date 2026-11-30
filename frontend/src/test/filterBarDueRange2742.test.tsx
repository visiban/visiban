import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import FilterBar, { EMPTY_FILTER } from '../components/Board/FilterBar'
import type { FilterState } from '../components/Board/FilterBar'
import type { BoardFull, User } from '../types'

// #2742 — the bar's Due date facet with a Custom range set in the Filter panel: the trigger names the range and
// reads as active, and picking a preset replaces the range (the two never apply together).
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

const ranged: FilterState = { ...EMPTY_FILTER, dueRange: { from: '2026-03-01', to: '2026-03-31' } }

async function revealDueDate(filters: FilterState) {
  const onChange = vi.fn()
  render(<FilterBar board={makeBoard()} filters={filters} onChange={onChange} />)
  const user = userEvent.setup()
  await user.click(screen.getByText('+ Filter'))
  await user.click(screen.getByRole('checkbox', { name: 'Due date' }))
  return { user, onChange, trigger: () => screen.getByRole('button', { name: /^Due date/ }) }
}

describe('FilterBar Due date facet with a Custom range (#2742)', () => {
  it('names the range on the trigger with active styling, though no preset is selected', async () => {
    const { trigger } = await revealDueDate(ranged)
    expect(trigger()).toHaveTextContent('Due date: Mar 1, 2026 – Mar 31, 2026')
    expect(trigger()).toHaveClass('border-primary-soft', 'text-info')
  })

  it('reads plain "Due date" with inactive styling when nothing is set', async () => {
    const { trigger } = await revealDueDate(EMPTY_FILTER)
    expect(trigger()).toHaveTextContent(/^Due date$/)
    expect(trigger()).not.toHaveClass('text-info')
    expect(trigger()).toHaveClass('border-line-strong')
  })

  it('picking a preset drops the active range', async () => {
    const { user, onChange, trigger } = await revealDueDate(ranged)
    await user.click(trigger())
    await user.click(screen.getByText('Overdue'))
    const next = onChange.mock.calls.at(-1)![0] as FilterState
    expect(next.dueDate).toBe('overdue')
    expect(next).not.toHaveProperty('dueRange')
  })
})
