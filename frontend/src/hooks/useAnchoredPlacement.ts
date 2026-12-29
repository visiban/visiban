import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { isCompensatingScroll } from "../utils/compensatingScroll";
import { readSafeAreaInsets } from "../utils/safeAreaInsets";
import { refocusOpener } from "../utils/refocusOpener";

/**
 * Gap kept between a fixed popover and the viewport edge (#1455). A flat 8px: the horizontal clamp
 * (`clampLeftToVisible`) takes `max(margin, side inset)` so a notch never covers a popover (#3254); vertical
 * callers that need an inset read `readSafeAreaInsets()` themselves.
 */
export const POPOVER_VIEWPORT_MARGIN = 8;

/**
 * The part of the layout viewport the user can actually see (#2138), in the
 * viewport coordinates a `position: fixed` element and `getBoundingClientRect`
 * use. On a phone the on-screen keyboard (and pinch zoom) shrinks
 * `window.visualViewport` but not `window.innerHeight`, so a popover measured
 * against `innerHeight` can land under the keyboard. Falls back to the window
 * when `visualViewport` is unavailable (older browsers, jsdom).
 */
export function getVisibleViewport(): { top: number; height: number; left: number; width: number } {
  const vv = typeof window === "undefined" ? undefined : window.visualViewport;
  if (vv && vv.height > 0) {
    // Width is read independently so a visual viewport that reports no width
    // still clamps against the window's.
    const hasWidth = vv.width > 0;
    return {
      top: vv.offsetTop, height: vv.height,
      left: hasWidth ? vv.offsetLeft : 0, width: hasWidth ? vv.width : window.innerWidth,
    };
  }
  return { top: 0, height: window.innerHeight, left: 0, width: window.innerWidth };
}

/**
 * A `max-height` for an anchored popover's scroll region, from the visible
 * viewport (#2161). The CSS `100vh` / `100dvh` units follow the layout
 * viewport, which the on-screen keyboard does not shrink, so a long list capped
 * with them still extends under the keyboard and falls to `pinned`. `reserve`
 * is the px kept clear (default: a margin above and below); `extra` is any CSS
 * length for chrome inside the cap, such as a header (`"6rem"`). Read at render:
 * `useAnchoredPlacement` re-renders its caller on every visualViewport
 * resize/scroll, so the cap follows the keyboard.
 */
export function visibleMaxHeight(reserve: number = 2 * POPOVER_VIEWPORT_MARGIN, extra?: string): string {
  const px = `${getVisibleViewport().height - reserve}px`;
  return extra ? `calc(${px} - ${extra})` : px;
}

/**
 * Clamps a popover's `left` so `width` stays inside the visible viewport
 * horizontally (#2161); `innerWidth` ignores pinch zoom. Keeps `margin` clear
 * on both sides and prefers the left edge when the popover is wider than the
 * space.
 */
export function clampLeftToVisible(left: number, width: number, margin: number = POPOVER_VIEWPORT_MARGIN): number {
  const vv = getVisibleViewport();
  // The notch covers the left or right edge in landscape, so the clamp is max(margin, inset) per side (#3254).
  const insets = readSafeAreaInsets();
  const lo = vv.left + Math.max(margin, insets.left);
  const max = vv.left + vv.width - Math.max(margin, insets.right) - width;
  return Math.max(lo, Math.min(left, max));
}

/**
 * Calls `callback` when the visual viewport resizes or scrolls (keyboard
 * opening or closing, pinch zoom, the browser panning the page to keep a
 * focused field in view). A no-op where `visualViewport` is unavailable.
 * Returns the cleanup that removes both listeners.
 */
export function subscribeVisualViewport(callback: () => void): () => void {
  const vv = typeof window === "undefined" ? undefined : window.visualViewport;
  if (!vv) return () => {};
  vv.addEventListener("resize", callback);
  vv.addEventListener("scroll", callback);
  return () => {
    vv.removeEventListener("resize", callback);
    vv.removeEventListener("scroll", callback);
  };
}

