/**
 * Canonical fixture data for Playwright page.route() handlers.
 *
 * All E2E tests import from here — never define inline fixture objects in
 * spec files.  This is the single source of truth for mock API shapes so
 * that a serializer field addition is caught in one place.
 *
 * Shapes must exactly match the backend serializer responses.  When a
 * serializer field is added, update this file in the same MR.
 */

export const BOARD_USER = {
  id: 1,
  username: 'testuser',
  display_name: 'Test User',
  avatar_url: '',
}

export const USER = {
  id: 1,
  username: 'testuser',
  email: 'test@example.com',
  first_name: 'Test',
  last_name: 'User',
  display_name: 'Test User',
  avatar_url: '',
  is_site_admin: false,
  can_access_all_content: false,
  must_change_password: false,
  must_change_username: false,
  has_usable_password: true,
  timezone: 'UTC',
  date_format: 'MMM D, YYYY',
  time_format: 'h:mm A',
  number_locale: 'en-US',
  notif_card_assigned: true,
  notif_mentioned: true,
  notif_due_soon: true,
  notif_card_moved: false,
  notif_comment_added: false,
  notif_board_invite: true,
  close_editor_on_enter: false,
  has_completed_tour: true,
  theme: 'system' as const,
  default_board_id: null,
  uploads_enabled: false,
  maintenance_mode: false,
  maintenance_message: '',
  demo_mode: false,
  demo_next_reset_at: null,
}

export const COLUMN_TODO = {
  id: 1,
  uid: 'col0000001t',
  name: 'To Do',
  position: 0,
  color: '#6B7280',
  wip_limit: null,
  weight_limit: null,
  allow_card_creation: true,
  is_done: false,
  policy: null,
}

export const COLUMN_DONE = {
  id: 2,
  uid: 'col0000002d',
  name: 'Done',
  position: 1,
  color: '#22C55E',
  wip_limit: null,
  weight_limit: null,
  allow_card_creation: false,
  is_done: true,
  policy: null,
}

export const SWIMLANE = {
  id: 1,
  uid: 'swim000001g',
  name: 'General',
  contact_email: '',
  notes: '',
  position: 0,
  color: '#3B82F6',
  is_collapsed: false,
  created_at: '2026-01-01T00:00:00Z',
  wip_limit: null,
  weight_limit: null,
  limit_enforcement: null,
  limit_column_ids: null,
  health_status: null,
}

export const LABEL_BUG = {
  id: 1,
  name: 'bug',
  color: '#EF4444',
}

export const CARD = {
  id: 1,
  uid: 'card000001a',
  column: 1,
  swimlane: 1,
  title: 'First task',
  description: 'This is the card description.',
  priority: 'medium' as const,
  assignee: null,
  labels: [] as { id: number; name: string; color: string }[],
  due_date: null as string | null,
  weight: 1,
  position: 0,
  created_by: BOARD_USER,
  // Relative to now: a never-moved card ages from created_at (#1841), so a
  // hardcoded old date would tint this "fresh" card in every spec.
  created_at: new Date().toISOString(),
  updated_at: '2026-01-01T00:00:00Z',
  last_moved_at: null as string | null,
  column_entered_at: null as string | null,
  attachment_count: 0,
  checklist_total: 0,
  checklist_done: 0,
  is_stale: false,
  archived_at: null,
  version: 1,
  custom_field_values: [],
  blocker_count: 0,
  is_blocked: false,
  blocked_at: null as string | null,
  blocked_reason: '',
}

// A card that has been idle long enough to trigger the aging overlay
// (>= staleness_threshold_days, with 2026-04-22 as "today"). Used by
// e2e/card-aging.spec.ts.
export const CARD_STALE = {
  ...CARD,
  id: 2,
  uid: 'card000002s',
  title: 'Stale task',
  position: 1,
  is_stale: true,
  last_moved_at: '2026-04-01T00:00:00Z',
}

// A card whose standard-density metadata row (two labels, checklist, weight,
// attachments, due date) is wider than a 220px cell, so it clips at rest and
// wraps on hover (the hover expansion was removed in #2892).
export const CARD_BUSY = {
  ...CARD,
  id: 3,
  uid: 'card000003b',
  title: 'Busy task',
  position: 1,
  labels: [
    LABEL_BUG,
    { id: 2, name: 'frontend', color: '#3B82F6' },
    { id: 3, name: 'needs-review', color: '#10B981' },
  ],
  weight: 5,
  attachment_count: 2,
  checklist_total: 4,
  checklist_done: 1,
  due_date: '2030-01-01',
}

