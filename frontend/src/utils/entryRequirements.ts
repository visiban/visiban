/**
 * Column entry requirements: the client evaluator (#1923 part C, #2656).
 *
 * The board shows which cards do not meet their column's entry requirements
 * (card face, column-header count, filter, drag verdict) from the board
 * payload alone, with no request, following the `blockedCount` pattern. The
 * rule is the server's (`backend/boards/services/entry_requirements.py`):
 * `conditionMet` and `appliesInLane` mirror its pure functions, and both are
 * held to every row of the shared case table
 * (`src/test/fixtures/entry-requirements-cases.json`, #2582), so the two
 * cannot drift silently. The server still decides every move.
 */
import type {
  Card, Column, ColumnEntryRequirement, CustomFieldDefinition, CustomFieldSet, DimensionResolution,
  EntryEnforcement, Swimlane,
} from "../types";
import { ENTRY_MODE_LABEL } from "./entryRequirementsEditor";
import { ownResolution } from "./choiceResolution";
import { compareExact, parseFiniteExact, type Exact } from "./exactNumber";

/** Field types a set-complete requirement ignores: a checkbox has no "unfilled" state. */
const SET_COMPLETE_IGNORED_TYPES = new Set(["checkbox"]);

/** The value as an exact decimal, as the server's `Decimal` reads it: no float, no hex, no blank, no Infinity/NaN. */
function toNumber(value: unknown): Exact | null {
  if (value === null || value === undefined) return null;
  return parseFiniteExact(String(value));
}

function choiceCount(value: string): number {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
}

/** "Filled" has one meaning everywhere: a stored, non-blank value (an empty multi-select array is unset). */
export function isFilled(fieldType: string | null | undefined, value: string | null | undefined): boolean {
  if (value === null || value === undefined) return false;
  const text = String(value).trim();
  if (!text) return false;
  if (fieldType === "multi_select") return choiceCount(text) > 0;
  return true;
}

const COMPARISONS: Record<string, (n: Exact, t: Exact) => boolean> = {
  gt: (n, t) => compareExact(n, t) > 0,
  gte: (n, t) => compareExact(n, t) >= 0,
  lt: (n, t) => compareExact(n, t) < 0,
  lte: (n, t) => compareExact(n, t) <= 0,
};

export interface ConditionInput {
  operator: string;
  operand?: string | null;
  field_type?: string | null;
  value?: string | null;
  choice_resolutions?: Record<string, DimensionResolution> | null;
  lane_not_applicable?: boolean;
  /** `[field_type, value]` for each field of the set; used only by `set_complete`. */
  set_values?: ReadonlyArray<readonly [string, string | null]>;
}

/** Whether one requirement is met, from plain values. An unknown operator is never met (fail closed). */
export function conditionMet({
  operator, operand = null, field_type = null, value = null, choice_resolutions = null,
  lane_not_applicable = false, set_values = [],
}: ConditionInput): boolean {
  if (operator === "filled") return isFilled(field_type, value);
  if (operator === "min_count") {
    const threshold = toNumber(operand);
    return value !== null && value !== undefined && threshold !== null
      && compareExact({ units: BigInt(choiceCount(value)), scale: 0 }, threshold) >= 0;
  }
  const compare = COMPARISONS[operator];
  if (compare) {
    // An unset or unparsable value meets no comparison, upper bounds included (#2718).
    const n = toNumber(value);
    const t = toNumber(operand);
    return n !== null && t !== null && compare(n, t);
  }
  if (operator === "satisfied") {
    if (lane_not_applicable) return true;
    if (value === null || value === undefined) return false;
    const resolution = ownResolution(choice_resolutions, value) ?? "open";
    return resolution === "satisfied" || resolution === "not_applicable";
  }
  if (operator === "set_complete") {
    return set_values.every(([ft, v]) => SET_COMPLETE_IGNORED_TYPES.has(ft) || isFilled(ft, v));
  }
  return false;
}

