/**
 * Canonical fixture data for Playwright page.route() handlers.
 *
 * All E2E tests import from here — never define inline fixture objects in
 * spec files.  This is the single source of truth for mock API shapes so
 * that a serializer field addition is caught in one place.
 *
 * Shapes must exactly match the backend serializer responses.  When a
 * serializer field is added, update this file in the same MR.
 *
 * Most objects are annotated `Required<Interface>`, so `tsc -p tsconfig.e2e.json`
 * fails when such an interface gains a field this file lacks, even an optional one
 * (optional in TypeScript is not "the server omits it"). `Required<>` is shallow:
 * a new optional field on a nested type is not caught, so add it by hand. Omit a
 * key from the annotation only when the serializer really leaves it out of the
 * payload.
 */

import type {
  Board, BoardFull, BoardUser, Card, CardChildrenRollupVisible, ChildBoardOptions, Column, Label, SiteConfig, Swimlane, SwimlaneDefaultTeamAccess,
  User,
} from '../../src/types'

export const BOARD_USER: Required<BoardUser> = {
  id: 1,
  username: 'testuser',
  display_name: 'Test User',
  avatar_url: '',
}

export const USER: Required<User> = {
  id: 1,
  username: 'testuser',
  email: 'test@example.com',
  first_name: 'Test',
  last_name: 'User',
  display_name: 'Test User',
  avatar_url: '',
  is_site_admin: false,
  is_superuser: false,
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
  notif_stale: false,
  email_notif_card_assigned: false,
  email_notif_mentioned: false,
  email_notif_due_soon: false,
  email_notif_card_moved: false,
  email_notif_comment_added: false,
  show_column_rules: null,
  advanced_filters_open: null,
  // A returning user who has dismissed every one-time notice; a spec that
  // tests one overrides this list.
  dismissed_notices: [
    'tip_sub_columns', 'tip_tracks', 'tip_entry_requirements', 'tip_compact_marks',
    'upgrade_line', 'upgrade_line_admin', 'moved_board_actions', 'moved_view',
    'tip_dimensions', 'tip_child_cards_use',
  ],
  close_editor_on_enter: false,
  has_completed_tour: true,
  theme: 'system',
  default_board_id: null,
  uploads_enabled: false,
  git_lens_enabled: false,
  pending_email: null,
  pending_connect_provider: null,
  pending_connect_identity: null,
  maintenance_mode: false,
  maintenance_message: '',
  demo_mode: false,
  demo_next_reset_at: null,
}

export const COLUMN_TODO: Required<Column> = {
  id: 1,
  uid: 'col0000001t',
  name: 'To Do',
  position: 0,
  color: '#6B7280',
  wip_limit: null,
  weight_limit: null,
  allow_card_creation: true,
  is_done: false,
  last_sub_column_is_work: false,
  class_wip_limits: null,
  policy: null,
  sub_columns: [],
  tracks: [],
  entry_enforcement: null,
  entry_requirements: [],
  staleness_threshold_days: null,
  never_stale: false,
  effective_staleness_threshold_days: 7,
  staleness_source: 'board',
}

export const COLUMN_DONE: Required<Column> = {
  id: 2,
  uid: 'col0000002d',
  name: 'Done',
  position: 1,
  color: '#22C55E',
  wip_limit: null,
  weight_limit: null,
  allow_card_creation: false,
  is_done: true,
  last_sub_column_is_work: false,
  class_wip_limits: null,
  policy: null,
  sub_columns: [],
  tracks: [],
  entry_enforcement: null,
  entry_requirements: [],
  staleness_threshold_days: null,
  never_stale: false,
  effective_staleness_threshold_days: null,
  staleness_source: 'done',
}

export const SWIMLANE: Required<Swimlane> = {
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
  limit_column_ids: null, custom_field_order: null,
  health_status: null,
  effective_health_status: null,
  health_status_origin: null,
  computed_health_status: null,
  health_computed_at: null,
  health_computed_counts: null,
  custom_field_values: [],
  not_applicable_field_ids: [],
  default_team: [],
  default_team_members: [],
  health_status_changed_at: null,
  health_status_changed_by: null,
  health_status_note: null,
  health_review_due_at: null,
}

