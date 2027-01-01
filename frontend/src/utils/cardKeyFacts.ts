/**
 * The card detail sheet's key-facts row (#1916), as data.
 *
 * Each fact is one entry in an ordered list, so a later fact (the Readiness
 * fact of #1922 goes between due/urgency and the pinned fields) is one more
 * entry and not a change to the renderer. A fact that does not apply to this
 * card is never produced: the row reserves no space for it.
 *
 * Pure on purpose: no React, no clock except through `formatDueDate`, which
 * already owns "today in the user's timezone".
 */
import type { BoardFull, Card, CustomFieldDefinition } from "../types";
import { isOverdue } from "./cardUrgency";
import { userDisplayName } from "../types";
import { buildPeople } from "./people";
import { chipValueText, formatCustomFieldValue, isValidForType, thresholdLevel, thresholdPhrase } from "./customFieldValue";
import type { ThresholdLevel } from "./customFieldValue";
import type { ThresholdDirection } from "../types";
import { formatDueDate } from "./date";
import { activeDueDate } from "./plannedFields";
import { cardSubColumnIndex, isGatedStage, isPinnedValueField, stageSubColumns } from "./stages";
import { FACT_JUMP, buildDimensionBlocks, readiness, readinessFact } from "./dimensionPanel";
import { todayInTimezone } from "./date";
import { resolveCardSections } from "../components/Board/cardSections";
import { instanceTimezone } from "./instanceTimezone";

/** What a fact jumps to. A `field:<id>` target is a pinned custom field's row. */
export type KeyFactTarget = "move" | "assignee" | "due" | "weight" | "priority" | "dimensions" | "relations" | `field:${number}`;

export interface KeyFact {
  /** Stable React key and test handle. */
  key: string;
  target: KeyFactTarget;
  /** Leading decorative glyph, `aria-hidden`; never the only carrier of meaning. */
  glyph?: string;
  /** A status mark drawn as SVG (#2932) instead of a text glyph: warning or check. */
  icon?: "warning" | "check" | "chevron-right";
  /** Visible value text. */
  text: string;
  /** Accessible name: starts with the visible text (label-in-name), ends "Go to <field>". */
  label: string;
  /** The name without the "Go to" tail, for a chip that cannot be activated. */
  staticLabel: string;
  /** Full value for a tooltip when the visible text is truncated. */
  title?: string;
  /** Text tone for urgency (on-tint tokens); default neutral. #1922 may add a tone when it adds Readiness. */
  tone?: "danger" | "warning" | "success" | "quiet";
  /** Assignee facts show a small avatar. */
  avatarUser?: Card["assignee"];
  /**
   * A pinned number/date field past its warning or alert value (#1122): the
   * renderer draws the same `ThresholdMark` as the card-face chip. The words
   * are already in `label`, `staticLabel` and `title`.
   */
  threshold?: { level: Exclude<ThresholdLevel, "none">; direction: ThresholdDirection };
  /**
   * #2905: an editor's "nothing here yet" button (dashed). `assign-me` and `set-weight` run an action in the sheet;
   * `add-due` only jumps to the field. A viewer's empty fact is a plain "Not set" and has no `empty`.
   */
  empty?: "assign-me" | "add-due" | "set-weight";
}

export interface KeyFactsInput {
  card: Card;
  board: BoardFull;
  userTimezone: string;
  userDateFormat: string;
  /** "Now" for date thresholds; injectable for tests. */
  now?: Date;
  /** #3198: the Review ▾ button stands for the column, so a viewer who can move leaves it out. */
  omitColumn?: boolean;
  /**
   * #2905: how an unset owner, due date or weight reads. `editor` gives dashed set buttons, `viewer` a plain
   * "Not set"; omitted produces no fact for an unset value (the row never reserves space for what does not apply).
   */
  emptyFor?: "editor" | "viewer";
  /** #2905: whether "Assign to me" may be offered (the viewer is an assignable member). */
  canAssignToMe?: boolean;
  /** #2905: an enforced weight limit exists (`hasActiveWeightLimit`); the Weight fact is produced only then. */
  weightLimitActive?: boolean;
}

const PRIORITY_NAMES: Record<Card["priority"], string> = { low: "Low", medium: "Medium", high: "High", urgent: "Urgent" };

/** A card's weight of 1 is the default, and the card face treats it as unset (CardItem shows weight above 1). */
export function weightIsUnset(card: Pick<Card, "weight">): boolean {
  return !(card.weight > 1);
}

/**
 * The weight most cards on the board carry, for the "Suggested n" chip. Only weights above the default count, so the
 * default does not win by being untouched; null when no card has chosen one. Ties go to the smaller weight.
 */
