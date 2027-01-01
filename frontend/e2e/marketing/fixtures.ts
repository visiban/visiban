/**
 * Deterministic fixture data for the marketing-shots spec (#1039).
 *
 * The story every shot tells: one agency ("Meridian Cloud Services") running many
 * independent customer accounts through one shared onboarding pipeline. Customers
 * are swimlanes, pipeline stages are columns, and each card is one customer project.
 *
 * Every timestamp is derived from CLOCK so the output never depends on the day the
 * shots are taken. Shapes are annotated with the real interfaces from src/types, so
 * a serializer field added to the app fails `tsc -p tsconfig.e2e.json` here instead
 * of silently rendering a half-empty screenshot.
 */
import type {
  AdminInviteLink,
  AdminUser,
  BoardFull,
  BoardPublic,
  BoardUser,
  Board,
  Card,
  CardChildrenRollupVisible,
  CardParentVisible,
  ChildrenView,
  ChildrenViewChild,
  FlowAttentionItem,
  FlowCard,
  FlowOverview,
  FlowParents,
  CardChecklistItem,
  CardComment,
  CardMovement,
  CardTimelineEntry,
  Column,
  Group,
  GroupMembership,
  Label,
  PublicCard,
  PublicSwimlane,
  SiteConfig,
  SiteEmailSettings,
  SiteSettings,
  Swimlane,
  User,
} from '../../src/types'

/** The wall-clock every shot is rendered at (applied via page.clock in the spec). */
export const CLOCK = new Date('2026-10-14T15:00:00Z')

const HOUR = 3_600_000
const DAY = 24 * HOUR

/** ISO timestamp `ms` before CLOCK. */
function ago(ms: number): string {
  return new Date(CLOCK.getTime() - ms).toISOString()
}

/** Calendar date (YYYY-MM-DD) `days` from CLOCK; negative = past. */
function dateIn(days: number): string {
  return new Date(CLOCK.getTime() + days * DAY).toISOString().slice(0, 10)
}

// ---------------------------------------------------------------------------
// People
// ---------------------------------------------------------------------------

const person = (id: number, username: string, display_name: string): BoardUser => ({
  id,
  username,
  display_name,
  avatar_url: '',
})

export const PRIYA = person(1, 'priya', 'Priya Raman')
export const MARCUS = person(2, 'marcus', 'Marcus Webb')
export const ELENA = person(3, 'elena', 'Elena Sokolova')
export const TOMAS = person(4, 'tomas', 'Tomás Herrera')
export const AIKO = person(5, 'aiko', 'Aiko Tanaka')
const TEAM = [PRIYA, MARCUS, ELENA, TOMAS, AIKO]

export const CURRENT_USER: User = {
  id: PRIYA.id,
  username: PRIYA.username,
  email: 'priya.raman@meridiancloud.example',
  first_name: 'Priya',
  last_name: 'Raman',
  avatar_url: '',
  display_name: PRIYA.display_name,
  // Site admin so the /admin shot renders; also makes every role-gated control visible.
  is_site_admin: true,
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
  // Suppresses the first-run onboarding tour overlay.
  has_completed_tour: true,
  theme: 'light',
  default_board_id: null,
  uploads_enabled: true,
  git_lens_enabled: false,
  maintenance_mode: false,
  maintenance_message: '',
  demo_mode: false,
  demo_next_reset_at: null,
}

export const SITE_CONFIG: SiteConfig = {
  registration_open: false,
  registration_mode: 'invite_only',
  demo_mode: false,
  demo_login: null,
  demo_reset_schedule: null,
  demo_next_reset_at: null,
  invite_email_available: true,
  git_lens_enabled: false,
  maintenance_mode: false,
  maintenance_message: '',
}

// ---------------------------------------------------------------------------
// The onboarding board (shots 02, 03, 05)
// ---------------------------------------------------------------------------

export const BOARD_ID = 101
export const BOARD_UID = 'bd101onbrdng'
export const SHARE_TOKEN = '6f1d2c3a-5b4e-4a7d-9c8b-0e1f2a3b4c5d'

const col = (
  id: number,
  name: string,
  position: number,
  color: string,
  extra: Partial<Column> = {},
): Column => ({
  id,
  uid: `col${String(id).padStart(8, '0')}`,
  name,
  position,
  color,
  wip_limit: null,
  weight_limit: null,
  allow_card_creation: true,
  is_done: false,
  policy: null,
  ...extra,
})

export const COLUMNS: Column[] = [
  col(1, 'Intake', 0, '#6B7280'),
  col(2, 'Kickoff', 1, '#3B82F6'),
  col(3, 'Build', 2, '#F59E0B', { wip_limit: 6 }),
  col(4, 'Customer Review', 3, '#8B5CF6'),
  col(5, 'Live', 4, '#22C55E', { allow_card_creation: false, is_done: true }),
]

const lane = (id: number, name: string, position: number, color: string, contact: string): Swimlane => ({
  id,
  uid: `swm${String(id).padStart(8, '0')}`,
  name,
  contact_email: contact,
  notes: '',
  position,
  color,
  is_collapsed: false,
  created_at: ago(120 * DAY),
  custom_field_values: [],
  wip_limit: null,
  weight_limit: null,
  limit_enforcement: null,
  limit_column_ids: null, health_status: null,
  effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null,
})

/** One swimlane per customer account. */
export const SWIMLANES: Swimlane[] = [
  lane(1, 'Northwind Traders', 0, '#3B82F6', 'it@northwind.example'),
  lane(2, 'Contoso Logistics', 1, '#10B981', 'ops@contoso.example'),
  lane(3, 'Fabrikam Health', 2, '#EF4444', 'cio@fabrikam.example'),
  lane(4, 'Tailspin Outdoor', 3, '#F59E0B', 'platform@tailspin.example'),
  lane(5, 'Adventure Works', 4, '#8B5CF6', 'it@adventure-works.example'),
]

const lbl = (id: number, name: string, color: string): Label => ({
  id,
  uid: `lbl${String(id).padStart(8, '0')}`,
  name,
  color,
})

export const LABELS: Label[] = [
  lbl(1, 'SSO', '#3B82F6'),
  lbl(2, 'Data migration', '#F59E0B'),
  lbl(3, 'Security review', '#EF4444'),
  lbl(4, 'Training', '#10B981'),
  lbl(5, 'Contract', '#8B5CF6'),
]