/**
 * Whether a requirement applies in `laneId`. Lane scope is derived, never
 * stored: an ungrouped field (`setScope` null) and an `all` set apply
 * everywhere; a `swimlanes` set only in its listed lanes.
 */
export function appliesInLane<T>({ set_scope, set_lane_ids, lane_id }: {
  set_scope: string | null | undefined; set_lane_ids: readonly T[]; lane_id: T | null | undefined;
}): boolean {
  if (set_scope === null || set_scope === undefined || set_scope === "all") return true;
  return lane_id !== null && lane_id !== undefined && set_lane_ids.includes(lane_id);
}

/** What the evaluator reads from the board payload besides the card and column. */
export interface EntryContext {
  customFieldDefinitions: CustomFieldDefinition[];
  customFieldSets?: CustomFieldSet[];
}

interface EntryIndex {
  defsByUid: Map<string, CustomFieldDefinition>;
  setsByUid: Map<string, CustomFieldSet>;
  setsById: Map<number, CustomFieldSet>;
  defsBySetId: Map<number, CustomFieldDefinition[]>;
}

// Keyed on the payload's own arrays, so a 2,000-card filter pass builds the
// lookup maps once per board revision, not once per card.
const indexCache = new WeakMap<CustomFieldDefinition[], WeakMap<object, EntryIndex>>();
const NO_SETS: CustomFieldSet[] = [];

function entryIndex(ctx: EntryContext): EntryIndex {
  const sets = ctx.customFieldSets ?? NO_SETS;
  let bySets = indexCache.get(ctx.customFieldDefinitions);
  if (!bySets) {
    bySets = new WeakMap();
    indexCache.set(ctx.customFieldDefinitions, bySets);
  }
  const hit = bySets.get(sets);
  if (hit) return hit;
  const defsBySetId = new Map<number, CustomFieldDefinition[]>();
  for (const d of ctx.customFieldDefinitions) {
    if (d.field_set === null || d.field_set === undefined) continue;
    const list = defsBySetId.get(d.field_set) ?? [];
    list.push(d);
    defsBySetId.set(d.field_set, list);
  }
  const index: EntryIndex = {
    defsByUid: new Map(ctx.customFieldDefinitions.map((d) => [d.uid, d])),
    setsByUid: new Map(sets.map((s) => [s.uid, s])),
    setsById: new Map(sets.map((s) => [s.id, s])),
    defsBySetId,
  };
  bySets.set(sets, index);
  return index;
}

/** The set a requirement's lane scope follows: its own (set-complete), else its field's; null when ungrouped. */
function scopeSet(req: ColumnEntryRequirement, index: EntryIndex): CustomFieldSet | null {
  if (req.field_set_uid) return index.setsByUid.get(req.field_set_uid) ?? null;
  const def = req.field_uid ? index.defsByUid.get(req.field_uid) : undefined;
  if (def?.field_set === null || def?.field_set === undefined) return null;
  return index.setsById.get(def.field_set) ?? null;
}

/** The lane ids a requirement is limited to, or null when it applies in every lane. */
export function requirementLaneIds(req: ColumnEntryRequirement, ctx: EntryContext): number[] | null {
  const set = scopeSet(req, entryIndex(ctx));
  if (!set || set.scope !== "swimlanes") return null;
  return set.swimlanes;
}

/** The column's mode, or null when it does not evaluate requirements (no mode, or no rows). */
export function entryMode(column: Pick<Column, "entry_enforcement" | "entry_requirements">): EntryEnforcement | null {
  if (!column.entry_enforcement || (column.entry_requirements ?? []).length === 0) return null;
  return column.entry_enforcement;
}

/**
 * What an unmet requirement is called for a column: the pop-up's title and the
 * card sheet's marker, so the two never disagree. "Required to enter" would be
 * untrue on a Warn column, which lets the card in. Never "Finish these": the
 * card's "To finish" list does not block a move (#2974).
 */
