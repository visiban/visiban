/**
 * Slim user shape embedded in board resources (cards, movements, comments, etc.).
 * Only fields that are safe to expose to all board members are included.
 * Matches BoardUserSerializer on the backend.
 *
 * For the full authenticated-user profile shape (notification prefs, UI prefs, etc.)
 * see the User interface below — that shape is returned exclusively by /api/auth/me/.
 */
/**
 * One row of the board change feed (`GET /boards/{id}/events/`, `BoardEventSerializer`, #1114).
 * This is the DB row, NOT the live WebSocket frame: that is `BoardEvent` in
 * `hooks/useBoardSocket.ts` (`{event, data, event_id?}`). The two carry the same
 * `event`/`data`, but the frame has no row id, actor or timestamp. Drift-checked
 * against the serializer in `test_ts_serializer_drift.py` (#1315).
 */
export interface BoardFeedRow {
  id: number;
  // Board-channel event name (e.g. "card.bulk_updated"); the set is open-ended,
  // so it is not a union here.
  event: string;
  data: Record<string, unknown>;
  actor_id: number | null;
  actor: BoardUser | null;
  created_at: string;
  // Set only on a row whose card content `purge_card_history` replaced with nulls (#1816).
  redacted_at: string | null;
}

export interface BoardUser {
  id: number;
  username: string;
  display_name: string;
  // Empty string ("") is the "no avatar" sentinel per the 1.0 API contract.
  // The backend uses blank=True (not null=True) on avatar_url; null will never
  // be returned. Treat "" as "no avatar" — never check for null/undefined here.
  avatar_url: string;
}

/** Why a card is in the Needs reassignment queue (#3033): the assignee lost access
 * to the board, or can still view it but is no longer assignable (a viewer). */
export type NeedsReassignmentReason = "no_access" | "view_only";

/** One row of `GET /api/v1/needs-reassignment/` (#3033). Mirrors `NeedsReassignmentRowSerializer`. */
export interface NeedsReassignmentRow {
  card: { id: number; title: string };
  board: { id: number; name: string };
  assignee: BoardUser;
  reason: NeedsReassignmentReason;
}

/** `GET /api/v1/needs-reassignment/` (#3033): the standard envelope, plus `boards`, which counts
 * every flagged card per administered board. */
export interface NeedsReassignmentPage {
  count: number;
  offset: number;
  page_size: number;
  results: NeedsReassignmentRow[];
  boards: { id: number; name: string; count: number }[];
}

/**
 * `GET /api/v1/boards/<id>/needs-reassignment/` (#3203, experimental in 1.3): the in-board cue.
 * Board admins only; anyone else gets 403/404 and the page never asks. Never on a card payload.
 */
export interface BoardNeedsReassignment {
  board: number;
  count: number;
  cards: { card_id: number; reason: NeedsReassignmentReason }[];
}

/** One row of `GET /api/v1/cards/mine/` (#3138): an open card assigned to the caller. Mirrors `MyCardRowSerializer`. */
export interface MyCardRow {
  id: number;
  uid: string;
  title: string;
  priority: Priority;
  due_date: string | null;
  is_stale: boolean;
  is_blocked: boolean;
  /** Since 1.3 (#1842): the manual block's "Waiting until" date, or null. */
  blocked_until?: string | null;
  /** Since 1.3 (#1842): waiting for the date and no blocking relation also blocks the card. Optional so older fixtures type-check. */
  is_waiting?: boolean;
  board: { id: number; uid: string; name: string };
  column: { id: number; name: string };
}

/** `GET /api/v1/cards/mine/` (#3138): at most 50 rows, soonest due first; `count` is the full total. */
export interface MyCardsPage {
  count: number;
  results: MyCardRow[];
}

/** One row of `GET /api/v1/cards/dimension-plans/mine/` (#3497): an open check the caller owns. Mirrors `MyDimensionPlanRowSerializer`. */
export interface MyCheckRow {
  field: { id: number; name: string };
  /** The dimension's current value, or null when it is not set. */
  value: string | null;
  /** Empty when there is none. */
  next_action: string;
  target_date: string | null;
  card: { id: number; uid: string; title: string };
  board: { id: number; uid: string; name: string };
  column: { id: number; name: string };
}

/** `GET /api/v1/cards/dimension-plans/mine/` (#3497): at most 50 rows, soonest target date first; `count` is the full total. */
export interface MyChecksPage {
  count: number;
  results: MyCheckRow[];
}

/** Why the bulk assign skipped a card (#3033). */
export type NeedsReassignmentSkipCode = "not_found" | "forbidden" | "not_assignable" | "not_flagged";

/** One per-card result of `POST /api/v1/needs-reassignment/assign/` (#3033). */
export interface NeedsReassignmentAssignResult {
  card_id: number;
  status: "assigned" | "skipped";
  code: NeedsReassignmentSkipCode | null;
}

/** A scheduled maintenance window (#1128), upcoming or active. */
export interface MaintenanceWindow {
  /** When writes stop, ISO 8601 UTC. */
  starts_at: string;
  /** An estimate, ISO 8601 UTC; it never ends maintenance. Null when the operator gave none. */
  expected_end_at: string | null;
}

/** Public pre-login instance config from GET /api/v1/auth/site-config/. */
export interface SiteConfig {
  registration_open: boolean;
  registration_mode: "open" | "invite_only" | "closed";
  /** True when the instance runs as a public demo (DEMO_MODE, #1034). */
  demo_mode: boolean;
  /** Demo credentials for the login banner; null unless demo_mode and a password are configured. */
  demo_login: { username: string; password: string } | null;
  /** Cron expression of the demo reset (DEMO_RESET_SCHEDULE, #1179); null unless demo_mode. */
  demo_reset_schedule?: string | null;
  /** Next demo reset, ISO 8601 UTC, computed server-side (#1179); null unless demo_mode. */
  demo_next_reset_at?: string | null;
  /** True when admins can email invite links (#731): INVITE_EMAIL_ENABLED on,
   * DEMO_MODE off, and outbound mail configured. A UI hint, not a guarantee. */
  invite_email_available: boolean;
  /**
   * INSTANCE_TIMEZONE: the IANA zone whose date decides when a card turns
   * overdue (#2313). Optional: absent from a server older than 1.3.
   */
  instance_timezone?: string;
  /**
   * Docs base URL for the in-app help links, set by a site admin in Site
   * settings (#2604); null when unset. http(s) only, validated server-side, and
   * sanitized again by `docsUrl` before it reaches an href. Optional: absent from
   * a server older than 1.3.
   */
  docs_base_url?: string | null;
  /**
   * Largest file, in bytes, that POST /api/v1/boards/import/ accepts: the larger
   * of MAX_UPLOAD_SIZE_BYTES and IMPORT_MAX_SIZE_BYTES (#3166). The import dialog
   * checks a file against it before uploading. Optional: absent from a server
   * older than 1.3.
   */
  board_import_max_bytes?: number;
  /**
   * Whether the Issue Board Lens is enabled instance-wide (GIT_LENS_ENABLED).
   * Same value as `User.git_lens_enabled` (#1872).
   */
  git_lens_enabled: boolean;
  /**
   * Whether the instance is in read-only maintenance mode (#1872). Same value
   * as the deprecated `User.maintenance_mode`.
   */
  maintenance_mode: boolean;
  /**
   * The maintenance notice (#1872). Non-empty whenever maintenance_mode is
   * true, "" otherwise. Plain text: render as a text node, never as HTML.
   */
  maintenance_message: string;
  /**
   * The scheduled maintenance window, or null (#1128). Optional: absent from a
   * server older than 1.3.
   */
  maintenance_window?: MaintenanceWindow | null;
}

/**
 * #3174 — the closed set of one-time notices (first-meet tips, the upgrade
 * note and the #3127 "Moved here" notes) a person can dismiss. Mirrors `UserNoticeDismissal.Key`.
 */
export type NoticeKey =
  | "tip_sub_columns"
  | "tip_tracks"
  | "tip_entry_requirements"
  | "upgrade_line"
  | "upgrade_line_admin"
  // #3127: the one-time "Moved here" notes on Board actions and View.
  | "moved_board_actions"
  | "moved_view"
  // #3317: the one-time note on the View trigger that explains the marks on Compact cards.
  | "tip_compact_marks"
  | "tip_child_cards"
  // #3494: first-use tips for checks and child cards.
  | "tip_dimensions"
  | "tip_child_cards_use";

export interface User {
  id: number;
  username: string;
  email: string;
  first_name: string;
  last_name: string;
  // Empty string ("") is the "no avatar" sentinel — never null. See BoardUser above.
  avatar_url: string;
  display_name: string;
  is_site_admin: boolean;
  can_access_all_content?: boolean;
  /**
   * Whether this account is a superuser. Sent only for the signed-in account
   * (GET /auth/user/, CurrentUserSerializer), never on an embedded user. The
   * admin users page reads it to leave out what the API refuses a site admin
   * on a superuser account (#1644). Read-only.
   */
  is_superuser?: boolean;
  must_change_password: boolean;
  must_change_username: boolean;
  has_usable_password?: boolean;
  timezone?: string;
  date_format?: string;
  time_format?: string;
  number_locale?: string;
  notif_card_assigned?: boolean;
  notif_mentioned?: boolean;
  notif_due_soon?: boolean;
  notif_card_moved?: boolean;
  notif_comment_added?: boolean;
  notif_board_invite?: boolean;
  // Split out of notif_due_soon in 1.2 (#356): that flag labels itself as the
  // due-date warning but was the only gate on the staleness scan.
  notif_stale?: boolean;
  // Per-event email delivery opt-ins (#356). Optional, like every other notif_*
  // field, and all default to false on the server.
  email_notif_card_assigned?: boolean;
  email_notif_mentioned?: boolean;
  email_notif_due_soon?: boolean;
  email_notif_card_moved?: boolean;
  email_notif_comment_added?: boolean;
  close_editor_on_enter?: boolean;
  has_completed_tour?: boolean;
  /**
   * Appearance preference. Drives theme selection client-side. Backed by a
   * non-nullable DB column with default "system"; older clients that do not
   * send this field on PATCH are unaffected. See issue #183.
   */
  theme?: "system" | "dark" | "light";
  /**
   * #3174 — whether this person always sees a board's column rules (entry
   * requirements and stale thresholds). null = has not chosen, which means
   * "show a column's rules when a card is headed in" until a site-wide default
   * exists. A board's `always_show_column_rules` lock wins over it. Written
   * with PATCH /auth/me/. Optional: absent from a server older than 1.3.
   */
  show_column_rules?: boolean | null;
  /**
   * #3176 — whether the board Filters panel opens with Advanced expanded.
   * Stored on the account so it follows the person across devices. null = has
   * not chosen (#3204): shown closed, and the only state the client seeds
   * open from (#3199), so seeding runs once per account. Optional: absent from
   * a server older than 1.3.
   */
  advanced_filters_open?: boolean | null;
  /**
   * #3174 — the one-time notices this person should not be shown, sorted.
   * Read-only: dismiss one with `dismissNotice` (POST
   * /auth/me/notices/<key>/dismiss/). The server also lists the upgrade-note
   * keys for anyone not eligible for them. Optional: absent from a server
   * older than 1.3.
   */
  dismissed_notices?: NoticeKey[];
  /** PK of the board to open automatically on login, or null if not set. */
  default_board_id?: number | null;
  /** Whether file uploads are enabled instance-wide. Reflects SiteSetting.uploads_enabled. */
  uploads_enabled?: boolean;
  /**
   * Whether the read-only issue board lens (GitHub/GitLab) is enabled
   * instance-wide. Reflects the GIT_LENS_ENABLED feature flag, surfaced on the
   * current-user object so the frontend can gate the Lens view tab without a
   * second round-trip. See git_lens app.
   */
  git_lens_enabled?: boolean;
  /**
   * Whether the instance is in maintenance mode. Reflects
   * SiteSetting.maintenance_mode. While true, every non-admin write is
   * rejected with 503; site admins are exempt but still see the notice.
   *
   * @deprecated read from site-config (`SiteConfig.maintenance_mode`, GET /api/v1/auth/site-config/).
   * Still sent for the 1.x contract (#1872); removal needs a major version.
   * The bundled UI reads site-config instead (#1913).
   */
  maintenance_mode?: boolean;
  /**
   * The notice to show while maintenance_mode is true. Guaranteed non-empty by
   * the server whenever maintenance_mode is true — it substitutes a built-in
   * default for a blank operator message — so the client needs no fallback
   * string of its own. Plain text: render as a text node, never as HTML.
   *
   * @deprecated read from site-config (`SiteConfig.maintenance_message`, GET /api/v1/auth/site-config/).
   * Still sent for the 1.x contract (#1872); removal needs a major version.
   * The bundled UI reads site-config instead (#1913).
   */
  maintenance_message?: string;
  /**
   * Whether the instance is a public hosted demo (#1179). While true, the
   * server's demo fence refuses every write except card create/edit/move,
   * archive and checklist changes, answering 403 `demo_read_only`.
   *
   * @deprecated read from site-config (`SiteConfig.demo_mode`, GET /api/v1/auth/site-config/).
   * Still sent for the 1.x contract (#1872); removal needs a major version.
   * The bundled UI reads site-config instead (#1913).
   */
  demo_mode?: boolean;
  /**
   * Next scheduled demo reset, ISO 8601 UTC, computed server-side from the
   * reset cron. Null unless demo_mode. A fixed instant for the session's life:
   * the reset that would change it also ends the session.
   *
   * @deprecated read from site-config (`SiteConfig.demo_next_reset_at`, GET /api/v1/auth/site-config/).
   * Still sent for the 1.x contract (#1872); removal needs a major version.
   * The bundled UI reads site-config instead (#1913).
   */
  demo_next_reset_at?: string | null;
  /**
   * An email change awaiting confirmation, or null (#1273). Set only when the
   * install requires verified addresses (EMAIL_VERIFICATION=mandatory): a new
   * address sent on PATCH is held here, and `email` keeps the current address,
   * until the user follows the link mailed to the new one. Read-only.
   */
  pending_email?: string | null;
  /**
   * A provider this session tried to sign in with whose email matched this
   * account, while the one-time "Connect {Provider}?" prompt is still owed,
   * or null (#1314). Server-owned: cleared by DELETE /auth/me/pending-connect/
   * or any connect attempt, expires after 10 minutes. Read-only.
   */
  pending_connect_provider?: string | null;
  /**
   * How the provider names the account that tried (its username, else its
   * email), shown in the connect prompt so an unfamiliar account can be
   * declined (#1314). Null whenever pending_connect_provider is.
   */
  pending_connect_identity?: string | null;
}

/** A sign-in provider id, as the backend reports it (#1314). */
export type ProviderId = "google" | "github" | "gitlab" | "oidc";

/** One row of GET /auth/me/connected-accounts/ (#1314). Mirrors
 *  ConnectedAccountSerializer; `email`/`connected_at` are always present and
 *  null on a disconnected row (#1871). */
export interface ConnectedAccount {
  provider: string;
  connected: boolean;
  email: string | null;
  connected_at: string | null;
}

/** `POST /auth/me/connected-accounts/<provider>/connect/` (#2233) and
 *  `POST /auth/providers/<provider>/login/` (#3655): the provider URL the
 *  browser navigates to next. */
export interface ConnectedAccountStart {
  authorization_url: string;
}

/** A scope a personal access token can carry. Strictly non-hierarchical — no
 *  scope implies any other, and `admin` does not satisfy `mcp:read`. Mirrors
 *  PAT_SCOPES in backend/accounts/models.py. */
export type PersonalAccessTokenScope =
  | "read"
  | "write"
  | "admin"
  | "mcp:read"
  | "mcp:write";

export interface PersonalAccessToken {
  id: number;
  name: string;
  /** First 8 characters of the raw token — safe to display. */
  prefix: string;
  created_at: string;
  last_used_at: string | null;
  expires_at: string | null;
  /**
   * Scopes this token carries, or `null` for a legacy token issued before
   * scopes existed. `null` is not the same as `[]`: a legacy token keeps the
   * owner's full REST authority, whereas an empty array is an explicit grant
   * of nothing. Both states are reachable from the API, so both must be
   * handled here.
   */
  scopes: PersonalAccessTokenScope[] | null;
}

/** GET /api/v1/auth/tokens/policy/ (1.3+, #1572): the limits token creation enforces. */
export interface PersonalAccessTokenPolicy {
  /** Site maximum lifetime in days; null = no site maximum, so an expiry is optional. */
  max_lifetime_days: number | null;
  /** Expiry the form pre-fills, in days from today; null = none. */
  default_lifetime_days: number | null;
  /** Built-in ceiling on any expiry (365). */
  hard_max_lifetime_days: number;
  max_tokens: number;
}

/** Returned only on token creation — includes the one-time raw value. */
export interface CreatedPersonalAccessToken extends PersonalAccessToken {
  token: string;
}

export interface BoardTemplateColumn {
  name: string;
  color: string;
  position: number;
  // Optional: present on a template's terminal column(s) (e.g. "Done",
  // "Closed Won"). Additive field — added when BoardTemplate rows became
  // the single source for both listing and applying templates (#1115).
  is_done?: boolean;
}

export interface BoardTemplate {
  // NOTE: id is a UUID string (not an integer), intentionally different from other entities.
  // Templates use a UUID primary key as their stable external identifier — no separate uid field.
  id: string;
  name: string;
  slug: string;
  description: string;
  icon: string;
  lane_label: string;
  lane_placeholder: string;
  columns_json: BoardTemplateColumn[];
  sort_order: number;
}

export function userDisplayName(user: Pick<User, "display_name" | "username"> & { first_name?: string }): string {
  return user.display_name || user.first_name || user.username;
}

/**
 * The actor name of an Activity drawer row (#2596), saved or live. One
 * formatter for both, so a saved move and the same move arriving over the
 * socket name their actor the same way; a payload with no user (a deleted
 * account, a system event) reads "Someone".
 */
export function activityActorName(
  user?: { display_name?: string | null; first_name?: string | null; username?: string | null } | null,
): string {
  return user?.display_name || user?.first_name || user?.username || "Someone";
}

/** A real membership row, as `/boards/{id}/members/` returns it. */
export interface BoardMembership {
  id: number;
  user: BoardUser;
  role: BoardRole;
  /** Omitted for a requester below admin/site_admin (#920) — not always present. */
  is_moderator?: boolean;
  /**
   * The member's instance-level site-admin flag (#1290) — the signal the
   * member endpoints use to lock a row. Not the same as `role: "site_admin"`,
   * which reflects all-content access. Omitted for a requester below
   * admin/site_admin, with no self-row exception.
   */
  is_site_admin?: boolean;
  joined_at: string;
}

/**
 * One row of `BoardFull.members` — the board's *effective* roster, not its
 * membership rows (#1137). Group-inherited members and the board owner are
 * included with no membership row behind them, so `id` is `null` for those.
 * For a site-admin reader only, users with all-content access who hold no
 * other role are listed too, with `id: null` and `role: "site_admin"` (#1714). Every `BoardMembership`
 * is a valid `EffectiveBoardMember`, which is what lets a `/members/` response
 * be merged straight into `board.members`.
 */
export interface EffectiveBoardMember {
  id: number | null;
  user: BoardUser;
  role: BoardOrSiteRole;
  /** Omitted for a requester below admin/site_admin (#920) — not always present. */
  is_moderator?: boolean;
  /**
   * The member's instance-level site-admin flag (#1290) — the signal the
   * member endpoints use to lock a row. Not the same as `role: "site_admin"`,
   * which reflects all-content access. Omitted for a requester below
   * admin/site_admin, with no self-row exception, and for a board admin who
   * is not a site admin on rows with `id: null` (#1714).
   */
  is_site_admin?: boolean;
  /**
   * Whether the member has all-content access (#1301), which always resolves
   * to full access and overrides `role` (the stored board role when a
   * membership exists). Present only for a site admin reader (board role
   * `site_admin`, or an instance site admin). Any other reader, a board admin
   * included, gets no key: absent means "not told", and the row is handled by
   * its `role` alone. A row with `role: "site_admin"` has it implicitly.
   */
  has_all_content_access?: boolean;
  /**
   * False for a deactivated account, which can't be assigned or named in a
   * person field (since 1.3). `/full/` sends it on every row to every reader
   * (#1392, ADR 0037). A `member.*` frame and the `/members/` response never
   * carry it, so absent means "not read yet", not deactivated.
   */
  is_active?: boolean;
  joined_at: string;
}

export type SiteRole = "site_admin";

export interface Column {
  id: number;
  uid: string;
  name: string;
  position: number;
  color: string;
  wip_limit: number | null;
  weight_limit: number | null;
  allow_card_creation: boolean;
  is_done: boolean;
  /** Explicit column policy (#1101), or null for none. Advisory: the server
   *  never refuses a move for it. */
  policy: ColumnPolicy | null;
  /** Gated stage (#1102). Always sent by the server since 1.3; optional here so pre-1.3 fixtures and cached payloads type-check. `[]` on a plain column, else at least two, in order. A card's `gates_passed` is its index here. */
  sub_columns?: SubColumn[];
  /** Dimension fields shown as tracks on this stage (#1921), in order. */
  tracks?: StageTrack[];
  /** Entry requirements mode (#1923): `null` = not evaluated (no requirements, or
   *  turned off with the rows kept). Always sent by the server since 1.3; optional
   *  here, like `sub_columns`, so pre-1.3 fixtures and cached payloads type-check.
   *  Written only by `PUT .../columns/{id}/entry-requirements/`. */
  entry_enforcement?: EntryEnforcement | null;
  /** The column's entry requirements, AND-ed, in order (#1923). */
  entry_requirements?: ColumnEntryRequirement[];
  /** Per-column staleness (#2913): days before a card here is stale, 1-36500, or
   *  `null` to use the board's `staleness_threshold_days`. Kept while `never_stale`
   *  is on. Always sent by the server since 1.3; optional here, like
   *  `sub_columns`, so pre-1.3 fixtures and cached payloads type-check. Board
   *  admins only may write it. Never on `PublicColumn`. */
  staleness_threshold_days?: number | null;
  /** Cards in this column never go stale (#2913). */
  never_stale?: boolean;
  /** Time in the last sub-column counts as work, not waiting (#3493). Absent (an older server) reads as
   *  `false`. Read it through `waitSubColumnIndex` in `utils/stages.ts`. Never on `PublicColumn`. */
  last_sub_column_is_work?: boolean;
  /** Most cards of each class of service this column holds (#1103), or `null`. Applies only while
   *  `field` is the board's `class_of_service_field`; read it through `utils/classLimits.ts`.
   *  Always sent by the server since 1.3; optional for older fixtures. Never on `PublicColumn`. */
  class_wip_limits?: ClassWipLimits | null;
  /** Read-only (#2913): the threshold that applies, from the server's one
   *  resolver. `null` = never stale (see `staleness_source`). Read it through
   *  `effectiveStaleDays` in `utils/staleness.ts`, never directly. */
  effective_staleness_threshold_days?: number | null;
  /** Read-only (#2913): which rule sets the effective threshold. */
  staleness_source?: StalenessSource;
}

