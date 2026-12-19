import { describe, it, expect, vi, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import * as safeArea from "../utils/safeAreaInsets";
import { stubVisualViewport, clearVisualViewport } from "./visualViewportStub";
import {
  computeAnchoredPlacement, computeAnchoredTop, placeFixedElement,
  getVisibleViewport, subscribeVisualViewport, useAnchoredPlacement,
  visibleMaxHeight, clampLeftToVisible, useInputAnchoredPlacement, useAnchoredPlacementFit,
} from "../hooks/useAnchoredPlacement";

/**
 * #1457 — the side lock shared by every `useAnchoredPlacement` adopter, and
 * the imperative `placeFixedElement` used by the Tiptap mention popup.
 */
const VH = 768;

describe("computeAnchoredPlacement side lock (#1457)", () => {
  it("keeps an upward popover flush above the anchor after it shrinks", () => {
    const first = computeAnchoredPlacement({ anchorTop: 568, anchorBottom: 598, height: 440, viewportHeight: VH });
    expect(first).toEqual({ top: 124, side: "above" });
    const after = computeAnchoredPlacement({
      anchorTop: 568, anchorBottom: 598, height: 60, viewportHeight: VH, lockedSide: first.side,
    });
    // Unlocked it would flip below (602); locked, its bottom edge stays at the anchor.
    expect(after).toEqual({ top: 504, side: "above" });
  });

  it("keeps a downward popover below while it still fits there", () => {
    expect(computeAnchoredPlacement({
      anchorTop: 100, anchorBottom: 130, height: 60, viewportHeight: VH, lockedSide: "below",
    })).toEqual({ top: 134, side: "below" });
  });

  it("flips a locked-below popover above when it grows past the bottom edge, never over the trigger", () => {
    // Opened below an input at 638-668 with one row (fits: 672 + 60 <= 760),
    // then a later query returns more rows (400px).
    const first = computeAnchoredPlacement({ anchorTop: 638, anchorBottom: 668, height: 60, viewportHeight: VH });
    expect(first.side).toBe("below");
    const grown = computeAnchoredPlacement({
      anchorTop: 638, anchorBottom: 668, height: 400, viewportHeight: VH, lockedSide: first.side,
    });
    expect(grown).toEqual({ top: 638 - 4 - 400, side: "above" });
    // Its bottom edge stays above the trigger instead of covering it.
    expect(grown.top + 400).toBeLessThanOrEqual(638);
  });

  it("re-chooses a locked-above popover that grows past the top edge", () => {
    expect(computeAnchoredPlacement({
      anchorTop: 200, anchorBottom: 230, height: 400, viewportHeight: VH, lockedSide: "above",
    })).toEqual({ top: 234, side: "below" });
  });

  it("keeps a pinned popover pinned", () => {
    expect(computeAnchoredPlacement({
      anchorTop: 100, anchorBottom: 130, height: 60, viewportHeight: VH, lockedSide: "pinned",
    })).toEqual({ top: VH - 8 - 60, side: "pinned" });
  });

  it("computeAnchoredTop returns the placement's top alone", () => {
    expect(computeAnchoredTop({
      anchorTop: 568, anchorBottom: 598, height: 60, viewportHeight: VH, lockedSide: "above",
    })).toBe(504);
  });
});

describe("placeFixedElement (#1457)", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it("returns no side and leaves the element untouched while it has no height", () => {
    const el = document.createElement("div");
    el.style.visibility = "hidden";
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(0);
    expect(placeFixedElement(el, { top: 100, bottom: 120, left: 30 })).toBeUndefined();
    expect(el.style.visibility).toBe("hidden");
    expect(el.style.top).toBe("");
  });

  it("never re-hides a placed element on a transient empty measurement", () => {
    // ReactRenderer can render the list empty (items loading) and refill it
    // within one frame; a ResizeObserver then sees no size change, so a
    // re-hide here would leave the popup hidden for good.
    const el = document.createElement("div");
    const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(200);
    placeFixedElement(el, { top: 100, bottom: 120, left: 30 });
    expect(el.style.visibility).toBe("");
    height.mockReturnValue(0);
    expect(placeFixedElement(el, { top: 100, bottom: 120, left: 30 })).toBeUndefined();
    expect(el.style.visibility).toBe("");
    expect(el.style.top).toBe("124px");
  });

  it("places from the measured height and honors the locked side", () => {
    const el = document.createElement("div");
    const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(200);
    const side = placeFixedElement(el, { top: window.innerHeight - 40, bottom: window.innerHeight - 20, left: 0 });
    expect(side).toBe("above");
    expect(el.style.top).toBe(`${window.innerHeight - 40 - 4 - 200}px`);
    expect(el.style.visibility).toBe("");
    height.mockReturnValue(30);
    expect(placeFixedElement(el, { top: window.innerHeight - 40, bottom: window.innerHeight - 20, left: 0 }, side)).toBe("above");
    expect(el.style.top).toBe(`${window.innerHeight - 40 - 4 - 30}px`);
  });
});