/** Which side of the anchor a `below`-mode popover was placed on. */
export type AnchoredSide = "below" | "above" | "pinned";

interface PlacementInput {
  anchorTop: number;
  anchorBottom: number;
  height: number;
  viewportHeight: number;
  /** Top of the visible region in viewport coordinates (`visualViewport.offsetTop`); default 0 (#2138). */
  viewportTop?: number;
  mode?: "below" | "side";
  margin?: number;
  gap?: number;
  /**
   * The side chosen earlier; kept while the popover still fits there (#1457).
   * A re-measure while it is open (a filter shrinking the list) must not flip
   * it across the trigger: an upward menu keeps its bottom edge at the
   * trigger, a downward one its top edge, a pinned one stays pinned. A list
   * that only shrinks therefore never changes side. When it has *grown* past
   * the edge on its locked side, the side is chosen again from scratch (below,
   * else above, else pinned) rather than sliding the panel over the trigger,
   * which would cover the field being typed in. A `keepSide` panel keeps its
   * locked side even when it has grown (#3005).
   */
  lockedSide?: AnchoredSide;
  /**
   * The anchor is a text input the user is typing in (#2163). A list that fits
   * neither below nor above is then never `pinned` (that can cover the input);
   * it takes the larger side and reports a `maxHeight` that fits it, so the
   * caller can cap the list and let it scroll, as `MentionTextarea` does.
   * `height` must be the list's natural (uncapped) height. Ignored in `side`
   * mode, which has no input anchor.
   */
  inputAnchored?: boolean;
  /**
   * The panel is an editor that grows while it is open, such as the lane filter
   * rule builder (#3005). Re-choosing the side as it grows makes it jump: below
   * the trigger, then above it, then pinned to the viewport bottom, one added
   * rule at a time. With `keepSide`, a `lockedSide` is kept however tall the
   * panel gets, and every placement reports the room on the side taken as
   * `maxHeight`; the caller caps the panel with it and scrolls its list inside.
   * The anchored edge never moves: a panel below keeps its top at the trigger,
   * one above keeps its bottom there, a pinned one stays pinned.
   *
   * The first placement is unchanged (below if it fits, else above, else
   * pinned). The side is chosen again only when the room on it has fallen below
   * `minRoom` (the viewport shrank under it: a soft keyboard, #2697), never
   * because the panel grew; once the room on `homeSide` is back to `homeRoom`
   * (the keyboard closed), the panel returns there. `height` must be the
   * natural (uncapped) height. Ignored in `side` mode.
   */
  keepSide?: boolean;
  /**
   * With `keepSide`: the least room the locked side must keep for the panel to
   * stay there (or the panel's height, if that is smaller). `usePlacement` passes
   * the height the panel had when the side was chosen, so a panel is never
   * capped shorter than it opened. Default 0: keep the side unconditionally.
   */
  minRoom?: number;
  /**
   * With `keepSide`: the side the panel opened on for this anchor, and the
   * height it was shown at there. A panel the viewport pushed off `homeSide`
   * (a soft keyboard, #2697) returns to it once that side has `homeRoom` again,
   * so closing the keyboard restores the original placement (#3005). The room
   * needed is the opening height, not the current one, so growth alone never
   * moves the panel.
   */
  homeSide?: AnchoredSide;
  homeRoom?: number;
}

interface Placement {
  top: number;
  side: AnchoredSide;
  /**
   * The height that fits the side taken. Set for an `inputAnchored` list that did
   * not fit on either side (#2163), and on every `keepSide` placement (#3005).
   */
  maxHeight?: number;
}

/**
 * Where a `fixed` popover's top edge goes, from its *measured* height (#1455),
 * plus the side that produced it.
 *
 * `below` (the default): under the anchor if it fits, else above it, else
 * pinned to the viewport's bottom edge. `side`: a flyout whose top aligns with
 * the anchor's top; it only slides up as far as needed to stay on screen.
 * Never estimate `height` from an item count — a popover sized to its content
 * is the whole point.
 */
