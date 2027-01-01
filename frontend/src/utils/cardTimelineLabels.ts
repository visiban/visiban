import { movementWording } from "./movementText";
import type { CardActivity, CardGateTransition, CardMovement, CardTimelineEntry, PlannedReleaseParentMove } from "../types";
import { userDisplayName } from "../types";
import { formatBlockedDuration } from "./blockedState";
import { formatDateStr } from "./date";
import { personName, type PeopleDirectory } from "./people";

/** Longest item name a History label quotes before an ellipsis (#2199). */
const ITEM_TEXT_IN_LABEL_MAX = 40;

/**
 * `Checklist item "Write tests"`, or `Checklist item` when the row names no
 * item (#2199). The name is capped: the History row is a single truncated
 * line, and a long name must not push the from → to values out of view.
 */
function checklistItemLead(itemText: string | null | undefined): string {
  if (!itemText) return "Checklist item";
  const name = itemText.length > ITEM_TEXT_IN_LABEL_MAX
    ? `${itemText.slice(0, ITEM_TEXT_IN_LABEL_MAX - 1)}\u2026`
    : itemText;
  return `Checklist item "${name}"`;
}

/** Caps a custom field name for a History row, like the checklist item name. */
/** #2890: a "<part>: <value>" from/to value of a link or file change, split once. */
function splitPart(value: string): [string, string] {
  const at = value.indexOf(": ");
  return at === -1 ? ["", value] : [value.slice(0, at), value.slice(at + 2)];
}

function cappedName(name: string): string {
  return name.length > ITEM_TEXT_IN_LABEL_MAX ? `${name.slice(0, ITEM_TEXT_IN_LABEL_MAX - 1)}\u2026` : name;
}

/**
 * The " · Assigned by {name}" tail of an assignee override row (#2594), or ""
 * with no assigner (admin basis, older or imported row, deleted account).
 * Exposed so the History row can render it apart from the truncating text.
 * `capName` shortens the name for the non-shrinking row span (backend allows
 * 150 chars); the uncapped default keeps `activityLabel` and the tooltip full.
 */
export function overrideAssignerSuffix(
  event_type: string,
  data: Record<string, unknown>,
  capName = false
): string {
  const d = data as unknown as CardActivity;
  return event_type === "override_used" && d.from_value === "assignee" && d.assigned_by
    ? ` · Assigned by ${capName ? cappedName(userDisplayName(d.assigned_by)) : userDisplayName(d.assigned_by)}`
    : "";
}

/**
 * The Warn note on a history move row (#2655): "1 entry requirement not met"
 * when the card entered a `warn` column without meeting its entry
 * requirements (#1923), else null. The count only; the record names the
 * requirements, never the card's values.
 */
export function movementEntryNote(m: Pick<CardMovement, "entry_unmet">): string | null {
  const n = Array.isArray(m.entry_unmet) ? m.entry_unmet.length : 0;
  return n > 0 ? `${n} entry requirement${n === 1 ? "" : "s"} not met` : null;
}

/** "blocks" / "blocked_by" / "relates_to" as words, capitalized to lead a label. */
function relationPhrase(side: string, lead: boolean): string {
  const words = side === "blocks" ? "blocks" : side === "blocked_by" ? "blocked by" : side === "relates_to" ? "relates to" : "related to";
  return lead ? words.charAt(0).toUpperCase() + words.slice(1) : words;
}

/** `parent "X" moved to Proposal by Maya R.` for a release whose parent this reader can open (#2551), else null. */
function parentMoveText(data: Record<string, unknown>): string | null {
  const move = (data as { parent_move?: PlannedReleaseParentMove | null }).parent_move;
  if (!move) return null;
  return `parent "${cappedName(move.title)}" moved to ${move.column_name}${move.moved_by ? ` by ${userDisplayName(move.moved_by)}` : ""}`;
}