/** One row of `GET /boards/{id}/setting-changes/` (#2913). `old_value`/`new_value`:
 *  a board row is the days; a column row is `""` (board default), `"14"`,
 *  `"never"` or `"never:14"`. Board admins only. */
export interface BoardSettingChange {
  id: number;
  setting: string;
  column_uid: string | null;
  column_name: string | null;
  old_value: string;
  new_value: string;
  changed_at: string;
  changed_by: { id: number; username: string; display_name: string; avatar_url: string | null } | null;
}

/** Which rule sets a column's effective staleness threshold (#2913). Frozen at GA. */
export type StalenessSource = "board" | "column" | "never" | "done";

/** How a column treats a card that does not meet its entry requirements (#1923). */
export type EntryEnforcement = "warn" | "block" | "hard";

/** Entry requirement operators (#1923). `set_complete` takes a field set; the rest a field.
 *  `lt` ("is less than") and `lte` ("is at most") are the number upper bounds (#2718). */
export type EntryRequirementOperator = "filled" | "min_count" | "gt" | "gte" | "lt" | "lte" | "satisfied" | "set_complete";

/** One entry requirement, as `ColumnSerializer` sends it (#1923). Exactly one of
 *  `field_uid` / `field_set_uid` is set. `operand` is a decimal string for
 *  `gt`, `gte`, `lt`, `lte` and `min_count`, else `null`. */
export interface ColumnEntryRequirement {
  uid: string;
  field_uid: string | null;
  field_set_uid: string | null;
  operator: EntryRequirementOperator;
  operand: string | null;
  position: number;
}

/** One unmet requirement, in a 409 `unmet` list and a Warn write's `entry_unmet` (#1923).
 *  Names and ids only, never a card's field value. */
export interface EntryUnmetItem {
  requirement_uid: string;
  operator: EntryRequirementOperator;
  operand: string | null;
  field_uid: string | null;
  field_name: string | null;
  field_set_uid: string | null;
  field_set_name: string | null;
}

/** A requirement whose lane scope a field-set delete or field move would widen (#1923, owner Q3). */
export interface AffectedEntryRequirement {
  requirement_uid: string;
  column_uid: string;
  column_name: string;
  operator: EntryRequirementOperator;
  /** Null on a set_complete row, which has no field; `field_set_name` names its set. */
  field_uid: string | null;
  field_name: string | null;
  field_set_name?: string | null;
}

/** Why no card can meet an entry requirement (#3675): the field's type, too few choices, or no choice that counts as done. */
export type EntryRequirementProblem = "field_type" | "too_few_choices" | "no_done_choice";

/** One entry requirement a field change touches, or that no card can meet (#3675). In a field's
 *  `?dry_run=true` `affected_requirements` and in `entry_requirement_warnings` on a saved field or column. */
export interface EntryRequirementWarning extends AffectedEntryRequirement {
  operand: string | null;
  /** The column's mode; null when its requirements are off. */
  entry_enforcement: EntryEnforcement | null;
  /** Null when a card can still meet it. */
  problem: EntryRequirementProblem | null;
}

/** One sub-column of a gated stage (#1102). */
export interface SubColumn {
  id: number;
  uid: string;
  position: number;
  name: string;
}

/** A dimension field bound to a stage as a track (#1921). */
export interface StageTrack {
  id: number;
  field_id: number;
  field_uid: string;
  name: string;
  position: number;
}

/** Resolution of a dimension field's choice (#1921). Unset and unmapped resolve to `open`. UI copy says "done" for `satisfied`. */
export type DimensionResolution = "open" | "satisfied" | "not_applicable";

/** One gate passed or reopened (#1102); REST move, `card_moved` WS and MCP share this shape. */
export interface CardGateTransition {
  id: number;
  card_uid: string;
  card_title: string;
  column: number | null;
  column_name: string;
  column_uid: string;
  sub_column_name: string;
  sub_column_uid: string;
  kind: "pass" | "reopen";
  from_index: number;
  to_index: number;
  reason: string;
  cause: "move" | "stage_edited" | "import";
  movement: number | null;
  actor: string | null;
  created_at: string;
  imported_from_username: string | null;
}

/** A column as the anonymous share link serves it (`PublicColumnSerializer`,
 *  nested on `BoardPublic.columns`): every `Column` field except `policy`
 *  (#1101), the entry requirements (#1923), the class limits (#1103) and the four
 *  staleness fields (#2913, security-invariants Rule 10). A dedicated interface rather than `Omit<>`, so the
 *  serializer-ts-parity gate can compare it (the #1296 `PublicSwimlane`
 *  precedent). */
export interface PublicColumn {
  id: number;
  uid: string;
  name: string;
  position: number;
  color: string;
  wip_limit: number | null;
  weight_limit: number | null;
  allow_card_creation: boolean;
  is_done: boolean;
  /** Gated stage (#1102): the sub-columns a share-link viewer sees. `[]` on a plain column. Optional so pre-1.3 fixtures type-check. */
  sub_columns?: SubColumn[];
  /** Dimension fields shown as tracks on this stage (#1921), in order. */
  tracks?: StageTrack[];
}

/** How a column policy's entry criteria are used on a move into the column. */
export type ColumnPolicyMode = "advisory" | "confirm";

/** `Column.policy` (#1101): the versioned shape the serializer validates.
 *  At most 8 criteria per list, each at most 200 characters. */
export interface ColumnPolicy {
  v: 1;
  entry: string[];
  done: string[];
  mode: ColumnPolicyMode;
}

export interface Swimlane {
  id: number;
  uid: string;
  name: string;
  contact_email?: string;
  notes?: string;
  position: number;
  color: string;
  is_collapsed: boolean;
  created_at: string;
  /**
   * Row field values (#1140). `field_definition` is a
   * `SwimlaneCustomFieldDefinition.id` — never a `CustomFieldDefinition.id`;
   * the two are independent id spaces.
   *
   * Filtered by the server, not the client: a definition marked
   * `is_admin_only` is absent here entirely for members and viewers, so there
   * is nothing to hide client-side.
   *
   * Optional defensively: every serializer that reaches this interface today
   * (`SwimlaneSerializer`, `SwimlaneAdminSerializer`) always emits the key, so
   * nothing currently omits it. It used to be optional for a real reason —
   * the anonymous share-link serializer (`PublicSwimlaneSerializer`) omits it
   * entirely — but as of #1296 `BoardPublic.swimlanes` is typed
   * `PublicSwimlane[]`, a dedicated interface, so that reason no longer
   * applies to `Swimlane` itself. Left `?` rather than tightened, since
   * narrowing an existing field's optionality is out of scope for the gate
   * fix that prompted this comment. Read a missing value as "not visible to
   * me", never as "this row has none", if a future variant does omit it.
   */
  custom_field_values?: SwimlaneCustomFieldValue[];
  /** The row's own WIP limit (#1150); null means no limit. */
  wip_limit: number | null;
  /** The row's own weight limit (#1150); null means no limit. */
  weight_limit: number | null;
  /**
   * How the row's limits are enforced (#1150): `block` (board admins can
   * override), `hard` (the WIP limit has no override), or null to inherit the
   * board's enforce_* flags, as a column does.
   */
  limit_enforcement: SwimlaneLimitEnforcement | null;
  /**
   * Ids of the columns whose cards count toward the row's limits, sorted;
   * null means every column whose `is_done` is false (#1150).
   */
  limit_column_ids: number[] | null;
  /**
   * The lane's own field order (#1456): `SwimlaneCustomFieldDefinition` ids, or null to
   * follow the board order. May hold ids of deleted fields and lack new ones, so read it
   * through `laneFieldOrder`, never directly. Optional: absent from a server older than 1.3.
   */
  custom_field_order?: number[] | null;
  /**
   * The lane's manual health status (#2243), the pin, or null for no pin.
   * Never inherited from the board. On an auto-health board (#2245) the
   * board's computed status is the worst of its lanes' effective statuses.
   */
  health_status: HealthStatus | null;
  /** #2245 — the pin if set, else `computed_health_status`, else null. */
  effective_health_status: HealthStatus | null;
  /** #2245 — "manual" (the pin), "computed", or null for no status. */
  health_status_origin: SwimlaneHealthStatusOrigin | null;
  /** #1921 — dimension field ids marked not applicable for every card in this lane. Optional: absent on the public share. */
  not_applicable_field_ids?: number[];
  /** #2245 — what the rule computed, readable while pinned; null when auto is off, never computed, or no open cards. */
  computed_health_status: HealthStatus | null;
  /** #2245 — when the lane was last computed; null = never computed. */
  health_computed_at: string | null;
  /** #2245 — the open-card counts behind `computed_health_status`. */
  health_computed_counts: HealthComputedCounts | null;
  /**
   * #2248 — last set or confirm of the pin (`POST .../swimlanes/{id}/health-status/`
   * or a PATCH that changed it), read-only; null when never recorded. The
   * server always sends all four; optional like `default_team_members` so a
   * lane built client-side (fixtures, optimistic rows) need not, and read
   * through `laneHealthDetail`, which maps a missing key to null.
   */
  health_status_changed_at?: string | null;
  health_status_changed_by?: BoardUser | null;
  health_status_note?: string | null;
  /**
   * #2248 — when the pin is due for review: `health_status_changed_at` plus the
   * board's `health_review_days`. Null for no pin, a computed status, or the
   * setting off. Render with `healthReviewCue`.
   */
  health_review_due_at?: string | null;
  /**
   * #2211 — user ids of the lane's default team, in team order. The first
   * eligible member is pre-assigned to new cards and children (#2206 G).
   * Optional: absent on the public share.
   */
  default_team?: number[];
  /**
   * #2211 — the same team as `{id, is_active}`, so a deactivated member is
   * shown, never pre-assigned, and removed before the team can be saved.
   * Optional: absent on the public share.
   */
  default_team_members?: SwimlaneTeamMemberState[];
}

/** One `Swimlane.default_team_members` entry (#2211). */
export interface SwimlaneTeamMemberState {
  id: number;
  is_active: boolean;
}

/** `GET /boards/{b}/swimlanes/{id}/default-team-access/` (#2211, admins). */
export interface SwimlaneDefaultTeamAccess {
  members: { id: number; boards: { id: number; name: string }[]; hidden_count: number }[];
}

export type SwimlaneLimitEnforcement = "block" | "hard";

/**
 * Swimlane shape served to unauthenticated share-link visitors
 * (`PublicSwimlaneSerializer`, nested on `BoardPublic.swimlanes`, #1140,
 * #1296). Deliberately narrower than `Swimlane`, not a partial view of it:
 * `contact_email`, `notes`, and `custom_field_values` are never present, not
 * merely hidden, because a share-link visitor is unauthenticated and the
 * board owner may not know who they are — the same reasoning
 * `PublicCard` applies to card values. Previously `BoardPublic.swimlanes`
 * was mistyped as the wider `Swimlane[]`, which the array-item-type check
 * added in #1296 (`scripts/check-serializer-ts-parity.py`) now catches.
 */
export interface PublicSwimlane {
  id: number;
  uid: string;
  name: string;
  position: number;
  color: string;
  is_collapsed: boolean;
  created_at: string;
}

export interface Label {
  id: number;
  uid: string;
  name: string;
  color: string;
}

export type Priority = "low" | "medium" | "high" | "urgent";

export type CustomFieldType =
  | "text"
  | "number"
  | "date"
  | "dropdown"
  | "checkbox"
  // #1390. Text-backed and validated server-side as an absolute http(s) URL.
  // Code that switches on this union must keep a default branch that renders
  // the raw value as text — a newer server may send a type this build lacks.
  | "url"
  // #1391. Several of `choices` at once. Still a string on the wire: a
  // canonical JSON array string (`'["a","b"]'`), parsed with
  // `parseMultiSelect` in utils/customFieldValue.ts.
  | "multi_select"
  // #1392 (ADR 0037). One user's id in decimal digits, as a string. Resolve it
  // against `BoardFull.members`: a row with a board role (not `site_admin`)
  // and `is_active` not false gives the name; anything else is "Former member".
  | "person";

/** How many cards hold one choice of a dropdown field (#3489). Mirrors `ChoiceUsageSerializer`. */
export interface ChoiceUsage {
  choice: string;
  /** Archived cards not included. */
  cards: number;
  archived_cards: number;
}

/** The `choice-usage` response: one entry per current choice, in choice order. */
export interface ChoiceUsageList {
  choices: ChoiceUsage[];
}

/**
 * A board's declaration of one typed custom field (#371). Mirrors
 * `CustomFieldDefinitionSerializer`; arrives with the board on `/full/`.
 */
export interface CustomFieldDefinition {
  id: number;
  uid: string;
  name: string;
  field_type: CustomFieldType;
  /** Permitted values; non-empty only when `field_type` is `"dropdown"` or `"multi_select"`. */
  choices: string[];
  /** Display order within the board. Changed only via the reorder endpoint. */
  position: number;
  /** Pin this field's value to the card face. At most 2 per board. */
  show_on_card: boolean;
  /**
   * Read-only (#2202): true when any card, archived cards included, holds a
   * value for this field, so the server refuses a `field_type` change.
   * Optional because a payload from a server before 1.3 does not carry it.
   */
  has_values?: boolean;
  /** @deprecated No effect (#1433); stored and returned for API compatibility, never enforced in 1.x. Use column entry requirements to require a card field. */
  is_required: boolean;
  help_text: string;
  /** Display-only text shown before a number value, e.g. `"$"` (#1391). `""` = none. Never stripped. */
  number_prefix: string;
  /** Display-only text shown after a number value, e.g. `" h"` (#1391). `""` = none. Never stripped. */
  number_suffix: string;
  /** Fixed decimal places (0-10) for display; `null` = show the number as typed (#1391). */
  number_decimals: number | null;
  /** The format preset that filled the three options above (#3017); see `NumberStyle`. */
  number_style: NumberStyle;
  /**
   * Per-choice display color (#1391): `{choice text: color}` — keys are a
   * subset of `choices`; each value is a `CHOICE_COLOR_KEYS` key or, since
   * #2096, a custom upper-case `#RRGGBB`. Read it through `resolveChoiceColor`.
   * `{}` when none is set; a choice with no entry renders with its automatic dot.
   */
  choice_colors: Record<string, string>;
  /**
   * Threshold marking (#1122): `""` = off. `"above"` marks a value at or over
   * a threshold, `"below"` one at or under it, `"band"` (number fields, #2219) one that is too low or too high.
   * Display-only; swimlane fields carry the same keys (#2217).
   */
  threshold_direction: ThresholdDirection;
  /** Number fields: warning / alert threshold (finite), `null` = unset. */
  threshold_warn: number | null;
  threshold_alert: number | null;
  /** Date fields: signed day offset from today in the viewer's timezone (`-3` = 3 days ago), `null` = unset. */
  threshold_warn_days: number | null;
  threshold_alert_days: number | null;
  /** #2219, direction `"band"` (number fields): at or below the low pair, at or above the high pair. `null` = unset. */
  threshold_low_alert: number | null;
  threshold_low_warn: number | null;
  threshold_high_warn: number | null;
  threshold_high_alert: number | null;
  /** #2219, date fields: a fixed `YYYY-MM-DD` to compare the value with, in place of the two day offsets. */
  threshold_warn_date: string | null;
  threshold_alert_date: string | null;
  created_at: string;
  /** #1921 — a dropdown whose choices resolve to a `DimensionResolution`; tracks are dimensions. */
  is_dimension?: boolean;
  /** #1921 — `{choice: resolution}`, keys a subset of `choices`; `{}` on non-dimensions. */
  choice_resolutions?: Record<string, DimensionResolution>;
  /**
   * #2570 — the id of the `CustomFieldSet` this field displays under, `null` for
   * Other fields. Read-only; membership is written through the field-set
   * endpoint. The UI derives membership from `CustomFieldSet.field_ids`.
   * Optional because a payload from a server before 1.3 does not carry it.
   */
  field_set?: number | null;
}

/** #2570 — how a field set block opens. Mirrors `CustomFieldSet.Size`. */
export type FieldSetSize = "collapsed" | "summary" | "expanded";

/**
 * A named group of a board's card custom fields (#2570). Mirrors
 * `CustomFieldSetSerializer`; arrives with the board on `/full/` as
 * `custom_field_sets`. Display only: no values, no enforcement.
 */
export interface CustomFieldSet {
  id: number;
  uid: string;
  name: string;
  /** Optional subtitle, at most 120 characters. */
  description: string | null;
  position: number;
  default_size: FieldSetSize;
  /** `"all"` = every card; `"swimlanes"` = only cards in `swimlanes`. */
  scope: "all" | "swimlanes";
  /** Swimlane ids; empty when `scope` is `"all"`. */
  swimlanes: number[];
  /** Member custom field ids, in board field order. */
  field_ids: number[];
  created_at: string;
}

/**
 * The number-format preset a definition was set up with (#3017). Display-only
 * intent metadata: it drives the editor's Preset control (and, later, how the
 * derived-field engine #2665 reads a percent); renderers read only
 * `number_prefix` / `number_suffix` / `number_decimals`. Stored values are
 * never rescaled — a percent field stores `"25"` for 25%. Pre-#3017 fields,
 * including legacy `%`-suffix ones, are `"plain"`.
 */
export type NumberStyle = 'plain' | 'percent' | 'currency';

/** `CustomFieldDefinition.threshold_direction` (#1122). `""` = thresholds off; `"band"` (#2219) is low or high, number fields only. */
export type ThresholdDirection = "" | "above" | "below" | "band";

/**
 * One card's value for one definition (#371). Every type is carried as a
 * string: numbers as written, dates as `YYYY-MM-DD`, checkboxes as
 * `"true"` / `"false"`, multi-selects as a JSON array string (#1391). A field with no value has no entry at all rather than
 * an entry holding `""`.
 *
 * The same shape is accepted on a card PATCH, so the representation the client
 * receives can be sent straight back; sending `""` clears a field.
 */
export interface CustomFieldValue {
  /** `CustomFieldDefinition.id` — look the schema up in `BoardFull`. */
  field_definition: number;
  value: string;
}

/**
 * The definition subset the value display, input, and formatting helpers
 * actually read. Satisfied by both `CustomFieldDefinition` (#371) and
 * `SwimlaneCustomFieldDefinition` (#1140), so those helpers work on either
 * without being made generic or duplicated.
 */
export interface FieldDefinitionShape {
  name: string;
  field_type: CustomFieldType;
  choices: string[];
  help_text: string;
  /**
   * #1391 number formatting. Optional in this *shape* only — both full
   * definition interfaces declare them — so a helper given a partial
   * definition renders the number exactly as typed.
   */
  number_prefix?: string;
  number_suffix?: string;
  number_decimals?: number | null;
  /** #3017 format preset; optional here for the same reason as the number options. */
  number_style?: NumberStyle;
  /** #1391 per-choice colors; optional here for the same reason as the number options. */
  choice_colors?: Record<string, string>;
  /**
   * #1122 / #2217 threshold marking. Optional in this *shape* only, for the
   * same reason as the number options: absent means off.
   */
  threshold_direction?: ThresholdDirection;
  threshold_warn?: number | null;
  threshold_alert?: number | null;
  threshold_warn_days?: number | null;
  threshold_alert_days?: number | null;
  threshold_low_alert?: number | null;
  threshold_low_warn?: number | null;
  threshold_high_warn?: number | null;
  threshold_high_alert?: number | null;
  threshold_warn_date?: string | null;
  threshold_alert_date?: string | null;
}

/**
 * A board's declaration of one typed field on swimlane *rows* (#1140). Mirrors
 * `SwimlaneCustomFieldDefinitionSerializer`; arrives with the board on
 * `/full/` as `swimlane_custom_field_definitions`.
 *
 * Deliberately a separate set from `CustomFieldDefinition`: card fields and row
 * fields are independent per-board schemas with their own caps, their own
 * endpoints, and their own uniqueness, so a board may legitimately define a
 * card field and a row field with the same name. Reuses `CustomFieldType`
 * rather than declaring a second union — there is one type system.
 */
export interface SwimlaneCustomFieldDefinition {
  id: number;
  uid: string;
  name: string;
  field_type: CustomFieldType;
  /** Permitted values; non-empty only when `field_type` is `"dropdown"` or `"multi_select"`. */
  choices: string[];
  /** Display order within the board. Changed only via the reorder endpoint. */
  position: number;
  /** Legacy pin flag (at most 8 per board, server-enforced). Kept in the API (1.0 contract)
   *  but no longer read or written by the UI: the swimlane band shows fields by order (#2303). */
  show_on_row: boolean;
  /**
   * When true (the default), this field's values are served only to board
   * admins — members and viewers receive the swimlane without them. Not a
   * rendering hint: the value is absent from the payload, so there is nothing
   * to hide client-side.
   */
  is_admin_only: boolean;
  /** @deprecated No effect (#1433); stored and returned for API compatibility, never enforced in 1.x. */
  is_required: boolean;
  help_text: string;
  /** Display-only text shown before a number value, e.g. `"$"` (#1391). `""` = none. Never stripped. */
  number_prefix: string;
  /** Display-only text shown after a number value, e.g. `" h"` (#1391). `""` = none. Never stripped. */
  number_suffix: string;
  /** Fixed decimal places (0-10) for display; `null` = show the number as typed (#1391). */
  number_decimals: number | null;
  /** The format preset that filled the three options above (#3017); see `NumberStyle`. */
  number_style: NumberStyle;
  /**
   * Per-choice display color (#1391): `{choice text: color}` — keys are a
   * subset of `choices`; each value is a `CHOICE_COLOR_KEYS` key or, since
   * #2096, a custom upper-case `#RRGGBB`. Read it through `resolveChoiceColor`.
   * `{}` when none is set; a choice with no entry renders with its automatic dot.
   */
  choice_colors: Record<string, string>;
  /**
   * Where the field shows on a lane band (#2439): `null` = derived from position (every
   * pre-1.3 row). Read it through `resolveLaneTiers`, never directly: a board whose rows are
   * all `null` keeps the pre-1.3 band, and a `null` row on a tiered board is never Band.
   * Optional only so that a payload from a pre-#2439 server (mid rolling deploy) still types;
   * absent reads exactly like `null`. The serializer always sends it.
   */
  band_visibility?: LaneTier | null;
  /**
   * Threshold marking (#2217): the same fields and rules as
   * `CustomFieldDefinition`'s (#1122), read through `thresholdCrossing`. On an
   * `is_admin_only` field the server sends anyone below board admin the "off"
   * values (`""` and nulls), so "off" here never means "not configured".
   */
  threshold_direction: ThresholdDirection;
  threshold_warn: number | null;
  threshold_alert: number | null;
  threshold_warn_days: number | null;
  threshold_alert_days: number | null;
  /** #2219, direction `"band"` (number fields): at or below the low pair, at or above the high pair. `null` = unset. */
  threshold_low_alert: number | null;
  threshold_low_warn: number | null;
  threshold_high_warn: number | null;
  threshold_high_alert: number | null;
  /** #2219, date fields: a fixed `YYYY-MM-DD` to compare the value with, in place of the two day offsets. */
  threshold_warn_date: string | null;
  threshold_alert_date: string | null;
  created_at: string;
}