export function suggestedWeight(cards: Pick<Card, "weight" | "archived_at">[]): number | null {
  const counts = new Map<number, number>();
  for (const c of cards) if (!c.archived_at && c.weight > 1) counts.set(c.weight, (counts.get(c.weight) ?? 0) + 1);
  let best: number | null = null;
  for (const [w, n] of counts) if (best === null || n > counts.get(best)! || (n === counts.get(best) && w < best)) best = w;
  return best;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "November 20" from `YYYY-MM-DD`, without a Date (no timezone shift). */
function longDate(date: string): string {
  const [y, m, d] = date.split("-");
  const month = MONTHS[Number(m) - 1];
  return month && d ? `${month} ${Number(d)}, ${y}` : date;
}

function firstName(user: NonNullable<Card["assignee"]>): string {
  const name = userDisplayName(user);
  return name.split(/\s+/)[0] || name;
}

export function buildKeyFacts({ card, board, userTimezone, userDateFormat, now = new Date(), omitColumn = false, emptyFor, canAssignToMe = false, weightLimitActive = false }: KeyFactsInput): KeyFact[] {
  const facts: KeyFact[] = [];

  // Column: always shown. The swimlane is appended only when it disambiguates.
  const column = board.columns.find((c) => c.id === card.column);
  const swimlane = board.swimlanes.find((s) => s.id === card.swimlane);
  if (column && !omitColumn) {
    const withLane = board.swimlanes.length > 1 && !!swimlane;
    // #3082: a split stage names the sub-column the card is in.
    const sub = isGatedStage(column) ? stageSubColumns(column)[cardSubColumnIndex(card, column)] : undefined;
    const stage = sub ? `${column.name} · ${sub.name}` : column.name;
    const text = withLane ? `${stage} · ${swimlane.name}` : stage;
    const what = withLane
      ? sub ? "column, sub-column and swimlane" : "column and swimlane"
      : sub ? "column and sub-column" : "column";
    facts.push({
      key: "column",
      target: "move",
      icon: "chevron-right",
      text,
      label: `${text}, ${what}. Go to Move`,
      staticLabel: `${text}, ${what}`,
    });
  }

  if (card.assignee) {
    facts.push({
      key: "assignee",
      target: "assignee",
      text: firstName(card.assignee),
      label: `Assignee: ${userDisplayName(card.assignee)}. Go to Assignee`,
      staticLabel: `Assignee: ${userDisplayName(card.assignee)}`,
      title: userDisplayName(card.assignee),
      avatarUser: card.assignee,
    });
  }

  const sections = resolveCardSections(board.card_sections);
  if (!card.assignee && emptyFor === "editor" && canAssignToMe) {
    facts.push({ key: "assignee", target: "assignee", text: "Assign to me", label: "Assign to me", staticLabel: "Assign to me", empty: "assign-me" });
  } else if (!card.assignee && emptyFor) {
    facts.push({ key: "assignee", target: "assignee", text: "Owner not set", label: "Owner not set. Go to Assignee", staticLabel: "Owner not set", tone: "quiet" });
  }
  if (!sections.relations && card.blocker_count > 0) {
    // #2891: Relations off hides the relation list, never the signal. A card
    // blocked by another card still says Blocked (from `blocker_count`), with
    // nothing to jump to (CardDetail makes "relations" inert while hidden).
    const by = `Blocked by ${card.blocker_count} ${card.blocker_count === 1 ? "card" : "cards"}`;
    facts.push({ key: "blocked", target: "relations", text: "Blocked", label: by, staticLabel: by, title: by, tone: "danger" });
  }
  if (card.due_date && !sections.due_date) {
    // #2891: Due date off hides the date, never the signal. An overdue card
    // still says so (from the stored date), with no date and nothing to jump to
    // (CardDetail makes the "due" target inert while the section is hidden).
    if (isOverdue(activeDueDate(card), !!column?.is_done || !!card.archived_at, now.getTime())) {
      facts.push({ key: "due", target: "due", glyph: "⚑", text: "Overdue", label: "Overdue", staticLabel: "Overdue", tone: "danger" });
    }
  } else if (card.due_date) {
    const info = formatDueDate(card.due_date, userTimezone, userDateFormat);
    // The one overdue rule (#2313): instance time zone, open cards only. The label
    // above stays in the user's zone (#871).
    const overdue = isOverdue(activeDueDate(card), !!column?.is_done || !!card.archived_at, now.getTime());
    facts.push({
      key: "due",
      target: "due",
      glyph: overdue ? "⚑" : undefined,
      text: info.label,
      label: `${info.label}${overdue ? ", overdue" : ""}, ${longDate(card.due_date)}. Go to Due date`,
      staticLabel: `${info.label}${overdue ? ", overdue" : ""}, ${longDate(card.due_date)}`,
      tone: overdue ? "danger" : undefined,
    });
  }

  if (!card.due_date && emptyFor && sections.due_date) {
    if (emptyFor === "editor") facts.push({ key: "due", target: "due", text: "Add due date", label: "Add due date", staticLabel: "Add due date", empty: "add-due" });
    else facts.push({ key: "due", target: "due", text: "Due date not set", label: "Due date not set. Go to Due date", staticLabel: "Due date not set", tone: "quiet" });
  }

  // Weight (#2905): only while an enforced weight limit uses it, and only if the board's Weight switch is on.
  if (weightLimitActive && sections.weight) {
    if (!weightIsUnset(card)) {
      facts.push({ key: "weight", target: "weight", text: `Weight ${card.weight}`, label: `Weight: ${card.weight}. Go to Weight`, staticLabel: `Weight: ${card.weight}` });
    } else if (emptyFor === "editor") {
      facts.push({ key: "weight", target: "weight", text: "Set weight", label: "Set weight", staticLabel: "Set weight", empty: "set-weight" });
    } else if (emptyFor === "viewer") {
      facts.push({ key: "weight", target: "weight", text: "Weight not set", label: "Weight not set. Go to Weight", staticLabel: "Weight not set", tone: "quiet" });
    }
  }

  // Priority (#2905): every card has one and Medium is the default, so only a chosen priority is a fact; the
  // row never spends space on the value nobody picked.
  if (sections.priority && card.priority !== "medium") {
    const name = PRIORITY_NAMES[card.priority] ?? card.priority;
    facts.push({
      key: "priority",
      target: "priority",
      text: `Priority ${name}`,
      label: `Priority: ${name}. Go to Priority`,
      staticLabel: `Priority: ${name}`,
      tone: card.priority === "urgent" ? "danger" : card.priority === "high" ? "warning" : undefined,
    });
  }

  // Readiness (#2617): only on a board with dimension fields; the plans ride the
  // card, so there is no loading or error case here (the table's other rows are
  // produced by `readinessFact` for a host that reads them separately).
  // #2891: with Dimensions off the sheet has no section to jump to, so no fact.
  if (sections.dimensions && board.custom_field_definitions.some((d) => d.is_dimension === true)) {
    const blocks = buildDimensionBlocks(card, board.custom_field_definitions, swimlane, todayInTimezone(instanceTimezone(), now));
    const fact = readinessFact(readiness(blocks));
    facts.push({
      key: "readiness",
      target: "dimensions",
      icon: fact.tone === "warning" ? "warning" : fact.tone === "success" ? "check" : undefined,
      text: fact.text,
      label: fact.label,
      staticLabel: fact.label.replace(FACT_JUMP, ""),
      tone: fact.tone === "neutral" ? undefined : fact.tone,
    });
  }

  // Board-specific facts (deal value, stage) come only from pinned fields that
  // have a value, within the pin cap the board already enforces. Pinned
  // dimensions are state chips, never raw-value facts (#1922).
  const pinned = [...board.custom_field_definitions]
    .filter((d: CustomFieldDefinition) => isPinnedValueField(d))
    .sort((a, b) => a.position - b.position);
  for (const def of pinned) {
    const entry = card.custom_field_values.find((v) => v.field_definition === def.id);
    if (!entry || entry.value === "") continue;
    const shown = isValidForType(def, entry.value) ? formatCustomFieldValue(def, entry.value, userDateFormat, buildPeople(board.members)) : entry.value;
    const shortValue = chipValueText(def, shown, 16);
    const visible = `${def.name} ${shortValue}`;
    // Same level and words as the card-face chip (#1122), so a threshold reads
    // the same on the board and in the sheet.
    const level = thresholdLevel(def, entry.value, now, userTimezone);
    const phrase = thresholdPhrase(def, level);
    const words = phrase ? `, ${phrase}` : "";
    facts.push({
      key: `field-${def.id}`,
      target: `field:${def.id}`,
      text: visible,
      label: `${visible}${words}${shown === shortValue ? "" : `, full value ${shown}`}. Go to ${def.name}`,
      staticLabel: `${def.name}: ${shown}${words}`,
      title: phrase ? `${def.name}: ${shown} (${phrase})` : `${def.name}: ${shown}`,
      ...(level !== "none" && def.threshold_direction
        ? { threshold: { level, direction: def.threshold_direction } }
        : {}),
    });
  }

  return facts;
}