/** One-line description of a timeline activity entry (the history timeline's row text). */
export function activityLabel(
  event_type: string,
  data: Record<string, unknown>,
  userDateFormat = "MM/DD/YYYY",
  people?: PeopleDirectory
): string {
  const d = data as unknown as CardActivity;
  switch (event_type) {
    case "priority_change":
      return `Priority: ${d.from_value} → ${d.to_value}`;
    case "weight_change":
      return `Weight: ${d.from_value} → ${d.to_value}`;
    case "assignee_change":
      return `Assignee: ${d.from_value} → ${d.to_value}`;
    case "label_change":
      return `Labels: ${d.to_value}`;
    case "title_change":
      return `Renamed: "${d.from_value}" → "${d.to_value}"`;
    case "description_change":
      return "Description updated";
    // #2893: the typed Next action; "" means none was typed.
    case "next_action_change":
      return `Next action: ${d.from_value || "(none)"} → ${d.to_value || "(none)"}`;
    case "comment_added":
      return "Comment added";
    // #3136 / #3137: neither row stores the comment's text.
    case "comment_edited":
      return "Comment edited";
    case "comment_deleted":
      return "Comment deleted";
    // #2452: names no extension, field or value; the row says only who and when.
    case "extension_edited":
      return "Extension details edited";
    // #3137: told from this card's side; item_text is the other card's title.
    case "relation_added":
      return `${relationPhrase(d.to_value, true)}: ${d.item_text ? cappedName(d.item_text) : "a card"}`;
    case "relation_removed":
      return `No longer ${relationPhrase(d.from_value, false)}: ${d.item_text ? cappedName(d.item_text) : "a card"}`;
    case "attachment_added":
      return `Attached: ${d.to_value || "file"}`;
    case "attachment_deleted":
      return `Removed: ${d.from_value || "file"}`;
    // #2890: links and file details.
    case "reference_added":
      return `Link added: ${d.to_value || d.item_text || "link"}`;
    case "reference_removed":
      return `Link removed: ${d.from_value || d.item_text || "link"}`;
    case "reference_changed":
    case "attachment_changed": {
      const noun = event_type === "reference_changed" ? "Link" : "File";
      const name = d.item_text ? cappedName(d.item_text) : noun;
      const [part, from] = splitPart(d.from_value);
      const [, to] = splitPart(d.to_value);
      if (part === "pinned") return `${noun} ${to === "yes" ? "pinned" : "unpinned"}: ${name}`;
      return `${noun} ${part || "details"} changed: ${name}${part === "title" ? ` (was: ${from || "(none)"})` : ""}`;
    }
    case "due_date_change": {
      const fmt = (iso: string) => (iso ? formatDateStr(iso, userDateFormat) : "(none)");
      return `Due date: ${fmt(d.from_value)} → ${fmt(d.to_value)}`;
    }
    // #445: per-item assignee and due date. Not grouped like the other
    // checklist events, whose to_value is the item text. #2199: item_text
    // names the item; rows recorded before 1.3 have none and keep the
    // unnamed label.
    case "checklist_item_assigned":
      return `${checklistItemLead(d.item_text)} assignee: ${d.from_value || "(none)"} → ${d.to_value || "(none)"}`;
    case "checklist_item_due_changed": {
      const fmt = (iso: string) => (iso ? formatDateStr(iso, userDateFormat) : "(none)");
      return `${checklistItemLead(d.item_text)} due: ${fmt(d.from_value)} → ${fmt(d.to_value)}`;
    }
    // Manual block state (#1149): blocked carries the reason; unblocked the
    // reason it cleared (from_value) and the optional resolution (to_value).
    case "blocked":
      return d.to_value ? `Blocked: ${d.to_value}` : "Blocked";
    case "unblocked": {
      // The timeline adds the closed block's duration (#1149); null or
      // absent when it has no matching block (e.g. imported history).
      const seconds = (data as { block_duration_seconds?: number | null }).block_duration_seconds;
      const head = typeof seconds === "number" ? `Unblocked after ${formatBlockedDuration(seconds * 1000, 2)}` : "Unblocked";
      return d.to_value ? `${head}: ${d.to_value}` : d.from_value ? `${head} (was: ${d.from_value})` : head;
    }
    // #3020: the open block's category set, changed or cleared.
    case "block_category_changed":
      return `Block category: ${blockCategoryName(d.from_value)} → ${blockCategoryName(d.to_value)}`;
    // #1842: the block's "Waiting until" date set, moved or cleared; item_text is the reason.
    case "block_until_changed": {
      const fmt = (iso: string) => (iso ? formatDateStr(iso, userDateFormat) : "(none)");
      return `Waiting until: ${fmt(d.from_value)} → ${fmt(d.to_value)}${d.item_text ? `: ${d.item_text}` : ""}`;
    }
    // Any custom field value change (#1921); item_text names the field.
    case "custom_field_changed": {
      // #1392: only a row marked "person" holds user ids. The field's current type is never consulted.
      const shown = (v: string) => (v && d.value_type === "person" ? cappedName(personName(people, v)) : v || "(none)");
      return `${d.item_text ? cappedName(d.item_text) : "Custom field"}: ${shown(d.from_value)} → ${shown(d.to_value)}`;
    }
    // #2703: dimension plan edits; item_text names the check.
    case "dimension_owner_changed":
      return `${d.item_text ? cappedName(d.item_text) : "Check"} owner: ${d.from_value || "Unassigned"} → ${d.to_value || "Unassigned"}`;
    case "dimension_next_action_changed":
      return `${d.item_text ? cappedName(d.item_text) : "Check"} next action: ${d.from_value || "(none)"} → ${d.to_value || "(none)"}`;
    case "dimension_target_date_changed": {
      const fmt = (iso: string) => (iso ? formatDateStr(iso, userDateFormat) : "(none)");
      return `${d.item_text ? cappedName(d.item_text) : "Check"} target date: ${fmt(d.from_value)} → ${fmt(d.to_value)}`;
    }
    // Cross-board links (#1104). The row names nothing about the other card,
    // not even its id (from_value and to_value are blank), because it may be on
    // a board this reader cannot open. The label ignores both values anyway.
    case "parent_linked":
      return "Parent linked";
    case "parent_unlinked":
      return "Parent unlinked";
    case "child_linked":
      return "Child linked";
    case "child_unlinked":
      return "Child unlinked";
    // #2208: the whole board on the other end was deleted. The parent's row
    // carries only a count (to_value); neither row names the board, so every
    // reader gets the same sentence whether or not they could open it.
    case "children_removed_board_deleted": {
      const n = Number.parseInt(d.to_value ?? "", 10);
      const count = Number.isFinite(n) && n > 0 ? n : 1;
      return `${count} ${count === 1 ? "child" : "children"} removed: their board was deleted`;
    }
    case "parent_removed_board_deleted":
      return "Parent removed: its board was deleted";
    // #2371 planned children. The rows carry only cause codes, so these
    // sentences never name the parent, its board or column, or who moved it
    // (the reader may be unable to open the parent's board). The one
    // exception is `parent_move` (#2551): the server sends it only to a reader
    // who can open the parent, and null for everyone else, who reads the
    // neutral sentence. Never infer from null that a parent is hidden.
    // A parent release stores the child's due date (ISO, or blank) in to_value.
    case "planned_released": {
      if (d.from_value === "pulled") return "Needed now: started before the parent got there";
      const due = /^\d{4}-\d{2}-\d{2}$/.test(d.to_value ?? "") ? formatDateStr(d.to_value, userDateFormat) : "";
      const cause = parentMoveText(data) ?? "the parent moved on";
      return due ? `Needed now: ${cause} · due date ${due} now counts` : `Needed now: ${cause}`;
    }
    case "needed_changed":
      if (d.to_value === "now") return d.from_value === "column_deleted" ? "Needed: Now (its column was deleted)" : "Needed: Now";
      return d.from_value === "created" ? "Created planned for a later column" : "Needed column changed";
    // #1923: from_value is the actor basis, to_value the kinds, item_text the
    // reason. #2594: an assignee override names who assigned the card; with no
    // assigner (admin basis, older or imported row, deleted account) the row
    // names no one rather than guessing.
    case "override_used": {
      const raw = (d.to_value ?? "").split(",").filter(Boolean);
      const list = raw.filter((k) => k !== "entry_requirements").map((k) => (k === "wip" ? "WIP" : k === "class_wip" ? "class" : k));
      const kinds = list.join(" and ");
      const noun = list.length > 1 ? "limits" : "limit";
      const basis = d.from_value === "assignee" ? "assignee override" : "admin override";
      // #2571: an entry-requirements override reads as the move it was, never
      // as the raw kind ("Entry_requirements limit overridden").
      // The column name (#2571 item 5) is on rows written since it existed;
      // an older or imported row without it keeps the sentence that names none.
      const column = d.column_name ? cappedName(d.column_name) : "";
      const head = raw.includes("entry_requirements")
        ? column
          ? `Moved this to ${column} anyway${kinds ? `, past its entry requirements and the ${kinds} ${noun}` : ""} (${basis})`
          : `Moved this in anyway past its entry requirements${kinds ? ` and the ${kinds} ${noun}` : ""} (${basis})`
        : `${kinds ? `${kinds.charAt(0).toUpperCase()}${kinds.slice(1)}` : "Card"} ${noun} overridden (${basis})`;
      const withReason = d.item_text ? `${head}. Reason: ${d.item_text}` : head;
      return `${withReason}${overrideAssignerSuffix(event_type, data)}`;
    }
    case "archived":
      return "Card archived";
    case "reactivated":
      return "Card restored";
    default:
      return event_type.replace(/_/g, " ");
  }
}