/** Calculation a computed value applies (#1851). */
export type ComputedValueAggregate = 'sum' | 'average' | 'min' | 'max' | 'count';
/** Which cards a computed value counts (#1851). */
export type ComputedValueCardScope = 'all' | 'open' | 'label' | 'columns';
/** Whether a computed value follows the board filter or counts the whole lane (#1851). */
export type ComputedValueFilterMode = 'follow' | 'whole_lane';
/**
 * Where a computed value renders: the swimlane band (#1851) or the Summary tab (#2664).
 * Fixed at create; the server refuses a change.
 */
export type ComputedValuePlacement = 'swimlane' | 'summary';
/** What a computed value's `groups` are broken down by (#2664). A swimlane placement is always 'swimlane'. */
export type ComputedValueGroupBy = 'swimlane' | 'column' | 'field';
/** One group's kind: a swimlane or column (`id` set), a dropdown choice, stored values no longer a choice, or no value. */
export type ComputedValueGroupKind = 'swimlane' | 'column' | 'choice' | 'other' | 'none';

/**
 * A board's computed value definition — mirrors
 * `ComputedValueDefinitionSerializer` field for field (#1851).
 * Read from `GET /boards/{id}/computed-values/`.
 */
export interface ComputedValueDefinition {
  id: number
  uid: string
  position: number
  label: string
  aggregate: ComputedValueAggregate
  /** Card number field id; null only for a count of cards. */
  field: number | null
  card_scope: ComputedValueCardScope
  scope_label: number | null
  scope_column_ids: number[]
  filter_mode: ComputedValueFilterMode
  placement: ComputedValuePlacement
  group_by: ComputedValueGroupBy
  /** The dropdown field a 'field' grouping reads; null for every other grouping. */
  group_field: number | null
  /** Shown to anyone holding the board's public share link (#3224). Swimlane values only; off by default. */
  show_on_share_link: boolean
  /**
   * Server hash of the content the number depends on (calculation, field, scope, filter mode,
   * grouping; not the label). A result carries the same value for the definition it answered (#3228).
   */
  version: string
  created_at: string
  updated_at: string
}

/** One swimlane's value — mirrors `ComputedValueLaneResultSerializer` (#1851). */
export interface ComputedValueLaneResult {
  swimlane_id: number
  /** null when no card in scope has a number (shown as an em dash); a count is never null. */
  value: number | null
  cards: number
  without_number: number
}

/**
 * One definition's values — mirrors `ComputedValueResultSerializer` (#1851).
 * Read from `GET /boards/{id}/computed-values/results/`.
 */
export interface ComputedValueResult {
  id: number
  uid: string
  /** The definition `version` these values were computed for (#3228): shown only under a definition with the same one. */
  version: string
  shown_only: boolean
  lanes: ComputedValueLaneResult[]
  group_by: ComputedValueGroupBy
  /** Empty when a 'field' grouping's field is no longer a dropdown (#2664). */
  groups: ComputedValueGroupResult[]
}

/** One group's value — mirrors `ComputedValueGroupResultSerializer` (#2664). Every key is always present. */
export interface ComputedValueGroupResult {
  kind: ComputedValueGroupKind
  /** Swimlane or column id; null for the other kinds. */
  id: number | null
  /** The dropdown choice; null for the other kinds. */
  choice: string | null
  /** null when no card in scope has a number (shown as an em dash); a count is never null. */
  value: number | null
  cards: number
  without_number: number
}

/** A swimlane field's tier on the lane band (#2439). */
export type LaneTier = "band" | "details" | "hidden";

/**
 * One swimlane's value for one row-field definition (#1140). Same string
 * carriage as `CustomFieldValue`, and the same "no entry rather than an empty
 * entry" rule for an unset field.
 */
export interface SwimlaneCustomFieldValue {
  /** `SwimlaneCustomFieldDefinition.id` — schema is on `BoardFull`. */
  field_definition: number;
  value: string;
}

/** One end of a card relation, as returned by `getCardRelations()` (#449). */
export interface RelatedCardRef {
  id: number;
  uid: string;
  title: string;
  /** Column id, so the caller can show where the linked card currently sits. */
  column: number;
  /**
   * True when the linked card has been archived. Such a relation is still
   * listed (flagged) rather than hidden, so a link left dangling by an archive
   * is visible enough to remove. Archived blockers do NOT count toward
   * `Card.blocker_count`.
   */
  archived: boolean;
}

/** The two relation types storable in v1. `duplicates` is deferred. */
export type CardRelationType = 'blocks' | 'relates_to';

/**
 * A relation stated from the point of view of one card. This — not
 * `CardRelationType` — is what the create endpoint takes, because "X blocks
 * this card" has to be expressible from this card's panel.
 */
export type CardRelationDirection = 'blocks' | 'blocked_by' | 'relates_to';

/**
 * A relation resolved to the point of view of the card it was fetched for
 * (#449). The backend stores one canonical direction per relation and derives
 * the inverse at read time, so the same relation `id` appears as `blocks` from
 * one card and `blocked_by` from the other.
 */
export interface CardRelation {
  id: number;
  relation_type: CardRelationType;
  direction: CardRelationDirection;
  card: RelatedCardRef;
  created_at: string;
}

/**
 * One row of `GET /boards/{id}/relations/` (#1387): the stored row, so for
 * `blocks`, `from_card` blocks `to_card`. For `relates_to` the order means nothing.
 */
export interface BoardRelation {
  id: number;
  relation_type: CardRelationType;
  from_card: number;
  to_card: number;
}

/** `GET /boards/{id}/relations/` (#1387). `total` also counts the rows past the server's limit. */
export interface BoardRelations {
  results: BoardRelation[];
  total: number;
  truncated: boolean;
}

/**
 * Machine-checkable `code` slugs on a 400 from the relations endpoint. The
 * frontend maps these to copy rather than string-matching `detail`.
 */
export type CardRelationErrorCode =
  | 'self_relation'
  | 'cross_board'
  | 'archived_card'
  | 'relation_exists'
  | 'relation_cycle';

export interface CardChecklistItem {
  id: number;
  text: string;
  is_checked: boolean;
  position: number;
  created_by: BoardUser | null;
  /** #445: the item's assignee (nested read). Writes send `assignee_id`, a write-only
   *  serializer field limited server-side to assignable members; it is never in a response. */
  assignee: BoardUser | null;
  /** #445: `YYYY-MM-DD`, or null. Feeds only the checklist face suffix, never card urgency. */
  due_date: string | null;
}

export interface CardAttachment {
  id: number;
  filename: string;
  size: number;
  url: string;
  uploaded_by: BoardUser | null;
  uploaded_at: string;
  /** #2890 (1.3): optional details. `null` title means "show the file name". */
  title?: string | null;
  description?: string;
  /** ISO time it was pinned, or null. Pinned items sort first, client-side. */
  pinned_at?: string | null;
  source?: CardAttachmentSource;
}

/** #2890: how a file reached the card. Paste and drop are #2895. */
export type CardAttachmentSource = "upload" | "paste" | "description" | "comment";

/** #2890: a general link on a card (API key `references`; never "link", which
 *  means parent/child). Nothing about the URL is fetched or stored server-side. */
export interface CardReference {
  id: number;
  url: string;
  title: string;
  description: string;
  pinned_at: string | null;
  position: number;
  created_by: BoardUser | null;
  created_at: string;
  updated_at: string;
}

/** Forge an external ref points at (#352). `other` covers any non-GitLab/GitHub host. */
export type ExternalRefProvider = 'gitlab' | 'github' | 'other';

/**
 * A card's link to a merge request / pull request (#352). Stable public API
 * contract — the enterprise auto-link integration reads and writes this exact
 * shape. `url` is validated server-side to http/https only, but the client
 * still re-checks it with `isHttpUrl()` before rendering it as an `href`.
 */
export interface CardExternalRef {
  provider: ExternalRefProvider;
  /** Freeform display ref, e.g. `owner/repo#123` or `group/project!45`. */
  ref: string;
  url: string;
}

/** #1922 — mirrors `CardDimensionPlanSerializer`. */
export interface CardDimensionPlan {
  field_id: number;
  owner: BoardUser | null;
  next_action: string;
  /** `YYYY-MM-DD`, or `null` when no target date is set. */
  target_date: string | null;
  updated_at: string;
}

/** #2651 — mirrors `DimensionStateSerializer`: when a dimension's value last
 *  really changed. One entry per dimension field with a value. */
export interface CardDimensionState {
  field_id: number;
  /** ISO 8601, or `null` when unknown (a pre-1.3 value with no history). */
  changed_at: string | null;
}

/**
 * #2891: which card sections a board shows. Display only: off hides the
 * section and never deletes a value. Older servers omit it; read it through
 * `resolveCardSections`, which treats a missing map or key as on.
 */
export interface CardSections {
  priority: boolean;
  due_date: boolean;
  weight: boolean;
  checklist: boolean;
  child_cards: boolean;
  relations: boolean;
  pull_requests: boolean;
  dimensions: boolean;
}

export interface Card {
  id: number;
  uid: string;
  column: number;
  swimlane: number;
  title: string;
  description: string;
  priority: Priority;
  assignee: BoardUser | null;
  labels: Label[];
  due_date: string | null;
  weight: number;
  position: number;
  created_by: BoardUser | null;
  created_at: string;
  updated_at: string;
  last_moved_at: string | null;
  /** True when the newest movement is the card's creation, not a move (#1576).
   *  Optional: absent in payloads that predate the field; treat as false. */
  last_move_is_creation?: boolean;
  /** Start of the card's open visit to its column (#459), the dwell overlay's clock.
   *  Null for a card in a done column or with no measured visit; never reset by a
   *  swimlane-only move, so it is not `last_moved_at`. Optional: absent in payloads
   *  that predate the field. */
  column_entered_at?: string | null;
  attachment_count: number;
  /** #2890: links on the card (`CardReference`). */
  reference_count?: number;
  checklist_total: number;
  checklist_done: number;
  /** #445: sorted `YYYY-MM-DD` due dates of unchecked checklist items. The face
   *  derives "overdue" in the viewer's timezone. Optional: absent in payloads
   *  that predate the field (cached boards, older servers); treat as []. */
  checklist_open_due_dates?: string[];
  /** #445: assignee ids of unchecked checklist items, one per item. The face
   *  derives "mine" for the viewer. Optional for the same reason; treat as []. */
  checklist_open_assignee_ids?: number[];
  is_stale: boolean;
  archived_at: string | null;
  version: number;
  custom_field_values: CustomFieldValue[];
  /**
   * #1922 — per-dimension plan (owner, next action, optional target date), one
   * entry per planned dimension. Read-only; written through
   * `PUT`/`PATCH .../cards/{id}/dimension-plans/{field_id}/`. Optional because a
   * payload from a server before 1.3 does not carry it.
   */
  dimension_plans?: CardDimensionPlan[];
  /**
   * #2651 — when each dimension's value last changed (age in state). A cleared
   * dimension has no entry; its "not set" age is `column_entered_at`. Optional
   * because a payload from a server before 1.3 does not carry it.
   */
  dimension_states?: CardDimensionState[];
  /**
   * Number of active (non-archived) cards blocking this one (#449). Drives the
   * card-face blocked indicator. Only the `blocks` relation type counts, and
   * only in the direction where this card is the blocked end — `relates_to`
   * never contributes. The relation *list* is deliberately not on this
   * interface: it is served by `getCardRelations()` when the detail panel
   * opens, so a board payload carries one integer per card rather than an
   * array.
   */
  blocker_count: number;
  /**
   * MR/PR link (#352), or null when the card has none. Required, like every
   * other serializer field: the backend always emits the key.
   */
  external_ref: CardExternalRef | null;
  /**
   * True when the card is blocked manually (`blocked_at` set) or by at least
   * one active `blocks` relation (`blocker_count > 0`) (#1149). Server-derived;
   * prefer `isCardBlocked()` on the client, which recomputes it from the two
   * sources so an optimistic `blocker_count` change is reflected at once.
   */
  is_blocked: boolean;
  /** When the open manual block started, or null when not manually blocked (#1149). */
  blocked_at: string | null;
  /** The open manual block's reason; `""` when not manually blocked (#1149). */
  blocked_reason: string;
  /**
   * Since 1.3 (#1842): the manual block's "Waiting until" date (YYYY-MM-DD), or null. It stays set once the date
   * has come; decide with `isWaiting()` (`utils/cardWaiting.ts`), never by checking for null. Optional so pre-1.3
   * fixtures type-check; never on the share payload.
   */
  blocked_until?: string | null;
  /** #2893: the typed "Next action" (max 200), `""` when none was typed. The opened card falls back to the
   *  first open checklist item, then the first open child card (`nextAction.ts`). Optional so pre-1.3 fixtures
   *  type-check; never on the share payload. */
  next_action?: string;
  /** #2656: when the card was overridden past its current column's entry
   *  requirements (Block column, `force`: an admin or the eligible assignee) during its current visit there, or null. Read-only; drives the face's
   *  "Overridden · N unmet". Optional so pre-1.3 fixtures type-check; never on the share payload. */
  entry_override_at?: string | null;
  /** #2656: the reason recorded with that override; `""` when `entry_override_at` is null. */
  entry_override_reason?: string;
  /** #1923: id of the user who set the current assignee; null when unassigned, imported, or the assigner was deleted. Read-only. */
  assigned_by?: number | null;
  /** Gated stages (#1102): index of the card's sub-column in `column.sub_columns`; 0 on a plain column. */
  gates_passed?: number;
  /**
   * This card's parent, resolved for the viewer (#1104, since 1.3). `null` = no
   * parent. Present only on `/full/`, the card list, retrieve and `archived/`;
   * absent (`undefined`) from write responses and every `card.*` frame, so a
   * store that replaces a card wholesale must carry the last value read over.
   */
  parent?: CardParent | null;
  /**
   * Progress of this card's children, resolved for the viewer (#2210, since 1.3).
   * Present only on a parent-tier board's `/full/`, card list and retrieve;
   * absent from write responses, frames and share links, so a store that
   * replaces a card wholesale carries the last value over (like `parent`).
   */
  children_rollup?: CardChildrenRollup;
  /**
   * Planned children (#2371, since 1.3). Present on the same reads as `parent` and absent from writes and frames,
   * so a store that replaces a card wholesale carries the last value over. `planned`: Needed is a later parent
   * column and the child is not released yet, so its `due_date` is inactive (never Overdue, Due soon or Stale).
   */
  planned?: boolean;
  /** Released (see `needed_now_reason` for why) and still in To do, with no move since. */
  needed_now?: boolean;
  /** The parent board's column; `null` for Now and whenever the viewer can't open the parent's board. */
  needed_at_column?: number | null;
  needed_at_column_name?: string | null;
  planned_released_at?: string | null;
  /**
   * Why a `needed_now` child was released; `null` when it is not needed now. `parent`: the parent reached (or
   * skipped past) the Needed column. `cancelled`: the plan was called off (the column was deleted, or Needed set to
   * Now). The cause only, so every reader of the child gets it, including one who can't open the parent.
   */
  needed_now_reason?: "parent" | "cancelled" | null;
}

/** Child progress when the viewer can open the child board (#2210). States partition `total`. */
export interface CardChildrenRollupVisible {
  visible: true;
  total: number;
  done: number;
  doing: number;
  todo: number;
  blocked: number;
  /** Since 1.3 (#1842): how many of `blocked` wait until a date, with no active relation blocking them. Their moves are out of `last_moved_at`. */
  waiting?: number;
  last_moved_at: string | null;
  /**
   * Since 1.3 (#2551): children planned for a later parent column, their own bucket (out of `todo`, and their moves
   * out of `last_moved_at`). Optional: Children mode rows (#2370) do not carry the planned keys yet.
   */
  planned?: number;
  /** Stored dates of the planned children, sorted YYYY-MM-DD; the client compares them with its own today. */
  planned_due_dates?: string[];
  /** Children released by the parent reaching their Needed column that have not started, per column in order. */
  needed_not_started?: { column_name: string; count: number }[];
}

/** Children on a board the viewer cannot open: the count only (#2210). */
export interface CardChildrenRollupHidden {
  visible: false;
  total: number;
}

export type CardChildrenRollup = CardChildrenRollupVisible | CardChildrenRollupHidden;

/** A parent card the viewer can open (#1104). */
export interface CardParentVisible {
  hidden: false;
  id: number;
  title: string;
  board_id: number;
  board_name: string;
  column_id: number;
  column_name: string;
  swimlane_id: number;
  swimlane_name: string;
  archived: boolean;
  /** What the parent's board calls its cards (#2212), raw; "" means "Parent". Use `parentItemNames`. */
  board_parent_name_singular: string;
  /**
   * The parent's live children on THIS card's board, this card included (#2443, since 1.3):
   * "2 of 5 siblings done". Computed for the viewer over this board only; null when the
   * viewer holds no role here. Optional: absent from responses of servers before #2443.
   */
  siblings_total?: number | null;
  /** How many of `siblings_total` are done: in a done column and not blocked, the rollup's rule (#2443). */
  siblings_done?: number | null;
}

/** A parent card on a board the viewer cannot open: no other key is sent (#1104). */
export interface CardParentHidden {
  hidden: true;
}

export type CardParent = CardParentVisible | CardParentHidden;

/** A row of `GET /boards/{id}/parent-boards/` (#1104). */
export interface ParentBoardOption {
  id: number;
  name: string;
  /** What this board calls one of its cards (#2212), raw; "" means "Parent". */
  parent_name_singular: string;
  /** What this board calls its cards, plural (#2212), raw; "" means "Parents". */
  parent_name_plural: string;
}

/** Closed field types of a card-detail extension section (#2212, experimental). */
export type CardExtensionFieldType = 'text' | 'number' | 'date' | 'choice';

/** One field of a card-detail extension section (#2212); read-only unless `editable` is `true` (#2452). */
export interface CardExtensionField {
  key: string;
  label: string;
  type: CardExtensionFieldType;
  value: string | number | null;
  display?: string;
  choices?: string[];
  /** Since 1.3 (#2452): `true` when the reader may edit this field; otherwise absent, never `false`. */
  editable?: boolean;
}

/** The Card-tab section an extension record renders in (#2905); `about` when the extension declares none. */
export type CardExtensionGroup = 'about' | 'progress' | 'connected';

/** One extension's section, `GET /boards/{b}/cards/{c}/extensions/` (#2212). */
export interface CardExtensionSection {
  id: string;
  title: string;
  /** Always sent since 1.3 (#2905); the client parser fills `about` for an older server. */
  group: CardExtensionGroup;
  fields: CardExtensionField[];
}

/** `GET /boards/{b}/cards/{c}/extensions/` (#2212). */
export interface CardExtensionSectionList {
  sections: CardExtensionSection[];
}

/** A row of `GET /boards/{b}/cards/{id}/parent-candidates/` (#1104). */
export interface ParentCandidate {
  id: number;
  title: string;
  column_id: number;
  column_name: string;
  swimlane_id: number;
  swimlane_name: string;
  assignee: BoardUser | null;
  disabled_reason: "children_on_other_board" | "children_limit" | null;
  children_board_name: string | null;
}

/** A row of `GET /boards/{b}/cards/{id}/child-candidates/`: Link existing (#2209). */
export interface ChildCandidate {
  id: number;
  title: string;
  column_id: number;
  column_name: string;
  swimlane_id: number;
  swimlane_name: string;
  assignee: BoardUser | null;
  disabled_reason: "link_exists" | "child_is_parent" | "already_has_parent" | "parent_archived" | "children_limit" | null;
  /** For `already_has_parent`: that parent's title when the viewer can open its board, else null. */
  parent_title: string | null;
}

/** One child in `GET /boards/{b}/cards/{id}/children/` when the viewer can open the child board (#1104, #2209). */
export interface CardChildRow {
  id: number;
  title: string;
  board_id: number;
  column_id: number;
  column_name: string;
  swimlane_id: number;
  swimlane_name: string;
  archived: boolean;
  position: number;
  assignee: BoardUser | null;
  /** Since 1.3 (#1923): who assigned the card; decides the assignee override. */
  assigned_by?: number | null;
  blocked: boolean;
  blocked_at: string | null;
  /** Since 1.3 (#1842): the manual block's "Waiting until" date, or null. */
  blocked_until?: string | null;
  /** Since 1.3 (#2209): the child board's own card face (priority, due date, labels). */
  priority: Priority;
  due_date: string | null;
  labels: Pick<Label, "id" | "name" | "color">[];
  /** Since 1.3 (#2553): planned for a later parent column, so `due_date` is inactive. Absent on older payloads. */
  planned?: boolean;
}

/** A column of the child board, with the count of its whole column (#2209). */
export interface CardChildrenColumn {
  id: number;
  name: string;
  color: string;
  wip_limit: number | null;
  is_done: boolean;
  card_count: number;
  /** Since 1.3 (#3520): how the entry requirements apply, as on the board read; null = off (saved, never checked).
   *  Absent from a server that predates the field, which is not the same as off. */
  entry_enforcement?: EntryEnforcement | null;
  /** Since 1.3 (#3218): the column's entry requirements, as on the board read, for the Move dialog's rules line. */
  entry_requirements?: ColumnEntryRequirement[];
  /** Since 1.3 (#3218): the stale threshold that applies, as on the board read; null = never stale. */
  effective_staleness_threshold_days?: number | null;
}

/** A field a child-board column's entry requirement names (#3218): uid and name only. */
export interface ChildRequirementField {
  uid: string;
  name: string;
}

