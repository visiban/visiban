// Computed value definitions and results (#1851). Its own module so board code
// that mocks `api/boards` is unaffected.
import client from "./client";
import type { ComputedValueDefinition, ComputedValuePlacement, ComputedValueResult } from "../types";

/**
 * The writable fields of `ComputedValueDefinitionSerializer`. `placement` is set at create only
 * (the server refuses a change, so an edit never sends it); `group_by` and `group_field` are a
 * Summary widget's grouping (#2664). All three are optional: a swimlane value omits them.
 */
export type ComputedValueInput = Pick<
  ComputedValueDefinition,
  "label" | "aggregate" | "field" | "card_scope" | "scope_label" | "scope_column_ids" | "filter_mode"
> & Partial<Pick<ComputedValueDefinition, "placement" | "group_by" | "group_field" | "show_on_share_link">>;

const base = (boardId: number) => `/api/v1/boards/${boardId}/computed-values/`;

export const listComputedValues = (boardId: number) =>
  client.get<ComputedValueDefinition[]>(base(boardId)).then((r) => r.data);

export const createComputedValue = (boardId: number, data: ComputedValueInput) =>
  client.post<ComputedValueDefinition>(base(boardId), data).then((r) => r.data);

export const updateComputedValue = (boardId: number, id: number, data: Partial<ComputedValueInput>) =>
  client.patch<ComputedValueDefinition>(`${base(boardId)}${id}/`, data).then((r) => r.data);

export const deleteComputedValue = (boardId: number, id: number) =>
  client.delete(`${base(boardId)}${id}/`).then(() => undefined);

export const reorderComputedValues = (boardId: number, order: number[]) =>
  client.post<ComputedValueDefinition[]>(`${base(boardId)}reorder/`, { order }).then((r) => r.data);

/** Most ids one `results` request may name (`MAX_CARD_IDS` on the server). */
export const COMPUTED_VALUE_MAX_CARD_IDS = 1000;

/** The filter a `results` read applies: the shown cards, or the hidden ones. Never both. */
export type ComputedValueFilterParams = { cards: number[] } | { hidden: number[] };

/**
 * The shorter of the shown and hidden id lists for a filtered board. Returns
 * null when both are over the server's limit, so the caller cannot ask for a
 * filtered result at all (it must not fall back to an unfiltered number).
 */
export function computedValueFilterParams(
  allCardIds: readonly number[],
  shownCardIds: ReadonlySet<number>,
): ComputedValueFilterParams | null {
  const shown = allCardIds.filter((id) => shownCardIds.has(id));
  const hidden = allCardIds.filter((id) => !shownCardIds.has(id));
  const params = shown.length <= hidden.length ? { cards: shown } : { hidden };
  return Math.min(shown.length, hidden.length) <= COMPUTED_VALUE_MAX_CARD_IDS ? params : null;
}

/**
 * Omit `filter` when no board filter is on. An empty `cards` list means "nothing is shown".
 * `placement` narrows the read to one placement's definitions (#2664); omitted reads every one.
 */
export const getComputedValueResults = (
  boardId: number,
  filter?: ComputedValueFilterParams,
  placement?: ComputedValuePlacement,
) => {
  const filterParams = !filter
    ? undefined
    : "cards" in filter
      ? { cards: filter.cards.join(",") }
      : { hidden: filter.hidden.join(",") };
  const params = placement ? { ...filterParams, placement } : filterParams;
  return client.get<ComputedValueResult[]>(`${base(boardId)}results/`, { params }).then((r) => r.data);
};