describe("visualViewport placement (#2138)", () => {
  afterEach(() => { clearVisualViewport(); vi.restoreAllMocks(); });

  it("getVisibleViewport falls back to the window without visualViewport", () => {
    clearVisualViewport();
    expect(getVisibleViewport()).toEqual({ top: 0, height: window.innerHeight, left: 0, width: window.innerWidth });
  });

  it("getVisibleViewport reads height and offsetTop from visualViewport", () => {
    stubVisualViewport({ height: 400, offsetTop: 30 });
    expect(getVisibleViewport()).toEqual({ top: 30, height: 400, left: 0, width: window.innerWidth });
  });

  it("getVisibleViewport ignores a zero-height visualViewport", () => {
    stubVisualViewport({ height: 0 });
    expect(getVisibleViewport()).toEqual({ top: 0, height: window.innerHeight, left: 0, width: window.innerWidth });
  });

  it("visibleMaxHeight caps at the visible height, or the window without visualViewport (#2161)", () => {
    clearVisualViewport();
    expect(visibleMaxHeight()).toBe(`${window.innerHeight - 16}px`);
    expect(visibleMaxHeight(16, "6rem")).toBe(`calc(${window.innerHeight - 16}px - 6rem)`);
    stubVisualViewport({ height: 300 });
    expect(visibleMaxHeight()).toBe("284px");
    expect(visibleMaxHeight(16, "5.5rem")).toBe("calc(284px - 5.5rem)");
  });

  it("clampLeftToVisible clamps to max(margin, side inset) so a landscape notch never covers it (#3254)", () => {
    clearVisualViewport();
    const spy = vi.spyOn(safeArea, "readSafeAreaInsets").mockReturnValue({ top: 0, right: 47, bottom: 0, left: 47 });
    try {
      expect(clampLeftToVisible(5, 100)).toBe(47);
      expect(clampLeftToVisible(window.innerWidth, 100)).toBe(window.innerWidth - 47 - 100);
      // A margin larger than the inset still wins.
      expect(clampLeftToVisible(5, 100, 60)).toBe(60);
    } finally {
      spy.mockRestore();
    }
  });

  it("clampLeftToVisible keeps the popover inside the visible box (#2161)", () => {
    clearVisualViewport();
    expect(clampLeftToVisible(5, 100)).toBe(8);
    expect(clampLeftToVisible(window.innerWidth, 100)).toBe(window.innerWidth - 8 - 100);
    stubVisualViewport({ height: 400, width: 500, offsetLeft: 200 });
    expect(clampLeftToVisible(210, 100)).toBe(210);
    expect(clampLeftToVisible(650, 100)).toBe(200 + 500 - 8 - 100);
    expect(clampLeftToVisible(0, 100)).toBe(208);
    expect(clampLeftToVisible(0, 600)).toBe(208);
  });

  it("subscribeVisualViewport is a no-op without visualViewport", () => {
    clearVisualViewport();
    expect(() => subscribeVisualViewport(vi.fn())()).not.toThrow();
  });

  it("subscribeVisualViewport listens to resize and scroll and removes both", () => {
    const { vv, add, remove } = stubVisualViewport({ height: 400 });
    const cb = vi.fn();
    const off = subscribeVisualViewport(cb);
    vv.dispatchEvent(new Event("resize"));
    vv.dispatchEvent(new Event("scroll"));
    expect(cb).toHaveBeenCalledTimes(2);
    off();
    expect(add.mock.calls.map((c) => c[0]).sort()).toEqual(["resize", "scroll"]);
    expect(remove.mock.calls.map((c) => c[0]).sort()).toEqual(["resize", "scroll"]);
    vv.dispatchEvent(new Event("resize"));
    expect(cb).toHaveBeenCalledTimes(2);
  });

  it("computeAnchoredPlacement measures inside a visible box that starts below the viewport top", () => {
    // Visible box: y 100..500. Anchor 380-420 leaves 500-8-424 = 68 below; a 100px list goes above.
    expect(computeAnchoredPlacement({
      anchorTop: 380, anchorBottom: 420, height: 100, viewportHeight: 400, viewportTop: 100,
    })).toEqual({ top: 276, side: "above" });
    // With room below it stays below.
    expect(computeAnchoredPlacement({
      anchorTop: 120, anchorBottom: 160, height: 100, viewportHeight: 400, viewportTop: 100,
    })).toEqual({ top: 164, side: "below" });
    // Pinning respects both edges of the visible box.
    expect(computeAnchoredPlacement({
      anchorTop: 200, anchorBottom: 240, height: 390, viewportHeight: 400, viewportTop: 100,
    })).toEqual({ top: 108, side: "pinned" });
  });

  it("placeFixedElement goes above when the keyboard leaves no room below, and below without visualViewport", () => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(100);
    const anchor = { top: 300, bottom: 340, left: 10 };
    const el = document.createElement("div");
    // innerHeight (768) alone would place it below at 344; the keyboard leaves 400px.
    stubVisualViewport({ height: 400 });
    expect(placeFixedElement(el, anchor)).toBe("above");
    expect(el.style.top).toBe("196px");
    clearVisualViewport();
    const el2 = document.createElement("div");
    expect(placeFixedElement(el2, anchor)).toBe("below");
    expect(el2.style.top).toBe("344px");
  });

  it("placeFixedElement honors visualViewport.offsetTop for a panned viewport", () => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(100);
    // Visible box y 200..600. Anchor 520-560: 564+100 > 592 so it cannot fit below; above is 416.
    stubVisualViewport({ height: 400, offsetTop: 200 });
    const el = document.createElement("div");
    expect(placeFixedElement(el, { top: 520, bottom: 560, left: 0 })).toBe("above");
    expect(el.style.top).toBe("416px");
    // An anchor near the box top must not pin above the box: 210-250 fits below at 254.
    const el2 = document.createElement("div");
    expect(placeFixedElement(el2, { top: 210, bottom: 250, left: 0 })).toBe("below");
    expect(el2.style.top).toBe("254px");
    // Too tall for either side: pinned inside the box (the bottom-pinned 202 is clamped up to the box top plus margin: 200 + max(8, 2) = 208), not at innerHeight - ...
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(390);
    const el3 = document.createElement("div");
    expect(placeFixedElement(el3, { top: 300, bottom: 340, left: 0 })).toBe("pinned");
    expect(el3.style.top).toBe("208px");
  });

  it("useAnchoredPlacement re-places on visualViewport resize and scroll, and removes the listeners", () => {
    const { vv, remove } = stubVisualViewport({ height: 768 });
    const panel = document.createElement("div");
    vi.spyOn(panel, "offsetHeight", "get").mockReturnValue(100);
    const ref = { current: panel };
    const { result, unmount } = renderHook(() =>
      useAnchoredPlacement(ref, { anchor: { top: 300, bottom: 340 } }));
    expect(result.current).toBe(344);
    // Keyboard opens: the side is re-chosen from the smaller visible height.
    act(() => { vv.height = 400; vv.dispatchEvent(new Event("resize")); });
    expect(result.current).toBe(196);
    // The browser pans the visual viewport; the box now spans 200..600.
    act(() => { vv.height = 400; vv.offsetTop = 200; vv.dispatchEvent(new Event("scroll")); });
    expect(result.current).toBe(344);
    unmount();
    expect(remove.mock.calls.map((c) => c[0]).sort()).toEqual(["resize", "scroll"]);
  });

  it("useAnchoredPlacement does not subscribe while closed", () => {
    const { add } = stubVisualViewport({ height: 768 });
    const ref = { current: document.createElement("div") };
    const { result } = renderHook(() => useAnchoredPlacement(ref, { anchor: null }));
    expect(result.current).toBeNull();
    expect(add).not.toHaveBeenCalled();
  });
});

