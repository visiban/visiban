import type { Card, CardActivity, CardDimensionPlan, CustomFieldDefinition, Swimlane } from "../types";
import { userDisplayName } from "../types";
import { formatDateStr, formatRelativeTime } from "./date";
import { dimensionState } from "./dimensionChips";
import type { TrackState } from "./stages";
import { isDimensionField } from "./stages";

/**
 * Pure derivations for the card sheet's Dimensions section (#2617): block
 * state, ordering, default-open set, summary lines, counter thresholds and the
 * readiness text shared with the key fact and the hover peek. "Done" is the
 * only resolution word in the UI; the API's `satisfied` never reaches copy.
 */

export const NEXT_ACTION_MAX = 200;
export const COUNTER_FROM = 160;
/** Announce the counter only at these lengths. */
export const COUNTER_ANNOUNCE = [160, 190, 200] as const;
export const HISTORY_CAP = 5;
/** At this many dimensions the done and not-applicable ones fold behind one button. */
export const FOLD_AT = 12;

/** A "Change value" jump tints the field's row for this long (#2617). */
export const JUMP_TINT_MS = 2000;
/** The tint, keyed on the `data-jump-tint` flag CardDetail sets on the row for {@link JUMP_TINT_MS}. */
export const JUMP_TINT_CLASS = "rounded data-[jump-tint=true]:bg-info/10";

export interface DimensionBlock {
  def: CustomFieldDefinition;
  state: TrackState;
  /** Not applicable because the swimlane says so; the stored value is kept. */
  fromLane: boolean;
  /** No value and no swimlane rule: drawn as "Not set", still counts as open (#2974). */
  notSet?: boolean;
  /** The card's own stored value, `""` when none. */
  value: string;
  plan: CardDimensionPlan | null;
  needsAttention: boolean;
}

export function buildDimensionBlocks(
  card: Pick<Card, "custom_field_values" | "dimension_plans">,
  definitions: CustomFieldDefinition[],
  swimlane: Pick<Swimlane, "not_applicable_field_ids"> | null | undefined,
  today: string,
): DimensionBlock[] {
  const laneNa = new Set(swimlane?.not_applicable_field_ids ?? []);
  return definitions
    .filter((d) => isDimensionField(d))
    .sort((a, b) => a.position - b.position)
    .map((def) => {
      const own = dimensionState(card, def);
      const fromLane = laneNa.has(def.id);
      const state: TrackState = fromLane ? "not_applicable" : own;
      const plan = (card.dimension_plans ?? []).find((p) => p.field_id === def.id) ?? null;
      const value = card.custom_field_values.find((v) => v.field_definition === def.id)?.value ?? "";
      // The lane rule wins: a lane-N/A track never needs attention.
      const needsAttention = state === "open" && !!plan?.target_date && plan.target_date < today;
      return { def, state, fromLane, value, plan, needsAttention, ...(!value && !fromLane ? { notSet: true } : {}) };
    });
}

/** Needs attention, open with a target (soonest first), open without, then done and not applicable. Stable within a group. */
export function sortDimensionBlocks(blocks: DimensionBlock[]): DimensionBlock[] {
  const rank = (b: DimensionBlock) => (b.needsAttention ? 0 : b.state === "open" ? (b.plan?.target_date ? 1 : 2) : 3);
  return blocks
    .map((b, i) => ({ b, i }))
    .sort((x, y) => {
      const r = rank(x.b) - rank(y.b);
      if (r) return r;
      if (rank(x.b) === 1) {
        const c = (x.b.plan?.target_date ?? "").localeCompare(y.b.plan?.target_date ?? "");
        if (c) return c;
      }
      return x.i - y.i;
    })
    .map((x) => x.b);
}

/** Open and needs-attention blocks start expanded; with many dimensions only the first needs-attention one does. */
export function defaultOpenIds(sorted: DimensionBlock[]): Set<number> {
  if (sorted.length >= FOLD_AT) {
    const first = sorted.find((b) => b.needsAttention);
    return new Set(first ? [first.def.id] : []);
  }
  return new Set(sorted.filter((b) => b.needsAttention || (b.state === "open" && !b.fromLane)).map((b) => b.def.id));
}

