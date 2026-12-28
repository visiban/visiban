/**
 * #3317: the drop plan for the Compact card's one-line row. Pure, so the order is tested without layout.
 *
 * The row is: signal glyph · title · signal word · Reassign · value 1 · value 2 · `+N` · owner. The title keeps a
 * floor and never drops; the glyph, the `⇄` and the owner never drop either (they are `fixed`). Everything else
 * drops whole, never sliced, in a fixed order until the title keeps its floor. One pass: the caller measures every
 * item once (dropped items stay in the DOM, so their widths are still known) and this decides what shows.
 */

/** A droppable slot. `reassign` never disappears: dropping it means its short form `⇄` (its `shortWidth`). */
export type RowDropId = "signalWord" | "reassign" | "v1" | "v2" | "more" | "callout" | `sec-${"overdue" | "due-soon" | "stale" | "entry"}`;

export interface RowDropItem {
  id: RowDropId;
  /** Width of the item as drawn in full, in px. */
  width: number;
  /** Width of its short form (Reassign only). Absent: the item drops whole. */
  shortWidth?: number;
}

export interface RowDropInput {
  /** The droppable items that are present on this card (a card with no signal has no `signalWord`). */
  items: RowDropItem[];
  /** Widths of the items that never drop (signal glyph, owner), in px. */
  fixed?: number[];
  /** The row's content width, in px. */
  available: number;
  /** The flex gap between items, in px. */
  gap: number;
  /** The title's floor, in px (7.5rem; 6.5rem at Dense). Yields only to the fixed items. */
  titleFloor: number;
  /** Drop order, first to drop first. */
  order: readonly RowDropId[];
  /** Values that are hidden whatever the width (beyond value 2, or never drawn, like a text field). */
  alwaysHidden?: number;
  /** Signals on the card (overdue, due soon, stale, blocked, needs reassignment). */
  signalCount?: number;
  /** The card's width, in px: the two-values guarantee applies from `GUARANTEE_CARD_WIDTH`. */
  cardWidth?: number;
}

export interface RowDropPlan {
  /** Items drawn on the line (a `reassign` here may be in its short form, see `short`). */
  shown: RowDropId[];
  /** True when Reassign shows its short form `⇄`. */
  short: boolean;
  /** How many values `+N` counts (dropped values plus the always-hidden ones). */
  hiddenValueCount: number;
}

// Keep priority, highest first (#3317): title, glyph, `⇄`, owner never drop; `+N`; Reassign word (touch); value 1;
// signal word; Reassign word (mouse); value 2. The lists below are that ladder read from the bottom.
/** Fine pointer: value 2, then the Reassign word, then the signal word, then value 1, then `+N`. */
export const MOUSE_ORDER: readonly RowDropId[] = ["v2", "reassign", "signalWord", "v1", "more"];
/** Coarse pointer: the Reassign word outranks the values (a bare `⇄` is unexplained on touch). */
export const TOUCH_ORDER: readonly RowDropId[] = ["v2", "signalWord", "v1", "reassign", "more"];

/**
 * #3329: the Dense row's right-hand cluster (lead · stale callout · secondary glyphs · field or `+1`). The lead is
 * `fixed`: its glyph alone, when it has one. The field gives way to `+1` first, then the glyphs (last first), the
 * callout and the lead's word, and the `+1` last (#2924: it drops only where not even the lead's glyph and the `+1` fit
 * beside the title's minimum, or beside the Reassign chip; the widths are in ui-conventions/cards.md).
 * The Reassign short form and the title yield in CSS.
 */
export const DENSE_ORDER: readonly RowDropId[] = ["v1", "sec-entry", "sec-stale", "sec-due-soon", "sec-overdue", "callout", "signalWord", "more"];

/** Owner decision 1: from this card width, a card with at most one signal keeps both values (fine pointer; see below). */
export const GUARANTEE_CARD_WIDTH = 320;
/** The guarantee's orders: the signal WORD drops first (its glyph never drops), then the rest as above. */
export const GUARANTEED_MOUSE_ORDER: readonly RowDropId[] = ["signalWord", "reassign", "v2", "v1", "more"];
/**
 * Touch keeps the Reassign word before the values even under the guarantee (owner ruling on #3317): a bare `⇄` is
 * unexplained on touch, so the two-values guarantee holds for fine pointers only. A 344 px Standard touch card that
 * needs a new owner keeps the word and one value; `+N` carries the other.
 */
export const GUARANTEED_TOUCH_ORDER: readonly RowDropId[] = ["signalWord", "v2", "v1", "reassign", "more"];

function guaranteedOrder(order: readonly RowDropId[]): readonly RowDropId[] {
  if (order === MOUSE_ORDER) return GUARANTEED_MOUSE_ORDER;
  if (order === TOUCH_ORDER) return GUARANTEED_TOUCH_ORDER;
  return ["signalWord", ...order.filter((id) => id !== "signalWord")];
}

export function planRowDrop({ items, fixed = [], available, gap, titleFloor, order: baseOrder, alwaysHidden = 0, signalCount, cardWidth }: RowDropInput): RowDropPlan {
  const order = signalCount !== undefined && signalCount <= 1 && cardWidth !== undefined && cardWidth >= GUARANTEE_CARD_WIDTH ? guaranteedOrder(baseOrder) : baseOrder;
  const byId = new Map(items.map((i) => [i.id, i]));
  const shown = new Set<RowDropId>(items.filter((i) => i.id !== "more").map((i) => i.id));
  let short = false;
  let hidden = alwaysHidden;
  // `+N` shows whenever anything is hidden; its width is measured even before it is needed (it stays in the DOM).
  if (hidden > 0 && byId.has("more")) shown.add("more");
  const fixedPx = fixed.reduce((n, w) => n + w + gap, 0);
  // The title yields only to what never drops: in a row too narrow for the floor beside them, it takes what is left.
  const floor = Math.max(0, Math.min(titleFloor, available - fixedPx - (byId.has("reassign") ? (byId.get("reassign")!.shortWidth ?? 0) + gap : 0)));
  const width = (): number => {
    let px = floor + fixedPx;
    for (const id of shown) {
      const it = byId.get(id)!;
      px += (id === "reassign" && short ? it.shortWidth ?? it.width : it.width) + gap;
    }
    return px;
  };
  for (const id of order) {
    if (width() <= available) break;
    if (id === "reassign") {
      if (shown.has("reassign") && byId.get("reassign")!.shortWidth !== undefined) short = true;
      continue;
    }
    if (!shown.has(id)) continue;
    shown.delete(id);
    if (id === "v1" || id === "v2") {
      hidden += 1;
      if (byId.has("more")) shown.add("more");
    }
  }
  return { shown: items.map((i) => i.id).filter((id) => shown.has(id)), short, hiddenValueCount: hidden };
}

/** Plans compare by value, so a re-measure that changes nothing never commits a render. */
export function samePlan(a: RowDropPlan | null, b: RowDropPlan | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.short === b.short && a.hiddenValueCount === b.hiddenValueCount && a.shown.length === b.shown.length && a.shown.every((id, i) => id === b.shown[i]);
}