describe("input-anchored lists never pin over their input (#2163)", () => {
  afterEach(() => { clearVisualViewport(); vi.restoreAllMocks(); });

  // A 700px list, 768 high: 346 below the input, 368 above it. Neither fits.
  const tall = { anchorTop: 380, anchorBottom: 410, height: 700, viewportHeight: VH };

  it("keeps pinning a non-input anchor by default", () => {
    expect(computeAnchoredPlacement(tall)).toEqual({ top: 60, side: "pinned" });
  });

  it("takes the larger side with a cap that fits it", () => {
    expect(computeAnchoredPlacement({ ...tall, inputAnchored: true }))
      .toEqual({ top: 8, side: "above", maxHeight: 368 });
    // More room below: it goes below.
    expect(computeAnchoredPlacement({ ...tall, anchorTop: 100, anchorBottom: 130, inputAnchored: true }))
      .toEqual({ top: 134, side: "below", maxHeight: 626 });
  });

  it("adds no cap when the list fits, and never pins even if a pinned lock is passed", () => {
    expect(computeAnchoredPlacement({ ...tall, height: 100, inputAnchored: true }))
      .toEqual({ top: 414, side: "below" });
    expect(computeAnchoredPlacement({ ...tall, lockedSide: "pinned", inputAnchored: true }).side).not.toBe("pinned");
  });

  it("measures the visible viewport when visualViewport is stubbed", () => {
    // Keyboard open: 400 visible. Anchor 100-130: 400 - 8 - 134 = 258 below beats 88 above.
    // The 768px window alone would give 626 below, so this fails if visualViewport is ignored.
    stubVisualViewport({ height: 400 });
    const el = document.createElement("div");
    vi.spyOn(el, "offsetHeight", "get").mockReturnValue(700);
    const side = placeFixedElement(el, { top: 100, bottom: 130, left: 0 }, undefined, true);
    expect(side).toBe("below");
    expect(el.style.top).toBe("134px");
    expect(el.style.maxHeight).toBe("258px");
  });

  it("placeFixedElement measures the natural height with its own cap lifted", () => {
    const el = document.createElement("div");
    vi.spyOn(el, "offsetHeight", "get").mockImplementation(() => (el.style.maxHeight === "none" ? 700 : 368));
    expect(placeFixedElement(el, { top: 380, bottom: 410, left: 0 }, undefined, true)).toBe("above");
    // Re-placed while capped (a list that only reports its capped height): same side, same cap.
    expect(placeFixedElement(el, { top: 380, bottom: 410, left: 0 }, "above", true)).toBe("above");
    expect(el.style.maxHeight).toBe("368px");
    // A short list clears the cap.
    vi.spyOn(el, "offsetHeight", "get").mockReturnValue(100);
    placeFixedElement(el, { top: 380, bottom: 410, left: 0 }, "above", true);
    expect(el.style.maxHeight).toBe("");
  });

  it("placeFixedElement without the flag still pins and sets no cap", () => {
    const el = document.createElement("div");
    vi.spyOn(el, "offsetHeight", "get").mockReturnValue(700);
    expect(placeFixedElement(el, { top: 380, bottom: 410, left: 0 })).toBe("pinned");
    expect(el.style.maxHeight).toBe("");
  });

  it("useInputAnchoredPlacement returns the cap, and re-fits when the keyboard opens", () => {
    const { vv } = stubVisualViewport({ height: 768 });
    const panel = document.createElement("div");
    vi.spyOn(panel, "offsetHeight", "get").mockReturnValue(700);
    const ref = { current: panel };
    // Anchor 100-130 in 768: 626 below, 88 above, so the larger side is below.
    const { result } = renderHook(() => useInputAnchoredPlacement(ref, { anchor: { top: 100, bottom: 130 } }));
    expect(result.current).toEqual({ top: 134, maxHeight: 626 });
    // Keyboard opens: 400 - 8 - 134 = 258.
    act(() => { vv.height = 400; vv.dispatchEvent(new Event("resize")); });
    expect(result.current).toEqual({ top: 134, maxHeight: 258 });
  });

  it("useInputAnchoredPlacement works without visualViewport and reports no cap when it fits", () => {
    const panel = document.createElement("div");
    vi.spyOn(panel, "offsetHeight", "get").mockReturnValue(100);
    const { result } = renderHook(() => useInputAnchoredPlacement({ current: panel }, { anchor: { top: 380, bottom: 410 } }));
    expect(result.current).toEqual({ top: 414, maxHeight: undefined });
  });
});