export interface Readiness {
  done: number;
  /** Not-applicable dimensions are left out. */
  total: number;
  notApplicable: number;
  attention: number;
}

export function readiness(blocks: Pick<DimensionBlock, "state" | "needsAttention">[]): Readiness {
  const notApplicable = blocks.filter((b) => b.state === "not_applicable").length;
  return {
    done: blocks.filter((b) => b.state === "done").length,
    total: blocks.length - notApplicable,
    notApplicable,
    attention: blocks.filter((b) => b.needsAttention).length,
  };
}

const attentionWords = (n: number) => (n === 1 ? "1 needs attention" : `${n} need attention`);

/** Section summary: "2 of 4 done · 1 needs attention · 1 not applicable". */
export function sectionSummary(r: Readiness): string {
  const parts: string[] = [];
  parts.push(r.total === 0 ? "None applicable" : `${r.done} of ${r.total} done`);
  if (r.attention > 0) parts.push(attentionWords(r.attention));
  if (r.notApplicable > 0) parts.push(`${r.notApplicable} not applicable`);
  return parts.join(" · ");
}

/** The peek's and key fact's count line: "2 of 4 done · 1 needs attention". */
export function readinessLine(r: Readiness): string {
  if (r.total === 0) return "not applicable";
  return `${r.done} of ${r.total} done${r.attention > 0 ? ` · ${attentionWords(r.attention)}` : ""}`;
}

export type ReadinessTone = "warning" | "neutral" | "success" | "quiet";

export interface ReadinessFact {
  text: string;
  label: string;
  tone: ReadinessTone;
}

/** The key-fact table of #2617: every case, never a guessed count while loading or on error. */
export function readinessFact(r: Readiness | null, status: "ready" | "loading" | "error" = "ready"): ReadinessFact {
  if (status === "loading") return { text: "Checks", label: "Checks, loading. Jump to Checks", tone: "neutral" };
  if (status === "error" || !r) return { text: "Checks unavailable", label: "Checks unavailable. Jump to Checks", tone: "neutral" };
  if (r.total === 0) return { text: "Checks: not applicable", label: "Checks: not applicable. Jump to Checks", tone: "quiet" };
  const line = readinessLine(r);
  const tone: ReadinessTone = r.attention > 0 ? "warning" : r.done === r.total ? "success" : "neutral";
  return {
    text: `Checks: ${line}`,
    label: `Checks: ${r.done} of ${r.total} done${r.attention > 0 ? `, ${attentionWords(r.attention)}` : ""}. Jump to Checks`,
    tone,
  };
}

/** `"Nov 20"` from `YYYY-MM-DD` without a Date (no timezone shift). */
export function shortDate(date: string): string {
  const m = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(date.slice(5, 7)) - 1];
  return m ? `${m} ${Number(date.slice(8, 10))}` : date;
}

export function attentionLine(plan: CardDimensionPlan | null): string {
  return `Needs attention: open and the target date, ${plan?.target_date ? shortDate(plan.target_date) : ""}, has passed`;
}

/** "Owner Priya Raman · No next action · No target date" (always three parts). */
export function collapsedSummary(block: DimensionBlock, dateFormat = "MM/DD/YYYY"): string {
  const p = block.plan;
  const owner = p?.owner ? userDisplayName(p.owner) : null;
  const next = p?.next_action ? p.next_action : "No next action";
  const target = p?.target_date ? `Target ${formatDateStr(p.target_date, dateFormat)}` : "No target date";
  if (block.fromLane && p) {
    return `Plan kept: ${owner ?? "Unassigned"} · ${p.next_action || "No next action"} · ${target}`;
  }
  return `${owner ? `Owner ${owner}` : "Unassigned"} · ${next} · ${target}`;
}

/** The counter shows from 160; it reads "limit reached" at the limit. Null below the threshold. */
export function counterText(len: number): { text: string; atLimit: boolean } | null {
  if (len < COUNTER_FROM) return null;
  return len >= NEXT_ACTION_MAX
    ? { text: `${NEXT_ACTION_MAX} / ${NEXT_ACTION_MAX}, limit reached`, atLimit: true }
    : { text: `${len} / ${NEXT_ACTION_MAX}`, atLimit: false };
}