/** The children read (#1104). `board` is sent only when `visible` (#2209). */
export interface CardChildrenRead {
  count: number;
  visible: boolean;
  offset: number;
  limit: number;
  results: CardChildRow[];
  board?: {
    id: number;
    name: string;
    role: BoardRole | "site_admin";
    /** Since 1.3 (#2209): the child board's WIP mode, which the Move picker honors. */
    enforce_wip_limits: boolean;
    enforce_wip_hard: boolean;
    /** Since 1.3 (#1923): the child board's assignee-override switch. */
    allow_assignee_override?: boolean;
    /** Since 1.3 (#3218): the fields the columns' entry requirements name. */
    entry_requirement_fields?: ChildRequirementField[];
    columns: CardChildrenColumn[];
  };
}

/** `board_total` of `GET /boards/{id}/children-view/` (#2370): children you can open, plus `hidden`. */
export interface ChildrenViewTotals {
  /** Not done: to do, doing and blocked. */
  in_progress: number;
  total: number;
  blocked: number;
  /** Live children on boards you can't open: a count only. */
  hidden: number;
  /** Of `total`, children planned for a later column of the parent's board (#2371): their own bucket, never in `in_progress` (#2551). */
  planned: number;
}

/** One lane's rollup in Children mode (#2370). States count only children you can open. */
export interface ChildrenViewLane extends ChildrenViewTotals {
  id: number;
  name: string;
  position: number;
  /** Parent rows in the lane, locked rows included. */
  parents: number;
  /** Distinct child boards you can open under this lane. */
  child_boards: number;
  done: number;
  doing: number;
  todo: number;
  /** Since 1.3 (#1842): how many of `blocked` wait until a date. */
  waiting?: number;
  /** Parents you can open with nothing in progress. */
  folded: number;
  /** Of `folded`, parents you can open with nothing in progress and at least one planned child (#2550). */
  planned_only: number;
  /** Most recent move of a child you can open under the lane; null when none. Never reflects hidden children. */
  last_moved_at: string | null;
}

/** A compact child card in a Children mode row (#2370). */
export interface ChildrenViewChild {
  id: number;
  title: string;
  column_id: number;
  swimlane_id: number;
  position: number;
  state: 'todo' | 'doing' | 'blocked' | 'done';
  assignee: BoardUser | null;
  blocked: boolean;
  blocked_at: string | null;
  /** Since 1.3 (#2370): the manual block's reason; null without a manual block or reason. */
  blocked_reason: string | null;
  /** Since 1.3 (#1842): the manual block's "Waiting until" date, or null. */
  blocked_until?: string | null;
  /** Planned for a later column of the parent's board (#2371); never true for a done or blocked child. */
  planned: boolean;
}

/** One parent row in Children mode (#2370). A locked row has a hidden rollup and no children. */
export interface ChildrenViewRow {
  id: number;
  title: string;
  swimlane_id: number;
  column_id: number;
  column_name: string;
  assignee: BoardUser | null;
  rollup: CardChildrenRollup;
  /** Null for a locked row (a child board you can't open). */
  in_progress: number | null;
  /** Nothing in progress; always false for a locked row. */
  folded: boolean;
  /** Planned children (#2371), never counted in `in_progress`. Null for a locked row. */
  planned: number | null;
  /** Nothing in progress and at least one planned child; such a row is also `folded`. Always false for a locked row. */
  planned_only: boolean;
  /** Null for a locked row. */
  child_board_id: number | null;
  children: ChildrenViewChild[];
}

/** A child board you can open that the page's rows draw (#2370). */
export interface ChildrenViewBoard {
  id: number;
  name: string;
  role: BoardRole | 'site_admin';
  enforce_wip_limits: boolean;
  enforce_wip_hard: boolean;
  /** Since 1.3 (#3218): the fields the columns' entry requirements name. */
  entry_requirement_fields?: ChildRequirementField[];
  columns: CardChildrenColumn[];
}

/** `GET /boards/{id}/children-view/?lane=&cursor=&done=` (#2370, since 1.3). */
export interface ChildrenView {
  board_total: ChildrenViewTotals;
  lanes: ChildrenViewLane[];
  rows: ChildrenViewRow[];
  child_boards: ChildrenViewBoard[];
  next_cursor: string | null;
}

/** A dimension cell's resolution: the #2653 Resolution filter's vocabulary. */
export type DimensionMatrixResolution = "open" | "not_set" | "done" | "not_applicable";

/** One card's cell for one dimension field in `GET /boards/{id}/dimension-matrix/` (#2652). */
export interface DimensionMatrixCell {
  /** The card's own choice; kept under a lane exception. `null` when unset. */
  value: string | null;
  resolution: DimensionMatrixResolution;
  changed_at: string | null;
  owner_id: number | null;
  target_date: string | null;
  needs_attention: boolean;
  /** The card's lane marks this dimension not applicable. */
  lane_rule: boolean;
  /** When open or not set: the nearest later column that refuses the card for this cell (Block or Hard, #3519). */
  blocks_column_id: number | null;
}

export interface DimensionMatrixRow {
  id: number;
  title: string;
  column: number;
  swimlane: number;
  assignee: number | null;
  priority: Card["priority"];
  due_date: string | null;
  is_blocked: boolean;
  column_entered_at: string | null;
  needs_attention: number;
  sitting_days: number | null;
  /** `null` unless the board's cards can have children. */
  child_count: number | null;
  /** Keyed by field id. */
  dimensions: Record<string, DimensionMatrixCell>;
}

export interface DimensionMatrixCounts {
  open: number;
  done: number;
  na: number;
  unset: number;
}

export interface DimensionMatrixGroup {
  /** A column id (`group=column`) or a lane id (`group=lane`). */
  key: number;
  total: number;
  not_ready: number;
  /** `group=column` only (#2746): shown dimensions behind `not_ready`, in `dims` order. Absent on older servers. */
  not_ready_field_ids?: number[];
  /** `group=column` only. */
  next_column_id?: number | null;
  /** `group=lane` only. */
  not_applicable_field_ids?: number[];
}

/** `GET /boards/{id}/dimension-matrix/` (#2652, since 1.3). */
export interface DimensionMatrix {
  dims: number[];
  rows: DimensionMatrixRow[];
  /** Keyed by field id; over the whole filtered set, ignoring that field's own `seg`. */
  counts: Record<string, DimensionMatrixCounts>;
  groups: DimensionMatrixGroup[];
  total: number;
  next_cursor: string | null;
}

/** One manual block of a card, from `GET .../cards/{id}/blocks/` (#1149). */
export interface CardBlock {
  id: number;
  blocked_at: string;
  blocked_by: BoardUser | null;
  reason: string;
  /** null while the block is still open. */
  unblocked_at: string | null;
  unblocked_by: BoardUser | null;
  resolution: string;
  /** The column the card was in when it was blocked (name kept after a delete). */
  column_name: string;
  column_uid: string;
  /** Measured to `unblocked_at`, or to the server's now while open. */
  duration_seconds: number;
  /** See `CardMovement.imported_from_username` (#1675). */
  imported_from_username: string | null;
  /** #3020: where the block's cause sits; null is uncategorized (every block from before 1.3). */
  category: BlockCategory | null;
}

/** #3020: a manual block's category. Only `external` can be left out of Analytics. */
export type BlockCategory = "internal" | "external";

export interface Notification {
  id: number;
  verb: string;
  /**
   * The user whose action triggered this notification (#1007). Null when the
   * notification has no human author (system-generated stale-card alerts).
   * Slim user shape — id, username, display_name, avatar_url only.
   */
  actor: BoardUser | null;
  card_id: number | null;
  card_title: string | null;
  board_id: number | null;
  board_name: string | null;
  // Backend enforces blank=False with ActionType choices — '' is not a valid value post-migration 0041.
  action_type: 'assigned' | 'mentioned' | 'card_moved' | 'stale' | 'board_invite' | 'due_soon' | 'comment_added' | 'webhook_disabled' | 'needs_reassignment';
  /**
   * Where a `mentioned` notification's @mention lives (#2203, since 1.3), so
   * the link can open the tab that holds it. Null for every other action type
   * and for mentions recorded before 1.3, whose links stay tab-less.
   */
  mention_source: NotificationMentionSource | null;
  read: boolean;
  created_at: string;
  /**
   * Since 1.3 (#2081): whether you can still open this notification's link.
   * The server marks a notification read once its board is unavailable to
   * you, so the list normally carries `true` only; a row with `false` is
   * hidden from the bell. Deleted and revoked targets read the same.
   */
  target_available: boolean;
}

export type NotificationMentionSource = 'comment' | 'description';

// ─── Outbound webhooks (#863) ───────────────────────────────────────────────
// Mirrors webhooks/serializers.py. The full URL and the signing secret are
// never on this shape: they appear once, on WebhookCreateResponse /
// WebhookRotateResponse, and the UI must drop them from state on Done.

/** Why a subscription is off. The field is null while it is enabled. */
export type WebhookDisabledReason =
  | 'manual'
  | 'failures'
  | 'cursor_expired'
  | 'creator_lost_access'
  | 'secret_unavailable';

/**
 * A webhook's creator or owner (#2068): `BoardUser` plus `is_site_admin`.
 * Only the webhook serializer carries the flag; `BoardUser` elsewhere does not.
 */
export interface WebhookUser extends BoardUser {
  is_site_admin: boolean;
}

export interface WebhookSubscription {
  id: number;
  board: number;
  name: string;
  /** `host/…/last4` — never the rest of the URL. */
  url_display: string;
  url_host: string;
  /** Empty = every subscribable type, including types added later. */
  event_types: string[];
  enabled: boolean;
  disabled_reason: WebhookDisabledReason | null;
  disabled_at: string | null;
  last_delivered_event_id: number;
  consecutive_failures: number;
  failing_since: string | null;
  next_attempt_at: string | null;
  last_attempt_at: string | null;
  last_success_at: string | null;
  /** '' or one of connection_failed | tls_error | timeout | http_error. */
  last_error_code: string;
  last_status_code: number | null;
  created_by: WebhookUser | null;
  /** The owner whose board-admin standing keeps the webhook delivering. */
  configured_by: WebhookUser | null;
  created_at: string;
  updated_at: string;
  configured_at: string | null;
  secret_rotated_at: string | null;
  /** When the replaced secret stops signing; null when no rotation overlap is open. */
  previous_secret_expires_at: string | null;
}

/** `POST /boards/{id}/webhooks/` — the only response carrying `url` and `secret`. */
export interface WebhookCreateResponse extends WebhookSubscription {
  url: string;
  secret: string;
}

/** `POST /boards/{id}/webhooks/{id}/rotate/` — the new secret, once. */
export interface WebhookRotateResponse extends WebhookSubscription {
  secret: string;
}

/** `GET /boards/{id}/webhooks/status/`. */
export interface WebhookStatus {
  enabled: boolean;
  dispatcher_last_run_at: string | null;
  dispatcher_stale: boolean;
  /** The event-type picker's only source of options. */
  subscribable_event_types: string[];
  /** Consecutive failures that turn a webhook off. */
  disable_after_failures: number;
  /** How long a delivery or test event waits for an answer. */
  test_timeout_seconds: number;
}

/** `POST /boards/{id}/webhooks/{id}/test/`. */
export interface WebhookTestResult {
  ok: boolean;
  /** null on success. */
  code: string | null;
  status_code: number | null;
  /** Time to the receiver's status line; null when nothing answered. */
  latency_ms: number | null;
}

/** One stay of a card in one column and one swimlane (#1388), from `stage-history/`. */
export interface CardStageSegment {
  /** null once the column is deleted; `column_name` keeps its last name. */
  column_uid: string | null;
  column_name: string;
  /** null with a name: that swimlane was deleted. null with "": the history does not say. */
  swimlane_id: number | null;
  swimlane_name: string;
  /** null only on a current stay the history has no record of entering. */
  entered_at: string | null;
  /** null on the last segment while the card is there, and on an earlier unmeasured one whose end was never recorded. */
  left_at: string | null;
  /** false when the history does not say how long the stay was. */
  measured: boolean;
  /** true where a recorded restore from the archive started this stay. */
  restored: boolean;
}

/** When a card was manually blocked (#1388); `ended_at` is null while it still is. */
export interface CardBlockedSpan {
  started_at: string;
  ended_at: string | null;
}

/** `GET /boards/{id}/cards/{id}/stage-history/` (#1388), oldest first. */
export interface CardStageHistory {
  segments: CardStageSegment[];
  blocked_spans: CardBlockedSpan[];
}

export interface CardMovement {
  id: number;
  /** Identifies the card this movement belongs to — useful in board-level history lists. */
  card_uid: string;
  card_title: string;
  // The four *_name fields are denormalized CharFields on CardMovement, kept so
  // history still reads correctly after a column or swimlane is deleted. Like
  // the *_uid fields below they are `null=False, blank=True, default=""` on the
  // model, so the API returns "" — never null — when there is no origin (#1139).
  // Every consumer already tests them for truthiness, which treats "" the same.
  from_column: number | null;
  from_column_name: string;
  // Backend CardMovementSerializer returns "" (not null) for missing FK UIDs.
  from_column_uid: string;
  to_column: number | null;
  to_column_name: string;
  to_column_uid: string;
  from_swimlane: number | null;
  from_swimlane_name: string;
  from_swimlane_uid: string;
  to_swimlane: number | null;
  to_swimlane_name: string;
  to_swimlane_uid: string;
  moved_by: BoardUser | null;
  moved_at: string;
  notes: string;
  movement_type: "move" | "archived" | "unarchived";
  /**
   * Set only on a row created by a board import with history (#1675):
   * `moved_by` is then the importer and this is the username the import file
   * named (`""` when it named nobody). `null` on every other row, including
   * history imported by earlier versions (the original name was not kept).
   */
  imported_from_username: string | null;
  /** #1102 — gate position at each end; null where that column is not a gated stage. Left with gates open = `from_gates_open > 0`. */
  from_gates_passed?: number | null;
  from_gates_open?: number | null;
  to_gates_passed?: number | null;
  /**
   * #3709 — the name, as of the move, of the sub-column at `to_gates_passed`.
   * `null` outside a gated stage and on rows recorded before it, which show the
   * position: never look their name up in the column's current sub-columns.
   */
  to_sub_column_name?: string | null;
  /**
   * #2655 — the Warn record: the entry requirements (#1923) the card did not
   * meet when it entered a `warn` column on this move, create or restore.
   * Ids, operators and names only, never a card's value. `null` on every
   * other row; absent from servers older than 1.3.
   */
  entry_unmet?: EntryUnmetItem[] | null;
  /**
   * #1831 — true once the card was hard-deleted: `card_uid` and `card_title`
   * are then the snapshot kept on this row and no card endpoint serves that
   * uid (404), so do not link to it. Always a boolean from a 1.3 server;
   * absent from older servers (treat absent as false).
   */
  card_deleted?: boolean;
}

export type CardActivityEventType =
  | "title_change"
  | "priority_change"
  | "weight_change"
  | "assignee_change"
  | "label_change"
  | "description_change"
  | "comment_added"
  | "attachment_added"
  | "attachment_deleted"
  | "checklist_item_added"
  | "checklist_item_checked"
  | "checklist_item_unchecked"
  | "checklist_item_deleted"
  // #445: from/to are usernames (assigned) and ISO dates (due changed).
  | "checklist_item_assigned"
  | "checklist_item_due_changed"
  | "due_date_change"
  // Manual block state (#1149): `blocked` carries the reason in to_value;
  // `unblocked` the reason in from_value and the resolution in to_value.
  | "blocked"
  | "unblocked"
  // #3020: from/to are "internal", "external" or "" (uncategorized).
  | "block_category_changed"
  // #1842: from/to are ISO dates or "" (no date); item_text is the reason.
  | "block_until_changed"
  | "custom_field_changed"
  // Cross-board parent/child link (#1104): from/to are blank; the row never
  // names the other card, which may be on a board the reader cannot open.
  | "parent_linked"
  | "parent_unlinked"
  | "child_linked"
  | "child_unlinked"
  // #2208: the other end's whole board was deleted. On the parent's row
  // to_value is how many children it lost; no board name is ever stored.
  | "children_removed_board_deleted"
  | "parent_removed_board_deleted"
  // #2371 planned children. from_value is a cause code, to_value a due date or
  // "planned"/"now"; neither names the parent, its column or who moved it.
  | "planned_released"
  | "needed_changed"
  // #1923: a Block limit overridden with force. from_value is the actor basis,
  // to_value the overridden kinds, item_text the reason ("" when none).
  | "override_used"
  // #2703: dimension plan edits. item_text is the dimension's name; from/to are
  // usernames (owner, blank = Unassigned), the next action text, or ISO dates.
  | "dimension_owner_changed"
  | "dimension_next_action_changed"
  | "dimension_target_date_changed"
  // #2890: links and file details. item_text is the item's title; added rows
  // carry it in to_value, removed rows in from_value; *_changed rows are one per
  // part with from/to as "<part>: <value>" (title, description, url, pinned).
  | "reference_added"
  | "reference_removed"
  | "reference_changed"
  | "attachment_changed"
  /** #2893: the typed Next action changed; from/to are the old and new text ("" = none). */
  | "next_action_change"
  // #3136 / #3137: comment edits and deletions (no text stored).
  | "comment_edited"
  | "extension_edited"
  | "comment_deleted"
  // #3137: same-board relations; item_text is the other card's title, the
  // value (to_value added, from_value removed) this card's side.
  | "relation_added"
  | "relation_removed";

export interface CardActivity {
  id: number;
  event_type: CardActivityEventType;
  from_value: string;
  to_value: string;
  actor: BoardUser | null;
  created_at: string;
  /** See `CardMovement.imported_from_username` (#1675). */
  imported_from_username: string | null;
  /**
   * The checklist item's text on `checklist_item_assigned` and
   * `checklist_item_due_changed` rows (#2199), and the custom field's name on
   * `custom_field_changed` rows (#1921); null on other rows and on rows
   * recorded before 1.3. Optional so fixtures from older servers still type.
   */
  item_text?: string | null;
  /**
   * Who assigned the card, on an `override_used` row with the `assignee`
   * basis (#2594); null on every other row, on admin overrides, on imported
   * rows and once that account is deleted. On the timeline it is sent only in
   * `override_used` entries' `data`. Optional so older fixtures still type.
   */
  assigned_by?: BoardUser | null;
  /**
   * The name of the column the override applied to (a move's destination,
   * otherwise the card's own column), on an `override_used` row
   * (#2571), snapshotted at the override; null on every other row and on rows
   * written before it existed. On the timeline it is sent only in
   * `override_used` entries' `data`. Optional so older fixtures still type.
   */
  column_name?: string | null;
  /**
   * `"person"` on a `custom_field_changed` row whose `from_value` and
   * `to_value` are user ids (#1392); null when they are plain text. On the
   * timeline it is sent only in `custom_field_changed` entries' `data`.
   * Optional so older fixtures still type.
   */
  value_type?: string | null;
}

export interface CardTimelineEntry {
  id: number;
  /**
   * `gate` since 1.3 (#2365): a gate of a split stage passed or reopened
   * without a movement (a move between sub-columns, a stage-settings remap);
   * `data` is then a `CardGateTransition`. Skip a kind you do not know.
   */
  kind: "move" | "activity" | "gate";
  ts: string;
  actor: BoardUser | null;
  event_type: string;
  data: Record<string, unknown>;
  /** See `CardMovement.imported_from_username` (#1675). */
  imported_from_username: string | null;
}

/** The card a board timeline entry is about (#446); `id` is null once the card is deleted. */
export interface BoardTimelineCard {
  id: number | null;
  uid: string;
  /** The current title, or the one recorded with the row once the card is deleted. */
  title: string;
  archived: boolean;
  deleted: boolean;
}

/** One entry of `GET /boards/{id}/timeline/` (#446). Skip a `kind` you do not know. */
export interface BoardTimelineEntry extends CardTimelineEntry {
  card: BoardTimelineCard;
}

export interface CardComment {
  id: number;
  author: BoardUser | null;
  body: string;
  /**
   * How `body` renders (#2896). `"plain"`: text with @mentions, every comment from before 1.3 and
   * any API client that names no format. `"markdown"`: written by the rich composer. Optional on
   * write; an edit that omits it keeps the stored format.
   */
  body_format: "plain" | "markdown";
  created_at: string;
  updated_at: string;
  /**
   * Set only on a comment created by an import (#1702): `author` is then the
   * importing user and this is the author name the source named (`""` when
   * it named nobody). `null` for a comment posted on this board. Render it
   * through `utils/importedHistory.ts`, never as a user.
   */
  imported_from_username: string | null;
  /** When the author last edited the body (#3136); `null` if never edited. */
  edited_at: string | null;
}

export interface GroupBrief {
  id: number;
  name: string;
  parent: number | null;
  parent_name: string | null;
  // Root-first ancestor chain (excluding the group itself). Added by
  // GroupBriefSerializer when the caller requests ?expand=group (#845).
  ancestors?: { id: number; name: string }[];
}

/** One entry of `Board.stage_counts` (#2483): a column and its live card count. */
export interface BoardStageCount {
  uid: string;
  name: string;
  color: string;
  card_count: number;
  /** The column's own WIP limit (#471); read it through `activeWipLimit` (0 is no limit). Optional: absent from a server before 1.3. */
  wip_limit?: number | null;
}

/** One board in `GET /boards/attention-counts/` (#3186): its live stale and blocked card counts. */
export interface BoardAttentionCount {
  board: number;
  stale: number;
  blocked: number;
}

/** `GET /boards/attention-counts/?ids=` (#3186): live counts for Home, and when they were computed. */
export interface BoardAttentionCounts {
  computed_at: string;
  results: BoardAttentionCount[];
}

