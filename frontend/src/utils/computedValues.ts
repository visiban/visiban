import type { ComputedValueInput } from "../api/computedValues";
import type {
  BoardFull, Card, Column, ComputedValueAggregate, ComputedValueCardScope, ComputedValueDefinition,
  ComputedValueGroupBy, ComputedValueGroupResult, ComputedValueLaneResult, CustomFieldDefinition,
} from "../types";
import { NUMBER_DECIMALS_MAX, formatNumberValue } from "./customFieldValue";
import { divideExact, fractionDigitsExact, parseBoundedExact, sumExact, toPlainExact, type Exact } from "./exactNumber";

/** `ComputedValueDefinition.MAX_PER_BOARD` and `.LABEL_MAX_LENGTH` on the server. */
export const COMPUTED_VALUE_MAX_PER_BOARD = 8;
export const COMPUTED_VALUE_LABEL_MAX = 24;
/** `MAX_SUMMARY_PER_BOARD` on the server: Summary widgets have their own cap (#2664). */
export const COMPUTED_VALUE_MAX_SUMMARY_PER_BOARD = 8;
/** A Summary widget table with more groups than this scrolls in its own region (#2664). */
export const SUMMARY_WIDGET_SCROLL_ROWS = 12;
/** Places a previewed average keeps; display rounding happens once, in `formatComputedValue`. */
const AVERAGE_PREVIEW_PLACES = 20;
/** Values a band shows before the rest go behind +N. */
export const COMPUTED_VALUE_BAND_VISIBLE = 2;

export const AGGREGATE_LABELS: Record<ComputedValueAggregate, string> = {
  sum: "Sum", average: "Average", min: "Minimum", max: "Maximum", count: "Count",
};

export const CARD_SCOPE_LABELS: Record<ComputedValueCardScope, string> = {
  all: "All cards",
  open: "Cards not in a done column",
  label: "Cards with a label",
  columns: "Cards in chosen columns",
};

/** Mirrors the server's `default_computed_value_label`. */
export function defaultComputedValueLabel(aggregate: ComputedValueAggregate, fieldName: string | null): string {
  const name = fieldName ?? "Card";
  const label = {
    sum: `${name} total`,
    average: `Average ${name}`,
    min: `Lowest ${name}`,
    max: `Highest ${name}`,
    count: `${name} count`,
  }[aggregate];
  return label.slice(0, COMPUTED_VALUE_LABEL_MAX);
}

export type NumberFormat = Pick<CustomFieldDefinition, "number_prefix" | "number_suffix" | "number_decimals">;

/**
 * One value as a band or the share page's lane panel draws it (#3224): everything the
 * presentational `SwimlaneValuesBand` needs, so the share page does not fake definitions.
 */
export interface BandValue {
  key: string | number;
  label: string;
  aggregate: ComputedValueAggregate;
  format: NumberFormat | null;
  /** The value reads a number field (drives "N cards have no number"). */
  hasField: boolean;
  /** Null while loading; never null on the share page. */
  lane: ComputedValueLaneResult | null;
  /** The visible filter suffix ("of shown", "whole lane"), null with no filter. */
  suffix: string | null;
  /** The spoken filter clause ("shown cards only", "whole swimlane"), null with no filter. */
  spokenScope: string | null;
  changed: boolean;
}

/**
 * A computed number as text. Null is an em dash, never 0. A count is a bare
 * integer. Other aggregates use the field's prefix, suffix and decimals; an
 * average shows one more decimal than the field, at most 2. Thousands are
 * always grouped and nothing is abbreviated.
 */
export function formatComputedValue(
  value: number | null,
  aggregate: ComputedValueAggregate,
  field: NumberFormat | null | undefined,
): string {
  if (value === null) return "—";
  if (aggregate === "count") return value.toLocaleString("en-US");
  const set = field?.number_decimals ?? null;
  let decimals: number;
  if (aggregate === "average") decimals = set === null ? fractionDigitsExact(String(value), 2) : Math.min(set + 1, 2);
  else decimals = set ?? fractionDigitsExact(String(value), NUMBER_DECIMALS_MAX);
  return formatNumberValue(String(value), {
    prefix: field?.number_prefix,
    suffix: field?.number_suffix,
    decimals,
  });
}