export const LABEL_BUG: Required<Label> = {
  id: 1,
  uid: 'label000001b',
  name: 'bug',
  color: '#EF4444',
}

// `children_rollup` is left out of the payload on a board whose cards cannot
// have children, so these cards omit it; BOARD_TEAM's cards can, and use CARD_TEAM.
type CardFixture = Required<Omit<Card, 'children_rollup'>>

export const CARD: CardFixture = {
  id: 1,
  uid: 'card000001a',
  column: 1,
  swimlane: 1,
  title: 'First task',
  description: 'This is the card description.',
  priority: 'medium',
  assignee: null,
  labels: [],
  due_date: null,
  weight: 1,
  position: 0,
  created_by: BOARD_USER,
  // Relative to now: a never-moved card ages from created_at (#1841), so a
  // hardcoded old date would tint this "fresh" card in every spec.
  created_at: new Date().toISOString(),
  updated_at: '2026-01-01T00:00:00Z',
  last_moved_at: null,
  last_move_is_creation: false,
  column_entered_at: null,
  attachment_count: 0,
  reference_count: 0,
  checklist_total: 0,
  checklist_done: 0,
  checklist_open_due_dates: [],
  checklist_open_assignee_ids: [],
  is_stale: false,
  archived_at: null,
  version: 1,
  custom_field_values: [],
  blocker_count: 0,
  is_blocked: false,
  blocked_at: null,
  blocked_reason: '',
  blocked_until: null,
  dimension_plans: [],
  dimension_states: [],
  external_ref: null,
  assigned_by: null,
  entry_override_at: null,
  entry_override_reason: '',
  gates_passed: 0,
  parent: null,
  planned: false,
  needed_now: false,
  needed_at_column: null,
  needed_at_column_name: null,
  planned_released_at: null,
  needed_now_reason: null,
  next_action: '',
}

// A card that has been idle long enough to trigger the aging overlay
// (>= staleness_threshold_days, with 2026-04-22 as "today"). Used by
// e2e/card-aging.spec.ts.
export const CARD_STALE: CardFixture = {
  ...CARD,
  id: 2,
  uid: 'card000002s',
  title: 'Stale task',
  position: 1,
  is_stale: true,
  last_moved_at: '2026-04-01T00:00:00Z',
}

// A card with a busy face (two labels, checklist, weight, attachments, due date), used where a
// cell carries more than one card.
export const CARD_BUSY: CardFixture = {
  ...CARD,
  id: 3,
  uid: 'card000003b',
  title: 'Busy task',
  position: 1,
  labels: [
    LABEL_BUG,
    { id: 2, uid: 'label000002f', name: 'frontend', color: '#3B82F6' },
    { id: 3, uid: 'label000003n', name: 'needs-review', color: '#10B981' },
  ],
  weight: 5,
  attachment_count: 2,
  checklist_total: 4,
  checklist_done: 1,
  due_date: '2030-01-01',
}

