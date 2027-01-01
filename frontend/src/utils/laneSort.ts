/**
 * Lane sort (#2698): a per-viewer view of the swimlanes, never a mutation.
 *
 * Everything here is pure. Applying a sort only reorders what this viewer
 * renders; `Swimlane.position` changes only through manual reorder or the
 * explicit "Save as board order" action (#2699). The sort lives in the board
 * URL (#2318 conventions: replace, defaults never written, unknown values
 * ignored), never in browser storage. My view (#2705) saves the same rule on
 * the server for one user; `useLaneSort` decides which of the two applies.
 */
import type { Card, Column, ComputedValueDefinition, ComputedValueResult, CustomFieldDefinition, HealthStatus, Swimlane, SwimlaneCustomFieldDefinition } from "../types";
import { activeWipLimit } from "./wipLimit";
import { healthLabel } from "../constants/healthStatus";
import { formatCustomFieldValue, parseMultiSelect } from "./customFieldValue";
import { personName, type PeopleDirectory } from "./people";
import { laneUsage } from "./placementLimits";
import { compareExact, formatGroupedExact, negateExact, parseExact, parseFiniteExact, sumExact, toPlainExact, type Exact } from "./exactNumber";

/** `name`, `health`, `card_count`, `wip`, `f:<lane field id>`, `sum:<card number field id>`. */
export type LaneSortKey = string;

export interface LaneSort {
  key: LaneSortKey;
  /** false = the field type's default (first-listed) direction. */
  reverse: boolean;
  /** Tie-breaker, in its own default direction (no direction control). */
  thenBy: LaneSortKey | null;
  /** Lanes with no value: last (default, in both directions) or first. */
  emptyFirst: boolean;
  /** Pinned lane ids; they ignore the sort and keep board order among themselves. */
  pins: number[];
  /** #2700 — "Keep sorted as things change", on by default. */
  keepSorted: boolean;
}

export const LANE_SORT_PARAMS = {
  key: "lsort",
  dir: "lsort_dir",
  thenBy: "lsort_then",
  empty: "lsort_empty",
  pins: "lsort_pins",
  keep: "lsort_keep",
} as const;

const KEY_RE = /^(name|health|card_count|wip|f:\d{1,10}|sum:\d{1,10})$/;
const MAX_PINS = 200;

/** Parse the sort from the URL. Unknown or malformed values are ignored, never an error. */
export function parseLaneSortParams(params: URLSearchParams): LaneSort | null {
  const key = params.get(LANE_SORT_PARAMS.key);
  if (!key || !KEY_RE.test(key)) return null;
  const thenRaw = params.get(LANE_SORT_PARAMS.thenBy);
  const thenBy = thenRaw && KEY_RE.test(thenRaw) && thenRaw !== key ? thenRaw : null;
  const pins = [...new Set((params.get(LANE_SORT_PARAMS.pins) ?? "")
    .split(",")
    .filter((s) => /^\d{1,10}$/.test(s))
    .map(Number))].slice(0, MAX_PINS);
  return {
    key,
    reverse: params.get(LANE_SORT_PARAMS.dir) === "r",
    thenBy,
    emptyFirst: params.get(LANE_SORT_PARAMS.empty) === "first",
    pins,
    keepSorted: params.get(LANE_SORT_PARAMS.keep) !== "0",
  };
}

/** Write the sort into `params` (mutates and returns it). Defaults are never written. */
export function writeLaneSortParams(params: URLSearchParams, sort: LaneSort | null): URLSearchParams {
  for (const p of Object.values(LANE_SORT_PARAMS)) params.delete(p);
  if (!sort) return params;
  params.set(LANE_SORT_PARAMS.key, sort.key);
  if (sort.reverse) params.set(LANE_SORT_PARAMS.dir, "r");
  if (sort.thenBy) params.set(LANE_SORT_PARAMS.thenBy, sort.thenBy);
  if (sort.emptyFirst) params.set(LANE_SORT_PARAMS.empty, "first");
  if (sort.pins.length) params.set(LANE_SORT_PARAMS.pins, sort.pins.join(","));
  if (!sort.keepSorted) params.set(LANE_SORT_PARAMS.keep, "0");
  return params;
}

