import type { Card, Column, CustomFieldDefinition } from "../types";
import { NUMBER_DECIMALS_MAX, formatNumberValue } from "./customFieldValue";
import { parseFiniteExact, roundExact, sumExact, toPlainExact, type Exact } from "./exactNumber";

/**
 * Swimlane number rollup (#2275): the band's "$413k open". The board picks one
 * card number field (`Board.swimlane_rollup_field`); each lane sums it over its
 * open cards. Computed here from the /full/ cards rather than by the server, so
 * every card create, move, update and archive event that already keeps the
 * card list current also keeps the rollup current, with no new event type.
 */

/**
 * The definition to sum, or null for no rollup: the setting is unset, the
 * field was deleted (the server nulls the setting, but a WS race can arrive
 * first), or the field was retyped away from number (the server keeps the id
 * so undoing the retype restores the rollup; until then there is nothing to sum).
 */
export function resolveRollupField(
  fieldId: number | null | undefined,
  definitions: CustomFieldDefinition[] | undefined,
): CustomFieldDefinition | null {
  if (fieldId == null) return null;
  const def = (definitions ?? []).find((d) => d.id === fieldId);
  return def && def.field_type === "number" ? def : null;
}

export interface LaneRollup {
  /** The sum, rounded to the most decimal places any summed value had. */
  total: number;
  /** The sum formatted with the field's prefix, suffix and decimals. */
  text: string;
  /** How many cards contributed a value. */
  count: number;
  fieldName: string;
}

/**
 * Sum `field` over the lane's open cards: cards in `laneId`, not archived, and
 * not in a column marked done. Blank, missing and non-numeric values are
 * skipped, so a card without a value adds nothing rather than hiding the total.
 *
 * Deliberately NOT the lane's `limit_column_ids` (#1150): those choose what
 * counts toward a limit, while "open" here means "not done" on every board, as
 * the spec's "$413k open" reads. Independent of the active filter, like the
 * lane's WIP count (`laneUsage`).
 *
 * Returns null when there is no field to sum.
 */
export function laneRollup(
  laneId: number,
  field: CustomFieldDefinition | null | undefined,
  columns: Column[],
  cards: Card[],
): LaneRollup | null {
  if (!field || field.field_type !== "number") return null;
  const doneColumnIds = new Set(columns.filter((c) => c.is_done).map((c) => c.id));
  const values: Exact[] = [];
  for (const card of cards) {
    if (card.swimlane !== laneId || card.archived_at || doneColumnIds.has(card.column)) continue;
    const entry = (card.custom_field_values ?? []).find((v) => v.field_definition === field.id);
    // Strict parsing (#3016): `0x10` is not a number. No magnitude bound, so
    // values of 10^15 and above (digits past 2^53 included) are summed; only
    // a value beyond the double range (`1e400`) is skipped, as before.
    const exact = parseFiniteExact(entry?.value ?? "");
    if (exact) values.push(exact);
  }
  // Exact decimal sum (#3016), at the most places any summed value had, at
  // most NUMBER_DECIMALS_MAX as before; an empty lane is 0. `toPlainExact`
  // never prints a negative zero.
  const sum = toPlainExact(roundExact(sumExact(values) ?? { units: 0n, scale: 0 }, NUMBER_DECIMALS_MAX));
  return {
    total: Number(sum),
    text: formatNumberValue(sum, {
      prefix: field.number_prefix,
      suffix: field.number_suffix,
      decimals: field.number_decimals,
    }),
    count: values.length,
    fieldName: field.name,
  };
}
