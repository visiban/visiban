import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { planRowDrop, samePlan, type RowDropId, type RowDropItem, type RowDropPlan } from "../components/Card/rowDrop";
import { useSharedResizeObserver } from "./useSharedResizeObserver";

/**
 * #3317: measures a Compact card's one-line row and plans what it shows (`planRowDrop`). Every item in the row is
 * `shrink-0 whitespace-nowrap`; a dropped item stays in the DOM after a line break (so its sr-only words are still
 * read and its width can still be measured), on the row's clipped second line. One read pass per measure, one plan,
 * and state is set only when the plan changed: never drop-and-remeasure.
 *
 * Items are found by `data-drop-id` (droppable; Reassign's short form is `data-drop-id="reassign-short"`) and
 * `data-drop-fixed` (never drops). `signature` is anything that changes what the row holds (each item's drawn text, not only its key; density;
 * pointer): a re-render that changes it re-measures, one that does not measures nothing.
 */
/** The card's own padding around the row (9 px a side): the card is the row plus this. */
const CARD_ROW_INSET = 18;

export function useRowDropPlan(
  rowRef: React.RefObject<HTMLElement | null>,
  { enabled, order, titleFloorPx, gapPx, alwaysHidden, signalCount, signature }: { enabled: boolean; order: readonly RowDropId[]; titleFloorPx: number; gapPx: number; alwaysHidden: number; signalCount: number; signature: string },
): RowDropPlan | null {
  const [plan, setPlan] = useState<RowDropPlan | null>(null);
  const planRef = useRef<RowDropPlan | null>(null);
  const measure = useCallback(() => {
    const row = rowRef.current;
    if (!enabled || !row) return;
    const style = getComputedStyle(row);
    // Fractional widths, rounded against the row: offsetWidth rounds each item to the nearest pixel, and half a pixel
    // short on each of five items is enough to push the owner (last on the line) onto the clipped second line.
    const rowPx = Math.floor(row.getBoundingClientRect().width) || row.clientWidth;
    const available = rowPx - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
    const px = (el: HTMLElement) => Math.max(el.offsetWidth, Math.ceil(el.getBoundingClientRect().width));
    // 0 = not laid out (jsdom, a hidden column): plan nothing, draw everything.
    if (available <= 0) return;
    const widths = new Map<string, number>();
    const fixed: number[] = [];
    for (const el of Array.from(row.children) as HTMLElement[]) {
      const id = el.dataset.dropId;
      if (id) widths.set(id, px(el));
      else if (el.dataset.dropFixed !== undefined) fixed.push(px(el));
    }
    const items: RowDropItem[] = [];
    for (const id of ["signalWord", "reassign", "v1", "v2", "more"] as const) {
      if (!widths.has(id)) continue;
      items.push(id === "reassign" ? { id, width: widths.get(id)!, shortWidth: widths.get("reassign-short") } : { id, width: widths.get(id)! });
    }
    const next = planRowDrop({ items, fixed, available, gap: gapPx, titleFloor: titleFloorPx, order, alwaysHidden, signalCount, cardWidth: rowPx + CARD_ROW_INSET });
    if (!samePlan(planRef.current, next)) {
      planRef.current = next;
      setPlan(next);
    }
  }, [rowRef, enabled, order, titleFloorPx, gapPx, alwaysHidden, signalCount]);
  // `signature` stands for the row's content, which `measure` reads from the DOM: a change re-measures.
  useLayoutEffect(measure, [measure, signature]);
  useSharedResizeObserver(rowRef, measure, enabled);
  return plan;
}