export interface Board {
  id: number;
  uid: string;
  name: string;
  description: string;
  owner: BoardUser;
  group: number | null;
  group_name: string | null;
  group_detail?: GroupBrief | null;
  member_count: number;
  /** Active (non-archived) cards only (#693). */
  card_count: number;
  /**
   * Archived cards on the board (#1289). Deleting a board cascades to these, so
   * the delete confirmations gate typed-name confirmation on
   * card_count + archived_card_count, not card_count alone.
   */
  archived_card_count: number;
  /**
   * Live cards per stage (column), in board order, for the home stage bar (#2483, since 1.3).
   * Every column is listed, zero-card ones included; the counts sum to card_count. Optional
   * because an older server does not send it: the bar is then left out.
   */
  stage_counts?: BoardStageCount[];
  /**
   * The later of `updated_at` (the board's own settings) and its newest live card's edit (#471).
   * Optional and nullable: fall back to `updated_at` when the server sends none.
   */
  last_activity_at?: string | null;
  staleness_threshold_days: number;
  stale_warning_pct: number;
  /** @deprecated No effect (#1429); stored and returned for API compatibility, card priorities are not restricted by it. */
  allowed_priorities: Priority[];
  enforce_wip_limits: boolean;
  enforce_wip_hard: boolean;
  enforce_weight_limits: boolean;
  /** #1923: a card's assignee (member) may force past a Block WIP/weight limit with a reason. Off by default; admin-only to change. */
  allow_assignee_override?: boolean;
  show_wip_at_limit: boolean;
  /**
   * #3174 — board lock: everyone on this board sees each column's rules all
   * the time, whatever their own `User.show_column_rules` says. Display only;
   * default false. Board admins write it with `patchBoard`. Optional: absent
   * from a server older than 1.3.
   */
  always_show_column_rules?: boolean;
  /** #1418 — when false, swimlane row chips show field values without the `{name}:` label. */
  show_row_chip_field_names: boolean;
  /** #2439 — the most swimlane fields a lane's Details panel holds (4, 6, 9, 12 or 16; default 6); the toggle read "Show N more" before #2926. */
  lane_details_cap: number;
  /**
   * #1456 — when true, a lane may list its fields in its own order (`Swimlane.custom_field_order`);
   * turning it off clears every lane's. Default false. Optional: absent from a server older than 1.3.
   */
  per_swimlane_field_order?: boolean;
  export_min_role: BoardExportMinRole;
  card_density: CardDensity;
  is_starred: boolean;
  created_at: string;
  updated_at: string;
  /**
   * Health status (#1133). `health_status` is this entity's own value (null =
   * inherit); `effective_health_status` is what applies (own value, else the
   * nearest ancestor group's, else null); `health_status_source` names that
   * ancestor group, and is null when the value is set here or nothing applies.
   */
  health_status: HealthStatus | null;
  effective_health_status: HealthStatus | null;
  health_status_source: HealthStatusSource | null;
  /**
   * Last set or confirm of this entity's own `health_status` (#2242), read-only:
   * written by the explicit `POST .../health-status/` action (and by a PATCH
   * that changes the value). All three are null when never recorded; a null
   * `health_status_changed_by` with a timestamp is a removed account or a
   * system change. Render the attribution only with `healthSetLine`.
   */
  health_status_changed_at: string | null;
  health_status_changed_by: BoardUser | null;
  health_status_note: string | null;
  /**
   * #2244 — "review status every N days" (1-365), or null for off. Writable
   * by whoever may change this entity's settings.
   */
  health_review_days: number | null;
  /**
   * #2244 — when the status shown is due for review: the owner's
   * `health_status_changed_at` plus the owner's `health_review_days` (the
   * owner is this entity when it sets its own value, else the
   * `health_status_source` group). Null when off, unset, or never recorded.
   * A fixed timestamp, so every payload, including WebSocket frames, carries
   * the same due time. The cue updates on the next render or refresh, not on
   * a timer; render with `healthReviewCue`.
   */
  health_review_due_at: string | null;
  /** #1146 — the board's default preset id, or null for none. Board admins write it with `patchBoard`. */
  default_preset: BoardPresetId | null;
  /** #2245 — compute this board's health from its lanes' cards; default false. Board admins write it with `patchBoard`. */
  health_auto_enabled: boolean;
  /**
   * #2245 — an ABSOLUTE count of flagged cards in one lane (not a share): at
   * least 1 flagged is at risk, at least this many is off track. Default 3, minimum 1.
   */
  health_off_track_cards: number;
  /** #2245 — the computed board status (worst lane), readable while pinned; null when auto is off or never computed. */
  computed_health_status: HealthStatus | null;
  /** #2245 — when the auto status was last computed; null = never computed. */
  health_computed_at: string | null;
  /** #2245 — open-card counts summed over the lanes; null when never computed. */
  health_computed_counts: HealthComputedCounts | null;
  /** #2245 — where `effective_health_status` comes from. */
  health_status_origin: BoardHealthStatusOrigin | null;
  /**
   * #2275 — id of the card number field each swimlane band sums over the
   * lane's cards not in a done column, or null for no rollup. A field retyped
   * away from number keeps its id here; the band hides the rollup then.
   */
  swimlane_rollup_field: number | null;
  /** #1103 — id of the dropdown card field whose choices are the board's classes of service, or null
   *  for none. Optional for fixtures and older servers; absent reads as null. */
  class_of_service_field?: number | null;
  /**
   * #2050 — uid of the column where cycle time and WIP age start (the
   * commitment point), or null for the flow-metric ADR's default (the first
   * move out of the creation column). A uid that no longer names a not-done
   * column of the board reads as unset.
   */
  commitment_column_uid: string | null;
  /**
   * #2051 — IANA time zone the board's flow metrics date their days and ISO
   * weeks in, or null for UTC (the flow-metric ADR's default). Admin-only write.
   */
  time_zone: string | null;
  /**
   * #2208 — true when cards on this board can have child cards on another
   * board (a parent-tier board); false (the default) means a child-tier board.
   * Readable by every member; only a board admin can change it.
   */
  cards_can_have_children: boolean;
  /** #2891: card section switches; absent from an older server (read as all on). */
  card_sections?: CardSections;
  /**
   * #2894: weight limits switched to card counts: every weight limit is kept but
   * none is enforced (a lane with its own limit_enforcement included) while
   * enforce_weight_limits is off. Read-only; absent from an older server.
   */
  weight_limits_suspended?: boolean;
  /**
   * #970: uids of the example cards the board was created with, or null when it
   * has none or they were cleared. A listed card may since have been archived or
   * deleted. Read-only; absent from an older server.
   */
  example_card_uids?: string[] | null;
  // #2208: where Add child creates a new child card (id only, never a name), or null to ask.
  default_child_board: number | null;
  /** What a parent card on this board is called (#2212), raw; "" means "Parent". */
  parent_name_singular: string;
  /** Plural of `parent_name_singular` (#2212), raw; "" means "Parents". */
  parent_name_plural: string;
}

/** `POST /boards/{id}/clear-example-cards/` (#970): `kept` are example cards someone changed, now ordinary cards. */
export interface ClearExampleCardsResult {
  deleted_card_uids: string[];
  kept_card_uids: string[];
}

/**
 * Ids of the code-defined board presets (#1146); `boardPresets/registry.ts` holds
 * the definitions. Mirrors `BoardPresetId` in `backend/boards/models.py`.
 */
export type BoardPresetId = "classic" | "default";

/** Open-card counts behind an auto health status (#2245); `flagged` counts a card once. */
export interface HealthComputedCounts {
  open: number;
  overdue: number;
  stale: number;
  blocked: number;
  flagged: number;
}

/** Where a board's effective health status comes from (#2245). */
export type BoardHealthStatusOrigin = "manual" | "computed" | "inherited";

/** Where a lane's effective health status comes from (#2245); lanes never inherit. */
export type SwimlaneHealthStatusOrigin = "manual" | "computed";

/** Board and group health values (#1133); `null` on the wire means inherit / none. */
export type HealthStatus = "on_track" | "at_risk" | "off_track";

/** The ancestor group that supplies an inherited health status (#1133). */
export interface HealthStatusSource {
  id: number;
  name: string;
  /** When the source group's own status was last set (#2242); null if never recorded. */
  changed_at: string | null;
  /**
   * #2250 — who last set the source group's status, and the note given. Sent
   * (non-null) only on a single-board read for a reader with full access to
   * that group; null otherwise, and always null in lists and `board.updated`.
   * Non-null therefore means authorized: render it, with no "hidden" text
   * when null. Optional so a source built client-side need not carry them.
   */
  changed_by?: BoardUser | null;
  note?: string | null;
}

/** One row of `GET .../health-history/` (#2242). `from_status === to_status` is a reconfirm. */
export interface HealthStatusChange {
  from_status: HealthStatus | null;
  to_status: HealthStatus | null;
  /** Null: a removed account or a system change. */
  changed_by: BoardUser | null;
  changed_at: string;
  note: string | null;
  /** #2245 — "computed" for an auto health change (`changed_by` null, `reason` says why). */
  kind: "manual" | "computed";
  /** #2245 — why a computed change happened; null on manual rows. */
  reason: string | null;
}

/** `GET .../health-history/` (#2242): newest first, at most 20; `has_more` when older rows exist. */
export interface HealthHistory {
  results: HealthStatusChange[];
  has_more: boolean;
}

export type BoardExportMinRole = "viewer" | "collaborator" | "member" | "admin";

/**
 * Canonical role aliases (#1006). Use these everywhere a "role" field is
 * declared so the union stays in lockstep across `Board`, `BoardMembership`,
 * `BoardFull.current_user_role`, and `Group.default_board_member_role`.
 *
 * - `BoardRole` — the four board-membership roles. Used for fields that can
 *   never be `site_admin` (e.g. `Group.default_board_member_role`).
 * - `BoardOrSiteRole` — adds `site_admin` for read paths where the
 *   requesting user might be a site admin without an explicit membership.
 *
 * `BoardExportLogEntry.actor_role_label` intentionally extends this union with
 * `owner` (frozen audit history); kept inline because that field is the only
 * place `owner` appears as a string value.
 */
export type BoardRole = "viewer" | "collaborator" | "member" | "admin";
export type BoardOrSiteRole = BoardRole | "site_admin";

/**
 * Per-board card layout density (#961). Drives how much metadata renders on
 * the card face. New boards default to ``comfortable``; existing boards were
 * migrated to ``dense`` so they keep their pre-1.1 visual.
 *
 * The middle tier is named ``standard`` rather than ``compact`` to avoid
 * colliding with the per-user *Card layout: Compact / Expanded* toolbar pref
 * (which controls 2-col single-line grid layout, not metadata density).
 */
export type CardDensity = "comfortable" | "standard" | "dense";

/** Preview as… a member (#3202): who renders, and why. Experimental in 1.3. */
export type BoardPreviewDecidingLayer = "board_lock" | "own_switch" | "site_default";

/**
 * `POST /boards/{id}/preview/` response (#3202). Describes how the board
 * renders for the subject without reading as them: the client keeps its own
 * board read and renders it at `effective_role`. `subject` is null for the
 * "a member with default settings" sentinel.
 */
export interface BoardPreviewDescriptor {
  subject: BoardUser | null;
  subject_kind: "member" | "default";
  effective_role: "viewer" | "collaborator" | "member" | "admin" | "site_admin";
  can_move_others: boolean;
  can_assign: boolean;
  show_column_rules: boolean;
  deciding_layer: BoardPreviewDecidingLayer;
  advanced_open: boolean | null;
}

/** One row of `GET /boards/{id}/preview-history/` (#3202). */
export interface BoardPreviewLogEntry {
  id: number;
  actor: BoardUser | null;
  subject: BoardUser | null;
  subject_kind: "member" | "default";
  created_at: string;
}

export interface BoardExportLogEntry {
  id: number;
  actor: BoardUser | null;
  /**
   * Frozen audit string capturing the actor's role at export time. Includes
   * "owner" and "site_admin" — values that `Board.export_min_role` does not
   * accept — so the field is named distinctly from `export_min_role` to keep
   * the two enums from being conflated (#980).
   */
  actor_role_label: "viewer" | "collaborator" | "member" | "admin" | "owner" | "site_admin";
  export_format: string;
  row_count: number;
  created_at: string;
  /** #2897: whether the export carried the card files (a .zip), how many and how many bytes. */
  files_included: boolean;
  file_count: number | null;
  file_bytes: number | null;
}

export interface BoardFull {
  id: number;
  uid: string;
  name: string;
  description: string;
  owner: BoardUser;
  group: number | null;
  group_name: string | null;
  group_detail?: GroupBrief | null;
  columns: Column[];
  swimlanes: Swimlane[];
  cards: Card[];
  labels: Label[];
  members: EffectiveBoardMember[];
  custom_field_definitions: CustomFieldDefinition[];
  /** #2570 — the board's field sets in position order. Optional: absent from a server before 1.3. */
  custom_field_sets?: CustomFieldSet[];
  /** The board's swimlane-row field schema (#1140). Independent of the card schema above. */
  swimlane_custom_field_definitions: SwimlaneCustomFieldDefinition[];
  staleness_threshold_days: number;
  stale_warning_pct: number;
  /** @deprecated No effect (#1429); stored and returned for API compatibility, card priorities are not restricted by it. */
  allowed_priorities: Priority[];
  enforce_wip_limits: boolean;
  enforce_wip_hard: boolean;
  enforce_weight_limits: boolean;
  /** #1923: a card's assignee (member) may force past a Block WIP/weight limit with a reason. Off by default; admin-only to change. */
  allow_assignee_override?: boolean;
  show_wip_at_limit: boolean;
  /**
   * #3174 — board lock: everyone on this board sees each column's rules all
   * the time, whatever their own `User.show_column_rules` says. Display only;
   * default false. Board admins write it with `patchBoard`. Optional: absent
   * from a server older than 1.3.
   */
  always_show_column_rules?: boolean;
  /** #1418 — when false, swimlane row chips show field values without the `{name}:` label. */
  show_row_chip_field_names: boolean;
  /** #2439 — the most swimlane fields a lane's Details panel holds (4, 6, 9, 12 or 16; default 6); the toggle read "Show N more" before #2926. */
  lane_details_cap: number;
  /**
   * #1456 — when true, a lane may list its fields in its own order (`Swimlane.custom_field_order`);
   * turning it off clears every lane's. Default false. Optional: absent from a server older than 1.3.
   */
  per_swimlane_field_order?: boolean;
  export_min_role: BoardExportMinRole;
  card_density: CardDensity;
  is_starred: boolean;
  /**
   * #2089 — where the change feed picks up from this snapshot; pass it as
   * `after` to `getBoardEvents`. 0 is a valid cursor. null = a write was still
   * committing, so re-read instead. Optional: absent from a server before 1.3.
   */
  event_cursor?: number | null;
  created_at: string;
  updated_at: string;
  current_user_role: BoardOrSiteRole | null;
  capabilities: { movement_export: boolean; [key: string]: boolean };
  /**
   * Health status (#1133), read-only here (written with `patchBoard`).
   * `health_status` is this entity's own value (null = inherit);
   * `effective_health_status` is what applies (own value, else the nearest
   * ancestor group's, else null); `health_status_source` names that
   * ancestor group, and is null when the value is set here or nothing applies.
   */
  health_status: HealthStatus | null;
  effective_health_status: HealthStatus | null;
  health_status_source: HealthStatusSource | null;
  /**
   * Last set or confirm of this entity's own `health_status` (#2242), read-only:
   * written by the explicit `POST .../health-status/` action (and by a PATCH
   * that changes the value). All three are null when never recorded; a null
   * `health_status_changed_by` with a timestamp is a removed account or a
   * system change. Render the attribution only with `healthSetLine`.
   */
  health_status_changed_at: string | null;
  health_status_changed_by: BoardUser | null;
  health_status_note: string | null;
  /**
   * #2244 — "review status every N days" (1-365), or null for off. Writable
   * by whoever may change this entity's settings.
   */
  health_review_days: number | null;
  /**
   * #2244 — when the status shown is due for review: the owner's
   * `health_status_changed_at` plus the owner's `health_review_days` (the
   * owner is this entity when it sets its own value, else the
   * `health_status_source` group). Null when off, unset, or never recorded.
   * A fixed timestamp, so every payload, including WebSocket frames, carries
   * the same due time. The cue updates on the next render or refresh, not on
   * a timer; render with `healthReviewCue`.
   */
  health_review_due_at: string | null;
  /** #1146 — the board's default preset id, or null for none. Read-only here (written with `patchBoard`). */
  default_preset: BoardPresetId | null;
  /** #2245 — compute this board's health from its lanes' cards; default false. Board admins write it with `patchBoard`. */
  health_auto_enabled: boolean;
  /**
   * #2245 — an ABSOLUTE count of flagged cards in one lane (not a share): at
   * least 1 flagged is at risk, at least this many is off track. Default 3, minimum 1.
   */
  health_off_track_cards: number;
  /** #2245 — the computed board status (worst lane), readable while pinned; null when auto is off or never computed. */
  computed_health_status: HealthStatus | null;
  /** #2245 — when the auto status was last computed; null = never computed. */
  health_computed_at: string | null;
  /** #2245 — open-card counts summed over the lanes; null when never computed. */
  health_computed_counts: HealthComputedCounts | null;
  /** #2245 — where `effective_health_status` comes from. */
  health_status_origin: BoardHealthStatusOrigin | null;
  /**
   * #2275 — id of the card number field each swimlane band sums over the
   * lane's cards not in a done column, or null for no rollup. A field retyped
   * away from number keeps its id here; the band hides the rollup then.
   */
  swimlane_rollup_field: number | null;
  /** #1103 — id of the dropdown card field whose choices are the board's classes of service, or null
   *  for none. Optional for fixtures and older servers; absent reads as null. */
  class_of_service_field?: number | null;
  /**
   * #2050 — uid of the column where cycle time and WIP age start (the
   * commitment point), or null for the flow-metric ADR's default (the first
   * move out of the creation column). A uid that no longer names a not-done
   * column of the board reads as unset.
   */
  commitment_column_uid: string | null;
  /**
   * #2051 — IANA time zone the board's flow metrics date their days and ISO
   * weeks in, or null for UTC (the flow-metric ADR's default). Admin-only write.
   */
  time_zone: string | null;
  /**
   * #2208 — true when cards on this board can have child cards on another
   * board (a parent-tier board); false (the default) means a child-tier board.
   * Readable by every member; only a board admin can change it.
   */
  cards_can_have_children: boolean;
  /**
   * #3502: true when the server would refuse to turn `cards_can_have_children`
   * on right now; it does not say why. As old as the last `/full/` load: no
   * event carries it. Absent from an older server (read as unknown).
   */
  cards_can_have_children_blocked?: boolean;
  /** #2891: card section switches; absent from an older server (read as all on). */
  card_sections?: CardSections;
  /**
   * #2894: weight limits switched to card counts: every weight limit is kept but
   * none is enforced (a lane with its own limit_enforcement included) while
   * enforce_weight_limits is off. Read-only; absent from an older server.
   */
  weight_limits_suspended?: boolean;
  /**
   * #970: uids of the example cards the board was created with, or null when it
   * has none or they were cleared. A listed card may since have been archived or
   * deleted. Read-only; absent from an older server.
   */
  example_card_uids?: string[] | null;
  // #2208: where Add child creates a new child card (id only, never a name), or null to ask.
  default_child_board: number | null;
  /** What a parent card on this board is called (#2212), raw; "" means "Parent". */
  parent_name_singular: string;
  /** Plural of `parent_name_singular` (#2212), raw; "" means "Parents". */
  parent_name_plural: string;

  /**
   * @deprecated Since 1.2, removed in 2.0 (#1935). Do not read it: the share
   * link is shown once, from the `enableBoardSharing` response
   * (`ShareActionResponse.share_token`). Use `share_link_active` to tell
   * whether a link is set. Kept here because the backend still sends it.
   */
  share_token: string | null;
  share_token_expires_at: string | null;
  /**
   * #1935 — whether the board has a share link set (it may have expired; see
   * `share_token_expires_at`). `false` for a stored link with no recorded
   * enabler, which does not resolve (#1939). Admin-only: `null` for lower roles.
   */
  share_link_active: boolean | null;
  /**
   * Archived cards on the board (#1289). `cards` above is active-only, but
   * deleting the board cascades to archived cards too, so the settings modal's
   * Danger Zone reads this. Kept current in-session by useBoard's archive /
   * unarchive handlers.
   */
  archived_card_count: number;
}

export interface GroupLabel {
  id: number;
  name: string;
  color: string;
}

export interface Group {
  id: number;
  name: string;
  description: string;
  owner: BoardUser;
  parent: number | null;
  parent_name: string | null;
  member_count: number;
  /**
   * #2487: up to the first five direct members, by join date (the former Home avatar stack; no longer used by Home, kept for API compatibility).
   * Optional for older servers; empty on a navigation-only group. `member_count` is the total.
   */
  member_preview?: BoardUser[];
  /**
   * #3036: plain-text label of the directory that manages this group, or null.
   * Read-only, display only; null unless an extension provides it, and null on
   * a navigation-only group. Optional for older servers. Render as plain text.
   */
  managed_by?: string | null;
  board_count: number;
  subgroup_count: number;
  created_at: string;
  /** @deprecated No effect (#1430); group members get their GroupMembership role on every group board. */
  default_board_member_role: BoardRole;
  /** @deprecated No effect (#1429); stored and returned for API compatibility, card priorities are not restricted by it. */
  allowed_priorities: Priority[];
  shared_labels: GroupLabel[];
  is_starred: boolean;
  /**
   * True when the caller has no access to this group itself and it is
   * returned only so navigation (tree, breadcrumbs) keeps working, e.g. an
   * ancestor of a group they belong to. Fields are withheld: description is
   * empty, shared_labels and allowed_priorities are empty arrays, and the
   * counts are 0.
   */
  navigation_only: boolean;
  /**
   * True when the caller may place a board in this group (create, move or
   * import into it): group admin of it or an ancestor, or a user with
   * can_access_all_content. Same rule the server enforces on those writes,
   * and the same predicate as creating a subgroup here (#3029).
   */
  can_place_boards: boolean;
  /**
   * #3029: the caller's role here, the highest membership in this group
   * or its ancestors (what boards in it inherit); "site_admin" for
   * can_access_all_content; null with no membership or on a navigation-only
   * group. Display only. Optional for older servers.
   */
  current_user_role?: BoardRole | "site_admin" | null;
  /**
   * #3029: the ancestor group holding the membership behind
   * `current_user_role`; null when it is on this group, for site_admin, or
   * when there is none (an inherited role draws the dashed Admin chip).
   */
  current_user_role_source?: { id: number; name: string } | null;
  /**
   * #3034: direct memberships here that raise someone above their nearest
   * inherited role. 0 = the group inherits its access ("Inherits"); above 0 =
   * "Custom (+N direct)". 0 on a navigation-only group.
   */
  custom_direct_count?: number;
  /**
   * Health status (#1133). `health_status` is this entity's own value (null =
   * inherit); `effective_health_status` is what applies (own value, else the
   * nearest ancestor group's, else null); `health_status_source` names that
   * ancestor group, and is null when the value is set here or nothing applies.
   * All three are null on a `navigation_only` group (withheld).
   */
  health_status: HealthStatus | null;
  effective_health_status: HealthStatus | null;
  health_status_source: HealthStatusSource | null;
  /**
   * Last set or confirm of this entity's own `health_status` (#2242), read-only:
   * written by the explicit `POST .../health-status/` action (and by a PATCH
   * that changes the value). All three are null when never recorded; a null
   * `health_status_changed_by` with a timestamp is a removed account or a
   * system change. Render the attribution only with `healthSetLine`.
   */
  health_status_changed_at: string | null;
  health_status_changed_by: BoardUser | null;
  health_status_note: string | null;
  /**
   * #2244 — "review status every N days" (1-365), or null for off. Writable
   * by whoever may change this entity's settings.
   */
  health_review_days: number | null;
  /**
   * #2244 — when the status shown is due for review: the owner's
   * `health_status_changed_at` plus the owner's `health_review_days` (the
   * owner is this entity when it sets its own value, else the
   * `health_status_source` group). Null when off, unset, or never recorded.
   * A fixed timestamp, so every payload, including WebSocket frames, carries
   * the same due time. The cue updates on the next render or refresh, not on
   * a timer; render with `healthReviewCue`.
   */
  health_review_due_at: string | null;
  // Only present on the retrieve endpoint (GroupDetailSerializer); absent on list.
  ancestors?: { id: number; name: string }[];
}

