import type { CardDensity } from "../../types";

/**
 * #3317: a Compact cell fits as many cards across as keep the density's minimum card width, with no cap. The cell's
 * own width decides (sub-columns apply it to theirs), not the viewport. `min(…, 100%)` keeps a cell narrower than the
 * minimum at one card of the cell's width instead of overflowing it.
 *
 * Literal strings so Tailwind generates each class. The minimum is a custom property set on the cell and inherited
 * by its sub-columns: Comfortable 20rem, Standard 17.5rem, Dense 12rem; +4rem at a coarse pointer (the row reserves
 * pl-5 for the selection box and pr-11 for the 44 px ⋯).
 */
export const COMPACT_GRID = "grid gap-1.5 content-start [grid-template-columns:repeat(auto-fill,minmax(min(var(--compact-card-min),100%),1fr))]";

export const COMPACT_CARD_MIN: Record<CardDensity, string> = {
  comfortable: "[--compact-card-min:20rem] [@media(pointer:coarse)]:[--compact-card-min:24rem]",
  standard: "[--compact-card-min:17.5rem] [@media(pointer:coarse)]:[--compact-card-min:21.5rem]",
  dense: "[--compact-card-min:12rem] [@media(pointer:coarse)]:[--compact-card-min:16rem]",
};