/** Compact card spec; expanded to a full Card by buildCard(). */
interface CardSpec {
  id: number
  column: number
  lane: number
  title: string
  description: string
  priority: Card['priority']
  assignee: BoardUser | null
  labels: number[]
  /** Days from CLOCK (negative = overdue); null = no due date. */
  due: number | null
  weight: number
  checklist: [done: number, total: number]
  /** Days since the card last moved. */
  idleDays: number
  stale?: boolean
  blockers?: number
}

const CARD_SPECS: CardSpec[] = [
  // Northwind Traders
  { id: 1, column: 5, lane: 1, title: 'Tenant provisioning', description: 'Create the Northwind tenant, regions, and base network.', priority: 'medium', assignee: MARCUS, labels: [], due: -21, weight: 2, checklist: [5, 5], idleDays: 18 },
  { id: 2, column: 4, lane: 1, title: 'SSO and SCIM provisioning', description: 'Connect Northwind\'s Okta tenant for single sign-on and automatic user provisioning.\n\n- Map the 14 IdP groups to Meridian roles\n- Confirm just-in-time provisioning with their IT lead\n- Walk through the access review report together', priority: 'high', assignee: PRIYA, labels: [1, 3], due: 2, weight: 5, checklist: [4, 6], idleDays: 1 },
  { id: 3, column: 3, lane: 1, title: 'Warehouse data migration', description: 'Move 6 years of order history from the legacy ERP.', priority: 'urgent', assignee: ELENA, labels: [2], due: -1, weight: 8, checklist: [3, 9], idleDays: 3, blockers: 1 },
  // Contoso Logistics
  { id: 4, column: 5, lane: 2, title: 'Fleet telemetry ingest', description: 'Stream vehicle telemetry into the shared analytics workspace.', priority: 'medium', assignee: TOMAS, labels: [2], due: -9, weight: 5, checklist: [6, 6], idleDays: 9 },
  { id: 5, column: 3, lane: 2, title: 'Dispatcher dashboards', description: 'Role-based dashboards for the regional dispatch desks.', priority: 'medium', assignee: AIKO, labels: [4], due: 6, weight: 3, checklist: [2, 5], idleDays: 2 },
  { id: 6, column: 2, lane: 2, title: 'Carrier API integration', description: 'Connect the three carrier APIs used for proof of delivery.', priority: 'high', assignee: MARCUS, labels: [1], due: 12, weight: 5, checklist: [0, 4], idleDays: 4 },
  // Fabrikam Health
  { id: 7, column: 4, lane: 3, title: 'HIPAA security review', description: 'Annual BAA review and penetration test sign-off.', priority: 'urgent', assignee: PRIYA, labels: [3, 5], due: 1, weight: 8, checklist: [7, 8], idleDays: 2 },
  { id: 8, column: 3, lane: 3, title: 'Patient portal SSO', description: 'Federated sign-in for the patient portal.', priority: 'high', assignee: ELENA, labels: [1], due: 8, weight: 5, checklist: [1, 5], idleDays: 6, stale: true },
  { id: 9, column: 2, lane: 3, title: 'Clinician training sessions', description: 'Three live sessions for clinic leads, recorded for new hires.', priority: 'low', assignee: AIKO, labels: [4], due: 20, weight: 2, checklist: [0, 3], idleDays: 5 },
  { id: 10, column: 1, lane: 3, title: 'Audit log export', description: 'Scheduled export of audit logs to the customer SIEM.', priority: 'medium', assignee: null, labels: [3], due: null, weight: 3, checklist: [0, 0], idleDays: 2 },
  // Tailspin Outdoor
  { id: 11, column: 5, lane: 4, title: 'Storefront cutover', description: 'DNS and certificate cutover for the regional storefronts.', priority: 'high', assignee: TOMAS, labels: [], due: -4, weight: 3, checklist: [4, 4], idleDays: 4 },
  { id: 12, column: 3, lane: 4, title: 'Inventory sync', description: 'Nightly inventory sync from 42 retail locations.', priority: 'medium', assignee: TOMAS, labels: [2], due: 4, weight: 5, checklist: [3, 5], idleDays: 1 },
  { id: 13, column: 1, lane: 4, title: 'Seasonal capacity plan', description: 'Plan autoscaling headroom for the holiday peak.', priority: 'medium', assignee: MARCUS, labels: [5], due: 30, weight: 2, checklist: [0, 0], idleDays: 3 },
  // Adventure Works
  { id: 14, column: 2, lane: 5, title: 'Partner portal build', description: 'Self-service portal for 200 reseller partners.', priority: 'high', assignee: AIKO, labels: [1, 4], due: 15, weight: 8, checklist: [1, 7], idleDays: 2 },
  { id: 15, column: 1, lane: 5, title: 'Reseller data import', description: 'Import reseller accounts and pricing tiers from spreadsheets.', priority: 'low', assignee: null, labels: [2], due: null, weight: 3, checklist: [0, 0], idleDays: 1 },
  { id: 16, column: 1, lane: 5, title: 'Contract amendment', description: 'Add the EMEA data-residency addendum.', priority: 'medium', assignee: PRIYA, labels: [5], due: 10, weight: 1, checklist: [0, 0], idleDays: 0 },
]

function buildCard(spec: CardSpec, siblings: CardSpec[] = CARD_SPECS, labels: Label[] = LABELS): Card {
  const position = siblings.filter((c) => c.column === spec.column && c.lane === spec.lane && c.id < spec.id).length
  return {
    id: spec.id,
    uid: `crd${String(spec.id).padStart(8, '0')}`,
    column: spec.column,
    swimlane: spec.lane,
    title: spec.title,
    description: spec.description,
    priority: spec.priority,
    assignee: spec.assignee,
    labels: spec.labels.map((i) => labels[i - 1]),
    due_date: spec.due === null ? null : dateIn(spec.due),
    weight: spec.weight,
    position,
    created_by: PRIYA,
    created_at: ago((spec.idleDays + 40) * DAY),
    updated_at: ago(spec.idleDays * DAY),
    last_moved_at: ago(spec.idleDays * DAY),
    last_move_is_creation: false,
    column_entered_at: ago(spec.idleDays * DAY),
    attachment_count: spec.id === 2 ? 2 : 0,
    checklist_total: spec.checklist[1],
    checklist_done: spec.checklist[0],
    is_stale: spec.stale ?? false,
    archived_at: null,
    version: 1,
    custom_field_values: [],
    blocker_count: spec.blockers ?? 0,
    external_ref: null,
    is_blocked: (spec.blockers ?? 0) > 0,
    blocked_at: null,
    blocked_reason: '',
  }
}