/**
 * The announce threshold a length has reached (160, 190 or 200), or 0 below the first. A live region fed this band
 * announces when a threshold is crossed, even when typing or pasting jumps over the exact number (#1924).
 */
export function counterAnnounceBand(len: number): number {
  return [...(COUNTER_ANNOUNCE as readonly number[])].sort((a, b) => b - a).find((t) => len >= t) ?? 0;
}

export function shouldAnnounceCounter(len: number): boolean {
  return (COUNTER_ANNOUNCE as readonly number[]).includes(len);
}

function newestFirst(a: CardActivity, b: CardActivity): number {
  return b.created_at.localeCompare(a.created_at) || b.id - a.id;
}

/** Value changes of one dimension, newest first. Plan edits are never included. */
export function valueChanges(activities: CardActivity[], fieldName: string): CardActivity[] {
  return activities.filter((a) => a.event_type === "custom_field_changed" && a.item_text === fieldName).sort(newestFirst);
}

/** The newest plan edit of one dimension, for "Plan updated by {person}, {date}". */
export function lastPlanEdit(activities: CardActivity[], fieldName: string): CardActivity | null {
  return (
    activities
      .filter((a) => a.item_text === fieldName && /^dimension_(owner|next_action|target_date)_changed$/.test(a.event_type))
      .sort(newestFirst)[0] ?? null
  );
}

/**
 * The plan edit behind a plan version, when the activity rows have caught up with it: the newest plan edit
 * written within a few seconds of `updatedAt` (both stamps come from the same save). Null otherwise, so a
 * notice never names the wrong person.
 */
export function planEditFor(activities: CardActivity[], fieldName: string, updatedAt: string | undefined): CardActivity | null {
  const edit = lastPlanEdit(activities, fieldName);
  if (!edit || !updatedAt) return null;
  return Math.abs(Date.parse(edit.created_at) - Date.parse(updatedAt)) <= 5000 ? edit : null;
}

/** "just now", "1 min ago", "12 min ago", then "3h ago" and older forms from `formatRelativeTime`. */
export function changedAgo(iso: string, nowMs: number = Date.now()): string {
  const minutes = Math.floor((nowMs - Date.parse(iso)) / 60_000);
  if (!(minutes >= 1)) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  return formatRelativeTime(iso, nowMs);
}

export function activityDate(iso: string, dateFormat = "MM/DD/YYYY"): string {
  return formatDateStr(iso.slice(0, 10), dateFormat);
}

/** "{old} to {new} · {person}"; a blank side reads "none". */
export function valueChangeText(a: CardActivity): string {
  const who = a.actor ? userDisplayName(a.actor) : "Someone";
  return `${a.from_value || "none"} to ${a.to_value || "none"} · ${who}`;
}

export interface PeekDimensions {
  /** "2 of 4 done · 1 needs attention", or "not applicable" when every dimension is. */
  summary: string;
  /** At most two lines naming what needs attention. */
  attention: string[];
  /** Open dimensions not named above, for "and N more open". */
  moreOpen: number;
}

/** The hover peek's Dimensions row (#2617), shared by the popover and the phone sheet. Null when the board has none. */
export function peekDimensions(
  card: Pick<Card, "custom_field_values" | "dimension_plans">,
  definitions: CustomFieldDefinition[],
  laneNotApplicableIds: number[] | undefined,
  today: string,
): PeekDimensions | null {
  const blocks = sortDimensionBlocks(buildDimensionBlocks(card, definitions, { not_applicable_field_ids: laneNotApplicableIds }, today));
  if (blocks.length === 0) return null;
  const needing = blocks.filter((b) => b.needsAttention);
  const named = needing.slice(0, 2);
  const open = blocks.filter((b) => b.state === "open");
  return {
    summary: readinessLine(readiness(blocks)),
    attention: named.map((b) => {
      const owner = b.plan?.owner ? userDisplayName(b.plan.owner) : "Unassigned";
      return `${b.def.name}: open, target ${shortDate(b.plan!.target_date!)} passed, ${owner}`;
    }),
    moreOpen: open.length - named.length,
  };
}
