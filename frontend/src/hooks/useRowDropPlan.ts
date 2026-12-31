import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { planRowDrop, samePlan, type RowDropId, type RowDropItem, type RowDropPlan } from "../components/Card/rowDrop";
import { useSharedResizeObserver } from "./useSharedResizeObserver";

/**
 * #3317: measures a one-line card row and plans what it shows (`planRowDrop`). Every item is
 * `shrink-0 whitespace-nowrap`; a dropped item stays in the DOM (so its sr-only words are still read and its width
 * can still be measured), ordered onto the row's clipped second line. One read pass per measure, one plan, and state
 * is set only when the plan changed: never drop-and-remeasure.
 *
 * Items are found by `data-drop-id` (droppable; Reassign's short form is `data-drop-id="reassign-short"`) and
 * `data-drop-fixed` (never drops), among the children of the row, or of `itemsSelector` inside it (#3329, Dense).
 * A `data-drop-alt` child is one of two alternatives that is not drawn: it is out of flow, and is put back in flow
 * for the read, so the width found never depends on the current plan. A `[data-drop-word]` inside a `data-drop-fixed`
 * lead is the lead's word (#2924): the plan's `signalWord`, with only the lead's glyph left fixed; it is likewise put
 * back in flow for the read. `signature` is anything that changes what the
 * row holds (each item's drawn text, not only its key; density; pointer): a re-render that changes it re-measures,
 * one that does not measures nothing. Without a `signature`, the row's own markup is the signature (#3473): a render
 * that changed nothing in the row measures nothing, so it forces no reflow. A width change is the observer's job.
 */
/** The card's own padding around the Compact row (9 px a side): the card is the row plus this. */
const CARD_ROW_INSET = 18;

/**
 * Float error allowed when exact widths are summed: less than one of the browser's 1/64 px layout units (0.0156), because
 * the browser wraps an item that is one unit too wide: at 0.05 the plan kept a `+1` that then wrapped out of view (#2924).
 */
const EXACT_SLACK_PX = 0.01;

/** The width of an element's text as laid out on one line, even where its box is narrower or clipped. */
export function textPx(el: HTMLElement): number {
  const range = document.createRange();
  range.selectNodeContents(el);
  // jsdom has no Range geometry.
  return range.getBoundingClientRect?.().width || el.offsetWidth;
}

/**
 * The width of the text drawn directly in an element, as laid out on one line even where the box ellipsizes it. Unlike
 * `textPx` it leaves out child elements, so an `sr-only` prefix does not count (#3641). 0: no text, or no layout (jsdom).
 */
export function visibleTextPx(el: HTMLElement): number {
  let px = 0;
  for (const node of Array.from(el.childNodes)) {
    if (node.nodeType !== Node.TEXT_NODE) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    px += range.getBoundingClientRect?.().width || 0;
  }
  return px;
}

interface RowDropPlanOptions {
  enabled: boolean;
  order: readonly RowDropId[];
  /** 0: the row has no title, and its items are compared at their exact (fractional) widths. */
  titleFloorPx: number;
  gapPx: number;
  alwaysHidden: number;
  signalCount?: number;
  signature?: string;
  itemsSelector?: string;
  /**
   * #3329: whether the `v1` value fits, asked on every read so it is answered at the width being planned, not the
   * last render's. False: `v1` is left out of the plan and counts as hidden.
   */
  v1Fits?: () => boolean;
}