/**
 * One lane's value for an unsaved or saved definition, from the cards already
 * loaded. Used only by Board settings (preview and sample values): the server
 * has no preview endpoint. The band must use `results`, not this. Mirrors
 * `boards.services.computed_values`, including "a missing scope input counts no cards".
 */
export function previewComputedValue(
  def: Pick<ComputedValueInput, "aggregate" | "field" | "card_scope" | "scope_label" | "scope_column_ids">,
  laneId: number,
  cards: Card[],
  columns: Column[],
  fields: CustomFieldDefinition[],
): ComputedValueLaneResult {
  const done = new Set(columns.filter((c) => c.is_done).map((c) => c.id));
  const scoped = new Set(def.scope_column_ids);
  const inScope = cards.filter((card) => {
    if (card.swimlane !== laneId || card.archived_at) return false;
    if (def.card_scope === "all") return true;
    if (def.card_scope === "open") return !done.has(card.column);
    if (def.card_scope === "label") return def.scope_label !== null && card.labels.some((l) => l.id === def.scope_label);
    if (def.card_scope === "columns") return scoped.has(card.column);
    return false;
  });
  const result = { swimlane_id: laneId, cards: inScope.length };
  if (def.field === null) {
    return { ...result, value: def.aggregate === "count" ? inScope.length : null, without_number: 0 };
  }
  const isNumber = fields.some((f) => f.id === def.field && f.field_type === "number");
  const numbers: Exact[] = [];
  for (const card of inScope) {
    const raw = card.custom_field_values?.find((v) => v.field_definition === def.field)?.value.trim() ?? "";
    // The server's bounds: magnitude below 10^15, and not a nonzero value under 10^-30.
    const exact = isNumber && raw !== "" ? parseBoundedExact(raw) : null;
    if (exact) numbers.push(exact);
  }
  let value: number | null = null;
  if (def.aggregate === "count") value = numbers.length;
  else if (numbers.length > 0) {
    // Exact decimal sum (#3016). An average keeps 20 places, like the server's
    // unrounded quotient, so `formatComputedValue` is the only rounding step
    // (rounding here as well would round twice: 4.5454 -> 4.55 -> 4.6).
    const sum = sumExact(numbers) as Exact;
    if (def.aggregate === "sum") value = Number(toPlainExact(sum));
    else if (def.aggregate === "average") {
      value = Number(toPlainExact(divideExact(sum, numbers.length, AVERAGE_PREVIEW_PLACES)));
    } else {
      const floats = numbers.map((e) => Number(toPlainExact(e)));
      value = def.aggregate === "min" ? Math.min(...floats) : Math.max(...floats);
    }
  }
  return { ...result, value, without_number: inScope.length - numbers.length };
}

/** The row's meta line, e.g. "Sum of Seats · All cards · follows the board filter". */
export function computedValueMeta(
  def: ComputedValueDefinition,
  fields: CustomFieldDefinition[],
  labels: { id: number; name: string }[],
  columns: { id: number; name: string }[],
): string {
  const field = fields.find((f) => f.id === def.field);
  const what = def.field === null
    ? "Count of cards"
    : `${AGGREGATE_LABELS[def.aggregate]} of ${field?.name ?? "a deleted field"}${field && field.field_type !== "number" ? " (no longer a number field)" : ""}`;
  let scope = CARD_SCOPE_LABELS[def.card_scope];
  if (def.card_scope === "label") {
    const label = labels.find((l) => l.id === def.scope_label);
    scope = label ? `Cards labeled ${label.name}` : "Label deleted, counts no cards";
  } else if (def.card_scope === "columns") {
    const names = columns.filter((c) => def.scope_column_ids.includes(c.id)).map((c) => c.name);
    scope = names.length > 0 ? `Cards in ${names.join(", ")}` : "No columns left, counts no cards";
  }
  const filter = def.filter_mode === "follow" ? "follows the board filter" : "whole swimlane";
  return `${what} · ${scope} · ${filter}`;
}

