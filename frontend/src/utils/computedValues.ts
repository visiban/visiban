import type { ComputedValueInput } from "../api/computedValues";
import type {
  Card, Column, ComputedValueAggregate, ComputedValueCardScope, ComputedValueDefinition,
  ComputedValueLaneResult, CustomFieldDefinition,
} from "../types";
import { NUMBER_DECIMALS_MAX, formatNumberValue } from "./customFieldValue";
import { divideExact, fractionDigitsExact, parseBoundedExact, sumExact, toPlainExact, type Exact } from "./exactNumber";

/** `ComputedValueDefinition.MAX_PER_BOARD` and `.LABEL_MAX_LENGTH` on the server. */
export const COMPUTED_VALUE_MAX_PER_BOARD = 8;
export const COMPUTED_VALUE_LABEL_MAX = 24;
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

type NumberFormat = Pick<CustomFieldDefinition, "number_prefix" | "number_suffix" | "number_decimals">;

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

/** The visible suffix: only while a filter is on. */
export function computedValueSuffix(def: ComputedValueDefinition, filterActive: boolean): string | null {
  if (!filterActive) return null;
  return def.filter_mode === "whole_lane" ? "whole lane" : "of shown";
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
  if (lane === null) return `${def.label}, loading`;
  const parts = [def.label, lane.value === null ? "no values" : formatComputedValue(lane.value, def.aggregate, field)];
  if (filterActive) parts.push(def.filter_mode === "whole_lane" ? "whole swimlane" : "shown cards only");
  if (def.field !== null && lane.without_number > 0) {
    parts.push(lane.without_number === 1 ? "1 card has no number" : `${lane.without_number} cards have no number`);
  }
  return parts.join(", ");
}