export function newLaneSort(key: LaneSortKey): LaneSort {
  return { key, reverse: false, thenBy: null, emptyFirst: false, pins: [], keepSorted: true };
}

type Kind = "text" | "number" | "date" | "dropdown" | "multi_select" | "checkbox" | "person" | "health" | "count" | "wip" | "sum";

export interface LaneSortOption {
  key: LaneSortKey;
  label: string;
  group: "Lane" | "Custom fields" | "Computed";
  kind: Kind;
  /** [default direction, reverse direction] labels, as the popover shows them. */
  directions: [string, string];
  /** Name and Card count always have a value: the "Lanes with no value" control is hidden. */
  alwaysHasValue: boolean;
  /** For dropdown / multi-select: the option order. */
  choices?: string[];
  /**
   * An admin-only lane field (#2886). A saved board order sorted by one records no field
   * name: Activity shows "sorted by a field".
   */
  adminOnly?: boolean;
}

const TEXT_DIRS: [string, string] = ["A → Z", "Z → A"];

function directionsFor(kind: Kind, choices: string[]): [string, string] {
  switch (kind) {
    case "text": case "person": return TEXT_DIRS;
    case "number": return ["Highest first", "Lowest first"];
    case "date": return ["Newest first", "Oldest first"];
    case "dropdown": {
      const first = choices[0] ?? "";
      const last = choices[choices.length - 1] ?? "";
      return [`${first} → ${last}`, `${last} → ${first}`];
    }
    case "multi_select": return ["Option order", "Reverse option order"];
    case "checkbox": return ["Checked first", "Unchecked first"];
    case "health": return ["Off track → On track", "On track → Off track"];
    case "count": return ["Most first", "Fewest first"];
    case "wip": return ["Fullest first", "Emptiest first"];
    case "sum": return ["Highest first", "Lowest first"];
  }
}

function kindForLaneField(t: string): Kind {
  if (t === "number" || t === "date" || t === "dropdown" || t === "multi_select" || t === "checkbox" || t === "person") return t;
  // text, url and any type a newer server sends: sort as text.
  return "text";
}

/**
 * Every key this viewer may sort by. A lane field this viewer cannot read
 * (admin-only, for a member) is left out: its values are absent from the
 * payload, so sorting by it would silently sort by nothing.
 */
export function laneSortOptions(
  laneFields: readonly SwimlaneCustomFieldDefinition[],
  cardFields: readonly CustomFieldDefinition[],
  isAdmin: boolean,
): LaneSortOption[] {
  const opt = (key: string, label: string, group: LaneSortOption["group"], kind: Kind, alwaysHasValue: boolean, choices: string[] = []): LaneSortOption => ({
    key, label, group, kind, alwaysHasValue, directions: directionsFor(kind, choices), ...(choices.length ? { choices } : {}),
  });
  return [
    opt("name", "Name", "Lane", "text", true),
    opt("health", "Health", "Lane", "health", false),
    ...laneFields
      .filter((f) => isAdmin || !f.is_admin_only)
      .map((f) => {
        const o = opt(`f:${f.id}`, f.name, "Custom fields", kindForLaneField(f.field_type), false, f.choices ?? []);
        return f.is_admin_only ? { ...o, adminOnly: true } : o;
      }),
    opt("card_count", "Card count", "Computed", "count", true),
    opt("wip", "WIP usage", "Computed", "wip", false),
    ...cardFields
      .filter((f) => f.field_type === "number")
      .map((f) => opt(`sum:${f.id}`, `Sum of ${f.name}`, "Computed", "sum", false)),
  ];
}

/** What the sort can see of the board. `shownCardIds` null = no card filter. */
export interface LaneSortContext {
  cards: readonly Card[];
  columns: readonly Column[];
  shownCardIds: ReadonlySet<number> | null;
  /**
   * The server's number for a sort key a swimlane value draws (#3225): sort key to lane id to value
   * (null = a dash). Absent until a read for the current filter lands, so the shown cards stand in; a failed
   * re-read keeps the last good numbers (#3508).
   */
  serverValues?: ReadonlyMap<string, ReadonlyMap<number, number | null>>;
  /** Sort keys whose server number comes from a whole-lane value, so it is not "of shown" under a card filter. */
  serverWholeLane?: ReadonlySet<string>;
  /** #1392 — a person field sorts by the shown name. */
  people?: PeopleDirectory;
}