export function entryNeedLabel(columnName: string, warnOnly: boolean): string {
  return warnOnly ? `Needed for ${columnName}` : `Required to enter ${columnName}`;
}

type CardInput = Pick<Card, "custom_field_values">;
type LaneInput = Pick<Swimlane, "id" | "not_applicable_field_ids">;

/**
 * The requirements of `column` that `card` does not meet in `lane`, in
 * requirement order. Empty when the column has no mode set (nothing is
 * evaluated), and for a requirement scoped away from the lane.
 */
export function unmetRequirements(
  card: CardInput, column: Pick<Column, "entry_enforcement" | "entry_requirements">,
  lane: LaneInput | null | undefined, ctx: EntryContext,
): ColumnEntryRequirement[] {
  if (entryMode(column) === null) return [];
  const index = entryIndex(ctx);
  const values = new Map<number, string>();
  for (const v of card.custom_field_values ?? []) values.set(v.field_definition, v.value);
  const laneId = lane?.id ?? null;
  const laneNa = new Set(lane?.not_applicable_field_ids ?? []);
  const unmet: ColumnEntryRequirement[] = [];
  for (const req of column.entry_requirements ?? []) {
    const set = scopeSet(req, index);
    if (!appliesInLane({ set_scope: set?.scope ?? null, set_lane_ids: set?.swimlanes ?? [], lane_id: laneId })) continue;
    const def = req.field_uid ? index.defsByUid.get(req.field_uid) : undefined;
    let setValues: Array<[string, string | null]> = [];
    if (req.operator === "set_complete" && set) {
      setValues = (index.defsBySetId.get(set.id) ?? []).map((d) => [d.field_type, values.get(d.id) ?? null]);
    }
    const met = conditionMet({
      operator: req.operator,
      operand: req.operand,
      field_type: def?.field_type ?? null,
      value: def ? values.get(def.id) ?? null : null,
      choice_resolutions: def?.choice_resolutions ?? null,
      lane_not_applicable: def ? laneNa.has(def.id) : false,
      set_values: setValues,
    });
    if (!met) unmet.push(req);
  }
  return unmet;
}

/** `unmetRequirements(...).length` for the card's own column and lane. */
export function cardEntryUnmetCount(
  card: CardInput & Pick<Card, "column" | "swimlane">, columns: Column[], swimlanes: LaneInput[], ctx: EntryContext,
): number {
  const column = columns.find((c) => c.id === card.column);
  if (!column || entryMode(column) === null) return 0;
  const lane = swimlanes.find((s) => s.id === card.swimlane);
  return unmetRequirements(card, column, lane, ctx).length;
}

/**
 * The field ids the card must still fill for its own column's requirements
 * (#2571): a field rule's field, or a set-complete rule's empty fields. The
 * card sheet marks each with `entryNeedLabel`. A rule whose field the
 * board no longer defines marks nothing (the count line still counts it).
 */
export function cardEntryUnmetFieldIds(
  card: CardInput & Pick<Card, "column" | "swimlane">, columns: Column[], swimlanes: LaneInput[], ctx: EntryContext,
): Set<number> {
  const ids = new Set<number>();
  const column = columns.find((c) => c.id === card.column);
  if (!column || entryMode(column) === null) return ids;
  const lane = swimlanes.find((s) => s.id === card.swimlane);
  const index = entryIndex(ctx);
  const values = new Map<number, string>();
  for (const v of card.custom_field_values ?? []) values.set(v.field_definition, v.value);
  for (const req of unmetRequirements(card, column, lane, ctx)) {
    if (req.operator === "set_complete") {
      const set = req.field_set_uid ? index.setsByUid.get(req.field_set_uid) : undefined;
      for (const d of set ? index.defsBySetId.get(set.id) ?? [] : []) {
        if (!isFilled(d.field_type, values.get(d.id) ?? null)) ids.add(d.id);
      }
      continue;
    }
    const def = req.field_uid ? index.defsByUid.get(req.field_uid) : undefined;
    if (def) ids.add(def.id);
  }
  return ids;
}

