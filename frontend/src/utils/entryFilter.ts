/**
 * The "Entry requirements" filter facet (#2656): Any (absent) / unmet / overridden.
 * Optional and absent from EMPTY_FILTER, like `plannedFilter`, so every filter
 * saved before 1.3 still loads as Any.
 */
import type { Card } from "../types";

export type EntryFilter = "unmet" | "overridden";

/** A stored, saved or URL value, or `undefined` (Any) for anything else. */
export function sanitizeEntryFilter(v: unknown): EntryFilter | undefined {
  return v === "unmet" || v === "overridden" ? v : undefined;
}

/**
 * `unmet`: the card does not meet its own column's requirements in its lane.
 * `overridden`: the card was overridden into its current column and still does
 * not meet them (what the face shows as "Overridden · N unmet"). Without the
 * per-card counts an active filter matches nothing (deny on absent input, #1075).
 */
export function matchesEntryFilter(
  card: Pick<Card, "id" | "entry_override_at">, f: EntryFilter | undefined,
  unmetByCard: ReadonlyMap<number, number> | undefined,
): boolean {
  if (f === undefined) return true;
  if (!unmetByCard) return false;
  const unmet = (unmetByCard.get(card.id) ?? 0) > 0;
  return f === "unmet" ? unmet : unmet && !!card.entry_override_at;
}

/** The panel row's value, `null` for Any. */
export function entryFilterLabel(f: EntryFilter | undefined): string | null {
  return f === "unmet" ? "Unmet entry requirements" : f === "overridden" ? "Overridden" : null;
}

/** The removable chip's text. */
export function entryFilterChipLabel(f: EntryFilter): string {
  return f === "unmet" ? "Entry: unmet" : "Entry: overridden";
}