// ---------------------------------------------------------------------------
// The account pipeline (shots 07, 08): account → opportunity → execution
// ---------------------------------------------------------------------------
//
// The 1.3 entity model: each customer account is a swimlane on the Account Pipeline
// board, each card there is an opportunity, and an opportunity's execution work is
// the child cards on the Customer Onboarding Pipeline board above (#1104, #2210, #2370).

export const PIPELINE_ID = 201

export const PIPELINE_COLUMNS: Column[] = [
  col(11, 'Discovery', 0, '#6B7280'),
  col(12, 'Proposal', 1, '#3B82F6'),
  col(13, 'Negotiation', 2, '#8B5CF6'),
  col(14, 'Delivery', 3, '#F59E0B', { wip_limit: 6 }),
  col(15, 'Live', 4, '#22C55E', { allow_card_creation: false, is_done: true }),
]

/** The same five customer accounts, one swimlane each on the pipeline board. */
export const PIPELINE_SWIMLANES: Swimlane[] = SWIMLANES.map((s) =>
  lane(s.id + 10, s.name, s.position, s.color, s.contact_email ?? ''),
)

export const PIPELINE_LABELS: Label[] = [lbl(21, 'Expansion', '#10B981'), lbl(22, 'New logo', '#3B82F6'), lbl(23, 'Renewal', '#8B5CF6')]

/** Opportunities. `children` are ids of execution cards on the onboarding board. */
const OPPORTUNITY_SPECS: (CardSpec & { children: number[] })[] = [
  { id: 211, column: 15, lane: 11, title: 'Tenant foundation', description: 'Landing zone, regions, and base network for Northwind.', priority: 'medium', assignee: MARCUS, labels: [2], due: null, weight: 3, checklist: [0, 0], idleDays: 18, children: [1] },
  { id: 201, column: 14, lane: 11, title: 'Cloud platform migration', description: 'Move Northwind\'s ERP and identity stack to the managed platform.', priority: 'high', assignee: PRIYA, labels: [1], due: 30, weight: 13, checklist: [0, 0], idleDays: 20, children: [2, 3] },
  { id: 202, column: 12, lane: 11, title: 'Analytics add-on', description: 'Self-service reporting for the Northwind finance team.', priority: 'medium', assignee: MARCUS, labels: [1], due: 21, weight: 5, checklist: [0, 0], idleDays: 4, children: [] },
  { id: 203, column: 14, lane: 12, title: 'Logistics visibility suite', description: 'Fleet telemetry, dispatch dashboards, and carrier integrations.', priority: 'high', assignee: TOMAS, labels: [2], due: 45, weight: 13, checklist: [0, 0], idleDays: 25, children: [4, 5, 6] },
  { id: 204, column: 11, lane: 12, title: 'Cold-chain monitoring', description: 'Temperature sensors for the refrigerated fleet.', priority: 'low', assignee: AIKO, labels: [1], due: null, weight: 3, checklist: [0, 0], idleDays: 2, children: [] },
  { id: 205, column: 14, lane: 13, title: 'Patient platform modernization', description: 'Security review, portal SSO, clinician training, and audit export.', priority: 'urgent', assignee: PRIYA, labels: [3], due: 20, weight: 13, checklist: [0, 0], idleDays: 15, children: [7, 8, 9, 10] },
  { id: 206, column: 13, lane: 13, title: 'Telehealth expansion', description: 'Video visits for 12 additional clinics.', priority: 'high', assignee: ELENA, labels: [1], due: 14, weight: 8, checklist: [0, 0], idleDays: 6, children: [] },
  { id: 212, column: 15, lane: 14, title: 'Storefront replatform', description: 'Regional storefronts on the managed platform.', priority: 'medium', assignee: TOMAS, labels: [2], due: null, weight: 5, checklist: [0, 0], idleDays: 4, children: [11] },
  { id: 207, column: 14, lane: 14, title: 'Holiday peak readiness', description: 'Inventory sync and autoscaling headroom before the holiday peak.', priority: 'high', assignee: TOMAS, labels: [1], due: 35, weight: 8, checklist: [0, 0], idleDays: 10, children: [12, 13] },
  { id: 208, column: 11, lane: 14, title: 'Loyalty data platform', description: 'Unify loyalty and point-of-sale data.', priority: 'medium', assignee: MARCUS, labels: [1], due: null, weight: 5, checklist: [0, 0], idleDays: 1, children: [] },
  { id: 209, column: 14, lane: 15, title: 'Reseller partner portal', description: 'Portal, reseller import, and contract amendment.', priority: 'high', assignee: AIKO, labels: [2], due: 40, weight: 8, checklist: [0, 0], idleDays: 5, children: [14, 15, 16] },
  { id: 210, column: 13, lane: 15, title: 'EMEA data residency', description: 'EU-hosted tenant for the EMEA resellers.', priority: 'medium', assignee: PRIYA, labels: [3], due: 12, weight: 5, checklist: [0, 0], idleDays: 3, children: [] },
]

/** A child's state in the rollups: the onboarding board's Live is done, Intake is to do. */
function childState(spec: CardSpec): 'todo' | 'doing' | 'blocked' | 'done' {
  if (spec.column === 5) return 'done'
  if ((spec.blockers ?? 0) > 0) return 'blocked'
  return spec.column === 1 ? 'todo' : 'doing'
}

const specOf = (id: number) => CARD_SPECS.find((c) => c.id === id) as CardSpec

function rollupOf(children: number[]): CardChildrenRollupVisible {
  const states = children.map((id) => childState(specOf(id)))
  const count = (s: string) => states.filter((x) => x === s).length
  const lastIdle = Math.min(...children.map((id) => specOf(id).idleDays))
  return {
    visible: true,
    total: children.length,
    done: count('done'),
    doing: count('doing'),
    todo: count('todo'),
    blocked: count('blocked'),
    last_moved_at: children.length ? ago(lastIdle * DAY) : null,
  }
}

export const OPPORTUNITIES: Card[] = OPPORTUNITY_SPECS.map((spec) => ({
  ...buildCard(spec, OPPORTUNITY_SPECS, PIPELINE_LABELS),
  parent: null,
  children_rollup: rollupOf(spec.children),
}))