/** Whether a board has any column with a mode set: the filter facet is offered only then. */
export function boardHasEntryRequirements(columns: Column[]): boolean {
  return columns.some((c) => entryMode(c) !== null);
}

/** A move counts as forward (and is checked) only into a column further right. */
export function isForwardMove(columns: Pick<Column, "id" | "position">[], fromColumnId: number, to: Pick<Column, "id" | "position">): boolean {
  if (fromColumnId === to.id) return false;
  const from = columns.find((c) => c.id === fromColumnId);
  return from === undefined || to.position > from.position;
}


/**
 * The header's third line: "Entry: Block · Enterprise, Mid-market". No lane
 * suffix when some requirement covers every lane, "· 3 lanes" beyond two.
 * Null when the column evaluates nothing.
 */
export function entryHeaderLine(
  column: Column, swimlanes: Pick<Swimlane, "id" | "name" | "position">[], ctx: EntryContext,
): { text: string; mode: EntryEnforcement; laneNames: string[] } | null {
  const mode = entryMode(column);
  if (mode === null) return null;
  const ids = new Set<number>();
  let everyLane = false;
  for (const req of column.entry_requirements ?? []) {
    const lanes = requirementLaneIds(req, ctx);
    if (lanes === null) { everyLane = true; break; }
    lanes.forEach((id) => ids.add(id));
  }
  const names = everyLane ? [] : [...swimlanes].sort((a, b) => a.position - b.position).filter((s) => ids.has(s.id)).map((s) => s.name);
  if (!everyLane && names.length === swimlanes.length && swimlanes.length > 0) {
    return { text: `Entry: ${ENTRY_MODE_LABEL[mode]}`, mode, laneNames: [] };
  }
  const suffix = everyLane ? "" : names.length > 2 ? ` · ${names.length} lanes` : names.length > 0 ? ` · ${names.join(", ")}` : "";
  return { text: `Entry: ${ENTRY_MODE_LABEL[mode]}${suffix}`, mode, laneNames: names };
}

/** The card face's line: "1 requirement unmet" / "Overridden · 2 unmet"; dense: "2 unmet". */
export function entryFaceText(unmet: number, overridden: boolean, dense: boolean): string {
  if (dense) return `${unmet} unmet`;
  if (overridden) return `Overridden · ${unmet} unmet`;
  return `${unmet} requirement${unmet === 1 ? "" : "s"} unmet`;
}

/**
 * The card sheet's line under the column name (#2571): "1 entry requirement
 * for Proposal not met", or "Moved in anyway · 2 not met" once an override
 * let it in. Empty when nothing is unmet.
 */
export function cardEntryDetailLine(unmet: number, columnName: string, overridden: boolean): string {
  if (unmet <= 0) return "";
  if (overridden) return `Moved in anyway · ${unmet} not met`;
  return `${unmet} entry requirement${unmet === 1 ? "" : "s"} for ${columnName} not met`;
}

/** The Warn drag sentence: "Column "Proposal" has 2 entry requirements this card doesn't meet. The move will be flagged." */
export function entryWarnSentence(columnName: string, unmet: number): string {
  if (unmet <= 0) return "";
  return `Column "${columnName}" has ${unmet} entry requirement${unmet === 1 ? "" : "s"} this card doesn't meet. The move will be flagged.`;
}

/** How many of `cards` (a column's cards) do not meet that column's requirements in their own lane. */
export function columnEntryUnmetCount(
  column: Column, cards: Array<CardInput & Pick<Card, "swimlane" | "archived_at">>,
  swimlanes: LaneInput[], ctx: EntryContext,
): number {
  if (entryMode(column) === null) return 0;
  const lanes = new Map(swimlanes.map((s) => [s.id, s]));
  return cards.filter((c) => !c.archived_at && unmetRequirements(c, column, lanes.get(c.swimlane), ctx).length > 0).length;
}