export interface GroupMembership {
  id: number | null;
  user: BoardUser;
  // The group members endpoint only ever serializes a GroupMembership.Role
  // value (viewer/collaborator/member/admin); it never injects synthetic
  // site_admin/owner rows the way the board members serializer does. Keep this
  // narrow so the frontend carries no dead `role === "site_admin"` branches.
  role: BoardRole;
  joined_at: string;
  is_inherited: boolean;
  inherited_from: string | null;
  /**
   * #3034: the ancestor group an inherited row comes from (same group as
   * `inherited_from`, with its id); null on a direct row. Present on every
   * members list row, the role-change response and the member.* frames.
   */
  inherited_from_group?: { id: number; name: string } | null;
  /**
   * #3034: on a direct row, the highest role the person inherits from an
   * ancestor group (null when they inherit nothing). The role in effect is the
   * higher of `role` and this one. Null on an inherited row.
   */
  inherited_role?: BoardRole | null;
  // Present only for a group admin reader who is a site admin; absent means
  // "not told", and the row is handled by `role`. All-content access resolves to full access ahead of `role`,
  // so a row with this set is shown as "Full access" with no role picker (#2075).
  has_all_content_access?: boolean;
  // Present on direct rows for a group admin reader (#2164). The server refuses
  // to change or remove a site admin's membership unless the caller is a site
  // admin, so the Members panel locks such a row for everyone else.
  is_site_admin?: boolean;
  // Present for the group owner only, on direct rows (#3671) and on inherited
  // admin rows (#3712). A deactivated account cannot receive ownership.
  is_active?: boolean;
}

export type RegistrationMode = "open" | "invite_only" | "closed";

export interface SiteSettings {
  registration_mode: RegistrationMode;
  uploads_enabled: boolean;
  /** When true, non-admin writes are rejected instance-wide with 503. Also true while a scheduled window is active; writing false cancels the window. */
  maintenance_mode: boolean;
  /** Operator-supplied plain-text notice; blank means "use the built-in default". */
  maintenance_message: string;
  /** 1.3+ (#1128). When maintenance begins by itself, ISO 8601 UTC; null = no window. */
  maintenance_scheduled_start_at: string | null;
  /** 1.3+ (#1128). Estimate of when the window is over, ISO 8601 UTC; it never ends anything. */
  maintenance_expected_end_at: string | null;
  /** 1.3+ (#1572). Maximum lifetime of a new personal access token in days; null = no site maximum. */
  pat_max_lifetime_days: number | null;
  /** 1.3+ (#1572). Expiry the token form pre-fills, in days from today; null = none. Never above the max. */
  pat_default_lifetime_days: number | null;
  /** 1.3+ (#2604). Docs base URL for the in-app help links, http(s) only; null = unset. */
  docs_base_url: string | null;
  /** 1.3+ (#3647). Whether people must confirm their email address before signing in; the value in effect. */
  require_email_confirmation: boolean;
  /** 1.3+ (#3647). Read-only. The confirmation mode in effect. */
  email_confirmation_mode: "none" | "optional" | "mandatory";
  /** 1.3+ (#3647). Read-only. `environment` = fixed by EMAIL_VERIFICATION; `default` = nobody has decided. */
  email_confirmation_source: "environment" | "stored" | "default";
}

/** Why "Require email confirmation" can't be turned on now; the first that applies. */
export type EmailConfirmationBlockedReason = "pinned" | "demo_mode" | "mail_unavailable" | "own_email_unconfirmed";

/** 1.3+ (#3647). GET /admin/settings/email-confirmation/. */
export interface EmailConfirmationStatus {
  own_email_confirmed: boolean;
  mail_available: boolean;
  /** Opening the link the caller asked for will turn the setting on. */
  link_requested: boolean;
  unconfirmed_active_users: number;
  unconfirmed_site_admins: number;
  active_users_without_email: number;
  /** Computed even while the setting is on. */
  blocked_reason: EmailConfirmationBlockedReason | null;
}

/** 1.3+ (#3647). POST /admin/settings/email-confirmation/send-link/. */
export interface ConfirmationLinkSent {
  detail: string;
  turns_on_setting: boolean;
}

/** 1.3+ (#3647). POST /auth/registration/. */
export interface RegistrationResult {
  detail?: string;
  code?: "email_unverified";
}

/** Which source configures outbound mail. Never a field-level merge of the two. */
export type EmailConfigSource = "env" | "database";

/**
 * What is actually sending mail right now. `env_backend_override` means the
 * operator pinned EMAIL_BACKEND, so both the stored row and the EMAIL_* vars
 * are bypassed and the form is informational only.
 */
export type EffectiveEmailSource = EmailConfigSource | "env_backend_override";

/** Failure taxonomy from POST /admin/email-settings/test/. Treat unknown values as "unknown". */
export type EmailTestErrorCode =
  | "dns_failure"
  | "connection_refused"
  | "tls_failure"
  | "auth_failed"
  | "timeout"
  | "config_unusable"
  | "no_recipient"
  | "backend_pinned"
  | "unknown";

export interface SiteEmailSettings {
  config_source: EmailConfigSource;
  host: string;
  port: number;
  username: string;
  use_tls: boolean;
  use_ssl: boolean;
  from_email: string;
  timeout: number;
  /** Whether a password is stored. The password itself is never returned. */
  password_set: boolean;
  /** False means the instance encryption key changed; the password must be re-entered. */
  password_decryptable: boolean;
  effective_source: EffectiveEmailSource;
  effective_host: string;
  effective_port: number;
  effective_from_email: string;
  effective_use_tls: boolean;
}

/**
 * PATCH payload. `password` is write-only, and absent vs empty are distinct:
 * omitting it keeps the stored password, sending "" clears it.
 */
export type SiteEmailSettingsPatch = Partial<
  Pick<
    SiteEmailSettings,
    | "config_source" | "host" | "port" | "username"
    | "use_tls" | "use_ssl" | "from_email" | "timeout"
  >
> & { password?: string };

/** 200 from POST /admin/email-settings/test/. */
export interface EmailTestSuccess {
  success: true;
  code: null;
  sent_to: string;
}

/**
 * 400 from POST /admin/email-settings/test/ — the 1.1 `{code, detail}` machine-error
 * shape plus `success`. `detail` is always a fixed, neutral message for the code
 * (never raw SMTP error text); switch on `code`, not on `detail`.
 */
export interface EmailTestFailure {
  success: false;
  code: EmailTestErrorCode;
  detail: string;
}

export type EmailTestResult = EmailTestSuccess | EmailTestFailure;

export interface OwnedBoardSummary {
  id: number;
  uid: string;
  name: string;
}

export interface AdminUser {
  id: number;
  username: string;
  email: string;
  display_name: string;
  first_name: string;
  last_name: string;
  // Empty string ("") is the "no avatar" sentinel — never null. See BoardUser above.
  avatar_url: string;
  is_active: boolean;
  is_site_admin: boolean;
  can_access_all_content: boolean;
  // Read-only. Superuser status implies is_site_admin and
  // can_access_all_content, so the admin API refuses to clear either flag
  // while it is set, and refuses a non-superuser actor more on such a row
  // (#1644); the users page leaves those actions out.
  is_superuser: boolean;
  must_change_password: boolean;
  date_joined: string;
  /** Last browser sign-in (#3184); null until the first. API-token and MCP use do not update it. */
  last_login: string | null;
  owned_boards: OwnedBoardSummary[];
  has_completed_tour?: boolean;
}

/**
 * `status` filter on GET /api/v1/admin/users/ (#2501). `admins` includes deactivated admins.
 * `inactive` (#3184): active accounts with no sign-in and no personal-access-token use in 90 days.
 */
export type AdminUserStatus = "all" | "active" | "deactivated" | "admins" | "inactive";

/** `ordering` on GET /api/v1/admin/users/ (#3184). Never-signed-in accounts sort last newest-first, first oldest-first. */
export type AdminUserOrdering = "username" | "-last_login" | "last_login";

/** Active accounts by last sign-in, for the current search (#3184; `AdminUserActivityCounts` in the OpenAPI schema). */
export interface AdminUserActivityCounts {
  active_7d: number;
  active_30d: number;
  active_90d: number;
  never_signed_in: number;
}

/**
 * Per-status totals for the current search, whichever status was requested
 * (#2501). `admins` overlaps the others, so the four do not sum to `all`.
 */
export type AdminUserStatusCounts = Record<AdminUserStatus, number>;

/** GET /api/v1/admin/users/ response (`AdminUserList` in the OpenAPI schema). */
export interface AdminUserList {
  count: number;
  offset: number;
  page_size: number;
  results: AdminUser[];
  /** 1.3+ (#2501). */
  counts: AdminUserStatusCounts;
  /** 1.3+ (#3184). */
  activity: AdminUserActivityCounts;
}

export interface AdminInviteLink {
  id: number;
  prefix: string;
  expires_at: string | null;
  single_use: boolean;
  used_at: string | null;
  revoked_at: string | null;
  created_at: string;
  use_count: number;
  status: "pending" | "used" | "expired" | "revoked";
  created_by_username: string | null;
  /** "link" = copied and shared by an admin; "email" = sent to one address (#731). */
  delivery: "link" | "email";
}

/** 202 body of the emailed-invite endpoints (#731). `delivery` is present only
 * when mail went to the dev console rather than a relay; `already_registered`
 * only on the site-admin endpoint. The raw token is never returned. */
export interface InviteEmailSent {
  detail: string;
  sent_to: string;
  delivery?: "console";
  already_registered?: boolean;
}

export interface CreatedAdminInviteLink extends AdminInviteLink {
  raw_token: string;
}

export interface GroupInviteLink {
  id: number;
  prefix: string;
  /** Full raw token — only present in the creation response. */
  token?: string;
  name: string;
  role: BoardRole;
  expires_at: string | null;
  is_active: boolean;
  is_expired: boolean;
  created_at: string;
  /** Username of the admin who created the link (#1008). Null when the
   * creator was deactivated and their User row was anonymized. */
  created_by_username: string | null;
  single_use: boolean;
  status: "pending" | "used" | "expired" | "revoked";
  used_at: string | null;
  /** "link" = copied and shared by an admin; "email" = sent to one address (#731). */
  delivery: "link" | "email";
}

/** One row of the admin-only GET /boards/<id>/invite-links/ list (#1444).
 * Never carries the token or the address the invite was emailed to. */
export interface BoardInviteLink {
  id: number;
  prefix: string;
  name: string;
  role: "member" | "collaborator" | "viewer";
  /** "email" = sent to one address; "link" = shareable link (#439). */
  delivery: "link" | "email";
  created_at: string;
  /** Null when the sender's account was deleted. */
  created_by_username: string | null;
  expires_at: string | null;
  is_expired: boolean;
  single_use: boolean;
  used_at: string | null;
  status: "pending" | "used" | "expired" | "revoked";
  /** Advisory: whether a new person could create an account from this invite
   * under the site's current registration mode. */
  can_register: boolean;
  /** Redemptions so far (#439) — a multi-use link never stamps used_at. */
  use_count: number;
}

/** POST /boards/<id>/invite-links/ response (#439): the list row plus the raw
 * token, returned once and never again. */
export interface CreatedBoardInviteLink extends BoardInviteLink {
  token: string;
}

/** One pre-1.2 personal access token in the site-admin list (#3044). Mirrors `AdminLegacyTokenSerializer`; never carries the token value or the owner's email. */
export interface AdminLegacyToken {
  id: number;
  name: string;
  /** Non-secret display prefix the owner also sees in their own token list. */
  prefix: string;
  owner: { id: number; username: string };
  created_at: string;
  /** Null for a token never used. */
  last_used_at: string | null;
  /** Null for a token that never expires. */
  expires_at: string | null;
}

/** One row of the site-admin GET /admin/board-invite-links/ list (#439):
 * every board's invites, emailed and shareable. Never carries a token. */
export interface AdminBoardInviteLink {
  id: number;
  board_id: number;
  board_name: string;
  role: "member" | "collaborator" | "viewer";
  delivery: "link" | "email";
  /** Stored status — always agrees with the ?status= filter. */
  status: string;
  prefix: string;
  expires_at: string | null;
  created_at: string;
  /** Null when the sender's account was deleted. */
  created_by_username: string | null;
  single_use: boolean;
  use_count: number;
  /** Advisory, computed at read time against the current registration mode. */
  can_register: boolean;
}

export type AdminBoardInviteStatusFilter = "pending" | "used" | "expired" | "revoked" | "all";

/** Returned by POST and DELETE on /boards/<id>/share/.
 *
 * On enable (POST), all three fields carry values. On disable (DELETE),
 * every field is null — the response is shaped identically (#1005) so the
 * caller does not need a discriminated union to read the result.
 *
 * The POST response is the only place the SPA reads the token (#1935): the
 * Sharing tab shows the link once, then drops it from state.
 */
export interface ShareActionResponse {
  share_token: string | null;
  share_url: string | null;
  share_token_expires_at: string | null;
  /** #1967 (1.3+) — when the link was issued; null on revoke. Equals the
   *  `issued_at` of the share_link.updated event for the same change. */
  share_token_issued_at: string | null;
}

export interface SavedFilter {
  id: number;
  name: string;
  state_json: Record<string, unknown>;
  state_version: number;
  created_at: string;
}

// ---------------------------------------------------------------------------
// Public share-link types (unauthenticated board view)
// ---------------------------------------------------------------------------

export interface PublicAssignee {
  display_name: string;
}

export interface PublicCard {
  uid: string;
  column: number;
  swimlane: number;
  title: string;
  priority: Priority;
  labels: Label[];
  due_date: string | null;
  weight: number;
  position: number;
  checklist_total: number;
  checklist_done: number;
  assignee: PublicAssignee | null;
  last_moved_at: string | null;
  /** True when the newest movement is the card's creation, not a move (#1576).
   *  Optional: absent in payloads that predate the field; treat as false. */
  last_move_is_creation?: boolean;
  is_stale: boolean;
  /**
   * Same blocked signal as on `Card` (#449). The count is safe on an anonymous
   * payload because relations are same-board only, so every blocker is a card
   * this response already carries. The relation rows are not exposed here —
   * they carry actor identity and timestamps that the public serializer's
   * whitelist excludes.
   */
  blocker_count: number;
  /** Gated stages (#1102): index of the card's sub-column in its column's `sub_columns`; 0 on a plain column. */
  gates_passed?: number;
}

export interface BoardPublic {
  uid: string;
  name: string;
  // staleness_threshold_days intentionally omitted — removed from the API response
  // to avoid leaking internal board configuration to anonymous share-link visitors.
  // is_stale is computed server-side so the client does not need the threshold value.
  columns: PublicColumn[];
  swimlanes: PublicSwimlane[];
  labels: Label[];
  cards: PublicCard[];
  /** #2891: the board's card section switches, all eight keys. Display only; optional for an older server. */
  card_sections?: CardSections;
  /** #3224: swimlane values a board admin opted into the share link, whole lane. Optional for an older server. */
  computed_values?: PublicComputedValue[];
}

/** Mirrors `PublicNumberFormatSerializer` (#3224): the number format of the field a public value reads. */
export interface PublicNumberFormat {
  number_prefix: string;
  number_suffix: string;
  number_decimals: number | null;
}

/** Mirrors `PublicComputedValueLaneSerializer` (#3224). */
export interface PublicComputedValueLane {
  swimlane_id: number;
  value: number | null;
  cards: number;
  without_number: number;
}

/** Mirrors `PublicComputedValueSerializer` (#3224). A swimlane value on the public share page. */
export interface PublicComputedValue {
  uid: string;
  label: string;
  aggregate: ComputedValueAggregate;
  /** Null for a count of cards (no field). */
  number_format: PublicNumberFormat | null;
  lanes: PublicComputedValueLane[];
}

// ---------------------------------------------------------------------------
// Issue Board Lens types (read-only GitHub/GitLab issue mirror)
// ---------------------------------------------------------------------------
//
// These mirror the provider-neutral dataclasses in backend/git_lens/types.py.
// Keep them in lockstep — the lens view renders one board model regardless of
// the upstream provider.

export type LensProvider = "github" | "gitlab";

/** Persisted lens configuration for a board. */
export interface LensConnection {
  id: number;
  provider: LensProvider;
  /** "owner/repo" (GitHub) or "group/subgroup/project" (GitLab). */
  repo_slug: string;
  column_dim: string;
  swimlane_dim: string;
  /** Null once the user who configured the lens is deleted (SET_NULL FK, #1331). */
  created_by: BoardUser | null;
  created_at: string;
  updated_at: string;
}

/** A single axis entry (column or swimlane) on the rendered lens board. */
export interface LensAxis {
  key: string;
  label: string;
  /** Only ever true on the milestone swimlane axis: the milestone currently being
   *  worked on (sorted first + badged). Always false on columns / other swimlanes. */
  is_current: boolean;
}

/** Issue label. ``color`` is a hex string WITHOUT a leading '#'. */
export interface LensLabel {
  name: string;
  color: string;
}

export interface LensUser {
  username: string;
  avatar_url: string;
}

/**
 * Why an issue landed in its `pipeline` column — surfaced on the card so the
 * derived Doing/Review placement is explainable. `null` when the issue has no
 * linked branch or open MR. Populated only for the `pipeline` column dimension.
 */
export interface LensPipelineEvidence {
  /** The feature branch name driving "Doing", if any. */
  branch: string | null;
  /** The linked open MR/PR number driving "Review", if any. */
  mr_number: number | null;
  mr_url: string | null;
  /** True when the MR's closing pattern (Closes/Fixes #N) targets this issue. */
  mr_closes: boolean;
}

export interface NormalizedIssue {
  number: number;
  title: string;
  url: string;
  state: "open" | "closed";
  labels: LensLabel[];
  assignees: LensUser[];
  milestone: string | null;
  /** Milestone metadata carried through normalization for current-milestone
   *  detection (backend-side); the frontend doesn't read these directly. */
  milestone_due: string | null;
  milestone_state: string | null;
  /** Column key(s) this issue maps to. */
  column_keys: string[];
  /**
   * Swimlane key(s) this issue maps to. Plural by design: an issue matching N
   * swimlane values renders once in EACH matching lane (never hide info).
   */
  swimlane_keys: string[];
  /** Pipeline-derivation signals (present for every issue; defaults when the
   * `pipeline` column dim wasn't requested). `pipeline_evidence` is null unless
   * the issue has a linked branch or open MR. */
  has_branch: boolean;
  has_open_pr: boolean;
  pipeline_evidence: LensPipelineEvidence | null;
}

/** Rendered, read-only lens board for a configured connection. */
export interface LensData {
  columns: LensAxis[];
  swimlanes: LensAxis[];
  issues: NormalizedIssue[];
  /** ISO 8601 timestamp of when the data was fetched from the provider. */
  fetched_at: string;
  source: {
    provider: LensProvider;
    repo: string;
    url: string;
  };
  /** True when the provider returned more issues than the lens rendered. */
  truncated: boolean;
  /** Total issue count upstream, or null when the provider does not report it. */
  total_count: number | null;
  /** The closed-issue limit the server applied (#1581): at most this many of the
   *  most recently updated closed issues are included. `null` when no limit was
   *  applied (a state filter is set, or `closed_limit=all` was requested). */
  closed_limit: number | null;
  /** True when more closed issues exist beyond `closed_limit`. */
  closed_truncated: boolean;
  /** Milestone titles seen in the fetched issues — autocomplete suggestions for the
   *  milestone filter. The filter accepts any typed value (server-side), so a
   *  milestone outside the fetched window can still be filtered to. */
  available_milestones: string[];
}

// ---------------------------------------------------------------------------
// Trello import (#456) — mirrors backend/boards/services/trello_import.py.
// ---------------------------------------------------------------------------

export type TrelloWarningCode =
  | "archived_lists_skipped"
  | "cards_in_archived_lists_skipped"
  | "cards_missing_list"
  | "multiple_swimlane_labels"
  | "checklists_flattened"
  | "invalid_due_dates"
  | "descriptions_truncated"
  | "comments_truncated"
  | "unknown_labels"
  | "comments_may_be_incomplete"
  | "matched_members_not_added"
  | "unmatched_members";

export type TrelloUnmappableKind =
  | "attachment_files"
  | "custom_fields"
  | "power_up_data"
  | "start_dates"
  | "stickers";

export interface TrelloImportMapping {
  swimlane_label_ids: string[];
  default_swimlane_name: string;
  include_archived_lists: boolean;
  add_matched_members: boolean;
}

export interface TrelloImportCounts {
  lists: number;
  lists_archived: number;
  cards: number;
  cards_archived: number;
  labels: number;
  checklists: number;
  checklist_items: number;
  comments: number;
  attachments: number;
  members: number;
}

export interface TrelloImportResultCounts {
  columns: number;
  swimlanes: number;
  labels: number;
  cards: number;
  cards_archived: number;
  checklist_items: number;
  comments: number;
}

export interface TrelloImportWarning {
  code: TrelloWarningCode;
  message: string;
  count: number;
}

export interface TrelloImportUnmappable {
  kind: TrelloUnmappableKind;
  count: number;
}

export interface TrelloImportPreview {
  source: "trello";
  file_sha256: string;
  board: { name: string; description: string };
  counts: TrelloImportCounts;
  result: TrelloImportResultCounts;
  mapping: {
    columns: { trello_id: string; name: string; position: number | null; card_count: number; archived: boolean }[];
    labels: {
      trello_id: string;
      name: string;
      color: string;
      original_color: string | null;
      card_count: number;
      swimlane_eligible: boolean;
    }[];
    swimlanes: { name: string; label_id: string | null }[];
    default_swimlane: string;
  };
  /** Only a count of matches — never which accounts matched (#456 security note). */
  members: { total: number; matched: number; unmatched: { trello_id: string; full_name: string }[] };
  options: TrelloImportMapping;
  warnings: TrelloImportWarning[];
  unmappable: TrelloImportUnmappable[];
}