export function useRowDropPlan(
  rowRef: React.RefObject<HTMLElement | null>,
  { enabled, order, titleFloorPx, gapPx, alwaysHidden, signalCount, signature, itemsSelector, v1Fits }: RowDropPlanOptions,
): RowDropPlan | null {
  const [plan, setPlan] = useState<RowDropPlan | null>(null);
  const planRef = useRef<RowDropPlan | null>(null);
  const v1FitsRef = useRef(v1Fits);
  v1FitsRef.current = v1Fits;
  /** The markup the last read saw, and the `measure` that read it (new options must re-read the same markup). */
  const measuredRef = useRef<{ measure: () => void; markup: string } | null>(null);
  const bySignature = signature !== undefined;
  const measure = useCallback(() => {
    const row = rowRef.current;
    const line = itemsSelector ? row?.querySelector<HTMLElement>(itemsSelector) : row;
    if (!enabled || !row || !line) return;
    // 0 = not laid out (jsdom, a hidden column): plan nothing, draw everything.
    if ((Math.floor(row.getBoundingClientRect().width) || row.clientWidth) <= 0) return;
    const alts = Array.from(line.querySelectorAll<HTMLElement>(":scope > [data-drop-alt]"));
    for (const el of alts) el.style.position = "static";
    // The row hides a dropped word through this attribute; without it the word is back in flow.
    const words = Array.from(line.querySelectorAll<HTMLElement>(":scope > [data-drop-fixed] > [data-drop-word]"));
    for (const el of words) el.removeAttribute("data-drop-word");
    const style = getComputedStyle(line);
    // A title row: fractional widths, rounded against the row, since offsetWidth rounds each item to the nearest
    // pixel, and half a pixel short on each of five items is enough to push the owner (last on the line) onto the
    // clipped second line. A row with no title is often exactly as wide as its items, so nothing is rounded there.
    const exact = titleFloorPx === 0;
    const rect = line.getBoundingClientRect().width;
    const rowPx = (exact ? rect : Math.floor(rect)) || line.clientWidth;
    const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
    const px = (el: HTMLElement) => exact
      ? el.getBoundingClientRect().width || el.offsetWidth
      : Math.max(el.offsetWidth, Math.ceil(el.getBoundingClientRect().width));
    const widths = new Map<string, number>();
    const fixed: number[] = [];
    for (const el of Array.from(line.children) as HTMLElement[]) {
      const id = el.dataset.dropId;
      if (id) widths.set(id, px(el));
      else if (el.dataset.dropFixed !== undefined) {
        const word = words.find((w) => w.parentElement === el);
        const wordPx = word ? textPx(word) : 0;
        if (word) widths.set("signalWord", wordPx);
        fixed.push((wordPx > 0 && el.querySelector("svg")?.getBoundingClientRect().width) || px(el));
      }
    }
    for (const el of alts) el.style.position = "";
    for (const el of words) el.setAttribute("data-drop-word", "");
    // Taken after the alternatives are restored, so it matches what the next render compares against.
    if (!bySignature) measuredRef.current = { measure, markup: row.outerHTML };
    const v1Out = v1FitsRef.current?.() === false;
    if (v1Out) widths.delete("v1");
    const items: RowDropItem[] = [];
    for (const [id, width] of widths) {
      if (id === "reassign-short") continue;
      items.push(id === "reassign" ? { id, width, shortWidth: widths.get("reassign-short") } : { id: id as RowDropId, width });
    }
    // The planner counts a gap per item (the title takes one up); without a title the first item has none.
    const available = rowPx - padding + (exact ? gapPx + EXACT_SLACK_PX : 0);
    if (!exact && available <= 0) return;
    const next = planRowDrop({ items, fixed, available, gap: gapPx, titleFloor: titleFloorPx, order, alwaysHidden: alwaysHidden + (v1Out ? 1 : 0), signalCount, cardWidth: rowPx + CARD_ROW_INSET });
    if (!samePlan(planRef.current, next)) {
      planRef.current = next;
      setPlan(next);
    }
  }, [rowRef, enabled, order, titleFloorPx, gapPx, alwaysHidden, signalCount, bySignature, itemsSelector]);
  // `signature` stands for the row's content, which `measure` reads from the DOM: a change re-measures.
  useLayoutEffect(() => {
    const last = measuredRef.current;
    if (!bySignature && last?.measure === measure && rowRef.current?.outerHTML === last.markup) return;
    measure();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- no list without a signature, on purpose: every render compares the markup, and state is set only when the plan changed
  }, bySignature ? [measure, signature] : undefined);
  useSharedResizeObserver(rowRef, measure, enabled);
  return enabled ? plan : null;
}