export function computeAnchoredPlacement(input: PlacementInput): Placement {
  const vt = input.viewportTop ?? 0;
  if (vt === 0) return computeInVisibleBox(input);
  // Solve in the visible box's own coordinates, then shift back.
  const placement = computeInVisibleBox({
    ...input, anchorTop: input.anchorTop - vt, anchorBottom: input.anchorBottom - vt,
  });
  return { ...placement, top: placement.top + vt };
}

function computeInVisibleBox({
  anchorTop, anchorBottom, height, viewportHeight, mode = "below",
  margin = POPOVER_VIEWPORT_MARGIN, gap = 4, lockedSide, inputAnchored = false,
  keepSide = false, minRoom = 0, homeSide, homeRoom = 0,
}: PlacementInput): Placement {
  const pinned = Math.max(margin, viewportHeight - margin - height);
  if (mode === "side") {
    return anchorTop + height <= viewportHeight - margin
      ? { top: Math.max(margin, anchorTop), side: "below" }
      : { top: pinned, side: "pinned" };
  }
  const below = anchorBottom + gap;
  const above = anchorTop - gap - height;
  const fitsBelow = below + height <= viewportHeight - margin;
  const fitsAbove = above >= margin;
  if (keepSide) {
    return keepSidePlacement({
      anchorTop, below, height, viewportHeight, margin, gap, lockedSide, inputAnchored, minRoom, fitsBelow, fitsAbove,
      homeSide, homeRoom,
    });
  }
  if (lockedSide === "below" && fitsBelow) return { top: below, side: "below" };
  if (lockedSide === "above" && fitsAbove) return { top: above, side: "above" };
  if (lockedSide === "pinned" && !inputAnchored) return { top: pinned, side: "pinned" };
  // Unlocked, or grown past the edge on its locked side: choose again.
  if (fitsBelow) return { top: below, side: "below" };
  if (fitsAbove) return { top: above, side: "above" };
  if (inputAnchored) {
    // Neither side fits: take the larger one and cap the list to it (#2163),
    // never pinned over the input being typed in.
    const roomBelow = Math.max(0, viewportHeight - margin - below);
    const roomAbove = Math.max(0, anchorTop - gap - margin);
    return roomBelow >= roomAbove
      ? { top: below, side: "below", maxHeight: roomBelow }
      : { top: anchorTop - gap - roomAbove, side: "above", maxHeight: roomAbove };
  }
  return { top: pinned, side: "pinned" };
}

/**
 * The `keepSide` branch of `computeInVisibleBox` (#3005). Each side's room is
 * measured inside the visible box, so a trigger the keyboard or a pan has moved
 * partly out of view never yields a panel edge off screen.
 */
function keepSidePlacement({
  anchorTop, below, height, viewportHeight, margin, gap, lockedSide, inputAnchored, minRoom, fitsBelow, fitsAbove,
  homeSide, homeRoom,
}: {
  anchorTop: number; below: number; height: number; viewportHeight: number; margin: number; gap: number;
  lockedSide: AnchoredSide | undefined; inputAnchored: boolean; minRoom: number; fitsBelow: boolean; fitsAbove: boolean;
  homeSide: AnchoredSide | undefined; homeRoom: number;
}): Placement {
  const visibleBottom = viewportHeight - margin;
  const belowTop = Math.max(margin, below);
  const aboveBottom = Math.min(anchorTop - gap, visibleBottom);
  const room: Record<AnchoredSide, number> = {
    below: Math.max(0, visibleBottom - belowTop),
    above: Math.max(0, aboveBottom - margin),
    pinned: Math.max(0, viewportHeight - 2 * margin),
  };
  const at = (side: AnchoredSide): Placement => {
    const maxHeight = room[side];
    if (side === "below") return { top: belowTop, side, maxHeight };
    // Above: the bottom edge stays at the trigger and the panel, capped, grows upward.
    if (side === "above") return { top: aboveBottom - Math.min(height, maxHeight), side, maxHeight };
    return { top: Math.max(margin, visibleBottom - height), side, maxHeight };
  };
  // Back on the opening side once the viewport has given its room back (the
  // keyboard closed): pinned over the trigger is only for while it is short.
  if (homeSide && homeSide !== lockedSide && room[homeSide] >= homeRoom) return at(homeSide);
  // Growth never moves a locked panel; only a viewport that shrank under it can.
  if (lockedSide && room[lockedSide] >= Math.min(height, minRoom)) return at(lockedSide);
  if (fitsBelow) return at("below");
  if (fitsAbove) return at("above");
  // Never pinned over a text input (#2163): the larger side, capped.
  if (inputAnchored) return at(room.below >= room.above ? "below" : "above");
  return at("pinned");
}