export const BOARD_LIST_ITEM: Required<Board> = {
  id: 1,
  uid: 'board00001x',
  name: 'Test Board',
  description: '',
  owner: BOARD_USER,
  group: null,
  group_name: null,
  group_detail: null,
  member_count: 1,
  card_count: 1,
  archived_card_count: 0,
  stage_counts: [
    { uid: COLUMN_TODO.uid, name: COLUMN_TODO.name, color: COLUMN_TODO.color, wip_limit: null, card_count: 1 },
    { uid: COLUMN_DONE.uid, name: COLUMN_DONE.name, color: COLUMN_DONE.color, wip_limit: null, card_count: 0 },
  ],
  last_activity_at: '2026-01-01T00:00:00Z',
  is_starred: false,
  // #1133: no health status set here or in a group above.
  health_status: null,
  effective_health_status: null,
  health_status_source: null,
  health_status_changed_at: null,
  health_status_changed_by: null,
  health_status_note: null,
  health_review_days: null,
  health_review_due_at: null,
  health_auto_enabled: false,
  health_off_track_cards: 3,
  computed_health_status: null,
  health_computed_at: null,
  health_computed_counts: null,
  health_status_origin: null,
  default_preset: null,
  swimlane_rollup_field: null,
  class_of_service_field: null,
  example_card_uids: null,
  commitment_column_uid: null,
  time_zone: null,
  cards_can_have_children: false,
  default_child_board: null,
  parent_name_singular: '',
  parent_name_plural: '',
  card_sections: {
    priority: true, due_date: true, weight: true, checklist: true,
    relations: true, pull_requests: true, dimensions: true, child_cards: false,
  },
  weight_limits_suspended: false,
  staleness_threshold_days: 7,
  stale_warning_pct: 50,
  allowed_priorities: [],
  enforce_wip_limits: true,
  enforce_wip_hard: false,
  enforce_weight_limits: false,
  allow_assignee_override: false,
  export_min_role: 'viewer',
  card_density: 'comfortable',
  show_wip_at_limit: false,
  always_show_column_rules: false,
  show_row_chip_field_names: true,
  lane_details_cap: 6,
  per_swimlane_field_order: false,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

export const BOARD_FULL: Required<BoardFull> = {
  id: 1,
  uid: 'board00001x',
  name: 'Test Board',
  description: '',
  owner: BOARD_USER,
  members: [
    {
      id: 1,
      user: BOARD_USER,
      role: 'admin',
      is_moderator: false,
      is_site_admin: false,
      has_all_content_access: false,
      joined_at: '2026-01-01T00:00:00Z',
    },
  ],
  group: null,
  group_name: null,
  group_detail: null,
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
  allow_assignee_override: false,
  export_min_role: 'viewer',
  card_density: 'comfortable',
  show_wip_at_limit: false,
  always_show_column_rules: false,
  show_row_chip_field_names: true,
  lane_details_cap: 6,
  per_swimlane_field_order: false,
  custom_field_definitions: [],
  swimlane_custom_field_definitions: [],
  custom_field_sets: [],
  archived_card_count: 0,
  // With a cursor the board replays `/events/?after=` on load, so a spec that
  // mocks the events feed must answer that request with an empty page.
  event_cursor: 1,
  is_starred: false,
  // #1133: no health status set here or in a group above.
  health_status: null,
  effective_health_status: null,
  health_status_source: null,
  health_status_changed_at: null,
  health_status_changed_by: null,
  health_status_note: null,
  health_review_days: null,
  health_review_due_at: null,
  health_auto_enabled: false,
  health_off_track_cards: 3,
  computed_health_status: null,
  health_computed_at: null,
  health_computed_counts: null,
  health_status_origin: null,
  default_preset: null,
  swimlane_rollup_field: null,
  class_of_service_field: null,
  example_card_uids: null,
  commitment_column_uid: null,
  time_zone: null,
  cards_can_have_children: false,
  cards_can_have_children_blocked: false,
  default_child_board: null,
  parent_name_singular: '',
  parent_name_plural: '',
  card_sections: {
    priority: true, due_date: true, weight: true, checklist: true,
    relations: true, pull_requests: true, dimensions: true, child_cards: false,
  },
  weight_limits_suspended: false,
  share_token: null,
  share_token_expires_at: null,
  share_link_active: false,
  current_user_role: 'admin',
  capabilities: { movement_export: true },
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

// Dense density with a busy card sharing a cell with CARD.
export const BOARD_DENSE: Required<BoardFull> = {
  ...BOARD_FULL,
  id: 2,
  uid: 'board00002d',
  name: 'Dense Board',
  card_density: 'dense',
  labels: [...CARD_BUSY.labels],
  cards: [CARD, CARD_BUSY],
}

// Standard density twin of BOARD_DENSE.
export const BOARD_STANDARD: Required<BoardFull> = {
  ...BOARD_DENSE,
  id: 4,
  uid: 'board00004s',
  name: 'Standard Board',
  card_density: 'standard',
}

export const SITE_CONFIG: Required<SiteConfig> = {
  registration_open: false,
  registration_mode: 'closed',
  demo_mode: false,
  demo_login: null,
  demo_reset_schedule: null,
  demo_next_reset_at: null,
  invite_email_available: true,
  instance_timezone: 'UTC',
  docs_base_url: null,
  board_import_max_bytes: 26214400,
  maintenance_window: null,
  // #1872: instance flags mirrored from /auth/user/.
  git_lens_enabled: false,
  maintenance_mode: false,
  maintenance_message: '',
}

// No named interface: the shape is the inline type on `getAuthProviders`.
export const AUTH_PROVIDERS: {
  google: boolean; github: boolean; gitlab: boolean; oidc: boolean; oidc_name: string | null
} = {
  google: false,
  github: false,
  gitlab: false,
  oidc: false,
  oidc_name: null,
}

// #2211 swimlane default team: a parent-tier board whose lane team is Mia, Dan
// and a deactivated Kim. Mia is pre-assigned; Dan has no access to Delivery.
export const TEAM_MIA: Required<BoardUser> = { id: 10, username: 'mia', display_name: 'Mia Reyes', avatar_url: '' }
export const TEAM_DAN: Required<BoardUser> = { id: 11, username: 'dan', display_name: 'Dan Kovacs', avatar_url: '' }
export const TEAM_KIM: Required<BoardUser> = { id: 12, username: 'kim', display_name: 'Kim Lee', avatar_url: '' }

export const SWIMLANE_TEAM: Required<Swimlane> = {
  ...SWIMLANE,
  name: 'Acme Corp',
  default_team: [10, 11, 12],
  default_team_members: [
    { id: 10, is_active: true }, { id: 11, is_active: true }, { id: 12, is_active: false },
  ],
}

// A parent-tier board sends a rollup on every card, zero-valued with no children.
export const CARD_TEAM: CardFixture & { children_rollup: Required<CardChildrenRollupVisible> } = {
  ...CARD,
  children_rollup: {
    visible: true, total: 0, done: 0, doing: 0, todo: 0, blocked: 0, waiting: 0,
    last_moved_at: null, planned: 0, planned_due_dates: [], needed_not_started: [],
  },
}

export const BOARD_TEAM: Required<BoardFull> = {
  ...BOARD_FULL,
  name: 'Pipeline',
  cards_can_have_children: true,
  default_child_board: null,
  card_sections: { ...BOARD_FULL.card_sections!, child_cards: true },
  members: [
    ...BOARD_FULL.members,
    ...[TEAM_MIA, TEAM_DAN, TEAM_KIM].map((user) => ({
      id: user.id, user, role: 'member' as const, is_moderator: false, is_site_admin: false, has_all_content_access: false, joined_at: '2026-01-01T00:00:00Z',
    })),
  ],
  swimlanes: [SWIMLANE_TEAM],
  cards: [CARD_TEAM],
}

export const TEAM_ACCESS: Required<SwimlaneDefaultTeamAccess> = {
  members: [{ id: 11, boards: [{ id: 7, name: 'Delivery' }], hidden_count: 0 }],
}

export const CHILD_BOARD_OPTIONS_TEAM: ChildBoardOptions = {
  fixed_board: null,
  default: { id: 7, name: 'Delivery' },
  boards: [{ id: 7, name: 'Delivery', can_set_default: true, default_assignee_id: 10 }],
  can_set_default: true,
  default_team: { swimlane: { id: 1, name: 'Acme Corp' }, member_ids: [10, 11] },
}

/**
 * The full read of a child board (#3556): a Move picker or a drag on a child card reads it for the class of
 * service limits. `columns` and `cards` override COLUMN_TODO and CARD, one entry per row of the child board.
 */
export function childBoardFull(
  columns: (Partial<Column> & Pick<Column, 'id' | 'name'>)[],
  cards: (Partial<Card> & Pick<Card, 'id' | 'column'>)[] = [],
  over: Partial<BoardFull> = {},
): BoardFull {
  return {
    ...BOARD_FULL, id: 7, uid: 'board00007x', name: 'Delivery', current_user_role: 'member',
    columns: columns.map((c, position) => ({ ...COLUMN_TODO, uid: `col-child-${c.id}`, position, ...c })),
    cards: cards.map((c) => ({ ...CARD, uid: `card-child-${c.id}`, ...c })),
    ...over,
  }
}