/** The visible suffix: only while a filter is on. A Summary widget's whole-lane mode reads "whole board" (#2664). */
export function computedValueSuffix(def: ComputedValueDefinition, filterActive: boolean): string | null {
  if (!filterActive) return null;
  if (def.filter_mode === "whole_lane") return def.placement === "summary" ? "whole board" : "whole lane";
  return "of shown";
}

/**
 * The value as one spoken sentence: "Seats total, 450, shown cards only, 2 cards have no number".
 * Null `lane` is loading. An empty sum, average, minimum or maximum is "no values", never a dash.
 */
export function computedValueSentence(
  def: ComputedValueDefinition,
  lane: ComputedValueLaneResult | null,
  field: CustomFieldDefinition | null,
  filterActive: boolean,
): string {
  return bandValueSentence({
    key: def.id, label: def.label, aggregate: def.aggregate, format: field, hasField: def.field !== null,
    lane, suffix: null, changed: false,
    spokenScope: filterActive ? (def.filter_mode === "whole_lane" ? "whole swimlane" : "shown cards only") : null,
  });
}

/** `computedValueSentence` for a `BandValue` (#3224): the board band and the share page speak alike. */
export function bandValueSentence(v: BandValue): string {
  if (v.lane === null) return `${v.label}, loading`;
  const parts = [v.label, v.lane.value === null ? "no values" : formatComputedValue(v.lane.value, v.aggregate, v.format)];
  if (v.spokenScope) parts.push(v.spokenScope);
  if (v.hasField && v.lane.without_number > 0) {
    parts.push(v.lane.without_number === 1 ? "1 card has no number" : `${v.lane.without_number} cards have no number`);
  }
  return parts.join(", ");
}

// ── Summary widgets (#2664) ──────────────────────────────────────────────────

/** A widget table's value column header, by aggregate. */
export const AGGREGATE_HEADERS: Record<ComputedValueAggregate, string> = {
  sum: "Total", average: "Average", min: "Lowest", max: "Highest", count: "Cards",
};

/** The total row's label; none for an average (an average of averages is wrong). */
export const SUMMARY_TOTAL_LABELS: Record<ComputedValueAggregate, string | null> = {
  sum: "Total", count: "Total", min: "Lowest overall", max: "Highest overall", average: null,
};

/** The grouping as a noun: "column", "swimlane" or the dropdown field's name. */
export function summaryWidgetGroupingNoun(
  groupBy: ComputedValueGroupBy,
  groupField: number | null,
  fields: CustomFieldDefinition[],
): string {
  if (groupBy === "column") return "column";
  if (groupBy === "swimlane") return "swimlane";
  return fields.find((f) => f.id === groupField)?.name ?? "a deleted field";
}

/** The calculation in words: "Sum of Seats", "Average Seats", "Count of cards". */
export function summaryWidgetCalculation(def: Pick<ComputedValueDefinition, "aggregate" | "field">, fields: CustomFieldDefinition[]): string {
  if (def.field === null || def.aggregate === "count") return "Count of cards";
  const name = fields.find((f) => f.id === def.field)?.name ?? "a deleted field";
  return { sum: `Sum of ${name}`, average: `Average ${name}`, min: `Lowest ${name}`, max: `Highest ${name}` }[def.aggregate];
}

/** A widget's meta line, e.g. "Sum of Seats by column · Cards not in a done column". */
export function summaryWidgetMeta(def: ComputedValueDefinition, fields: CustomFieldDefinition[]): string {
  return `${summaryWidgetCalculation(def, fields)} by ${summaryWidgetGroupingNoun(def.group_by, def.group_field, fields)} · ${CARD_SCOPE_LABELS[def.card_scope]}`;
}

/** The key of one group's number in `changed`. */
export const computedValueGroupKey = (definitionId: number, group: Pick<ComputedValueGroupResult, "kind" | "id" | "choice">) =>
  `${definitionId}:g:${group.kind}:${group.id ?? group.choice ?? ""}`;