/** `computeAnchoredPlacement`'s `top` alone. */
export function computeAnchoredTop(input: PlacementInput): number {
  return computeAnchoredPlacement(input).top;
}

/**
 * Imperative counterpart of `useAnchoredPlacement` for a popup that is not a
 * React child, such as the Tiptap mention suggestion popup (#1457). Sets the
 * element's `left` and, from its measured height, its `top`; pass back the
 * returned side on later calls so it never flips across the anchor while the
 * list narrows. Start the element `visibility: hidden`; the first call that
 * measures a height places it and shows it. A call that measures no height
 * (not rendered yet, nothing to show, or a transient empty render between two
 * lists) returns `undefined` and leaves its placement and visibility as they
 * were, so a list that empties and refills within one frame is never left
 * hidden.
 */
export function placeFixedElement(
  el: HTMLElement,
  anchor: { top: number; bottom: number; left: number },
  lockedSide?: AnchoredSide,
  /** The anchor is a caret or text input (#2163): never pin; cap `maxHeight` to the larger side instead. */
  inputAnchored = false,
): AnchoredSide | undefined {
  // Measure the natural height: a cap from an earlier placement would otherwise
  // make the list look like it fits, lift the cap, and flip back (#2163).
  const priorMaxHeight = el.style.maxHeight;
  if (inputAnchored) el.style.maxHeight = "none";
  const height = el.offsetHeight;
  if (inputAnchored) el.style.maxHeight = priorMaxHeight;
  if (height === 0) return undefined;
  el.style.left = `${anchor.left}px`;
  const vv = getVisibleViewport();
  const placement = computeAnchoredPlacement({
    anchorTop: anchor.top, anchorBottom: anchor.bottom, height,
    viewportHeight: vv.height, viewportTop: vv.top, lockedSide, inputAnchored,
  });
  if (inputAnchored) el.style.maxHeight = placement.maxHeight === undefined ? "" : `${placement.maxHeight}px`;
  el.style.top = `${placement.top}px`;
  el.style.visibility = "";
  return placement.side;
}

interface Options {
  /** Viewport coordinates of the trigger; `null` while the popover is closed. */
  anchor: { top: number; bottom: number } | null;
  mode?: "below" | "side";
  /** Re-measure when content that changes the panel's height changes. */
  deps?: readonly unknown[];
  /** Called on window `resize`: the trigger moved and the height was fitted to the old viewport. */
  onResize?: () => void;
  /**
   * Called on a scroll anywhere outside the panel (capture phase, so an inner
   * scroll container counts, not just the window): the trigger moved out from
   * under the `fixed` panel. A scroll whose target is inside the panel, such
   * as its own list, is ignored (#1455 rule (c)).
   */
  onOutsideScroll?: () => void;
  /**
   * The control that opens the panel. If the panel holds focus when a resize or an outside scroll dismisses it, focus
   * goes there first (#3630). Omit it when `onResize` can keep the panel open, and call `refocusOpener` there instead.
   */
  opener?: () => HTMLElement | null | undefined;
  /**
   * A scroll whose target this returns true for is not "outside" either: it cannot
   * have moved the trigger. The card menu passes card faces (#2397): a face clips its
   * 44px ⋯ button, so focusing the button scrolls the face a pixel or two and the
   * face scrolls back when focus moves into the menu and the button hides again.
   * It ignores any scroll targeted at a matching element, so the anchor can be a few px
   * stale if such an element genuinely scrolls.
   */
  ignoreScrollFrom?: (target: Element) => boolean;
  /** The anchor is a text input (#2163): see `PlacementInput.inputAnchored`. Use `useInputAnchoredPlacement`, which returns the cap. */
  inputAnchored?: boolean;
  /**
   * A panel that grows while open keeps the side it opened on and is capped
   * instead (#3005): see `PlacementInput.keepSide`. Use `useAnchoredPlacementFit`,
   * apply the returned `maxHeight` to the panel and let its list scroll.
   */
  keepSide?: boolean;
}