const parentOf = (childId: number) => OPPORTUNITY_SPECS.find((o) => o.children.includes(childId))

export const CARDS: Card[] = CARD_SPECS.map((s) => {
  const opp = parentOf(s.id)
  const oppColumn = opp && PIPELINE_COLUMNS.find((c) => c.id === opp.column)
  const oppLane = opp && PIPELINE_SWIMLANES.find((l) => l.id === opp.lane)
  const parent: CardParentVisible | null = opp && oppColumn && oppLane
    ? {
        hidden: false,
        id: opp.id,
        title: opp.title,
        board_id: PIPELINE_ID,
        board_name: 'Account Pipeline',
        column_id: oppColumn.id,
        column_name: oppColumn.name,
        swimlane_id: oppLane.id,
        swimlane_name: oppLane.name,
        archived: false,
        board_parent_name_singular: 'Opportunity',
        siblings_total: opp.children.length,
        siblings_done: opp.children.filter((id) => childState(specOf(id)) === 'done').length,
      }
    : null
  return { ...buildCard(s), parent }
})

/** The card whose drawer is shown in shot 03. */
export const DETAIL_CARD = CARDS.find((c) => c.id === 2) as Card

export const BOARD_FULL: BoardFull = {
  health_status: null,
  effective_health_status: null,
  health_status_source: null, health_status_changed_at: null, health_status_changed_by: null, health_status_note: null, health_review_days: null, health_review_due_at: null, health_auto_enabled: false, health_off_track_cards: 3, computed_health_status: null, health_computed_at: null, health_computed_counts: null, health_status_origin: null,
  default_preset: null,
  swimlane_rollup_field: null,
  commitment_column_uid: null,
  time_zone: null,
  cards_can_have_children: false,
  // The pipeline board sends its new child cards here.
  cards_can_have_children_blocked: true,
  default_child_board: null,
  parent_name_singular: "",
  parent_name_plural: "",
  id: BOARD_ID,
  uid: BOARD_UID,
  name: 'Customer Onboarding Pipeline',
  description: 'Every customer account moves through the same five stages.',
  owner: PRIYA,
  group: 1,
  group_name: 'Client Delivery',
  group_detail: { id: 1, name: 'Client Delivery', parent: null, parent_name: null },
  columns: COLUMNS,
  swimlanes: SWIMLANES,
  cards: CARDS,
  labels: LABELS,
  members: TEAM.map((user, i) => ({
    id: i + 1,
    user,
    role: i === 0 ? ('admin' as const) : ('member' as const),
    joined_at: ago(110 * DAY),
  })),
  custom_field_definitions: [],
  swimlane_custom_field_definitions: [],
  staleness_threshold_days: 5,
  stale_warning_pct: 50,
  allowed_priorities: [],
  enforce_wip_limits: true,
  enforce_wip_hard: false,
  enforce_weight_limits: false,
  show_wip_at_limit: true,
  show_row_chip_field_names: true,
  lane_details_cap: 6,
  export_min_role: 'viewer',
  card_density: 'comfortable',
  is_starred: true,
  created_at: ago(120 * DAY),
  updated_at: ago(1 * DAY),
  current_user_role: 'admin',
  capabilities: { movement_export: true },
  share_token: SHARE_TOKEN,
  share_token_expires_at: null,
  share_link_active: true,
  archived_card_count: 4,
}

// ---------------------------------------------------------------------------
// Card timeline (shot 03)
// ---------------------------------------------------------------------------

const move = (
  id: number,
  by: BoardUser,
  at: string,
  from: Column | null,
  to: Column,
  notes = '',
): CardMovement => ({
  id,
  card_uid: DETAIL_CARD.uid,
  card_title: DETAIL_CARD.title,
  from_column: from?.id ?? null,
  from_column_name: from?.name ?? '',
  from_column_uid: from?.uid ?? '',
  to_column: to.id,
  to_column_name: to.name,
  to_column_uid: to.uid,
  from_swimlane: from ? SWIMLANES[0].id : null,
  from_swimlane_name: from ? SWIMLANES[0].name : '',
  from_swimlane_uid: from ? SWIMLANES[0].uid : '',
  to_swimlane: SWIMLANES[0].id,
  to_swimlane_name: SWIMLANES[0].name,
  to_swimlane_uid: SWIMLANES[0].uid,
  moved_by: by,
  moved_at: at,
  notes,
  movement_type: 'move',
  imported_from_username: null,
})

const MOVES: CardMovement[] = [
  move(904, PRIYA, ago(1 * DAY), COLUMNS[2], COLUMNS[3], 'Okta sandbox verified; handing to the customer.'),
  move(903, MARCUS, ago(6 * DAY), COLUMNS[1], COLUMNS[2]),
  move(902, PRIYA, ago(13 * DAY), COLUMNS[0], COLUMNS[1]),
  move(901, PRIYA, ago(21 * DAY), null, COLUMNS[0]),
]

const moveEntry = (m: CardMovement): CardTimelineEntry => ({
  id: m.id,
  kind: 'move',
  ts: m.moved_at,
  actor: m.moved_by,
  event_type: 'move',
  data: m as unknown as Record<string, unknown>,
  imported_from_username: null,
})

const activityEntry = (
  id: number,
  event_type: string,
  actor: BoardUser,
  at: string,
  from_value: string,
  to_value: string,
): CardTimelineEntry => ({
  id,
  kind: 'activity',
  ts: at,
  actor,
  event_type,
  data: { id, event_type, from_value, to_value, actor, created_at: at, imported_from_username: null },
  imported_from_username: null,
})

/** Newest first, as the server returns it. */
export const TIMELINE: CardTimelineEntry[] = [
  moveEntry(MOVES[0]),
  activityEntry(803, 'priority_change', PRIYA, ago(2 * DAY), 'medium', 'high'),
  moveEntry(MOVES[1]),
  activityEntry(802, 'assignee_change', MARCUS, ago(9 * DAY), 'Marcus Webb', 'Priya Raman'),
  moveEntry(MOVES[2]),
  moveEntry(MOVES[3]),
]

export const COMMENTS: CardComment[] = [
  {
    id: 701,
    author: MARCUS,
    body: 'Northwind confirmed the 14 IdP groups. Role mapping is ready for review.',
    created_at: ago(2 * DAY + 3 * HOUR),
    updated_at: ago(2 * DAY + 3 * HOUR),
    imported_from_username: null, edited_at: null, body_format: 'plain',
  },
]