export const BOARD_LIST_ITEM = {
  id: 1,
  uid: 'board00001x',
  name: 'Test Board',
  description: '',
  owner: BOARD_USER,
  group: null,
  group_name: null,
  member_count: 1,
  card_count: 1,
  archived_card_count: 0,
  my_role: 'admin' as const,
  is_starred: false,
  // #1133: no health status set here or in a group above.
  health_status: null,
  effective_health_status: null,
  health_status_source: null,
  default_preset: null,
  staleness_threshold_days: 7,
  stale_warning_pct: 50,
  allowed_priorities: [],
  enforce_wip_limits: true,
  enforce_wip_hard: false,
  enforce_weight_limits: false,
  export_min_role: 'viewer' as const,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

export const BOARD_FULL = {
  id: 1,
  uid: 'board00001x',
  name: 'Test Board',
  description: '',
  owner: BOARD_USER,
  members: [
    {
      id: 1,
      user: BOARD_USER,
      role: 'admin' as const,
      is_moderator: false,
      joined_at: '2026-01-01T00:00:00Z',
    },
  ],
  group: null,
  group_name: null,
  columns: [COLUMN_TODO, COLUMN_DONE],
  swimlanes: [SWIMLANE],
  cards: [CARD],
  labels: [LABEL_BUG],
  staleness_threshold_days: 7,
  stale_warning_pct: 50,
  allowed_priorities: [],
  enforce_wip_limits: true,
  enforce_wip_hard: false,
  enforce_weight_limits: false,
  export_min_role: 'viewer' as const,
  custom_field_definitions: [],
  swimlane_custom_field_definitions: [],
  is_starred: false,
  // #1133: no health status set here or in a group above.
  health_status: null,
  effective_health_status: null,
  health_status_source: null,
  default_preset: null,
  share_token: null,
  share_link_active: false,
  current_user_role: 'admin' as const,
  capabilities: { movement_export: true },
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

// Dense density with a wide-metadata card sharing a cell with CARD, for the
// hover-expansion spec: the card must expand over its cell-mate, never grow
// the cell. `card_density` is left off BOARD_FULL on purpose (comfortable by
// default); this is the one board that sets it.
export const BOARD_DENSE = {
  ...BOARD_FULL,
  id: 2,
  uid: 'board00002d',
  name: 'Dense Board',
  card_density: 'dense' as const,
  labels: [...CARD_BUSY.labels],
  cards: [CARD, CARD_BUSY],
}

// Standard density twin of BOARD_DENSE for the hover-expansion spec: the dense face is one
// row with no metadata row to clip or expand (#2272, #2279), so the expansion lives at
// standard and comfortable.
export const BOARD_STANDARD = {
  ...BOARD_DENSE,
  id: 4,
  uid: 'board00004s',
  name: 'Standard Board',
  card_density: 'standard' as const,
}

export const SITE_CONFIG = {
  registration_open: false,
  registration_mode: 'closed' as const,
  demo_mode: false,
  demo_login: null,
  demo_reset_schedule: null,
  demo_next_reset_at: null,
  // #1872: instance flags mirrored from /auth/user/.
  git_lens_enabled: false,
  maintenance_mode: false,
  maintenance_message: '',
}

export const AUTH_PROVIDERS = {
  google: false,
  github: false,
  gitlab: false,
  oidc: false,
  oidc_name: null,
}

// #2211 swimlane default team: a parent-tier board whose lane team is Mia, Dan
// and a deactivated Kim. Mia is pre-assigned; Dan has no access to Delivery.
export const TEAM_MIA = { id: 10, username: 'mia', display_name: 'Mia Reyes', avatar_url: '' }
export const TEAM_DAN = { id: 11, username: 'dan', display_name: 'Dan Kovacs', avatar_url: '' }
export const TEAM_KIM = { id: 12, username: 'kim', display_name: 'Kim Lee', avatar_url: '' }

export const SWIMLANE_TEAM = {
  ...SWIMLANE,
  name: 'Acme Corp',
  default_team: [10, 11, 12],
  default_team_members: [
    { id: 10, is_active: true }, { id: 11, is_active: true }, { id: 12, is_active: false },
  ],
}

export const BOARD_TEAM = {
  ...BOARD_FULL,
  name: 'Pipeline',
  cards_can_have_children: true,
  default_child_board: null,
  members: [
    ...BOARD_FULL.members,
    ...[TEAM_MIA, TEAM_DAN, TEAM_KIM].map((user) => ({
      id: user.id, user, role: 'member' as const, is_moderator: false, joined_at: '2026-01-01T00:00:00Z',
    })),
  ],
  swimlanes: [SWIMLANE_TEAM],
}

export const TEAM_ACCESS = {
  members: [{ id: 11, boards: [{ id: 7, name: 'Delivery' }], hidden_count: 0 }],
}

export const CHILD_BOARD_OPTIONS_TEAM = {
  fixed_board: null,
  default: { id: 7, name: 'Delivery' },
  boards: [{ id: 7, name: 'Delivery', can_set_default: true, default_assignee_id: 10 }],
  can_set_default: true,
  default_team: { swimlane: { id: 1, name: 'Acme Corp' }, member_ids: [10, 11] },
}