/**
 * Measure-then-place for anchored `fixed` popovers (#1455). Returns `top`, or
 * `null` until the panel has been measured. Keep the panel `visibility:
 * hidden` while `top === null` (the layout effect re-renders before paint, so
 * it never flashes) and move focus only once `top !== null`: browsers ignore
 * `focus()` on a hidden element.
 *
 * The side (below / above / pinned) is chosen on the first measurement for a
 * given anchor and kept on later re-measures while the panel still fits there
 * (#1457), so a list that shrinks as the user types stays adjacent to its
 * trigger instead of jumping across it; a list that grows past that edge has
 * its side chosen again rather than sliding over the trigger. An editor that
 * grows as the user works in it opts into `keepSide` instead (#3005), through
 * `useAnchoredPlacementFit`.
 */
export function useAnchoredPlacement(
  panelRef: RefObject<HTMLElement | null>,
  options: Omit<Options, "inputAnchored">,
): number | null {
  return usePlacement(panelRef, options).top;
}

/**
 * `useAnchoredPlacement` for a list anchored to a text input (#2163). It is
 * never `pinned` over the input: when it fits neither above nor below, it takes
 * the larger side and returns a `maxHeight` (px) that fits it. Apply it to the
 * panel's style (`maxHeight: maxHeight ?? visibleMaxHeight(...)`) and keep the
 * list scrollable inside. The natural height is measured with any such cap
 * lifted, so a capped list does not flip sides as the cap changes.
 */
export function useInputAnchoredPlacement(
  panelRef: RefObject<HTMLElement | null>,
  options: Omit<Options, "inputAnchored" | "mode">,
): { top: number | null; maxHeight: number | undefined } {
  return usePlacement(panelRef, { ...options, inputAnchored: true });
}

/**
 * The shared implementation: `top` plus the `maxHeight` an `inputAnchored` list
 * needs (#2163). Prefer `useAnchoredPlacement` or `useInputAnchoredPlacement`;
 * this is for a component whose anchor kind is a prop.
 */
export function useAnchoredPlacementFit(
  panelRef: RefObject<HTMLElement | null>,
  options: Omit<Options, "mode">,
): { top: number | null; maxHeight: number | undefined } {
  return usePlacement(panelRef, options);
}

