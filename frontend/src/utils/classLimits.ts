/**
 * Class of service limits (#1103), the client twin of `boards/services/class_limits.py`.
 *
 * A board names one of its dropdown fields as its class of service (`Board.class_of_service_field`), and a column can
 * limit how many cards of each choice it holds (`Column.class_wip_limits`). A card's class is its value for that
 * field; there is no separate card field. Every reader goes through this file, so "which limits apply" has one answer:
 * stored limits count only while they were written for the board's current class field.
 */
import type { Card, ClassWipLimits, Column, CustomFieldDefinition } from "../types";

/** The board parts a class limit is read from. */
export interface ClassBoard {
  class_of_service_field?: number | null;
  custom_field_definitions?: CustomFieldDefinition[];
}

const NO_LIMITS: ReadonlyMap<string, number> = new Map();

/** `class name -> limit` for the limits of `column` that apply now. Empty for a missing, inert or malformed value. */
export function activeClassLimits(column: Pick<Column, "class_wip_limits">, classField: number | null | undefined): ReadonlyMap<string, number> {
  const stored = column.class_wip_limits;
  if (classField == null || !stored || stored.field !== classField || !stored.limits) return NO_LIMITS;
  return new Map(Object.entries(stored.limits).filter(([, n]) => Number.isInteger(n) && n > 0));
}

/** The card's class, or "" for none (no class field, or no value). */
export function cardClass(card: Partial<Pick<Card, "custom_field_values">>, classField: number | null | undefined): string {
  if (classField == null) return "";
  return card.custom_field_values?.find((v) => v.field_definition === classField)?.value ?? "";
}

/** The board's class field when it is still a dropdown on the board, else null. */
export function classFieldOf(board: ClassBoard | null | undefined): CustomFieldDefinition | null {
  const id = board?.class_of_service_field;
  if (id == null) return null;
  return board?.custom_field_definitions?.find((d) => d.id === id && d.field_type === "dropdown") ?? null;
}

export interface ClassLimitRow {
  name: string;
  count: number;
  limit: number;
  state: "under" | "at" | "over";
}

/**
 * One row per class the column limits, in the field's choice order, counting the column's active cards in every
 * swimlane as the server does. `cards` may hold other columns' cards; they are ignored.
 */
export function classLimitRows(
  column: Pick<Column, "id" | "class_wip_limits">,
  field: Pick<CustomFieldDefinition, "id" | "choices"> | null,
  cards: readonly Card[],
): ClassLimitRow[] {
  const limits = activeClassLimits(column, field?.id);
  if (!field || limits.size === 0) return [];
  const counts = new Map<string, number>();
  for (const c of cards) {
    if (c.column !== column.id || c.archived_at) continue;
    const name = cardClass(c, field.id);
    if (limits.has(name)) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return field.choices.filter((name) => limits.has(name)).map((name) => {
    const limit = limits.get(name)!;
    const count = counts.get(name) ?? 0;
    return { name, count, limit, state: count > limit ? "over" : count === limit ? "at" : "under" };
  });
}

/** What a class limit row says beside its name: "1/1 · At limit", "Over WIP · 2/1", "0/1". Words, never tone alone. */
export function classLimitReading(row: ClassLimitRow): string {
  if (row.state === "over") return `Over WIP · ${row.count}/${row.limit}`;
  return `${row.count}/${row.limit}${row.state === "at" ? " · At limit" : ""}`;
}

/** Column settings' inputs, one per choice: the text typed for each class that has a limit. */
export type ClassLimitDraft = Record<string, string>;

/** The draft for a stored value, whichever field it was written for: an inert value stays itself until edited. */
export function classLimitDraft(stored: ClassWipLimits | null | undefined): ClassLimitDraft {
  return Object.fromEntries(Object.entries(stored?.limits ?? {}).filter(([, n]) => n > 0).map(([name, n]) => [name, String(n)]));
}

/** The value to save for a draft: blank and 0 mean no limit (#3245), and no limits at all is null, as the server stores it. */
export function classLimitsFromDraft(field: number | null | undefined, draft: ClassLimitDraft): ClassWipLimits | null {
  if (field == null) return null;
  const limits = Object.fromEntries(
    Object.entries(draft).map(([name, text]) => [name, parseInt(text)] as const).filter(([, n]) => n > 0),
  );
  return Object.keys(limits).length > 0 ? { field, limits } : null;
}