/**
 * One-line description of a gate transition (#2365): a move between
 * sub-columns inside a stage, or a stage-settings remap. The row names only
 * the sub-column the card reached (snapshotted, so it survives a rename or
 * delete); one with no name falls back to its 1-based position.
 */
export function gateTransitionLabel(
  g: Pick<CardGateTransition, "kind" | "column_name" | "sub_column_name" | "to_index" | "cause"> & { reason?: string },
): string {
  const where = gateWhere(g);
  // A stage-settings remap is a system change, not a person moving the card,
  // so it never uses a user-action verb (Jordan reads this in retrospectives).
  if (g.cause === "stage_edited") return `Now in ${where} (column edited)`;
  if (g.kind !== "reopen") return `Moved to ${where}`;
  // The mover's optional reason (#1102), worded as an override's is.
  return g.reason ? `Moved back to ${where}. Reason: ${g.reason}` : `Moved back to ${where}`;
}

function gateWhere(
  g: Pick<CardGateTransition, "column_name" | "sub_column_name" | "to_index">,
): string {
  const sub = g.sub_column_name || `sub-column ${g.to_index + 1}`;
  return g.column_name ? `${sub} in ${g.column_name}` : sub;
}

/**
 * The card sheet's "Last activity" line (#967): who did what, without the
 * time (the caller appends the relative time). A move reads as a verb phrase
 * ("Jordan moved to Review"); an activity uses its History row text.
 */