/** The sort key a swimlane value's number answers: a Card count or a Sum of one number field. */
export function computedValueSortKey(def: Pick<ComputedValueDefinition, "aggregate" | "field">): string | null {
  if (def.aggregate === "sum" && def.field !== null) return `sum:${def.field}`;
  if (def.aggregate === "count" && def.field === null) return "card_count";
  return null;
}

/**
 * The server numbers the band draws, by sort key (#3225), so a sorted order never disagrees with the
 * band for a whole-lane, scoped or not-loaded-cards value. When several values answer one key the
 * first in band order wins (the one the band lists first). Null while results load.
 */
export function serverLaneSortValues(
  definitions: readonly ComputedValueDefinition[],
  results: ReadonlyMap<number, ComputedValueResult> | null,
): ReadonlyMap<string, ReadonlyMap<number, number | null>> | undefined {
  if (!results) return undefined;
  const out = new Map<string, ReadonlyMap<number, number | null>>();
  const claimed = new Set<string>();
  for (const def of definitions) {
    const key = computedValueSortKey(def);
    if (key === null || claimed.has(key)) continue;
    // The first definition in band order claims the key even with no result yet (just edited): the band
    // shows its placeholder, so the sort falls back to the cards and never takes a later definition.
    claimed.add(key);
    const result = results.get(def.id);
    if (!result) continue;
    out.set(key, new Map(result.lanes.map((l) => [l.swimlane_id, l.value])));
  }
  return out;
}

/** Sort keys whose claiming (first in band order) definition is whole-lane: its number ignores a card filter. */
export function wholeLaneSortKeys(definitions: readonly ComputedValueDefinition[]): ReadonlySet<string> {
  const claimed = new Set<string>();
  const whole = new Set<string>();
  for (const def of definitions) {
    const key = computedValueSortKey(def);
    if (key === null || claimed.has(key)) continue;
    claimed.add(key);
    if (def.filter_mode === "whole_lane") whole.add(key);
  }
  return whole;
}

/**
 * A comparable value, ordered ascending in the option's default direction;
 * null = no value. A Sum ranks as an exact decimal (#3016), so two sums past
 * 2^53 that differ in the last digit never tie.
 */
type Rank = number | string | Exact | null;

const HEALTH_RANK: Record<HealthStatus, number> = { off_track: 0, at_risk: 1, on_track: 2 };

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function cardsInLane(lane: Swimlane, ctx: LaneSortContext): Card[] {
  return ctx.cards.filter((c) => c.swimlane === lane.id && !c.archived_at && (ctx.shownCardIds === null || ctx.shownCardIds.has(c.id)));
}

function laneFieldRaw(lane: Swimlane, fieldId: number): string | null {
  const v = lane.custom_field_values?.find((x) => x.field_definition === fieldId)?.value;
  return v === undefined || v === null || v === "" ? null : v;
}

/**
 * The raw sort value of `lane` for `opt`, before direction is applied.
 * Card count and Sum read the shown cards while a card filter is on (owner
 * decision 2026-11-27), so the order always matches the totals on the band;
 * WIP usage always reads the whole lane, as the band's WIP line does.
 * Sum is the exact decimal sum as plain text (`"9007199254740994"`), never a
 * float (#3016).
 */