/** Checklist for the detail card (shot 03), in server order. */
export const CHECKLIST: CardChecklistItem[] = [
  ['Map IdP groups to Meridian roles', true],
  ['Confirm just-in-time provisioning', true],
  ['Test deprovisioning in the sandbox', true],
  ['Share the access review report', true],
  ['Customer sign-off on role mapping', false],
  ['Schedule production cutover', false],
].map(([text, done], position) => ({
  id: position + 1,
  text: text as string,
  is_checked: done as boolean,
  position,
  created_by: PRIYA,
  assignee: null,
  due_date: null,
}))

// ---------------------------------------------------------------------------
// Dashboard (shot 01): boards + groups
// ---------------------------------------------------------------------------

const boardItem = (
  id: number,
  name: string,
  description: string,
  extra: Partial<Board> = {},
): Board => ({
  health_status: null,
  effective_health_status: null,
  health_status_source: null, health_status_changed_at: null, health_status_changed_by: null, health_status_note: null, health_review_days: null, health_review_due_at: null, health_auto_enabled: false, health_off_track_cards: 3, computed_health_status: null, health_computed_at: null, health_computed_counts: null, health_status_origin: null,
  default_preset: null,
  swimlane_rollup_field: null,
  commitment_column_uid: null,
  time_zone: null,
  cards_can_have_children: false,
  default_child_board: null,
  parent_name_singular: "",
  parent_name_plural: "",
  id,
  uid: `bd${String(id).padStart(10, '0')}`,
  name,
  description,
  owner: PRIYA,
  group: null,
  group_name: null,
  member_count: 5,
  card_count: 12,
  archived_card_count: 0,
  staleness_threshold_days: 5,
  stale_warning_pct: 50,
  allowed_priorities: [],
  enforce_wip_limits: true,
  enforce_wip_hard: false,
  enforce_weight_limits: false,
  show_wip_at_limit: true,
  show_row_chip_field_names: true,
  lane_details_cap: 6,
  export_min_role: 'viewer',
  card_density: 'comfortable',
  is_starred: false,
  created_at: ago(120 * DAY),
  updated_at: ago(1 * DAY),
  ...extra,
})

export const BOARDS: Board[] = [
  boardItem(BOARD_ID, 'Customer Onboarding Pipeline', 'Every customer account moves through the same five stages.', {
    group: 1, group_name: 'Client Delivery', card_count: CARDS.length, archived_card_count: 4, is_starred: true,
  }),
  boardItem(PIPELINE_ID, 'Account Pipeline', 'Every opportunity, by customer account, from discovery to live.', {
    group: 1, group_name: 'Client Delivery', card_count: OPPORTUNITIES.length, member_count: 5, is_starred: true,
    cards_can_have_children: true, default_child_board: BOARD_ID, parent_name_singular: 'Opportunity', parent_name_plural: 'Opportunities',
  }),
  boardItem(102, 'Renewals and Expansions', 'Annual renewals, by account owner.', {
    group: 1, group_name: 'Client Delivery', card_count: 23, member_count: 4, is_starred: true,
  }),
  boardItem(103, 'EMEA Go-Lives', 'Regional launch checklist for EMEA customers.', {
    group: 2, group_name: 'EMEA Accounts', card_count: 9, member_count: 3,
  }),
  boardItem(104, 'Partner Launch Tracker', 'Reseller and integration partner launches.', {
    card_count: 14, member_count: 6, is_starred: true,
  }),
  boardItem(105, 'Security Questionnaires', 'Inbound vendor security reviews, one lane per customer.', {
    card_count: 17, member_count: 3,
  }),
  boardItem(106, 'Incident Retrospectives', 'Post-incident actions with an owner and a due date.', {
    card_count: 8, member_count: 5,
  }),
]

const groupItem = (id: number, name: string, description: string, extra: Partial<Group> = {}): Group => ({
  health_status: null,
  effective_health_status: null,
  health_status_source: null, health_status_changed_at: null, health_status_changed_by: null, health_status_note: null, health_review_days: null, health_review_due_at: null,
  id,
  name,
  description,
  owner: PRIYA,
  parent: null,
  parent_name: null,
  member_count: 5,
  board_count: 1,
  subgroup_count: 0,
  created_at: ago(150 * DAY),
  default_board_member_role: 'member',
  allowed_priorities: [],
  shared_labels: [],
  is_starred: false,
  navigation_only: false,
  can_place_boards: true,
  ...extra,
})

export const GROUPS: Group[] = [
  groupItem(1, 'Client Delivery', 'Everything the delivery team runs for customer accounts.', {
    // Boards 101, 201 and 102 (derived from BOARDS so it cannot drift again).
    board_count: BOARDS.filter((b) => b.group === 1).length,
    subgroup_count: 1,
    is_starred: true,
    shared_labels: [
      { id: 11, name: 'SSO', color: '#3B82F6' },
      { id: 12, name: 'Data migration', color: '#F59E0B' },
      { id: 13, name: 'Security review', color: '#EF4444' },
      { id: 14, name: 'Contract', color: '#8B5CF6' },
    ],
    ancestors: [],
  }),
  groupItem(2, 'EMEA Accounts', 'Regional delivery for European and Middle East customers.', {
    parent: 1,
    parent_name: 'Client Delivery',
    board_count: 1,
    member_count: 3,
    ancestors: [{ id: 1, name: 'Client Delivery' }],
  }),
  groupItem(3, 'Platform Operations', 'Reliability, incidents, and capacity planning.', {
    board_count: 1,
    member_count: 4,
  }),
]

export const GROUP_MEMBERS: GroupMembership[] = TEAM.map((user, i) => ({
  id: i + 1,
  user,
  role: i === 0 ? ('admin' as const) : i === 1 ? ('admin' as const) : ('member' as const),
  joined_at: ago((140 - i * 10) * DAY),
  is_inherited: false,
  inherited_from: null,
}))

// ---------------------------------------------------------------------------
// Public share page (shot 05)
// ---------------------------------------------------------------------------

