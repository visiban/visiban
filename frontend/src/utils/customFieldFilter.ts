import type { CustomFieldDefinition } from "../types";
import type { CustomFieldFilterValue, FilterState } from "../components/Board/FilterBar";
import { formatCustomFieldValue, parseMultiSelect } from "./customFieldValue";
import { isIsoDate } from "./dueRangeFilter";
import { dimensionFilterSummary, isDimensionFilterActive } from "./dimensionFilter";
import { isNumberFilterActive, isValidNumberFilterValue, matchesNumberFilter, numberFilterDisplay } from "./numberFilter";
import { isValidDimensionFilterKeys } from "./dimensionFilter";
import { matchesPersonToken, personTokenLabel, type PeopleDirectory } from "./people";

// #1847 — operators for the date, text/URL, dropdown/checkbox and multi-select
// custom-field card filters, on the #2357 number model (utils/numberFilter.ts):
//
// - An absent `op` is the legacy meaning: date "on" (`equals`), text
//   "contains" (`query`), dropdown "is any of" / multi-select "has any of"
//   (`values`). Every entry saved before #1847 keeps its meaning byte for byte;
//   nothing is migrated.
// - Every non-legacy op leaves the legacy key EMPTY (`equals: ""`, `query: ""`,
//   `values: []`) and carries its operand in a new key (`min`/`max`/`preset`,
//   `operand`, `operands`). A SPA built before #1847 reads only the legacy key,
//   so it sees an inactive filter, never a wrong one (an exclusion read as an
//   inclusion, say).
//
// The op enums are pinned against SavedFilterSerializer._CF_*_OPS by
// backend/boards/tests/fixtures/filter_state_keys.json. `customFieldFilterText`
// is the one formatter the chip, the Filter panel row and the toolbar summary
// all read (#1850).

export type DateFilterOp = "eq" | "between" | "before" | "after" | "empty" | "not_empty" | "relative";
export const DATE_FILTER_OPS: readonly DateFilterOp[] = ["eq", "between", "before", "after", "empty", "not_empty", "relative"];
export type DateRelativePreset = "overdue" | "today" | "next_7" | "last_30";
export const DATE_RELATIVE_PRESETS: readonly DateRelativePreset[] = ["overdue", "today", "next_7", "last_30"];

export interface DateFilterValue {
  kind: "date";
  equals: string;
  op?: DateFilterOp;
  /** Inclusive lower bound for between; exclusive for after. */
  min?: string;
  /** Inclusive upper bound for between; exclusive for before. */
  max?: string;
  preset?: DateRelativePreset;
}

export type TextFilterOp = "contains" | "exact" | "starts" | "empty" | "not_empty";
export const TEXT_FILTER_OPS: readonly TextFilterOp[] = ["contains", "exact", "starts", "empty", "not_empty"];

export interface TextFilterValue {
  kind: "text";
  query: string;
  op?: TextFilterOp;
  operand?: string;
}

export type ChoiceFilterOp = "in" | "not_in" | "empty" | "not_empty";
export const CHOICE_FILTER_OPS: readonly ChoiceFilterOp[] = ["in", "not_in", "empty", "not_empty"];

/** The operator keys a dropdown/checkbox ("choice") entry may carry, beside `values`. */
export interface ChoiceFilterOpKeys {
  op?: ChoiceFilterOp;
  operands?: string[];
}

export type MultiFilterOp = "any" | "all" | "none" | "empty" | "not_empty";
export const MULTI_FILTER_OPS: readonly MultiFilterOp[] = ["any", "all", "none", "empty", "not_empty"];

export interface MultiFilterValue {
  kind: "multi_choice";
  values: string[];
  op?: MultiFilterOp;
  operands?: string[];
}

export const DATE_FILTER_OP_OPTIONS: { value: DateFilterOp; label: string }[] = [
  { value: "eq", label: "on" },
  { value: "before", label: "before" },
  { value: "after", label: "after" },
  { value: "between", label: "between" },
  { value: "relative", label: "in a period" },
  { value: "empty", label: "is empty" },
  { value: "not_empty", label: "has a value" },
];

export const DATE_RELATIVE_OPTIONS: { value: DateRelativePreset; label: string }[] = [
  { value: "overdue", label: "overdue" },
  { value: "today", label: "today" },
  { value: "next_7", label: "next 7 days" },
  { value: "last_30", label: "last 30 days" },
];