/**
 * A group's row name, or null when its column or swimlane is gone (the event that removed it
 * already triggered a re-read, so the row is skipped rather than named "unknown").
 */
export function computedValueGroupName(group: Pick<ComputedValueGroupResult, "kind" | "id" | "choice">, board: Pick<BoardFull, "swimlanes" | "columns">): string | null {
  if (group.kind === "swimlane") return board.swimlanes.find((l) => l.id === group.id)?.name ?? null;
  if (group.kind === "column") return board.columns.find((c) => c.id === group.id)?.name ?? null;
  if (group.kind === "choice") return group.choice;
  if (group.kind === "other") return "Not a current choice";
  return "No value";
}

/**
 * The total row. Exact because the groups partition the cards. Null value is the em dash;
 * null result means no total row (an average).
 */
export function summaryWidgetTotal(
  aggregate: ComputedValueAggregate,
  groups: readonly Pick<ComputedValueGroupResult, "value" | "cards">[],
): { value: number | null; cards: number } | null {
  if (aggregate === "average") return null;
  const cards = groups.reduce((n, g) => n + g.cards, 0);
  const values = groups.map((g) => g.value).filter((v): v is number => v !== null);
  if (aggregate === "count") return { value: values.reduce((a, b) => a + b, 0), cards };
  if (values.length === 0) return { value: null, cards };
  if (aggregate === "sum") {
    // Decimal-exact like the server: float addition would show 0.30000000000000004.
    const exact = values.map((v) => parseBoundedExact(String(v))).filter((e): e is Exact => e !== null);
    const sum = exact.length === values.length ? sumExact(exact) : null;
    return { value: sum ? Number(toPlainExact(sum)) : values.reduce((a, b) => a + b, 0), cards };
  }
  return { value: aggregate === "min" ? Math.min(...values) : Math.max(...values), cards };
}

/** One preview group: a name and its value. */
export interface PreviewGroup { name: string; value: number | null; cards: number; withoutNumber: number }

/**
 * A Summary widget's groups from the loaded cards, in table order: Board settings' preview only
 * (Summary itself always reads `results`). Choices first, then values no longer a choice, then
 * cards with no value (each only when it has cards), like the server.
 */
export function previewGroups(
  def: Pick<ComputedValueInput, "aggregate" | "field" | "card_scope" | "scope_label" | "scope_column_ids"> & { group_by: ComputedValueGroupBy; group_field: number | null },
  board: Pick<BoardFull, "cards" | "columns" | "swimlanes" | "custom_field_definitions">,
): PreviewGroup[] {
  const fields = board.custom_field_definitions ?? [];
  // Re-key every card to its group, then reuse the lane preview with the group key standing in for the lane.
  const run = (inGroup: (c: Card) => boolean) => previewComputedValue(def, 0, board.cards.filter((c) => inGroup(c)).map((c) => ({ ...c, swimlane: 0 })), board.columns, fields);
  const out = (name: string, r: ComputedValueLaneResult) => ({ name, value: r.value, cards: r.cards, withoutNumber: r.without_number });
  if (def.group_by === "swimlane") return board.swimlanes.map((l) => out(l.name, run((c) => c.swimlane === l.id)));
  if (def.group_by === "column") return board.columns.map((col) => out(col.name, run((c) => c.column === col.id)));
  const field = fields.find((f) => f.id === def.group_field && f.field_type === "dropdown");
  if (!field) return [];
  const choices = field.choices ?? [];
  const valueOf = (c: Card) => c.custom_field_values?.find((v) => v.field_definition === field.id)?.value.trim() ?? "";
  const groups = choices.map((choice) => out(choice, run((c) => valueOf(c) === choice)));
  const other = run((c) => valueOf(c) !== "" && !choices.includes(valueOf(c)));
  const none = run((c) => valueOf(c) === "");
  if (other.cards > 0) groups.push(out("Not a current choice", other));
  if (none.cards > 0) groups.push(out("No value", none));
  return groups;
}
