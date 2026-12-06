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
 * A chip marked `fits: false` (its value cannot render whole, #2910) is dropped before the budget
 * is applied, so the next chip in line can take its place.
 * Returns the survivors in their original order and how many were cut (the `+N`).
 */
export function fitChips<T extends { kind: ChipKind; fits?: boolean }>(chips: T[], budget: number): { shown: T[]; hidden: number } {
  const keep = new Set(chips.map((_, i) => i).filter((i) => chips[i].fits !== false));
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

/**
 * A pinned-field chip never shows a fragment of its value (#2910): "$4" for $4,250 reads as a real,
 * wrong number. The chip reserves its value's width first; its name gives way (down to nothing),
 * and when the value alone does not fit the row the chip is dropped into `+N` instead.
 *
 * `CHIP_CHROME_PX` is what a chip needs besides its value and any glyph: `px-1.5` on both sides
 * (12), the 1 px border (2) and the `gap-1` before the value (4).
 */
export const CHIP_CHROME_PX = 18;
/** The Dense field slot's share of the row (the budget table: at most 30%). */
export const DENSE_FIELD_SHARE = 0.3;
/** Sub-pixel rounding between the canvas measurement and the laid-out text. */
const FIT_SLACK_PX = 1;

/**
 * Whether a chip whose value text is `valuePx` wide (plus `extraPx` of glyphs or badge padding)
 * fits whole in `availablePx`. An unknown width (0: not measured yet, or no layout as in jsdom)
 * counts as fitting, so a render without layout keeps every chip.
 */
export function chipValueFits(valuePx: number, extraPx: number, availablePx: number): boolean {
  if (availablePx <= 0) return true;
  return valuePx + CHIP_CHROME_PX + extraPx + FIT_SLACK_PX <= availablePx;
}

/**
 * Whether a Dense chip's field name is worth drawing in the room the value leaves it (#2923). The name
 * ellipsizes as the room shrinks, and a single letter plus the ellipsis ("D…") names nothing, so it
 * hides entirely: the chip keeps the value and the name stays in the title and the spoken label.
 * `twoLetterPx` is the width of the name's first two letters plus an ellipsis. An unknown width
 * (`roomPx` of 0 or less: no layout) keeps the name, like `chipValueFits`.
 */
export function pinnedNameLegible(roomPx: number, twoLetterPx: number): boolean {
  if (roomPx <= 0) return true;
  return roomPx >= twoLetterPx;
}