export function laneSortValue(lane: Swimlane, opt: LaneSortOption, ctx: LaneSortContext): number | string | null {
  // The band's own number wins (#3225); a lane the read does not list yet (just created) uses the shown cards.
  const server = opt.kind === "count" || opt.kind === "sum" ? ctx.serverValues?.get(opt.key)?.get(lane.id) : undefined;
  if (server !== undefined) return server === null ? null : opt.kind === "sum" ? String(server) : server;
  switch (opt.kind) {
    case "health": return lane.effective_health_status ?? null;
    case "count": return cardsInLane(lane, ctx).length;
    case "wip": {
      const limit = activeWipLimit(lane.wip_limit);
      if (limit === null) return null;
      return laneUsage(lane, ctx.columns as Column[], ctx.cards as Card[]).count / limit;
    }
    case "sum": {
      const fieldId = Number(opt.key.slice(4));
      // Exact decimal sum with the roll-up's strict parsing and no magnitude
      // bound (#3016), as plain text so digits past 2^53 survive.
      const values: Exact[] = [];
      for (const c of cardsInLane(lane, ctx)) {
        const exact = parseFiniteExact(c.custom_field_values?.find((v) => v.field_definition === fieldId)?.value ?? "");
        if (exact) values.push(exact);
      }
      const sum = sumExact(values);
      return sum ? toPlainExact(sum) : null;
    }
    default:
      if (opt.key === "name") return lane.name;
      return laneFieldRaw(lane, Number(opt.key.slice(2)));
  }
}

function rankOf(lane: Swimlane, opt: LaneSortOption, ctx: LaneSortContext): Rank {
  const v = laneSortValue(lane, opt, ctx);
  if (v === null) return null;
  switch (opt.kind) {
    case "text": return String(v);
    case "person": return personName(ctx.people, String(v));
    case "health": return HEALTH_RANK[v as HealthStatus] ?? null;
    // Biggest on top by default: negate so ascending puts it first.
    case "count": case "wip": return -(v as number);
    case "sum": { const e = parseExact(String(v)); return e ? negateExact(e) : null; }
    case "number": { const n = Number(v); return Number.isFinite(n) ? -n : null; }
    case "date": { const t = Date.parse(String(v)); return Number.isFinite(t) ? -t : null; }
    case "checkbox": return v === "true" ? 0 : v === "false" ? 1 : null;
    case "dropdown": { const i = (opt.choices ?? []).indexOf(String(v)); return i < 0 ? null : i; }
    case "multi_select": {
      // The lane's first selected option in option order.
      const idx = parseMultiSelect(String(v)).map((s) => (opt.choices ?? []).indexOf(s)).filter((i) => i >= 0);
      return idx.length ? Math.min(...idx) : null;
    }
  }
}

function cmpRank(a: Rank, b: Rank): number {
  if (typeof a === "string" && typeof b === "string") return collator.compare(a, b);
  if (typeof a === "object" && typeof b === "object" && a !== null && b !== null) return compareExact(a, b);
  return (a as number) - (b as number);
}

export interface LaneSortResult {
  /** Every lane, in this viewer's order (hidden lanes keep their sorted place). */
  ordered: Swimlane[];
  /** Lane ids with no value for the main key (an empty set when the key always has one). */
  noValueIds: Set<number>;
  /** True when the key is valid but no lane has a value for it yet. */
  noValuesYet: boolean;
}

/**
 * Order `lanes` (already in board order) by `sort`. Pinned lanes first, in
 * board order; then, with "no value: First", the no-value group (never above
 * the pins, owner decision 2026-11-27); then the sorted lanes; then, by
 * default, the no-value group. Ties fall to the tie-breaker in its default
 * direction, then to board order, so the result is stable.
 */