/** The Trello confirm summary: `summary`, and since 1.3 also `import_summary`. */
export interface TrelloImportSummary {
  counts: TrelloImportCounts;
  result: TrelloImportResultCounts;
  warnings: TrelloImportWarning[];
  unmappable: TrelloImportUnmappable[];
}

/** `POST /boards/import/trello/?confirm=true` 201. Since 1.3 (#1903) it carries the
 *  native import's envelope too: the board's fields at the top level and the
 *  summary again as `import_summary`. */
export type TrelloImportResult = Board & {
  board: Board;
  summary: TrelloImportSummary;
  import_summary: TrelloImportSummary;
};

/** What to include in a Visiban JSON/CSV board import (#119). Every key is
 *  optional and defaults to `true` server-side; board structure (name,
 *  columns, swimlanes) is always imported. `comments`, `checklist` and
 *  `history` require `cards`; a CSV import accepts only `labels` and `cards`. */
export interface ImportOptions {
  labels?: boolean;
  cards?: boolean;
  comments?: boolean;
  checklist?: boolean;
  history?: boolean;
  /** Sample-board flow (#1452), JSON only: shift every date in the file forward
   *  by the days between this date (YYYY-MM-DD) and today. Omit for a plain import. */
  shift_dates_from?: string;
  /** #1949, JSON only: `false` imports the dates exactly as written, turning off
   *  the default shift a file with its own top-level `date_anchor` gets. Omit
   *  for the default (`true`). Never sent together with `shift_dates_from`. */
  shift_dates?: boolean;
  /** #1949, JSON only: the day (YYYY-MM-DD) a shifted board is dated around.
   *  Omit for today (UTC). Ignored when nothing shifts. */
  shift_dates_to?: string;
  /** #1527, CSV only: type a `Custom:` / `Swimlane Custom:` column `number`,
   *  `checkbox` or `date` when at least three non-empty cells all have that
   *  type's canonical shape, instead of always creating a `text` field. Omit
   *  for the default (`false`); echoed in `options_applied` only when sent. */
  infer_field_types?: boolean;
  /** #1441, JSON only: add the file's `members` to the new board, matched by
   *  username among the people the importer can see, roles capped at `member`.
   *  Omit for the default (`false`); echoed in `options_applied` only when sent. */
  import_members?: boolean;
}

/** What a sample board carries, derived from its contents (#1452). */
export type SampleBoardInclude = 'labels' | 'checklists' | 'comments' | 'history';

/** How a sample is set up for one job (#2978): shown in the gallery's "Set up for a job" section. */
export interface SampleBoardRecipe {
  job: string;
  uses: string[];
  leaves_out: string[];
}

/** One entry of `GET /boards/samples/` (#1452), gallery order. Named "sample",
 *  not "template": `BoardTemplate` is the user-facing board-creation template. */
export interface SampleBoardSummary {
  id: string;
  title: string;
  description: string;
  swimlane_theme: string;
  /** Active (non-archived) cards. */
  card_count: number;
  includes: SampleBoardInclude[];
  order: number;
  schema_version: number;
  /** Pass as `ImportOptions.shift_dates_from` to date the board around today. The
   *  file itself also carries it as a top-level `date_anchor` (#1949). */
  date_anchor: string;
  /** The sample whose board holds this board's child cards (#3507), or null. When
   *  set, `GET /boards/samples/{id}/bundle/` returns the two boards linked. */
  child_sample_id: string | null;
  /** Null for an ordinary sample (#2978). */
  recipe: SampleBoardRecipe | null;
}

/** Options echoed in `options_applied` only when sent (or, for the date shift, applied). */
type OptionallyEchoedKey =
  | 'shift_dates_from' | 'shift_dates' | 'shift_dates_to' | 'infer_field_types' | 'import_members';

/** A custom field column a CSV import typed from its cells (#1527). */
export interface ImportInferredFieldType {
  /** The CSV header, e.g. `Custom: Points`. */
  column: string;
  field_type: 'number' | 'checkbox' | 'date';
}

/** What a JSON import with `import_members` did with the file's `members` (#1441). */
export interface ImportMemberCounts {
  in_file: number;
  added: number;
  /** Not on the instance, inactive and outside the importer's pool count alike. */
  unmatched: number;
  /** Added as `member` because the file named `admin`. */
  role_capped: number;
  /** Malformed, repeated, the importer, or already holding that role or higher. */
  skipped: number;
  /** Who was added, with the role actually granted; sorted by username. Usernames are local to one instance. */
  added_members: { username: string; role: string }[];
}

/** Counts of file contents left out by the chosen import options (#119). */
export interface ImportSkippedCounts {
  cards: number;
  comments: number;
  checklist_items: number;
  label_refs: number;
  movements: number;
  activities: number;
  /** Non-hex colors replaced by the default (#2093); absent from older servers. */
  colors?: number;
  /**
   * Card and checklist item assignee names that matched no user the importer
   * can see, so those imported unassigned (#2198); absent from older servers.
   */
  assignees?: number;
  /** Block and gate history rows left out with `history` off (#2413); absent from older servers. */
  blocks?: number;
  gate_transitions?: number;
  /** Card relations left out with `cards` off (#1448); absent from older servers. */
  relations?: number;
  /** Swimlane default-team usernames that matched no user (#2761); absent from older servers. */
  team_members?: number;
  /** Board settings naming a column or field the file lacks, left unset (#2761); absent from older servers. */
  board_settings?: number;
  /** Person field values whose username matched no user, left unset (#1392); absent from older servers. */
  person_values?: number;
}

export interface ImportSummary {
  /** The five include flags are always echoed; the shift options, `infer_field_types` and `import_members` only when sent or applied. */
  options_applied: Required<Omit<ImportOptions, OptionallyEchoedKey>> & Pick<ImportOptions, OptionallyEchoedKey>;
  skipped: ImportSkippedCounts;
  /** CSV import only: values or columns dropped (bounded, at most 21 entries). Absent on JSON and Trello. */
  warnings?: string[];
  /** JSON import only (#2973): facts about the restore that lost nothing from the file,
   *  e.g. that the export restriction was reset to the default. Absent on older servers. */
  notices?: string[];
  /** CSV import with `infer_field_types: true` only (#1527): the columns created with a
   *  type other than `text`, in header order; empty when none were. Absent otherwise. */
  inferred_field_types?: ImportInferredFieldType[];
  /** JSON import with `import_members: true` only (#1441). Absent otherwise. */
  members?: ImportMemberCounts;
  /** Files and references (#2897). Present only for an archive import or a file that
   *  lists files or references it could not keep; absent otherwise and on older servers. */
  files?: ImportFilesSummary;
}

/** `import_summary.files` (#2897): what an import did with the file's attachments and references. */
export interface ImportFilesSummary {
  /** Files stored from the archive. */
  imported: number;
  /** Files the file listed but did not carry (a plain JSON export, or a file missing from the
   *  archive); each inline place in a comment shows "File not included". */
  skipped: number;
  /** Files the archive carried whose type cannot be imported (the filename maps to no allowed
   *  type); left out and shown like `skipped`. Absent from servers before it was added. */
  unsupported?: number;
  /** Bytes stored, counted against the importer's daily allowance. */
  bytes: number;
  /** References left out: a URL that is not http or https, or over the per-card limit. */
  references_skipped: number;
  /** Present and true when `skipped` files were left out because file uploads are turned off in
   *  Site admin. */
  uploads_disabled?: boolean;
}

/** `POST /api/v1/boards/import/` response: the board plus an additive summary.
 *  Since 1.3 (#1903) also the Trello envelope: `board` (the same board) and
 *  `summary` (the same object as `import_summary`). */
export type ImportBoardResponse = Board & { import_summary: ImportSummary; board: Board; summary: ImportSummary };

/** `import_summary.skipped` of a group import (#2972): the board import's counts added up
 *  over the boards, plus entries of the file that were dropped. */
export interface GroupImportSkippedCounts extends ImportSkippedCounts {
  /** Parent/child links that could not be restored. */
  parent_links: number;
  /** Default child boards that could not be restored. */
  default_child_boards: number;
}

/** `import_summary` of `POST /groups/import/` (#2972). No `options_applied`: a group
 *  export is always imported whole. */
export interface GroupImportSummary {
  skipped: GroupImportSkippedCounts;
  links_imported: number;
  notices: string[];
  /** Each starts with its board's name. */
  warnings: string[];
  files: ImportFilesSummary;
}

/** `POST /api/v1/groups/import/` response (#2972). */
export interface ImportGroupResponse {
  group: Group;
  /** Ids and names only: not enough for the shell's board list. */
  boards: { id: number; name: string }[];
  import_summary: GroupImportSummary;
}

/** `GET /api/v1/groups/{id}/export/?estimate=true` (#2972): the boards the caller can see. */
export interface GroupExportEstimate {
  /** Most boards one file may hold. */
  max_boards: number;
  /** `included` is false for a board whose export restriction leaves it out. */
  boards: { id: number; name: string; included: boolean }[];
  /** Parent/child links to boards that will not be in the file (#3512). Links to a board the viewer can't open are not counted. */
  links_left_out: number;
}

/** Stable `code` on a group-export error body (#2972). Absent on a 401, 404, 429 and a
 *  403 for someone who is not a member. */
export type GroupExportErrorCode =
  | 'nothing_to_export'
  | 'export_restricted'
  | 'export_too_large'
  | 'export_not_importable';

/** Stable `code` on a board-import error body (#1903; `boards/import_errors.py`).
 *  Errors raised outside the importer carry DRF's code instead
 *  (`not_authenticated`, `permission_denied`, `not_found`, `throttled`, `parse_error`, ...). */
export type ImportErrorCode =
  | 'no_file'
  | 'file_too_large'
  | 'unsupported_format'
  | 'invalid_file'
  | 'limit_exceeded'
  | 'invalid_options'
  | 'invalid_name'
  | 'invalid_mode'
  | 'file_mismatch'
  | 'invalid_import'
  // Board archive import with files (#2897).
  | 'archive_too_large'
  | 'archive_too_many_entries'
  | 'archive_file_too_large'
  | 'archive_uncompressed_too_large'
  | 'archive_compression_ratio'
  | 'archive_board_json_too_large'
  | 'archive_unsafe_entry'
  | 'archive_checksum_mismatch'
  | 'archive_invalid'
  | 'archive_file_refused'
  | 'import_busy'
  | 'import_storage_unavailable'
  | 'import_daily_limit'
  // The archive's files would pass the board's or the site's storage budget
  // (the same codes as the attachment upload).
  | 'board_storage_quota_exceeded'
  | 'instance_storage_quota_exceeded'
  // Group exports (#2972). The board import was given one; the group import was
  // given something else, or a format version it does not read.
  | 'group_bundle'
  | 'not_a_bundle'
  | 'unsupported_bundle_version';

/** Every 4xx body from the board, Trello and group import endpoints. Branch on `code`; `detail` may be reworded. */
export interface ImportErrorResponse {
  detail: string;
  /** New codes may be added; treat an unknown one like `invalid_import`. */
  code: ImportErrorCode | (string & {});
}

/** One swimlane row of `GET /boards/{id}/summary/`. */
export interface BoardSummarySwimlane {
  id: number;
  name: string;
  color: string;
  total_cards: number;
  stage_distribution: Record<string, number>;
  velocity_7d: number;
  velocity_30d: number;
  active_cards: number;
  done_30d: number;
  avg_cycle_days: number | null;
  /** Active cards blocked manually or by a relation (#1149). */
  blocked_cards: number;
}

/**
 * Flow metrics (`GET /boards/{id}/metrics/*`, #448). Every number comes from the
 * server, including percentiles: a null percentile means the sample is below
 * the sample-size rule, and the client draws nothing for it.
 */
export interface FlowPercentiles {
  p50: number | null;
  p85: number | null;
  p95: number | null;
}

/** One swimlane's trend inside the selected period (#2266). Never compares with an earlier period. */
export interface FlowSwimlaneTrend {
  direction: 'slower' | 'steady' | 'faster';
  first_days: number;
  last_days: number;
}

export interface FlowSwimlaneRollingPoint {
  at: string;
  median_days: number | null;
  sample_size: number;
}

export interface FlowSwimlaneRow {
  id: number;
  name: string;
  position: number;
  /** The swimlane's value of the "Group lanes by" field, or null (also null without grouping). */
  group: string | null;
  finished: number;
  in_progress: number;
  median_days: number | null;
  p85_days: number | null;
  /** Share of in-progress time spent blocked, 0 to 1; null when the swimlane had none in the period. */
  blocked_share: number | null;
  rolling_median: FlowSwimlaneRollingPoint[];
  status: 'slower' | 'in_line' | 'faster' | null;
  trend: FlowSwimlaneTrend | null;
  /** Work days in sub-columns (#2751); null on a board with no gated stage or under 5 cards. Absent from older servers. */
  split_work_days?: number | null;
  /** Wait days (last sub-columns, except in columns that count them as work, #2751, #3493); null like `split_work_days`. */
  split_wait_days?: number | null;
  /** Cards behind the split (#2751); null on a board with no gated stage. */
  split_finished?: number | null;
}

/** `GET /boards/{id}/metrics/swimlanes/` (#2266). Status and trend come from the server. */
export interface FlowSwimlaneComparison {
  definition: string;
  board: {
    finished: number; median_days: number | null; p85_days: number | null;
    /** The board's split (#2751), as on each row. Absent from older servers. */
    split_work_days?: number | null; split_wait_days?: number | null; split_finished?: number | null;
  };
  status_threshold_pct: number;
  status_min_finished: number;
  swimlanes: FlowSwimlaneRow[];
  grouping: {
    field_id: number;
    field_name: string;
    field_type: string;
    groups: { key: string; name: string | null }[];
  } | null;
}

/** A card a metric response names by uid: the drill-down's cards and owners. */
export interface FlowCard {
  uid: string;
  id: number;
  title: string;
  archived: boolean;
  assignee: BoardUser | null;
  /** The card's current swimlane (#2283); every card has one. */
  swimlane: { id: number; name: string };
}

/**
 * Breakdowns (`group_by`, #2265) on cycle-time, throughput, wip-age and dwell.
 * Present only when the request sent `group_by`. Keys are strings: a swimlane or
 * label id, the dropdown choice, or "true"/"false" for a checkbox.
 */
export type FlowGroupBy = "swimlane" | "label" | "custom_field" | "parent";

/**
 * `GET metrics/parents/` (#2754): the parents of this board's cards that the viewer
 * can open, unarchived first. `term` is the parent boards' shared name for a parent
 * ("Initiative"), or null when they differ or set none: say "Parent".
 */
export interface FlowParents {
  term: string | null;
  /** The plural ("Initiatives"), or null when the boards differ or set none: say "Parents". */
  term_plural: string | null;
  /** `card_count`: the parent's live children on this board. */
  parents: { id: number; title: string; archived: boolean; card_count: number }[];
}

/**
 * One group. At most five named groups, ranked by cards active in the range;
 * the rest collapse into a last "Other" group with `key` and `name` null. A
 * group's index in `groups` is its chart color.
 */
export interface FlowGroupBase {
  key: string | null;
  /** Swimlane, label or choice text; null for checkbox values and for Other. */
  name: string | null;
  /** The card keys in the group: `[key]`, or every collapsed key for Other. */
  member_keys: string[];
  /** `group_by=parent` only (#2754): the parent card is archived. Absent on every other breakdown. */
  archived?: boolean;
}

export interface FlowGrouping<G extends FlowGroupBase> {
  by: FlowGroupBy;
  field_id: number | null;
  /** In the endpoint's own unit: what belongs to no group. */
  excluded: number;
  /**
   * cycle-time only (#2754, additive): the percentiles of the samples in no group, so a
   * breakdown can draw "No initiative". Absent from older servers and other endpoints.
   */
  excluded_percentiles?: FlowPercentiles;
  /** True when some card counts in two or more groups (labels), so group sizes add up to more than the total (#2297). */
  overlapping: boolean;
  groups: G[];
}

export interface FlowCycleTimeGroup extends FlowGroupBase {
  sample_size: number;
  percentiles: FlowPercentiles;
  /** The group's lead time under the same rules (#2756). Absent from older servers. */
  lead_time?: { sample_size: number; percentiles: FlowPercentiles };
}

export interface FlowThroughputGroup extends FlowGroupBase {
  total: number;
  median: number | null;
}

export interface FlowWipAgeGroup extends FlowGroupBase {
  sample_size: number;
}

export interface FlowDwellGroup extends FlowGroupBase {
  /** Visits, like the top-level `sample_size`. */
  sample_size: number;
  columns: FlowDwellColumn[];
}

/** One period's completions in one group; Other is keyed null. */
export interface FlowThroughputGroupCount {
  key: string | null;
  count: number;
  card_uids: string[];
}

export interface FlowCycleTimeSample {
  card_uid: string;
  value_days: number;
  start: string;
  end: string;
  /** The card was reopened after this completion; the number does not change. */
  reopened: boolean;
  /** With `group_by` only: the card's group keys, empty when it has none. */
  group_keys?: string[];
  /** Time in gated stages' last sub-columns during the cycle, except in columns that count them as work (#2360, #3493); 0 when none. Absent from older servers. */
  wait_days?: number | null;
  /** `value_days` minus `wait_days` (#2360). Absent from older servers. */
  work_days?: number | null;
}

export interface FlowCycleTime {
  definition: string;
  sample_size: number;
  excluded_incomplete_history: number;
  percentiles: FlowPercentiles;
  /**
   * #2750: Σwait / Σtime over the samples with a sub-column record, and p50 times it ("3.1d is waiting"). Null on a board
   * with no sub-columns, while p50 is withheld or under 5 samples; absent from a server older than 1.3.
   */
  wait_share?: number | null;
  wait_part_days?: number | null;
  samples: FlowCycleTimeSample[];
  cards: FlowCard[];
  grouping?: FlowGrouping<FlowCycleTimeGroup>;
  /** Only with `limit` (#2429): samples before downsampling, equal to `sample_size`. */
  samples_total?: number;
  /**
   * Only with `limit` (#2429): true when a per-card list here was cut to it.
   * Every count and percentile is still computed from the whole set.
   */
  sampled?: boolean;
  /**
   * Lead time (#2756): creation to first done, for the same range, filters,
   * sample-size rule, grouping and `limit`. `cards` names its cards too.
   * Absent from older servers.
   */
  lead_time?: FlowLeadTime;
}

export interface FlowLeadTimeSample {
  card_uid: string;
  value_days: number;
  start: string;
  end: string;
  reopened: boolean;
  /** With `group_by` only. */
  group_keys?: string[];
}

/** `lead_time` on `metrics/cycle-time` (#2756): the cycle-time shape without the work/wait split. */
export interface FlowLeadTime {
  definition: string;
  sample_size: number;
  excluded_incomplete_history: number;
  percentiles: FlowPercentiles;
  samples: FlowLeadTimeSample[];
  /** Only with `limit`. */
  samples_total?: number;
  /** Only with `limit`. */
  sampled?: boolean;
}

export interface FlowThroughputSample {
  /** First day of the period (`YYYY-MM-DD`), dated in the board's `time_zone` (UTC when unset, #2051). */
  start: string;
  count: number;
  card_uids: string[];
  /** Cards whose cycle started in the period (#2260). Under-reports on imported boards. */
  started: number;
  /** With `group_by` only: one entry per `grouping.groups` entry, in order. */
  by_group?: FlowThroughputGroupCount[];
}

export interface FlowThroughput {
  definition: string;
  period: "day" | "week";
  /** Completions in the whole periods: a partial week at either end of the range is left out. */
  total: number;
  /**
   * First completions anywhere in the range, the cycle-time sample's window
   * (#2288). Optional: a server older than #2288 omits it.
   */
  completed_in_range?: number;
  /** Only with `limit` (#2429): true when a period's `card_uids` was cut; `count` never is. */
  sampled?: boolean;
  median: number | null;
  samples: FlowThroughputSample[];
  cards: FlowCard[];
  grouping?: FlowGrouping<FlowThroughputGroup>;
}

export interface FlowCumulativeColumn {
  /** Null is the one band for every deleted column. */
  column_uid: string | null;
  column_name: string | null;
  is_done: boolean;
  /** Cards at the end of the first / last whole day; null with no whole day (#2260). */
  start_count: number | null;
  end_count: number | null;
  /** Band changes after the first day: `end_count - start_count === entered - left`. */
  entered: number;
  left: number;
  /** `entered × 7 ÷ (days − 1)`; null under two whole days. */
  entered_per_week: number | null;
  left_per_week: number | null;
}

export interface FlowCumulativeFlow {
  definition: string;
  columns: FlowCumulativeColumn[];
  /** `counts` is keyed by column uid; the deleted-columns band is under "null". */
  days: { date: string; counts: Record<string, number> }[];
  bottleneck_column_uid: string | null;
  /**
   * Only in the Overview with `limit` (#2873): `days` was thinned to keep the response under
   * 1 MiB. `days_total` is how many whole days there were; every other figure counts all of them.
   */
  sampled?: boolean;
  days_total?: number;
  /**
   * First completions in the `entered` window (#2307): a card moving between done columns
   * or finishing again after a reopen counts once. Absent from a server older than #2307.
   */
  completed?: number;
  /** `completed × 7 ÷ (days − 1)`; null under two whole days. */
  completed_per_week?: number | null;
}

export interface FlowCumulativeDayCards {
  definition: string;
  date: string;
  /** `card_uids_total` only with `limit` (#2779): the band's size before `card_uids` was cut to it. */
  columns: { column_uid: string | null; card_uids: string[]; card_uids_total?: number }[];
  cards: FlowCard[];
  /** Only with `limit` (#2779): a band's list was cut to it. */
  sampled?: boolean;
}

/**
 * One column's share of a card's age (#2292). A gated stage's entry adds the card's own
 * work/wait split (#2765); the keys are absent on a plain column and from an older server.
 */
export interface FlowAgeDwell {
  column_uid: string | null;
  value_days: number;
  /** Null when no visit to the stage has a sub-column record: an unknown split, never zero. */
  work_days?: number | null;
  wait_days?: number | null;
  /** `value_days` less work and wait: time with no sub-column record. */
  unrecorded_days?: number;
  /** The stage's sub-columns in board order that held the card (a row with no time and no blocked time is omitted, so it may list fewer than the stage defines); empty with no record. Blocked is never subtracted. */
  sub_columns?: { sub_column_uid: string; is_wait: boolean; value_days: number; blocked_days: number }[];
  /**
   * The same time by the sub-column the record can name (#3719), null when it cannot. Sent only when
   * `sub_columns` names a part by its position alone and that name differs from the recorded one;
   * totals come from `sub_columns` either way.
   */
  time_by_sub_column?: { sub_column_uid: string | null; value_days: number; blocked_days: number }[];
}