export const PUBLIC_BOARD: BoardPublic = {
  uid: BOARD_UID,
  name: BOARD_FULL.name,
  // The share payload omits column `policy` (#1101, PublicColumnSerializer).
  columns: COLUMNS.map((c) => ({
    id: c.id, uid: c.uid, name: c.name, position: c.position, color: c.color,
    wip_limit: c.wip_limit, weight_limit: c.weight_limit,
    allow_card_creation: c.allow_card_creation, is_done: c.is_done,
  })),
  swimlanes: SWIMLANES.map(
    (s): PublicSwimlane => ({
      id: s.id,
      uid: s.uid,
      name: s.name,
      position: s.position,
      color: s.color,
      is_collapsed: s.is_collapsed,
      created_at: s.created_at,
    }),
  ),
  labels: LABELS,
  cards: CARDS.map(
    (c): PublicCard => ({
      uid: c.uid,
      column: c.column,
      swimlane: c.swimlane,
      title: c.title,
      priority: c.priority,
      labels: c.labels,
      due_date: c.due_date,
      weight: c.weight,
      position: c.position,
      checklist_total: c.checklist_total,
      checklist_done: c.checklist_done,
      assignee: c.assignee ? { display_name: c.assignee.display_name } : null,
      last_moved_at: c.last_moved_at,
      last_move_is_creation: false,
      is_stale: c.is_stale,
      blocker_count: c.blocker_count,
    }),
  ),
}

// ---------------------------------------------------------------------------
// Admin (shot 06)
// ---------------------------------------------------------------------------

const adminUser = (
  user: BoardUser,
  email: string,
  extra: Partial<AdminUser> = {},
): AdminUser => ({
  id: user.id,
  username: user.username,
  email,
  display_name: user.display_name,
  first_name: user.display_name.split(' ')[0],
  last_name: user.display_name.split(' ').slice(1).join(' '),
  avatar_url: '',
  is_active: true,
  is_site_admin: false,
  can_access_all_content: false,
  is_superuser: false,
  must_change_password: false,
  date_joined: ago(130 * DAY),
  last_login: ago(2 * DAY),
  owned_boards: [],
  has_completed_tour: true,
  ...extra,
})

export const ADMIN_USERS: AdminUser[] = [
  adminUser(PRIYA, 'priya.raman@meridiancloud.example', {
    is_site_admin: true,
    owned_boards: BOARDS.slice(0, 3).map((b) => ({ id: b.id, uid: b.uid, name: b.name })),
  }),
  adminUser(MARCUS, 'marcus.webb@meridiancloud.example', { is_site_admin: true, date_joined: ago(125 * DAY) }),
  adminUser(ELENA, 'elena.sokolova@meridiancloud.example', { date_joined: ago(100 * DAY) }),
  adminUser(TOMAS, 'tomas.herrera@meridiancloud.example', { date_joined: ago(90 * DAY), last_login: ago(40 * DAY) }),
  adminUser(AIKO, 'aiko.tanaka@meridiancloud.example', { date_joined: ago(45 * DAY), last_login: null }),
  adminUser(person(6, 'devon', 'Devon Clarke'), 'devon.clarke@meridiancloud.example', {
    is_active: false,
    date_joined: ago(200 * DAY),
  }),
]

export const SITE_SETTINGS: SiteSettings = {
  registration_mode: 'invite_only',
  uploads_enabled: true,
  maintenance_mode: false,
  maintenance_message: '',
  maintenance_scheduled_start_at: null,
  maintenance_expected_end_at: null,
  pat_max_lifetime_days: null,
  pat_default_lifetime_days: null,
  docs_base_url: null,
  require_email_confirmation: false,
  email_confirmation_mode: 'optional',
  email_confirmation_source: 'stored',
}

export const ADMIN_INVITE_LINKS: AdminInviteLink[] = [
  {
    id: 1,
    prefix: 'vbni_4kQ7',
    expires_at: dateIn(5) + 'T00:00:00Z',
    single_use: true,
    used_at: null,
    revoked_at: null,
    created_at: ago(2 * DAY),
    use_count: 0,
    status: 'pending',
    created_by_username: 'priya',
    delivery: 'email',
  },
]

export const EMAIL_SETTINGS: SiteEmailSettings = {
  config_source: 'database',
  host: 'smtp.meridiancloud.example',
  port: 587,
  username: 'notifications',
  use_tls: true,
  use_ssl: false,
  from_email: 'no-reply@meridiancloud.example',
  timeout: 10,
  password_set: true,
  password_decryptable: true,
  effective_source: 'database',
  effective_host: 'smtp.meridiancloud.example',
  effective_port: 587,
  effective_from_email: 'no-reply@meridiancloud.example',
  effective_use_tls: true,
}

// ---------------------------------------------------------------------------
// Account pipeline board (shots 07, 08)
// ---------------------------------------------------------------------------

export const PIPELINE_FULL: BoardFull = {
  ...BOARD_FULL,
  id: PIPELINE_ID,
  uid: 'bd201pipelne',
  name: 'Account Pipeline',
  description: 'Every opportunity, by customer account, from discovery to live.',
  columns: PIPELINE_COLUMNS,
  swimlanes: PIPELINE_SWIMLANES,
  cards: OPPORTUNITIES,
  labels: PIPELINE_LABELS,
  cards_can_have_children: true,
  default_child_board: BOARD_ID,
  parent_name_singular: 'Opportunity',
  parent_name_plural: 'Opportunities',
  share_token: null,
  share_token_expires_at: null,
  share_link_active: false,
  archived_card_count: 0,
}

const childOf = (id: number): ChildrenViewChild => {
  const card = CARDS.find((c) => c.id === id) as Card
  const state = childState(specOf(id))
  return {
    id,
    title: card.title,
    column_id: card.column,
    swimlane_id: card.swimlane,
    position: card.position,
    state,
    assignee: card.assignee,
    blocked: state === 'blocked',
    blocked_at: state === 'blocked' ? ago(4 * DAY) : null,
    blocked_reason: state === 'blocked' ? 'Waiting on customer ERP credentials' : null,
    planned: false,
  }
}

const parentRows = OPPORTUNITY_SPECS.filter((o) => o.children.length > 0)