export function sortLanes(lanes: readonly Swimlane[], sort: LaneSort, options: readonly LaneSortOption[], ctx: LaneSortContext): LaneSortResult {
  const main = options.find((o) => o.key === sort.key);
  if (!main) return { ordered: [...lanes], noValueIds: new Set(), noValuesYet: false };
  const thenBy = sort.thenBy ? options.find((o) => o.key === sort.thenBy) ?? null : null;
  const boardIndex = new Map(lanes.map((l, i) => [l.id, i]));
  const pinSet = new Set(sort.pins);
  const pinned = lanes.filter((l) => pinSet.has(l.id));
  const rest = lanes.filter((l) => !pinSet.has(l.id));
  const ranks = new Map(lanes.map((l) => [l.id, rankOf(l, main, ctx)]));
  const thenRanks = thenBy ? new Map(lanes.map((l) => [l.id, rankOf(l, thenBy, ctx)])) : null;
  const noValueIds = new Set(lanes.filter((l) => ranks.get(l.id) === null).map((l) => l.id));
  const withValue = rest.filter((l) => !noValueIds.has(l.id));
  const empty = rest.filter((l) => noValueIds.has(l.id));
  const sign = sort.reverse ? -1 : 1;
  withValue.sort((a, b) => {
    const primary = sign * cmpRank(ranks.get(a.id)!, ranks.get(b.id)!);
    if (primary) return primary;
    if (thenRanks) {
      const ta = thenRanks.get(a.id)!;
      const tb = thenRanks.get(b.id)!;
      if (ta !== null && tb === null) return -1;
      if (ta === null && tb !== null) return 1;
      if (ta !== null && tb !== null) { const t = cmpRank(ta, tb); if (t) return t; }
    }
    return boardIndex.get(a.id)! - boardIndex.get(b.id)!;
  });
  const ordered = sort.emptyFirst ? [...pinned, ...empty, ...withValue] : [...pinned, ...withValue, ...empty];
  return { ordered, noValueIds, noValuesYet: lanes.length > 0 && noValueIds.size === lanes.length && !main.alwaysHasValue };
}

/** Summary direction: text fields show A→Z / Z→A; everything else ↓ (default) or ↑. */
function summaryDirection(opt: LaneSortOption, reverse: boolean): string {
  if (opt.kind === "text" || opt.kind === "person") return reverse ? "Z→A" : "A→Z";
  return reverse ? "↑" : "↓";
}

/** The number of rules the closed summary does not show: tie-breaker, any pins (one), no-value-first. */
export function laneSortExtraCount(sort: LaneSort, pinnedCount: number, main: LaneSortOption | undefined): number {
  return (sort.thenBy ? 1 : 0) + (pinnedCount > 0 ? 1 : 0) + (sort.emptyFirst && main && !main.alwaysHasValue ? 1 : 0);
}

/** Visible toolbar label (#2926): who sees the order is part of the label, never only a tooltip. */
export function laneOrderToolbarLabel(summary: string, personal: boolean): string {
  return `Lanes (${personal ? "only you" : "shared"}): ${summary.replace(/^Lanes: /, "")}`;
}

/** Visible summary of the closed control. */
export function laneSortSummary(sort: LaneSort | null, options: readonly LaneSortOption[], pinnedCount: number): string {
  const main = sort ? options.find((o) => o.key === sort.key) : undefined;
  if (!sort || !main) return "Lanes: Board order";
  const extra = laneSortExtraCount(sort, pinnedCount, main);
  return `Lanes: Sorted by ${main.label} ${summaryDirection(main, sort.reverse)}${extra ? ` +${extra}` : ""}`;
}

/**
 * The sort inside a sentence (#2711): "Seats total, high to low +1". The direction is in words, never an arrow;
 * "" for a sort this board cannot resolve.
 */
export function laneSortPhrase(sort: LaneSort, options: readonly LaneSortOption[]): string {
  const main = options.find((o) => o.key === sort.key);
  if (!main) return "";
  const label = main.directions[sort.reverse ? 1 : 0];
  const words = main.kind === "number" || main.kind === "sum"
    ? (sort.reverse ? "low to high" : "high to low")
    : label.includes(" → ") ? label.replace(" → ", " to ") : label.charAt(0).toLowerCase() + label.slice(1);
  const extra = laneSortExtraCount(sort, sort.pins.length, main);
  return `${main.label}, ${words}${extra ? ` +${extra}` : ""}`;
}

/** The Lanes control while My view is on (#2705): "Lanes: My view · Priority ↓", or "… · My order" for one made by hand. */
export function myViewSummary(sort: LaneSort | null, options: readonly LaneSortOption[], pinnedCount: number): string {
  return `Lanes: My view · ${sort ? laneSortSummary(sort, options, pinnedCount).replace("Lanes: Sorted by ", "") : "My order"}`;
}

export function myViewAccessibleName(sort: LaneSort | null, options: readonly LaneSortOption[], pinnedCount: number): string {
  return sort
    ? laneSortAccessibleName(sort, options, pinnedCount).replace("Lanes: Sorted by", "Lanes: My view, sorted by")
    : "Lanes: My view, my order. Change lane order";
}