export interface FlowAgeSample {
  card_uid: string;
  column_uid: string;
  value_days: number;
  start: string;
  dwell_by_column: FlowAgeDwell[];
  is_blocked: boolean;
  blocked_days: number;
  /** With `group_by` only: the card's group keys, empty when it has none. */
  group_keys?: string[];
}

export interface FlowWipAge {
  definition: string;
  sample_size: number;
  excluded_incomplete_history: number;
  cycle_time_percentiles: FlowPercentiles;
  /**
   * The columns that are not done, in position order. `wip_count` (#2287) is
   * every card not archived in the column now, the count its WIP limit
   * applies to; the samples leave out cards with no age (not started, or
   * incomplete history). Optional: a server older than #2287 omits it.
   */
  columns: {
    column_uid: string;
    column_name: string;
    wip_count?: number;
    /** Only with `limit` (#2429): the column's samples before downsampling. */
    sample_count?: number;
    /** Only with `limit` (#2429): of those, older than `cycle_time_percentiles.p85`. */
    past_p85_count?: number;
  }[];
  samples: FlowAgeSample[];
  cards: FlowCard[];
  grouping?: FlowGrouping<FlowWipAgeGroup>;
  /** Only with `limit` (#2429): samples before downsampling, equal to `sample_size`. */
  samples_total?: number;
  /** Only with `limit` (#2429): samples older than `cycle_time_percentiles.p85`, from the whole set. */
  past_p85_count?: number;
  /**
   * Only with `limit` (#2429): true when a per-card list here was cut to it.
   * Every count and percentile is still computed from the whole set.
   */
  sampled?: boolean;
}

/** `GET /boards/{id}/metrics/dwell/` (#2260): completed dwell per not-done column. */
export interface FlowDwellColumn {
  column_uid: string;
  column_name: string;
  sample_size: number;
  percentiles: FlowPercentiles;
  /** Gated stages only (#2360): work and wait percentiles; null for a stage with no sub-columns. */
  work_percentiles?: FlowPercentiles | null;
  wait_percentiles?: FlowPercentiles | null;
  /**
   * Gated stages only (#2750): Σwait / Σtime over the visits with a sub-column record, and the
   * median (`percentiles.p50`) split by it, so work + wait = p50. Null for a stage with no
   * sub-columns, while p50 is withheld or fewer than 5 visits have a sub-column record; absent from
   * a server older than 1.3.
   */
  wait_share?: number | null;
  work_part_days?: number | null;
  wait_part_days?: number | null;
  /** Gated stages only (#2750): visits with a sub-column record, the split's sample. Null otherwise. */
  split_sample_size?: number | null;
  /**
   * Gated stages only (#2752): one entry per current sub-column, in board order; absent for a
   * stage with no sub-columns and from a server older than 1.3.
   */
  sub_columns?: FlowDwellSubColumn[];
}

/** One sub-column of a gated stage in `FlowDwellColumn.sub_columns` (#2752). */
export interface FlowDwellSubColumn {
  sub_column_uid: string;
  name: string;
  /** Its time counts as wait: the last sub-column, unless the column counts it as work (#1102, #3493). At most one per column. */
  is_wait: boolean;
  /** Cards not archived in it now. */
  current_count: number;
  /** Cards in it at cumulative flow's first and last count; null when the range has no whole day. */
  start_count: number | null;
  end_count: number | null;
  sample_size: number;
  /** Its own percentiles of closed visits' time there: they need not add up to the stage's. */
  percentiles: FlowPercentiles;
  /**
   * Blocked time in it inside the range, in days (#2757): never subtracted, counted in the
   * sub-column the card was in while blocked, so wait in the last one and work before it.
   */
  blocked_days: number;
}

export interface FlowDwell {
  definition: string;
  sample_size: number;
  excluded_incomplete_history: number;
  columns: FlowDwellColumn[];
  grouping?: FlowGrouping<FlowDwellGroup>;
}

/** `GET /boards/{id}/metrics/blocked/` (#2260). Days are unrounded. */
export interface FlowBlockedColumn {
  column_uid: string;
  column_name: string;
  days: number;
  blocks: number;
}

export interface FlowBlockedReason {
  reason: string;
  days: number;
  blocks: number;
}

export interface FlowBlocked {
  definition: string;
  total: { days: number; blocks: number };
  blocked_now: number;
  columns: FlowBlockedColumn[];
  reasons: FlowBlockedReason[];
  /** Distinct reasons before `reasons` was capped. */
  reason_count: number;
}

/** `GET /boards/{id}/metrics/attention/` (#2260). */
export type FlowAttentionReason = "blocked" | "past_p85" | "stalled";

export interface FlowAttentionItem {
  card_uid: string;
  column_uid: string;
  swimlane_id: number;
  /** Null when the card is not in progress. */
  age_days: number | null;
  /**
   * Days blocked since the age clock started, the WIP age sample's `blocked_days` (#3019). Shown beside
   * the age, never subtracted. Null exactly when `age_days` is null; optional for an API older than #3019.
   */
  blocked_days?: number | null;
  /** Never null from the server now (a card with no movement counts from its creation date); kept `number | null` for compatibility. */
  unmoved_days: number | null;
  /**
   * Days since the card entered its current column, or since its release for a card released from planned if that is later (#2917), the figure `stalled` is decided on.
   * Null only for a card the service cannot place in a column.
   */
  column_age_days: number | null;
  /** The current column's effective stale threshold in days; null for a never-stale or done column (#2917). */
  stale_threshold_days: number | null;
  /** Never empty, in the order blocked, past_p85, stalled. */
  reasons: FlowAttentionReason[];
  /**
   * The manual block's free text, trimmed, when `reasons` includes "blocked" (#2281).
   * Null when not blocked, blocked only by a relation, or the block has no text; never "".
   */
  block_reason: string | null;
}

export interface FlowAttention {
  definition: string;
  stalled_threshold_days: number;
  /** Since 1.3 (#1842): cards left out of `items` because they wait until a date. */
  waiting_excluded?: number;
  cycle_time_percentiles: FlowPercentiles;
  items: FlowAttentionItem[];
  cards: FlowCard[];
  /** Only with `limit` (#2429): items before the cut, which keeps the oldest. */
  items_total?: number;
  /**
   * Only with `limit` (#2429): true when a per-card list here was cut to it.
   * Every count and percentile is still computed from the whole set.
   */
  sampled?: boolean;
}

/** One bin of the forecast's histogram: `runs` runs ended on a value from `start` to `end`, both inclusive. */
export interface FlowForecastBin {
  start: number;
  end: number;
  runs: number;
}

/**
 * `GET /boards/{id}/metrics/forecast/` (#1100): 50, 85 and 95% of simulated runs, never one date.
 * `finish_dates` answers `when` and `card_counts` answers `how_many`; the other is null, and both
 * are null when `history` is `insufficient`.
 */
export interface FlowForecast {
  definition: string;
  question: "when" | "how_many";
  /** Today in the board's zone, `YYYY-MM-DD`; the runs start the day after. */
  as_of: string;
  cards: number | null;
  by_date: string | null;
  history: "insufficient" | "limited" | "ok";
  sample: { first_day: string | null; last_day: string | null; days: number; finished: number; finish_days: number };
  minimum: { days: number; finish_days: number };
  /** A null date is more than `horizon_days` away. */
  finish_dates: { p50: string | null; p85: string | null; p95: string | null } | null;
  /** That share of runs finished at least this many cards, so p85 is at most p50. */
  card_counts: { p50: number; p85: number; p95: number } | null;
  /** Days after `as_of` for `when`, cards for `how_many`. */
  histogram: FlowForecastBin[];
  runs: number;
  runs_beyond_horizon: number;
  horizon_days: number;
}

/**
 * `GET /boards/{id}/metrics/overview/` (#2426): each section is exactly its own
 * `metrics/*` response, all computed from one load of the board's history.
 */
export interface FlowOverview {
  cycle_time: FlowCycleTime;
  throughput: FlowThroughput;
  cumulative_flow: FlowCumulativeFlow;
  wip_age: FlowWipAge;
  dwell: FlowDwell;
  blocked: FlowBlocked;
  attention: FlowAttention;
}

/**
 * `GET /boards/{id}/summary/` response. `extension_panels` is untrusted input
 * from enterprise `ANALYTICS_EXTENSIONS` producers: it is `unknown[]` on
 * purpose and must go through `parseExtensionPanels` before rendering (#1770).
 */
export interface BoardSummary {
  swimlanes: BoardSummarySwimlane[];
  extension_panels: unknown[];
}

/**
 * `board.created` / `board.updated` WebSocket payload (#1734). Unlike the REST
 * `Board`, `is_starred` is the acting user's value and, since #1705, is omitted
 * for every other recipient, so it is optional here. REST responses always
 * include it; keep `Board.is_starred` required.
 */
export type BoardEventPayload = Omit<Board, "is_starred"> & { is_starred?: boolean };

/**
 * `webhook.changed` WebSocket payload (#2057). Admin-only and broadcast-only
 * (never in the change feed): an invalidation that tells an open Webhooks tab
 * to refetch. Never carries the URL, host, label or a secret. `changed_by` is
 * the acting user's id, null for the dispatcher.
 */
export interface WebhookChangedPayload {
  id: number;
  status: "active" | "failing" | "disabled" | "deleted";
  reason_code: string;
  consecutive_failures: number;
  changed_by: number | null;
  at: string;
}

/**
 * `share_link.updated` WebSocket payload (#1967). Admin-only: the server sends
 * it to admin / site_admin sockets only. `active` and `expires_at` are the
 * values `/full/` returns as `share_link_active` and `share_token_expires_at`
 * (renamed on the wire because those keys are stripped from every frame).
 * `issued_at` is the rotation signal: the issue time of the new link on an
 * enable or rotate, null on every other change. Never carries the token.
 */
export interface ShareLinkUpdatedPayload {
  board_uid: string;
  active: boolean;
  expires_at: string | null;
  issued_at: string | null;
}

/** A Block limit overridden with `force` (#1923). Additive on move, create and restore bodies and frames. */
export interface CardOverrideInfo {
  kinds: ("wip" | "weight")[];
  actor_basis: "admin" | "site_admin" | "assignee";
  actor: { id: number; username: string };
  /** `""` when an admin gave none. Visible to everyone on the board. */
  reason: string;
}

/** `card.created` and `card.unarchived` frames, and the REST create and restore bodies: the card, plus `override` when a limit was forced (#1923). */
export type CardPlacementPayload = Card & { override?: CardOverrideInfo };

/**
 * One card a move renumbered, in `card.moved`'s `sibling_positions` (#1890).
 * `version` is the sibling's own: a position shift does not bump it, so a
 * client holding a newer copy of the sibling skips the pair (#1969 rule).
 */
export interface CardSiblingPosition {
  id: number;
  position: number;
  version: number;
}

/**
 * `card.moved` WebSocket payload: the REST move response (`card`, plus
 * `movement` unless the move was a reorder within one cell) and, since 1.3,
 * `sibling_positions`: every active card in the move's source and target
 * cells whose position the move changed (#1890). Optional because a frame
 * from an older server, or a change-feed row written by one, has no key.
 */
export interface CardMovedEventPayload {
  /** #1923: present only when the move overrode a limit. */
  override?: CardOverrideInfo;
  card: Card;
  movement?: CardMovement;
  sibling_positions?: CardSiblingPosition[];
}

/** `group.created` / `group.updated` WebSocket payload; `is_starred` omitted for non-actors (#1705). */
export type GroupEventPayload = Omit<Group, "is_starred"> & { is_starred?: boolean };

// ── Two-tier child cards (#2208) ─────────────────────────────────────────────

/** A board that names this one as its default child board; `{hidden: true}` when the viewer cannot open it. */
export type DefaultOfEntry =
  | { hidden: false; id: number; name: string; can_change: boolean }
  | { hidden: true };

/** `GET /boards/{id}/children-setting-blockers/`. */
export interface ChildrenSettingBlockers {
  child_cards: number;
  parent_cards: number;
  default_of: DefaultOfEntry[];
}

/** `GET /boards/{id}/delete-impact/`. Only parent boards the deleter can open are named. */
export interface BoardDeleteImpact {
  child_cards: number;
  parent_boards: { id: number; name: string }[];
  hidden_parent_boards: boolean;
  parent_cards: number;
}

/** Why a board cannot take a child yet (#2719, since 1.3). */
export type UnavailableChildBoardReason = "no_column" | "no_swimlane" | "first_column_closed";

/** A board the viewer may add cards to (or, on the Rules page, administers) that fails the child-board rule (#2719). */
export interface UnavailableChildBoard {
  id: number;
  name: string;
  reason: UnavailableChildBoardReason;
}

/** `GET /boards/{b}/cards/{id}/child-board-options/`. */
export interface ChildBoardOptions {
  /** `default_assignee_id` is present only when the parent's lane has a team (#2211). */
  fixed_board: { hidden: false; id: number; name: string; can_add: boolean; default_assignee_id?: number | null } | { hidden: true } | null;
  default: { id: number; name: string } | null;
  can_set_default: boolean;
  boards: { id: number; name: string; can_set_default: boolean; default_assignee_id?: number | null }[];
  /** #2211: the parent's lane team (active members, team order), or null. Optional for older servers. */
  default_team?: { swimlane: { id: number; name: string }; member_ids: number[] } | null;
  /** How many boards qualify in all; `boards` holds at most 100 of them (#2449, since 1.3). */
  boards_total?: number;
  /** `"parent_archived"` when this card is archived: Add child refuses it (#2447, since 1.3). */
  disabled_reason?: "parent_archived" | null;
  /** Boards the viewer may add cards to that can't take a child yet, by name, at most 100 (#2719, since 1.3). */
  unavailable?: UnavailableChildBoard[];
  /** How many boards fail the rule in all; `unavailable` holds at most 100 of them (#2720, since 1.3). */
  unavailable_total?: number;
}

/** `GET /boards/{id}/default-child-board-options/` (#2208): the Rules page's default child board select. */
export interface DefaultChildBoardOptions {
  /** At most 100, by name; always includes the board's current default when it qualifies (#2449). */
  boards: { id: number; name: string }[];
  /** How many boards qualify in all (#2449, since 1.3); absent from older servers. */
  boards_total?: number;
  /** Boards the viewer administers that can't be a child board yet, by name, at most 100 (#2719, since 1.3). */
  unavailable?: UnavailableChildBoard[];
  /** How many boards fail the rule in all; `unavailable` holds at most 100 of them (#2720, since 1.3). */
  unavailable_total?: number;
}

/**
 * The analytics limits' refusal codes: 503 `analytics_busy` and 422 `analytics_too_large` (#2428),
 * and 503 `analytics_timeout` for a request that ran past the server's time limit (#2645).
 */
export type AnalyticsErrorCode = "analytics_busy" | "analytics_timeout" | "analytics_too_large";

/**
 * One upstream -> downstream board pair (#2643): a card on `upstream` has a
 * child card on `downstream`. Derived from card links on every read, never
 * stored; both ids are boards the viewer can open (filtered on the server).
 * Matches `BoardViewSet.flows` (`GET /api/v1/boards/flows/`).
 */
export interface BoardFlowLink {
  upstream: number;
  downstream: number;
}

export interface BoardFlows {
  links: BoardFlowLink[];
}

/** #2894: one column or lane weight limit and its card-count proposal (GET/POST /boards/{id}/weight-limits/). */
export interface WeightLimitItem {
  kind: "column" | "swimlane";
  uid: string;
  name: string;
  weight_limit: number | null;
  wip_limit: number | null;
  average_weight: number | null;
  average_source: "own" | "board" | "none";
  proposed_wip_limit: number;
  keeps_wip_limit: boolean;
  /** Whether the card-count limit the switch sets (or the WIP limit it keeps) is enforced; false = informational (WIP limits off). */
  card_count_enforced: boolean;
  /** Whether that card-count limit is hard: even an admin cannot override it. */
  card_count_hard: boolean;
}

export interface WeightLimitsState {
  limits: WeightLimitItem[];
  active: boolean;
  restorable: boolean;
}

export type WeightLimitsAction = "card_counts" | "remove" | "restore";

export interface WeightLimitsResult {
  action: WeightLimitsAction;
  limits: WeightLimitItem[];
  board: Board;
}

/** A group named on a History row (#3032). `visible: false` means the viewer may not see it (or it was deleted); `id` and `name` are then null. */
export interface GroupHistoryGroupRef {
  id: number | null;
  name: string | null;
  visible: boolean;
}

/** The closed event set of a group's History (#3032), pinned server-side. */
export type GroupHistoryEvent = "group.moved" | "group.role_changed";

/** One row of `GET /groups/{id}/history/` (#3032). Immutable. */
export interface GroupHistoryEntry {
  id: number;
  event: GroupHistoryEvent;
  created_at: string;
  source: string;
  actor: BoardUser | null;
  group: GroupHistoryGroupRef;
  /** `null` means top level. */
  from_parent: GroupHistoryGroupRef | null;
  to_parent: GroupHistoryGroupRef | null;
  subject_user: BoardUser | null;
  from_role: string | null;
  to_role: string | null;
  groups_moved: number | null;
  boards_moved: number | null;
  access_lost: number | null;
  access_gained: number | null;
  access_changed: number | null;
  cards_affected: number | null;
  card_assignment: "keep_flag" | "unassign" | null;
  undoes: number | null;
  undone_at: string | null;
  /** When the viewer's own undo window closes; null when the viewer cannot undo this row. */
  undo_deadline: string | null;
}

export interface GroupHistoryPage {
  results: GroupHistoryEntry[];
  has_more: boolean;
}

/** `GET /api/v1/groups/{id}/move-preview/` (#3031): advisory, recomputed by the move. Mirrors `GroupMovePreviewSerializer`. */
export interface GroupMovePreview {
  new_path: { id: number; name: string }[];
  moves: { groups: number; boards: number; direct_members: number };
  access: { lost: number; gained: number; role_changed: number; unchanged: number };
  cards_assigned_to_losers: number;
  unassign_max: number;
  subgroups_at_max_depth: number;
  links_revoked: { invite: number; share: number };
  guard_refusal: { detail: string; code: string } | null;
}

/** `POST /api/v1/groups/{id}/move/` (#3031). Mirrors `GroupMoveResultSerializer`. */
export interface GroupMoveResult {
  group: Group;
  history_entry_id: number;
  undo_expires_at: string;
  cards_unassigned: number;
}

/** The saved sort rule of My view (#2705): `LaneSort` as the server stores it. Mirrors `LaneViewSortSerializer`. */
export interface LaneViewSort {
  /** `name`, `health`, `card_count`, `wip`, `f:<lane field id>` or `sum:<card number field id>`. */
  key: string;
  reverse: boolean;
  then_by: string | null;
  empty_first: boolean;
  pins: number[];
  /** The field's name, or its last saved name once deleted. Null for a built-in key and a field the viewer may not read. */
  label: string | null;
  then_by_label: string | null;
}

/** One user's own lane order on one board. Mirrors `LaneViewSerializer`. */
export interface LaneView {
  /** False: the user looks at the board order and keeps this view for later. */
  is_active: boolean;
  /** Which of `sort` and `lane_ids` applies; the other one is kept. */
  kind: "sort" | "manual";
  sort: LaneViewSort | null;
  /** The order made by hand. A lane on the board that is not listed was added since and goes last. */
  lane_ids: number[];
}

/** Mirrors `BoardOrderChangeSerializer`. `changed_by` is null when it is no longer known who it was. */
export interface BoardOrderChange {
  changed_by: string | null;
}

/** `GET` and `PUT /api/v1/boards/{id}/lane-view/`. Mirrors `LaneViewStateSerializer`. */
export interface LaneViewState {
  view: LaneView | null;
  board_order_change: BoardOrderChange | null;
}

/**
 * The body of `PUT /api/v1/boards/{id}/lane-view/`. A full replace, so all four parts are required here: the
 * server clears a `sort` or `lane_ids` that is left out. It writes the labels itself.
 */
export interface LaneViewWrite {
  is_active: boolean;
  kind: LaneView["kind"];
  sort: Omit<LaneViewSort, "label" | "then_by_label"> | null;
  lane_ids: number[];
}

/** `POST /api/v1/boards/{id}/lane-view/seen/`. The server refuses a body with neither. */
export interface LaneViewSeen {
  lanes?: number[];
  board_order?: boolean;
}

/** `GET /api/v1/boards/{id}/lane-order-summary/` (board admin). Counts only. Mirrors `LaneOrderSummarySerializer`. */
export interface LaneOrderSummary {
  last_changed_by: string | null;
  last_changed_at: string | null;
  member_count: number;
  own_order_count: number;
}

/** `Column.class_wip_limits` (#1103): limits per choice of the dropdown whose id is `field`. */
export interface ClassWipLimits {
  field: number;
  limits: Record<string, number>;
}

/**
 * `data.parent_move` on a `planned_released` timeline entry (#2551): the parent
 * card's move that released this child. Sent only to a reader who can open the
 * parent's board; `null` for every other reader and whenever the move is not
 * known (an older entry, a column reorder, a deleted parent, a child pulled
 * early). The cases are not told apart, so never read `null` as "hidden".
 */
export interface PlannedReleaseParentMove {
  card_id: number;
  /** The parent's current title. */
  title: string;
  board_id: number;
  /** The column's name when the parent moved. */
  column_name: string;
  /** Null once the mover's account is deleted. */
  moved_by: BoardUser | null;
}

/** Body of `PATCH /boards/{b}/cards/{c}/extensions/{ext_id}/` (#2452): only the fields that change; `null` clears one. */
export interface CardExtensionUpdate {
  values: Record<string, string | number | null>;
}

/** The 200 body of that `PATCH`: the section as the caller now sees it, or `null` when the edit made it disappear. */
export interface CardExtensionUpdateResult {
  section: CardExtensionSection | null;
}

/** `GET /api/v1/auth/social-signup/` (#1318): what the provider sent, to prefill the Welcome page. Mirrors `PendingSocialSignupSerializer`. */
export interface PendingSocialSignup {
  signup_id: string;
  provider: string;
  name: string;
  username: string;
  /** The address the provider sent without verifying it, or "". */
  email: string;
  email_verification: "none" | "optional" | "mandatory";
}

/** `POST /api/v1/auth/social-signup/` (#1318). Mirrors `SocialSignupResultSerializer`. */
export interface SocialSignupResult {
  /** `verify_email`: nobody is signed in until the address is confirmed. */
  status: "signed_in" | "verify_email";
}