export function lastActivitySummary(entry: CardTimelineEntry, userDateFormat = "MM/DD/YYYY", people?: PeopleDirectory): string {
  const who = entry.actor ? userDisplayName(entry.actor) : "Someone";
  if (entry.kind === "move") {
    const m = entry.data as unknown as CardMovement;
    const { kind, to } = movementWording(m);
    if (kind === "archived") return `${who} archived it`;
    if (kind === "restored") return `${who} restored it`;
    if (kind === "created") return `${who} created it in ${to}`;
    return `${who} moved to ${kind === "lane" ? m.to_swimlane_name || "another lane" : to}`;
  }
  if (entry.kind === "gate") {
    const g = entry.data as unknown as CardGateTransition;
    // A remap has no actor action: use the system wording, without a name.
    if (g.cause === "stage_edited") return gateTransitionLabel(g);
    const where = gateWhere(g);
    return g.kind === "reopen" ? `${who} moved back to ${where}` : `${who} moved to ${where}`;
  }
  // #2551: the sentence already says who moved the parent, and the row has no
  // actor by design, so "Someone:" in front of it would contradict it.
  if (entry.event_type === "planned_released" && !entry.actor && parentMoveText(entry.data)) {
    return activityLabel(entry.event_type, entry.data, userDateFormat, people);
  }
  return `${who}: ${activityLabel(entry.event_type, entry.data, userDateFormat, people)}`;
}

/** "Internal", "External", or "Uncategorized" for a stored block category ("" or unknown, #3020). */
export function blockCategoryName(value: string | null | undefined): string {
  if (value === "internal") return "Internal";
  if (value === "external") return "External";
  return "Uncategorized";
}