export const TEXT_FILTER_OP_OPTIONS: { value: TextFilterOp; label: string }[] = [
  { value: "contains", label: "contains" },
  { value: "exact", label: "is exactly" },
  { value: "starts", label: "starts with" },
  { value: "empty", label: "is empty" },
  { value: "not_empty", label: "has a value" },
];

export const CHOICE_FILTER_OP_OPTIONS: { value: ChoiceFilterOp; label: string }[] = [
  { value: "in", label: "is any of" },
  { value: "not_in", label: "is none of" },
  { value: "empty", label: "is empty" },
  { value: "not_empty", label: "has a value" },
];

export const MULTI_FILTER_OP_OPTIONS: { value: MultiFilterOp; label: string }[] = [
  { value: "any", label: "has any of" },
  { value: "all", label: "has all of" },
  { value: "none", label: "has none of" },
  { value: "empty", label: "is empty" },
  { value: "not_empty", label: "has a value" },
];

/** `iso` plus `days` (negative goes back), in UTC so no DST shift moves the day. */
export function addDays(iso: string, days: number): string {
  const d = new Date(new Date(iso + "T00:00:00Z").getTime() + days * 86_400_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

// The relative-preset window ends, computed once per "today" rather than per
// card (filterCards calls the matcher for every card with the same today).
let windowCache: { today: string; next7End: string; last30Start: string } | null = null;
function windowBounds(today: string) {
  if (windowCache?.today !== today) windowCache = { today, next7End: addDays(today, 6), last30Start: addDays(today, -29) };
  return windowCache;
}

/** A bound that is not a real YYYY-MM-DD (only reachable by hand-editing) is absent, never match-nothing. */
function dateBound(s: string | undefined): string | null {
  return isIsoDate(s) ? s : null;
}

const hasText = (s: string | undefined): s is string => s !== undefined && s.trim() !== "";

export function isDateFilterActive(v: DateFilterValue): boolean {
  switch (v.op ?? "eq") {
    case "eq": return v.equals !== "";
    case "between": return dateBound(v.min) !== null || dateBound(v.max) !== null;
    case "before": return dateBound(v.max) !== null;
    case "after": return dateBound(v.min) !== null;
    case "relative": return v.preset !== undefined && DATE_RELATIVE_PRESETS.includes(v.preset);
    default: return true; // empty / not_empty
  }
}

/**
 * Whether a card's stored date passes an active date filter. ISO strings compare
 * correctly as strings, so no Date objects. A card with no value matches only
 * "is empty". `todayStr` is filterCards' instance-time-zone today. "overdue" is
 * plain `< today`: a custom date field has no done-column notion, unlike the
 * built-in Due date facet.
 */
export function matchesDateFilter(v: DateFilterValue, cardValue: string | undefined, todayStr: string): boolean {
  const op = v.op ?? "eq";
  const has = hasText(cardValue);
  if (op === "empty") return !has;
  if (op === "not_empty") return has;
  if (!has) return false;
  if (op === "eq") return cardValue === v.equals;
  if (!isIsoDate(cardValue)) return false;
  const lo = dateBound(v.min);
  const hi = dateBound(v.max);
  switch (op) {
    case "between": return (lo === null || cardValue >= lo) && (hi === null || cardValue <= hi);
    case "before": return hi !== null && cardValue < hi;
    case "after": return lo !== null && cardValue > lo;
    case "relative":
      switch (v.preset) {
        case "overdue": return cardValue < todayStr;
        case "today": return cardValue === todayStr;
        // The built-in "Due this week" window: today and the next six days.
        case "next_7": return cardValue >= todayStr && cardValue <= windowBounds(todayStr).next7End;
        // Thirty days including today.
        case "last_30": return cardValue >= windowBounds(todayStr).last30Start && cardValue <= todayStr;
        default: return false;
      }
  }
  return false;
}

export function isTextFilterActive(v: TextFilterValue): boolean {
  const op = v.op ?? "contains";
  if (op === "contains") return v.query !== "";
  if (op === "exact" || op === "starts") return hasText(v.operand);
  return true;
}

/** Case-insensitive, like the original "contains". A URL field is matched as text. */
export function matchesTextFilter(v: TextFilterValue, cardValue: string | undefined): boolean {
  const op = v.op ?? "contains";
  const has = hasText(cardValue);
  if (op === "empty") return !has;
  if (op === "not_empty") return has;
  if (!cardValue) return false;
  const card = cardValue.toLowerCase();
  if (op === "contains") return card.includes(v.query.toLowerCase());
  const want = (v.operand ?? "").trim().toLowerCase();
  if (op === "exact") return card.trim() === want;
  return card.trimStart().startsWith(want);
}

type ChoiceValue = { kind: "choice"; values: string[] } & ChoiceFilterOpKeys;

/**
 * Whether an entry's op is its kind's legacy default (absent, or the default
 * spelled out): the one meaning the filter bar's own control can edit.
 */
export function isLegacyOp(v: CustomFieldFilterValue): boolean {
  return v.op === undefined || v.op === { number: "eq", date: "eq", text: "contains", choice: "in", multi_choice: "any" }[v.kind];
}

/** Whether the entry uses a #1847 operator rather than the legacy "is any of" (and its #2653 dimension keys). */
export function hasChoiceOperator(v: ChoiceFilterOpKeys): boolean {
  return v.op !== undefined && (v.op !== "in" || isPersonEntry(v));
}

/**
 * A person entry (#1392) says "in" out loud and keeps its tokens in `operands`,
 * with `values` empty, so a client that predates the type reads it as inactive.
 */
function isPersonEntry(v: { op?: string; operands?: string[] }): boolean {
  return v.op === "in" && v.operands !== undefined;
}

/** A person field's card filter under `op`; "empty" and "not_empty" take no tokens. */
export function personFilterValue(op: ChoiceFilterOp, tokens: readonly string[]): ChoiceValue {
  return op === "in" || op === "not_in"
    ? { kind: "choice", values: [], op, operands: [...tokens] }
    : { kind: "choice", values: [], op };
}

export function isChoiceOperatorActive(v: ChoiceValue): boolean {
  if (v.op === "not_in") return (v.operands?.length ?? 0) > 0;
  if (v.op === "empty" || v.op === "not_empty") return true;
  return isPersonEntry(v) ? v.operands!.length > 0 : v.values.length > 0;
}

/**
 * A dropdown/checkbox card value (a checkbox's missing row is already "false",
 * #1848) against a #1847 choice operator. "is none of" matches a card with no
 * value: it holds none of them.
 */
export function matchesChoiceOperator(v: ChoiceValue, cardValue: string | undefined, people?: PeopleDirectory): boolean {
  const has = hasText(cardValue);
  if (v.op === "empty") return !has;
  if (v.op === "not_empty") return has;
  // A stored person value is an id, so its tokens are resolved. `people` is given for a person field only,
  // which keeps a dropdown choice that happens to be "me" an ordinary choice.
  if (isPersonEntry(v) || (v.op === "not_in" && people !== undefined)) {
    const hit = (v.operands ?? []).some((t) => matchesPersonToken(people, t, cardValue));
    return v.op === "not_in" ? !hit : hit;
  }
  if (v.op === "not_in") return cardValue === undefined || !(v.operands ?? []).includes(cardValue);
  return cardValue !== undefined && v.values.includes(cardValue);
}

export function isMultiFilterActive(v: MultiFilterValue): boolean {
  const op = v.op ?? "any";
  if (op === "any") return v.values.length > 0;
  if (op === "all" || op === "none") return (v.operands?.length ?? 0) > 0;
  return true;
}

/** #1391 exact membership in the parsed array; an empty, "[]" or unparseable value holds nothing. */
export function matchesMultiFilter(v: MultiFilterValue, cardValue: string | undefined): boolean {
  const entries = parseMultiSelect(cardValue);
  const operands = v.operands ?? [];
  switch (v.op ?? "any") {
    case "any": return v.values.some((x) => entries.includes(x));
    case "all": return operands.every((x) => entries.includes(x));
    case "none": return !operands.some((x) => entries.includes(x));
    case "empty": return entries.length === 0;
    case "not_empty": return entries.length > 0;
  }
}

/** Whether an entry filters anything — the one rule filterCards, chips, counts and Clear all share. */
export function isCustomFieldFilterValueActive(v: CustomFieldFilterValue): boolean {
  switch (v.kind) {
    case "number": return isNumberFilterActive(v);
    case "date": return isDateFilterActive(v);
    case "text": return isTextFilterActive(v);
    case "multi_choice": return isMultiFilterActive(v);
    case "choice":
      if (hasChoiceOperator(v)) return isChoiceOperatorActive(v);
      return v.values.length > 0 || isDimensionFilterActive(v); // #2653
  }
}

/**
 * Whether a card value passes an active non-dimension entry. A dimension
 * "is any of" entry is matched by filterCards itself (it needs the card and
 * the board clock, matchesDimensionFilter).
 */
export function matchesCustomFieldFilter(v: CustomFieldFilterValue, cardValue: string | undefined, todayStr: string, people?: PeopleDirectory): boolean {
  switch (v.kind) {
    case "number": return matchesNumberFilter(v, cardValue);
    case "date": return matchesDateFilter(v, cardValue, todayStr);
    case "text": return matchesTextFilter(v, cardValue);
    case "multi_choice": return matchesMultiFilter(v, cardValue);
    case "choice": return matchesChoiceOperator(v, cardValue, people);
  }
}

// ── Operator switches: carry what the user already typed where it still means something ──

export function switchDateFilterOp(v: DateFilterValue, op: DateFilterOp): DateFilterValue {
  const from = v.op ?? "eq";
  const single = from === "eq" ? v.equals : from === "before" ? v.max ?? "" : from === "after" ? v.min ?? "" : v.min || v.max || "";
  switch (op) {
    case "eq": return { kind: "date", equals: single };
    case "between":
      return from === "between" ? { ...v } : { kind: "date", equals: "", op, min: from === "before" ? "" : single, max: from === "before" ? single : "" };
    case "before": return { kind: "date", equals: "", op, max: single };
    case "after": return { kind: "date", equals: "", op, min: single };
    case "relative": return { kind: "date", equals: "", op, preset: v.preset ?? "overdue" };
    default: return { kind: "date", equals: "", op };
  }
}

export function switchTextFilterOp(v: TextFilterValue, op: TextFilterOp): TextFilterValue {
  const text = (v.op ?? "contains") === "contains" ? v.query : v.operand ?? "";
  if (op === "contains") return { kind: "text", query: text };
  if (op === "exact" || op === "starts") return { kind: "text", query: "", op, operand: text };
  return { kind: "text", query: "", op };
}

/** The choices an entry currently names, whichever key holds them. */
export function listFilterChoices(v: { values: string[]; op?: string; operands?: string[] }): string[] {
  return v.op === undefined || v.op === "in" || v.op === "any" ? v.values : v.operands ?? [];
}

export function switchChoiceFilterOp(v: ChoiceValue, op: ChoiceFilterOp): ChoiceValue {
  const list = listFilterChoices(v);
  if (op === "in") return { kind: "choice", values: list };
  if (op === "not_in") return { kind: "choice", values: [], op, operands: list };
  return { kind: "choice", values: [], op };
}

export function switchMultiFilterOp(v: MultiFilterValue, op: MultiFilterOp): MultiFilterValue {
  const list = listFilterChoices(v);
  if (op === "any") return { kind: "multi_choice", values: list };
  if (op === "all" || op === "none") return { kind: "multi_choice", values: [], op, operands: list };
  return { kind: "multi_choice", values: [], op };
}

/** Writes the picked choices into whichever key the entry's operator reads. */
export function withListFilterChoices<T extends { values: string[]; op?: string; operands?: string[] }>(v: T, list: string[]): T {
  return v.op === undefined || v.op === "in" || v.op === "any" ? { ...v, values: list } : { ...v, values: [], operands: list };
}

// ── The one formatter (#1850) ──

/**
 * The text after "Name: " on a custom-field chip, the Filter panel row value and
 * the toolbar summary. Legacy shapes read exactly as before #1847.
 */
export function customFieldFilterText(
  def: Pick<CustomFieldDefinition, "field_type"> & Partial<CustomFieldDefinition>,
  v: CustomFieldFilterValue,
  userDateFormat: string,
  /** #1392 — resolves a person entry's tokens; absent, every id reads "Former member". */
  people?: PeopleDirectory,
): string {
  const fmt = (raw: string) => formatCustomFieldValue(def as CustomFieldDefinition, raw, userDateFormat);
  const list = (xs: string[]) => (def.field_type === "checkbox" ? xs.map((x) => (x === "true" ? "Yes" : "No")) : xs).join(", ");
  const op = v.op ?? "";
  if (op === "empty") return "empty";
  if (op === "not_empty") return "has a value";
  switch (v.kind) {
    case "number": return numberFilterDisplay(v, fmt);
    case "text":
      if (v.op === "exact") return `is "${v.operand ?? ""}"`;
      if (v.op === "starts") return `starts with "${v.operand ?? ""}"`;
      return v.query;
    case "date": {
      const lo = dateBound(v.min);
      const hi = dateBound(v.max);
      switch (v.op ?? "eq") {
        case "before": return `before ${fmt(hi ?? "")}`;
        case "after": return `after ${fmt(lo ?? "")}`;
        case "between":
          if (lo !== null && hi !== null) return `${fmt(lo)}–${fmt(hi)}`;
          return lo !== null ? `from ${fmt(lo)}` : `until ${fmt(hi ?? "")}`;
        case "relative": return DATE_RELATIVE_OPTIONS.find((o) => o.value === v.preset)?.label ?? "";
        default: return fmt(v.equals);
      }
    }
    case "choice":
      if (def.field_type === "person") {
        const names = (v.operands ?? []).map((t) => personTokenLabel(people, t)).join(", ");
        return v.op === "not_in" ? `not ${names}` : names;
      }
      if (v.op === "not_in") return `not ${list(v.operands ?? [])}`;
      if (isDimensionFilterActive(v)) return dimensionFilterSummary(v); // #2653
      return list(v.values);
    case "multi_choice":
      if (v.op === "all") return `all of ${list(v.operands ?? [])}`;
      if (v.op === "none") return `none of ${list(v.operands ?? [])}`;
      return list(v.values);
  }
}

// ── Load / save ──

const isStr = (x: unknown): x is string => typeof x === "string";
const isStrList = (x: unknown): boolean => Array.isArray(x) && x.every(isStr);
const optional = (obj: Record<string, unknown>, key: string, ok: (x: unknown) => boolean) => obj[key] === undefined || ok(obj[key]);
const inEnum = (ops: readonly string[]) => (x: unknown) => isStr(x) && ops.includes(x);

/**
 * Validates a stored entry (localStorage or a saved filter's state_json). An
 * unknown op drops the entry, never the whole filter (the loaders' stance).
 */
export function isValidCustomFieldFilterValue(v: unknown): v is CustomFieldFilterValue {
  if (typeof v !== "object" || v === null) return false;
  const obj = v as Record<string, unknown>;
  switch (obj.kind) {
    case "number":
      return isValidNumberFilterValue(obj);
    case "text":
      return isStr(obj.query) && optional(obj, "op", inEnum(TEXT_FILTER_OPS)) && optional(obj, "operand", isStr);
    case "date":
      return (
        isStr(obj.equals) &&
        optional(obj, "op", inEnum(DATE_FILTER_OPS)) &&
        optional(obj, "min", isStr) &&
        optional(obj, "max", isStr) &&
        optional(obj, "preset", inEnum(DATE_RELATIVE_PRESETS))
      );
    case "choice":
    case "multi_choice":
      if (!isStrList(obj.values) || !optional(obj, "operands", isStrList)) return false;
      if (!optional(obj, "op", inEnum(obj.kind === "choice" ? CHOICE_FILTER_OPS : MULTI_FILTER_OPS))) return false;
      // #2653 — a choice entry may also carry the dimension keys; absent is valid (older entries).
      return obj.kind === "multi_choice" || isValidDimensionFilterKeys(obj);
    default:
      return false;
  }
}

/** The inactive legacy shape of an entry's kind: what the server accepts and every client reads as inactive. */
function legacyEmpty(v: CustomFieldFilterValue): CustomFieldFilterValue {
  switch (v.kind) {
    case "number":
    case "date": return { kind: v.kind, equals: "" };
    case "text": return { kind: "text", query: "" };
    case "choice": return { kind: "choice", values: [] };
    case "multi_choice": return { kind: "multi_choice", values: [] };
  }
}

/**
 * Save payload (localStorage, saved filters, and saved-filter matching):
 * - An inactive entry with an operator (a between with no bound, an "is
 *   exactly" with nothing typed, a "none of" with nothing picked) is what the
 *   editor keeps in live state, but the server rejects it. It collapses to the
 *   inactive legacy shape. Legacy entries pass through untouched (#2357).
 * - `cardJoin: "and"` is the default, so it is dropped (#1309): an "and" filter
 *   saves exactly as one from before the switch existed. `labelJoin` (#3048)
 *   likewise: only "or" is kept.
 */
export function normalizeFiltersForSave(filters: FilterState): FilterState {
  const customFields: FilterState["customFields"] = {};
  for (const [id, cf] of Object.entries(filters.customFields ?? {})) {
    customFields[Number(id)] = cf.op !== undefined && !isCustomFieldFilterValueActive(cf) ? legacyEmpty(cf) : cf;
  }
  const { cardJoin, labelJoin, ...rest } = filters;
  // A label join with no label picked has no row or chip to show it, so it is never stored (#3048).
  const keepLabelJoin = labelJoin === "or" && (rest.labelIds?.length ?? 0) > 0;
  return { ...rest, ...(cardJoin === "or" ? { cardJoin } : {}), ...(keepLabelJoin ? { labelJoin } : {}), customFields };
}