/** The full rule: "[Field], [direction]. Then [Field], [direction]. [N] lanes pinned. Lanes with no value [last / first]." */
export function laneSortRuleText(sort: LaneSort, options: readonly LaneSortOption[], pinnedCount: number): string {
  const main = options.find((o) => o.key === sort.key);
  if (!main) return "";
  const parts = [`${main.label}, ${main.directions[sort.reverse ? 1 : 0]}.`];
  const thenBy = sort.thenBy ? options.find((o) => o.key === sort.thenBy) : undefined;
  if (thenBy) parts.push(`Then ${thenBy.label}, ${thenBy.directions[0]}.`);
  if (pinnedCount > 0) parts.push(`${pinnedCount} ${pinnedCount === 1 ? "lane" : "lanes"} pinned.`);
  if (!main.alwaysHasValue) parts.push(`Lanes with no value ${sort.emptyFirst ? "first" : "last"}.`);
  return parts.join(" ");
}

/** Accessible name: the arrow is never the only cue, and "→" is read as "to". */
export function laneSortAccessibleName(sort: LaneSort | null, options: readonly LaneSortOption[], pinnedCount: number): string {
  if (!sort || !options.some((o) => o.key === sort.key)) return "Lanes: Board order. Change lane order";
  return `Lanes: Sorted by ${laneSortRuleText(sort, options, pinnedCount).replace(/ → /g, " to ")} Change lane order`;
}

/**
 * What a lane's band already shows, which decides what the sorted value must add (#2714).
 * Without it (a caller that cannot tell) only Card count and Sum are shown.
 */
export interface LaneBandView {
  /** Lane field ids drawn on the band itself: not behind "+N" / Details, and not hidden from the viewer. */
  fieldIds: ReadonlySet<number>;
  /** The band draws a WIP usage line (a violated WIP limit; a calm one folds into Details or away on collapse, and an over-weight line is not the WIP reading). */
  wipShown: boolean;
  /** Sort keys the expanded band already draws as a swimlane value (#1851): `card_count`, `sum:<field id>`. A collapsed band folds them away, so it reports none. */
  valueKeysShown?: ReadonlySet<string>;
  /** The band writes the health status word (an expanded band); a collapsed one draws the shape only. */
  healthWordShown?: boolean;
  fieldDefs?: readonly SwimlaneCustomFieldDefinition[];
  userDateFormat?: string;
}

/**
 * The value a lane is sorted on, as the band shows it while the sort is on
 * (#2698 "Sorted value on the band"). Null when the band already shows it
 * (the name, Health's word, a lane field on the band, the WIP line, a swimlane
 * value of #1851 that is the same count or sum) or has no value to add. Without
 * a band view (a caller that cannot tell) Card count and Sum always show.
 * A lane field hidden behind "+N" or in Details, and a calm WIP line, are shown
 * once here (#2714), for as long as the sort is on.
 */