/**
 * #3005 — a growing editor (the lane filter rule builder) keeps the side it
 * opened on and is capped there, instead of jumping below → above → pinned as
 * rules are added. Opt-in: callers without `keepSide` re-choose as before.
 */
describe("keepSide: a growing panel keeps its side and is capped (#3005)", () => {
  afterEach(() => { clearVisualViewport(); vi.restoreAllMocks(); });

  it("keeps a grown panel below with a cap; without the opt-in it pins", () => {
    const first = computeAnchoredPlacement({ anchorTop: 300, anchorBottom: 330, height: 200, viewportHeight: VH, keepSide: true });
    // The first choice is unchanged (below fits), and reports the room below: 768 - 8 - 334.
    expect(first).toEqual({ top: 334, side: "below", maxHeight: 426 });
    const grown = { anchorTop: 300, anchorBottom: 330, height: 600, viewportHeight: VH, lockedSide: first.side };
    expect(computeAnchoredPlacement({ ...grown, keepSide: true, minRoom: 200 })).toEqual({ top: 334, side: "below", maxHeight: 426 });
    // Existing callers keep re-choosing: it fits neither side, so it pins (no cap).
    expect(computeAnchoredPlacement(grown)).toEqual({ top: 160, side: "pinned" });
  });

  it("keeps a grown panel above with its bottom edge at the trigger", () => {
    const first = computeAnchoredPlacement({ anchorTop: 680, anchorBottom: 710, height: 100, viewportHeight: VH, keepSide: true });
    expect(first).toEqual({ top: 576, side: "above", maxHeight: 668 });
    for (const height of [100, 400, 668, 900]) {
      const p = computeAnchoredPlacement({ anchorTop: 680, anchorBottom: 710, height, viewportHeight: VH, keepSide: true, lockedSide: "above", minRoom: 100 });
      expect(p.side).toBe("above");
      expect(p.maxHeight).toBe(668);
      // The rendered height is min(natural, cap), so the bottom edge stays at 680 - 4.
      expect(p.top + Math.min(height, p.maxHeight ?? height)).toBe(676);
    }
    // A shrinking panel stays above too.
    expect(computeAnchoredPlacement({ anchorTop: 680, anchorBottom: 710, height: 40, viewportHeight: VH, keepSide: true, lockedSide: "above" }).top).toBe(636);
  });

  it("keeps a pinned panel pinned and capped to the visible height", () => {
    const first = computeAnchoredPlacement({ anchorTop: 300, anchorBottom: 330, height: 700, viewportHeight: VH, keepSide: true });
    expect(first).toEqual({ top: 60, side: "pinned", maxHeight: 752 });
    expect(computeAnchoredPlacement({ anchorTop: 300, anchorBottom: 330, height: 900, viewportHeight: VH, keepSide: true, lockedSide: "pinned" }))
      .toEqual({ top: 8, side: "pinned", maxHeight: 752 });
  });

  it("re-chooses only when the viewport shrinks the locked side below minRoom", () => {
    const locked = { anchorTop: 300, anchorBottom: 330, height: 600, keepSide: true, lockedSide: "below" as const, minRoom: 200 };
    // A keyboard leaving 258px below (>= the 200 it opened at): stays below, capped.
    expect(computeAnchoredPlacement({ ...locked, viewportHeight: 600 })).toEqual({ top: 334, side: "below", maxHeight: 258 });
    // 108px below: too little, so it is placed again, pinned to the visible box.
    expect(computeAnchoredPlacement({ ...locked, viewportHeight: 450 })).toEqual({ top: 8, side: "pinned", maxHeight: 434 });
  });

  it("returns to homeSide once it has homeRoom again, whatever the panel's height", () => {
    const pinned = { anchorTop: 300, anchorBottom: 330, keepSide: true, lockedSide: "pinned" as const, minRoom: 200, homeSide: "below" as const, homeRoom: 200 };
    // 199px below: one short of the 200 it opened at, so it stays pinned.
    expect(computeAnchoredPlacement({ ...pinned, height: 600, viewportHeight: 541 })).toEqual({ top: 8, side: "pinned", maxHeight: 525 });
    // 200px below: home again, capped there, for a grown panel too.
    expect(computeAnchoredPlacement({ ...pinned, height: 600, viewportHeight: 542 })).toEqual({ top: 334, side: "below", maxHeight: 200 });
    // Locked on its home side, homeSide changes nothing.
    expect(computeAnchoredPlacement({ ...pinned, lockedSide: "below", height: 900, viewportHeight: VH }))
      .toEqual({ top: 334, side: "below", maxHeight: 426 });
    // Without keepSide, homeSide is ignored: a panel that fits neither side pins as before.
    expect(computeAnchoredPlacement({ anchorTop: 300, anchorBottom: 330, height: 600, viewportHeight: 542, lockedSide: "pinned", homeSide: "below", homeRoom: 200 }))
      .toEqual({ top: 8, side: "pinned" });
  });

  it("measures each side inside the visible box", () => {
    // The trigger is under the keyboard (visible box 500 tall): the bottom edge stops at 492.
    expect(computeAnchoredPlacement({ anchorTop: 700, anchorBottom: 730, height: 100, viewportHeight: 500, keepSide: true, lockedSide: "above" }))
      .toEqual({ top: 392, side: "above", maxHeight: 484 });
    // A panned visual viewport shifts the result back to layout coordinates.
    expect(computeAnchoredPlacement({ anchorTop: 400, anchorBottom: 430, height: 100, viewportHeight: 500, viewportTop: 100, keepSide: true }))
      .toEqual({ top: 434, side: "below", maxHeight: 158 });
  });

  it("with inputAnchored, takes the larger side instead of pinning; ignored in side mode", () => {
    expect(computeAnchoredPlacement({ anchorTop: 300, anchorBottom: 330, height: 700, viewportHeight: VH, keepSide: true, inputAnchored: true }))
      .toEqual({ top: 334, side: "below", maxHeight: 426 });
    expect(computeAnchoredPlacement({ anchorTop: 500, anchorBottom: 530, height: 700, viewportHeight: VH, keepSide: true, inputAnchored: true }))
      .toEqual({ top: 8, side: "above", maxHeight: 488 });
    expect(computeAnchoredPlacement({ anchorTop: 300, anchorBottom: 330, height: 100, viewportHeight: VH, mode: "side", keepSide: true }))
      .toEqual({ top: 300, side: "below" });
  });

  it("useAnchoredPlacementFit keeps the side as the panel grows, and re-places when the keyboard takes the room", () => {
    const { vv } = stubVisualViewport({ height: 768 });
    const panel = document.createElement("div");
    let natural = 200;
    // A capped panel reports its capped height; the hook must lift the cap to see the natural one.
    vi.spyOn(panel, "offsetHeight", "get").mockImplementation(() =>
      (panel.style.maxHeight && panel.style.maxHeight !== "none" ? Math.min(natural, parseFloat(panel.style.maxHeight)) : natural));
    const ref = { current: panel };
    const { result, rerender } = renderHook(({ n }) =>
      useAnchoredPlacementFit(ref, { anchor: { top: 300, bottom: 330 }, keepSide: true, deps: [n] }), { initialProps: { n: 200 } });
    expect(result.current).toEqual({ top: 334, maxHeight: 426 });
    panel.style.maxHeight = "426px";
    natural = 900;
    rerender({ n: 900 });
    expect(result.current).toEqual({ top: 334, maxHeight: 426 });
    expect(panel.style.maxHeight).toBe("426px");
    // Keyboard leaves 92px below (< the 200 it opened at): re-placed, pinned in the visible box.
    act(() => { vv.height = 434; vv.dispatchEvent(new Event("resize")); });
    expect(result.current).toEqual({ top: 8, maxHeight: 418 });
    // Keyboard closing gives the room below back: it returns to the side it opened on.
    act(() => { vv.height = 768; vv.dispatchEvent(new Event("resize")); });
    expect(result.current).toEqual({ top: 334, maxHeight: 426 });
  });

  it("useAnchoredPlacementFit returns an opened-below panel below, at the same top, when the keyboard closes", () => {
    // The trigger at 188-218 in a 560px visible box; the 330px panel just fits below at 222.
    const { vv } = stubVisualViewport({ height: 560 });
    const panel = document.createElement("div");
    let natural = 330;
    vi.spyOn(panel, "offsetHeight", "get").mockImplementation(() =>
      (panel.style.maxHeight && panel.style.maxHeight !== "none" ? Math.min(natural, parseFloat(panel.style.maxHeight)) : natural));
    const { result, rerender } = renderHook(({ n }) =>
      useAnchoredPlacementFit({ current: panel }, { anchor: { top: 188, bottom: 218 }, keepSide: true, deps: [n] }), { initialProps: { n: 330 } });
    expect(result.current).toEqual({ top: 222, maxHeight: 330 });
    // The keyboard leaves 150px below: re-placed, pinned in the visible box.
    act(() => { vv.height = 380; vv.dispatchEvent(new Event("resize")); });
    expect(result.current).toEqual({ top: 42, maxHeight: 364 });
    // It grows a little while the keyboard is up: still pinned (growth never changes side).
    natural = 354;
    rerender({ n: 354 });
    expect(result.current).toEqual({ top: 18, maxHeight: 364 });
    // Partly restored: 270px below is less than the 330 it opened at, so it stays pinned.
    act(() => { vv.height = 500; vv.dispatchEvent(new Event("resize")); });
    expect(result.current).toEqual({ top: 138, maxHeight: 484 });
    // Fully restored: back below at the same top and cap, not pinned over the trigger.
    act(() => { vv.height = 560; vv.dispatchEvent(new Event("resize")); });
    expect(result.current).toEqual({ top: 222, maxHeight: 330 });
    // And it stays there as it grows.
    natural = 900;
    rerender({ n: 900 });
    expect(result.current).toEqual({ top: 222, maxHeight: 330 });
  });

  it("useAnchoredPlacementFit gives a new anchor its own opening side, not the previous anchor's", () => {
    const { vv } = stubVisualViewport({ height: 760 });
    const panel = document.createElement("div");
    vi.spyOn(panel, "offsetHeight", "get").mockImplementation(() =>
      (panel.style.maxHeight && panel.style.maxHeight !== "none" ? Math.min(330, parseFloat(panel.style.maxHeight)) : 330));
    const { result, rerender } = renderHook(({ a }) =>
      useAnchoredPlacementFit({ current: panel }, { anchor: a, keepSide: true }), { initialProps: { a: { top: 188, bottom: 218 } } });
    // Opens below the first trigger (home = below).
    expect(result.current?.top).toBe(222);
    // The keyboard takes the room: the panel is pinned off that side.
    act(() => { vv.height = 500; vv.dispatchEvent(new Event("resize")); });
    // A new anchor with little room below: it opens above (its own home = above).
    rerender({ a: { top: 350, bottom: 380 } });
    const above = result.current;
    expect(above?.top).toBeLessThan(350);
    // The keyboard closes with 376px free below the new anchor, more than the 330 the
    // first anchor opened at: the panel must stay above, not return to the old home.
    act(() => { vv.height = 760; vv.dispatchEvent(new Event("resize")); });
    expect(result.current?.top).toBeLessThan(350);
  });

  it("useAnchoredPlacementFit keeps a panel that opened pinned pinned as it shrinks", () => {
    const panel = document.createElement("div");
    let natural = 900;
    vi.spyOn(panel, "offsetHeight", "get").mockImplementation(() => natural);
    const { result, rerender } = renderHook(({ n }) =>
      useAnchoredPlacementFit({ current: panel }, { anchor: { top: 300, bottom: 330 }, keepSide: true, deps: [n] }), { initialProps: { n: 900 } });
    expect(result.current).toEqual({ top: 8, maxHeight: 752 });
    natural = 100;
    rerender({ n: 100 });
    // Still pinned (bottom edge at 760), not moved below the trigger at 334.
    expect(result.current).toEqual({ top: 660, maxHeight: 752 });
  });
});
