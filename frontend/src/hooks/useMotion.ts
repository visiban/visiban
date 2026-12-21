import { useCallback, useLayoutEffect, useRef, useState } from "react";

/**
 * The two scripted board animations of #1219 (frontend/ui-conventions/controls-and-settings.md
 * § Transitions: what may move): a dropped card
 * settling where it landed, and a collapsed or expanded column fading in. Both run on the element already in its final
 * place, so neither delays the result, and neither runs under `prefers-reduced-motion`.
 */
export const MOTION_MS = 150;

export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

function play(el: Element, keyframes: Keyframe[]): void {
  // jsdom has no Web Animations API.
  if (prefersReducedMotion() || typeof el.animate !== "function") return;
  el.animate(keyframes, { duration: MOTION_MS, easing: "ease-out" });
}

/**
 * Returns `settle(cardId)`: call it in the same event as the optimistic move, so the effect runs after the card is
 * drawn in its new place and before paint. A card that is not drawn (filtered out by the move) is skipped.
 */
export function useCardSettle(selector: (cardId: number) => string): (cardId: number) => void {
  const [dropped, setDropped] = useState<{ id: number } | null>(null);
  const selectorRef = useRef(selector);
  selectorRef.current = selector;
  useLayoutEffect(() => {
    if (!dropped) return;
    const el = document.querySelector(selectorRef.current(dropped.id));
    // Scale only: the card is in its slot from the first frame.
    if (el) play(el, [{ transform: "scale(1.03)" }, { transform: "scale(1)" }]);
  }, [dropped]);
  return useCallback((id: number) => setDropped({ id }), []);
}

/**
 * Fades in a column's header and cells when it is collapsed or expanded. Grid tracks are not transitioned: `minmax()`
 * to `40px` does not interpolate, and a track transition would lag a column resize. A first render and a board
 * switch are not toggles.
 */
export function useColumnToggleFade(boardId: number, collapsedIds: ReadonlySet<number>): void {
  const previous = useRef({ boardId, collapsedIds });
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = { boardId, collapsedIds };
    if (before.boardId !== boardId) return;
    const toggled = [...collapsedIds, ...before.collapsedIds].filter((id) => collapsedIds.has(id) !== before.collapsedIds.has(id));
    for (const id of toggled) {
      document
        .querySelectorAll(`[data-motion-column="${id}"], [data-board-cell][data-column-id="${id}"]`)
        .forEach((el) => play(el, [{ opacity: 0.4 }, { opacity: 1 }]));
    }
  }, [boardId, collapsedIds]);
}