export function laneSortBandValue(lane: Swimlane, opt: LaneSortOption | undefined, ctx: LaneSortContext, band?: LaneBandView): string | null {
  if (!opt) return null;
  if (opt.kind === "count") {
    if (band?.valueKeysShown?.has(opt.key)) return null;
    const n = laneSortValue(lane, opt, ctx) as number;
    const noun = n === 1 ? "card" : "cards";
    // "shown" only for a number that follows the filter: the shown cards, or a follow-mode server value (#3225).
    const wholeLane = ctx.serverWholeLane?.has(opt.key) === true && ctx.serverValues?.get(opt.key)?.has(lane.id) === true;
    return ctx.shownCardIds === null || wholeLane ? `${n} ${noun}` : `${n} ${noun} shown`;
  }
  if (opt.kind === "sum") {
    if (band?.valueKeysShown?.has(opt.key)) return null;
    const v = laneSortValue(lane, opt, ctx);
    // At most 3 places, half away from zero, like the toLocaleString() it
    // replaced, but en-US for everyone and exact past 2^53 (#3016).
    return v === null ? null : `${opt.label.replace(/^Sum of /, "")}: ${formatGroupedExact(String(v), 3)}`;
  }
  if (!band) return null;
  if (opt.kind === "health") {
    // A collapsed band draws the shape only (#2698: a value folded away is shown once).
    return band.healthWordShown === false && lane.effective_health_status ? `Health: ${healthLabel(lane.effective_health_status)}` : null;
  }
  if (opt.kind === "wip") {
    const limit = activeWipLimit(lane.wip_limit);
    if (band.wipShown || limit === null) return null;
    return `WIP ${laneUsage(lane, ctx.columns as Column[], ctx.cards as Card[]).count} / ${limit}`;
  }
  if (opt.key.startsWith("f:")) {
    const id = Number(opt.key.slice(2));
    if (band.fieldIds.has(id)) return null;
    const raw = laneFieldRaw(lane, id);
    if (raw === null) return null;
    const def = band.fieldDefs?.find((d) => d.id === id);
    return `${opt.label}: ${def ? formatCustomFieldValue(def, raw, band.userDateFormat ?? "", ctx.people) : raw}`;
  }
  return null;
}

/** The WIP meter a collapsed band shows while sorted by WIP usage; null for any other sort or a lane with no limit. */
export function laneSortBandMeter(lane: Swimlane, opt: LaneSortOption | undefined, ctx: LaneSortContext): { count: number; limit: number } | null {
  const limit = activeWipLimit(lane.wip_limit);
  if (!opt || opt.kind !== "wip" || limit === null) return null;
  return { count: laneUsage(lane, ctx.columns as Column[], ctx.cards as Card[]).count, limit };
}

/**
 * The no-value group's label (#2714): "No priority (2) · shown last". A lane field
 * is lower-cased as in the Save board order preview; the computed and Health keys
 * get explicit copy, since "No wip usage" and "No sum of budget" read as nonsense.
 * Null for a key that always has a value, or when no lane lacks one.
 */
export function noValueGroupLabel(opt: LaneSortOption | undefined, count: number, emptyFirst: boolean): string | null {
  if (!opt || opt.alwaysHasValue || count <= 0) return null;
  let what: string;
  if (opt.kind === "wip") what = "WIP limit";
  else if (opt.kind === "sum") what = `${opt.label.replace(/^Sum of /, "")} values`;
  else if (opt.kind === "health") what = "health status";
  else what = opt.label.toLowerCase();
  return `No ${what} (${count}) · shown ${emptyFirst ? "first" : "last"}`;
}

/**
 * Where the no-value group sits in the lanes on screen (#2714): the index of its
 * first lane and its size, or null when there is none, it is split, or it is not
 * where the label says (a frozen or held order, #2700, can leave other lanes
 * between its members or put it above valued lanes, and the label would be wrong). Pinned lanes ignore the sort, so they are
 * not in the group. Sets are built once, so this is O(n).
 */
export function noValueGroupPlacement(visibleIds: readonly number[], noValueIds: ReadonlySet<number>, pins: readonly number[], emptyFirst: boolean): { firstIdx: number; count: number } | null {
  const pinned = new Set(pins);
  const run = visibleIds.filter((id) => noValueIds.has(id) && !pinned.has(id));
  if (run.length === 0) return null;
  const firstIdx = visibleIds.indexOf(run[0]);
  const runSet = new Set(run);
  if (!visibleIds.slice(firstIdx, firstIdx + run.length).every((id) => runSet.has(id))) return null;
  // A frozen or held order can also leave the group in the wrong place: "shown last" means
  // it ends the list, "shown first" means only pinned lanes (which ignore the sort) precede it.
  if (emptyFirst ? !visibleIds.slice(0, firstIdx).every((id) => pinned.has(id)) : firstIdx + run.length !== visibleIds.length) return null;
  return { firstIdx, count: run.length };
}

/** 1 -> "1st", 2 -> "2nd", 11 -> "11th". */
export function ordinal(n: number): string {
  const r = n % 100;
  if (r >= 11 && r <= 13) return `${n}th`;
  return `${n}${({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th"}`;
}