/** `GET /boards/201/children-view/`: the opportunities' execution cards, by account. */
export const PIPELINE_CHILDREN_VIEW: ChildrenView = (() => {
  const rows = PIPELINE_SWIMLANES.flatMap((l) => parentRows.filter((o) => o.lane === l.id)).map((o) => {
    const rollup = rollupOf(o.children)
    const in_progress = rollup.total - rollup.done
    const column = PIPELINE_COLUMNS.find((c) => c.id === o.column) as Column
    return {
      id: o.id,
      title: o.title,
      swimlane_id: o.lane,
      column_id: o.column,
      column_name: column.name,
      assignee: o.assignee,
      rollup,
      in_progress,
      folded: in_progress === 0,
      planned: 0,
      planned_only: false,
      child_board_id: BOARD_ID,
      children: o.children.map(childOf),
    }
  })
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
  const lanes = PIPELINE_SWIMLANES.map((l) => {
    const mine = rows.filter((r) => r.swimlane_id === l.id)
    const r = mine.map((x) => x.rollup)
    const idle = mine.flatMap((x) => x.children.map((c) => specOf(c.id).idleDays))
    return {
      id: l.id,
      name: l.name,
      position: l.position,
      parents: mine.length,
      child_boards: 1,
      total: sum(r.map((x) => x.total)),
      in_progress: sum(mine.map((x) => x.in_progress)),
      blocked: sum(r.map((x) => x.blocked)),
      hidden: 0,
      planned: 0,
      done: sum(r.map((x) => x.done)),
      doing: sum(r.map((x) => x.doing)),
      todo: sum(r.map((x) => x.todo)),
      folded: mine.filter((x) => x.folded).length,
      planned_only: 0,
      last_moved_at: idle.length ? ago(Math.min(...idle) * DAY) : null,
    }
  })
  return {
    board_total: {
      in_progress: sum(lanes.map((l) => l.in_progress)),
      total: sum(lanes.map((l) => l.total)),
      blocked: sum(lanes.map((l) => l.blocked)),
      hidden: 0,
      planned: 0,
    },
    lanes,
    rows,
    child_boards: [{
      id: BOARD_ID,
      name: BOARD_FULL.name,
      role: 'admin',
      enforce_wip_limits: true,
      enforce_wip_hard: false,
      columns: COLUMNS.map((c) => ({
        id: c.id, name: c.name, color: c.color, wip_limit: c.wip_limit, is_done: c.is_done,
        card_count: CARDS.filter((x) => x.column === c.id).length,
      })),
    }],
    next_cursor: null,
  }
})()

// ---------------------------------------------------------------------------
// Analytics on the onboarding board (shots 09-11): flow metrics, no forecasting
// ---------------------------------------------------------------------------
//
// The last 90 days: 38 projects finished, the current cards still in progress.
// Percentiles are computed from the samples, so every number on screen agrees.

const PROJECT_KINDS = [
  'SSO rollout', 'Data migration', 'Security review', 'Admin training', 'Reporting dashboards',
  'API integration', 'Go-live cutover', 'Backup policy', 'Network peering', 'Access review',
]

const flowCardOf = (c: Card): FlowCard => ({
  uid: c.uid, id: c.id, title: c.title, archived: false, assignee: c.assignee,
  swimlane: { id: c.swimlane, name: (SWIMLANES.find((s) => s.id === c.swimlane) as Swimlane).name },
})

/** Finished projects, oldest first; the analytics window reads them as finished history (the board's own archive count, 4, is only what is still on its archive page). */
const FINISHED = Array.from({ length: 38 }, (_, n) => {
  const laneRow = SWIMLANES[(n * 3) % SWIMLANES.length]
  const id = 500 + n
  const card: FlowCard = {
    uid: `crd${String(id).padStart(8, '0')}`,
    id,
    title: `${PROJECT_KINDS[(n * 7) % PROJECT_KINDS.length]}`,
    archived: true,
    assignee: TEAM[n % TEAM.length],
    swimlane: { id: laneRow.id, name: laneRow.name },
  }
  // A spread of 4 to 23 days, a few long ones; deterministic.
  const days = 4 + ((n * 11) % 13) + (n % 4 === 0 ? 6.5 : 0) + (n % 7) * 0.3
  // Roughly every two days, unevenly, so weekly throughput varies.
  const endDaysAgo = 88 - n * 2.25 + (((n * 5) % 7) - 3) * 0.9
  return { card, days: Math.round(days * 10) / 10, end: endDaysAgo, start: endDaysAgo + days }
})

/** Nearest-rank percentile of a sorted list. */
function pct(sorted: number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]
}
const SORTED_DAYS = FINISHED.map((f) => f.days).sort((a, b) => a - b)
const CYCLE_PCT = { p50: pct(SORTED_DAYS, 50), p85: pct(SORTED_DAYS, 85), p95: pct(SORTED_DAYS, 95) }

/** In-progress age in days for the cards past Intake. */
const WIP_AGE: Record<number, number> = { 2: 13, 3: 19, 5: 9, 6: 4, 7: 16, 8: 22.5, 9: 5, 12: 8, 14: 6 }
const IN_PROGRESS = CARDS.filter((c) => WIP_AGE[c.id] !== undefined)

const BLOCK_REASON = 'Waiting on customer ERP credentials'

const attentionItem = (c: Card, reasons: FlowAttentionItem['reasons']): FlowAttentionItem => {
  const idle = specOf(c.id).idleDays
  return {
    card_uid: c.uid,
    column_uid: (COLUMNS.find((x) => x.id === c.column) as Column).uid,
    swimlane_id: c.swimlane,
    age_days: WIP_AGE[c.id],
    blocked_days: reasons.includes('blocked') ? 4 : 0,
    unmoved_days: idle,
    column_age_days: idle,
    stale_threshold_days: 5,
    reasons,
    block_reason: reasons.includes('blocked') ? BLOCK_REASON : null,
  }
}

// 13 windows: the oldest finishes (~85-87 days ago) sit in the first one, so the bars sum to all 38.
const WEEKS = 13
const weekStart = (i: number) => (WEEKS - i) * 7 + 1