function usePlacement(
  panelRef: RefObject<HTMLElement | null>,
  { anchor, mode = "below", deps = [], onResize, onOutsideScroll, ignoreScrollFrom, inputAnchored = false, keepSide = false, opener }: Options,
): { top: number | null; maxHeight: number | undefined } {
  const [placed, setPlaced] = useState<{ top: number; maxHeight: number | undefined } | null>(null);
  // Bumped on a visualViewport resize/scroll (#2138) so the layout effect below re-places the panel.
  const [viewportTick, setViewportTick] = useState(0);
  const anchorTop = anchor?.top;
  const anchorBottom = anchor?.bottom;
  // The side picked for the current anchor, and the panel's height when it was
  // picked (the `keepSide` minRoom, #3005); cleared when the anchor changes.
  // `home` is the side it opened on and the height shown there, kept while a
  // viewport shrink moves it, so it can return when the viewport recovers.
  const lockRef = useRef<{
    anchorTop: number; anchorBottom: number; side: AnchoredSide; height: number;
    home: { side: AnchoredSide; height: number };
  } | null>(null);

  useLayoutEffect(() => {
    if (anchorTop === undefined || anchorBottom === undefined) {
      lockRef.current = null;
      setPlaced(null);
      return;
    }
    const prior = lockRef.current;
    const lock = prior && prior.anchorTop === anchorTop && prior.anchorBottom === anchorBottom ? prior : null;
    const vv = getVisibleViewport();
    const panel = panelRef.current;
    // Natural height: lift a cap from an earlier placement while measuring (#2163),
    // or a capped panel looks like it fits and is placed for the wrong height.
    const liftCap = inputAnchored || keepSide;
    const priorMaxHeight = panel?.style.maxHeight ?? "";
    if (liftCap && panel) panel.style.maxHeight = "none";
    const height = panel?.offsetHeight ?? 0;
    if (liftCap && panel) panel.style.maxHeight = priorMaxHeight;
    const placement = computeAnchoredPlacement({
      anchorTop, anchorBottom, mode, lockedSide: lock?.side, height, inputAnchored, keepSide,
      minRoom: lock?.height ?? 0, homeSide: lock?.home.side, homeRoom: lock?.home.height,
      viewportHeight: vv.height, viewportTop: vv.top,
    });
    // The height shown when the side was chosen: capped, for a panel that opened
    // taller than its side, or a pinned panel would be re-placed on every measure.
    const shown = Math.min(height, placement.maxHeight ?? height);
    const home = lock?.home ?? { side: placement.side, height: shown };
    lockRef.current = {
      anchorTop, anchorBottom, side: placement.side, home,
      height: placement.side === home.side ? home.height : lock && lock.side === placement.side ? lock.height : shown,
    };
    setPlaced((prev) => (prev && prev.top === placement.top && prev.maxHeight === placement.maxHeight
      ? prev
      : { top: placement.top, maxHeight: placement.maxHeight }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `deps` is the caller's list of height-affecting inputs
  }, [anchorTop, anchorBottom, mode, inputAnchored, keepSide, panelRef, viewportTick, ...deps]);

  // The keyboard opening or closing changes the visible area without moving the
  // anchor or firing a window event the panel hears; re-place, never dismiss (#2138).
  const open = anchorTop !== undefined;
  useEffect(() => {
    if (!open) return;
    return subscribeVisualViewport(() => setViewportTick((n) => n + 1));
  }, [open]);

  // Read through a ref: the opener is looked up when the dismissal happens, and a new function each render must not
  // swap a listener out mid-dispatch.
  const openerRef = useRef(opener);
  openerRef.current = opener;
  const keepFocus = useCallback(() => refocusOpener(panelRef.current, openerRef.current?.()), [panelRef]);

  useEffect(() => {
    if (!onResize || anchorTop === undefined) return;
    // Called with no arguments: a caller's dismiss callback may take its own.
    const handler = () => { keepFocus(); onResize(); };
    window.addEventListener("resize", handler);
    return () => window.removeEventListener("resize", handler);
  }, [onResize, anchorTop, keepFocus]);

  useEffect(() => {
    if (!onOutsideScroll || anchorTop === undefined) return;
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && panelRef.current?.contains(e.target)) return;
      if (ignoreScrollFrom && e.target instanceof Element && ignoreScrollFrom(e.target)) return;
      // The board's scrollTop compensation while its tabs row folds keeps every card and the header where they
      // are on screen, so the anchor has not moved and the panel stays (#3122).
      if (isCompensatingScroll(e.target)) return;
      keepFocus();
      onOutsideScroll();
    };
    window.addEventListener("scroll", onScroll, true);
    return () => window.removeEventListener("scroll", onScroll, true);
  }, [onOutsideScroll, ignoreScrollFrom, anchorTop, panelRef, keepFocus]);

  return { top: placed?.top ?? null, maxHeight: placed?.maxHeight };
}
