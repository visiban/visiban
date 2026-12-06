/**
 * Card face density budgets (#2887 slice 1, #2892). Ceilings at rest per tier; the cut order is
 * subtitle, context, labels after the first, pinned fields after the first, counts, then the due date
 * when it is not the lead. Never cut: title, lead signal, owner, weight where limits use it.
 */
export const FACE_BUDGET = {
  comfortable: { chips: 3, counts: 3 },
  standard: { chips: 2, counts: 2 },
} as const;

export type ChipKind = "priority" | "pinned" | "label";

/**
 * Fit chips into `budget`, dropping in the spec's cut order (labels after the first, then pinned
 * fields after the first, then the first label, then the first pinned field; priority is never cut).
 * Returns the survivors in their original order and how many were cut (the `+N`).
 */
export function fitChips<T extends { kind: ChipKind }>(chips: T[], budget: number): { shown: T[]; hidden: number } {
  const keep = new Set(chips.map((_, i) => i));
  const idx = (kind: ChipKind) => chips.map((c, i) => (c.kind === kind ? i : -1)).filter((i) => i >= 0);
  const labels = idx("label");
  const pinned = idx("pinned");
  // Cut candidates, in order: later labels, later pinned, the first label, the first pinned.
  const order = [
    ...labels.slice(1).reverse(),
    ...pinned.slice(1).reverse(),
    ...labels.slice(0, 1),
    ...pinned.slice(0, 1),
  ];
  for (const i of order) {
    if (keep.size <= budget) break;
    keep.delete(i);
  }
  const shown = chips.filter((_, i) => keep.has(i));
  return { shown, hidden: chips.length - shown.length };
}