export const FLOW_OVERVIEW: FlowOverview = (() => {
  const cards = [...FINISHED.map((f) => f.card), ...IN_PROGRESS.map(flowCardOf)]
  const uid = (id: number) => (COLUMNS.find((c) => c.id === id) as Column).uid
  const throughputSamples = Array.from({ length: WEEKS }, (_, i) => {
    const from = weekStart(i)
    const inWeek = FINISHED.filter((f) => f.end <= from && f.end > from - 7)
    return {
      start: dateIn(-from),
      count: inWeek.length,
      card_uids: inWeek.map((f) => f.card.uid),
      started: FINISHED.filter((f) => f.start <= from && f.start > from - 7).length + (i === WEEKS - 1 ? 2 : 0),
    }
  })
  const total = throughputSamples.reduce((a, s) => a + s.count, 0)
  const weekly = throughputSamples.map((s) => s.count).sort((a, b) => a - b)
  // Cards at the end of each day; Customer Review fills up over the period (the bottleneck).
  const days = Array.from({ length: 90 }, (_, n) => {
    const daysAgo = 90 - n
    const finishedBefore = FINISHED.filter((f) => f.end > daysAgo).length
    // The last day matches the board as it is now.
    const now = (id: number) => CARDS.filter((c) => c.column === id).length
    if (n === 89) {
      return { date: dateIn(-daysAgo), counts: Object.fromEntries(COLUMNS.map((c) => [c.uid, c.is_done ? 12 + finishedBefore : now(c.id)])) }
    }
    return {
      date: dateIn(-daysAgo),
      counts: {
        [uid(1)]: 3 + (n % 4 === 0 ? 1 : 0),
        [uid(2)]: 3 - (n % 9 === 0 ? 1 : 0),
        [uid(3)]: 4 + (n % 6 < 2 ? 1 : 0),
        [uid(4)]: Math.min(2, 1 + Math.floor(n / 30)),
        [uid(5)]: 12 + finishedBefore,
      },
    }
  })
  const first = days[0].counts
  const last = days[days.length - 1].counts
  // Every finished project passed through every column, so each band's `left` is the 38
  // completions and `entered` adds the band's growth (end - start = entered - left).
  const flowCol = (c: Column) => {
    const s = first[c.uid]
    const e = last[c.uid]
    const left = c.is_done ? 0 : FINISHED.length
    const entered = left + e - s
    return {
      column_uid: c.uid, column_name: c.name, is_done: c.is_done, start_count: s, end_count: e,
      entered, left, entered_per_week: (entered * 7) / 89, left_per_week: (left * 7) / 89,
    }
  }
  const notDone = COLUMNS.filter((c) => !c.is_done)
  const dwellP50: Record<number, number> = { 1: 1.6, 2: 2.2, 3: 3.4, 4: 4.9 }
  return {
    cycle_time: {
      definition: 'the time from a first pull until the first done entry.',
      sample_size: FINISHED.length,
      excluded_incomplete_history: 0,
      percentiles: CYCLE_PCT,
      samples: FINISHED.map((f) => ({
        card_uid: f.card.uid, value_days: f.days, start: ago(f.start * DAY), end: ago(f.end * DAY), reopened: false,
      })),
      cards,
    },
    throughput: {
      definition: 'the number of cards whose first entry into a done column falls in a period.',
      period: 'week',
      total,
      completed_in_range: FINISHED.length,
      median: pct(weekly, 50),
      samples: throughputSamples,
      cards,
    },
    cumulative_flow: {
      definition: 'for each day, the number of cards in each column at the end of that day.',
      columns: COLUMNS.map(flowCol),
      days,
      bottleneck_column_uid: uid(4),
      completed: FINISHED.length,
      completed_per_week: (FINISHED.length * 7) / 89,
    },
    wip_age: {
      definition: 'how long an in-progress card has been in progress.',
      sample_size: IN_PROGRESS.length,
      excluded_incomplete_history: 0,
      cycle_time_percentiles: CYCLE_PCT,
      columns: notDone.map((c) => ({ column_uid: c.uid, column_name: c.name, wip_count: CARDS.filter((x) => x.column === c.id).length })),
      samples: IN_PROGRESS.map((c) => {
        const age = WIP_AGE[c.id]
        const here = Math.min(specOf(c.id).idleDays, age)
        const earlier = COLUMNS.filter((x) => x.id > 1 && x.id < c.column)
        const share = earlier.length ? (age - here) / earlier.length : 0
        return {
          card_uid: c.uid,
          column_uid: uid(c.column),
          value_days: age,
          start: ago(age * DAY),
          dwell_by_column: [
            ...earlier.map((x) => ({ column_uid: x.uid, value_days: share })),
            { column_uid: uid(c.column), value_days: earlier.length ? here : age },
          ],
          is_blocked: c.is_blocked,
          blocked_days: c.is_blocked ? 4 : 0,
        }
      }),
      cards,
    },
    dwell: {
      definition: 'completed time in each column.',
      sample_size: FINISHED.length,
      excluded_incomplete_history: 0,
      columns: notDone.map((c) => ({
        column_uid: c.uid, column_name: c.name, sample_size: FINISHED.length,
        percentiles: { p50: dwellP50[c.id], p85: Math.round(dwellP50[c.id] * 19) / 10, p95: Math.round(dwellP50[c.id] * 27) / 10 },
      })),
    },
    blocked: {
      definition: 'manual blocks that overlapped the period.',
      total: { days: 23.5, blocks: 9 },
      blocked_now: CARDS.filter((c) => c.is_blocked).length,
      columns: [
        { column_uid: uid(3), column_name: 'Build', days: 14, blocks: 5 },
        { column_uid: uid(4), column_name: 'Customer Review', days: 7.5, blocks: 3 },
        { column_uid: uid(2), column_name: 'Kickoff', days: 2, blocks: 1 },
      ],
      reasons: [
        { reason: BLOCK_REASON, days: 8.5, blocks: 3 },
        { reason: 'Customer security questionnaire', days: 7.5, blocks: 3 },
        { reason: 'Carrier API keys', days: 5, blocks: 2 },
        { reason: 'Contract signature', days: 2.5, blocks: 1 },
      ],
      reason_count: 4,
    },
    attention: {
      definition: 'blocked, past the 85th percentile, or stalled.',
      stalled_threshold_days: 5,
      cycle_time_percentiles: CYCLE_PCT,
      items: [
        attentionItem(CARDS[7], ['past_p85', 'stalled']),
        attentionItem(CARDS[2], ['blocked', 'past_p85']),
      ],
      cards: [flowCardOf(CARDS[7]), flowCardOf(CARDS[2])],
    },
  }
})()

/** `metrics/parents/`: the opportunities the onboarding board's cards belong to. */
export const FLOW_PARENTS: FlowParents = {
  term: 'Opportunity',
  term_plural: 'Opportunities',
  parents: parentRows.map((o) => ({ id: o.id, title: o.title, archived: false, card_count: o.children.length })),
}
