import { describe, it, expect, vi, afterEach } from "vitest";
import { renderHook } from "@testing-library/react";
import { clearCompensatingScroll, isCompensatingScroll, noteCompensatingScroll } from "../utils/compensatingScroll";
import { useAnchoredPlacement } from "../hooks/useAnchoredPlacement";

/**
 * #3122 — the board's scrollTop compensation while its tabs row folds must not close an anchored menu: `.` pressed
 * mid-fold opened Board actions and the next compensation frame closed it (board-chrome-collapse-2927.spec.ts).
 */
function scroller(top = 0) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  el.scrollTop = top;
  return el;
}

afterEach(() => { document.body.innerHTML = ""; });

describe("compensating scroll record (#3122)", () => {
  it("matches only while the element is still at the position written", () => {
    const el = scroller();
    el.scrollTop = 160;
    noteCompensatingScroll(el, 160);
    expect(isCompensatingScroll(el)).toBe(true);
    // Read twice, still true: reading never consumes it, so every listener on one event agrees.
    expect(isCompensatingScroll(el)).toBe(true);
    // The element moved elsewhere: the record ends, and does not come back if it returns to 160.
    el.scrollTop = 300;
    expect(isCompensatingScroll(el)).toBe(false);
    el.scrollTop = 160;
    expect(isCompensatingScroll(el)).toBe(false);
  });

  it("user input ends the record", () => {
    const el = scroller();
    el.scrollTop = 80;
    noteCompensatingScroll(el, 80);
    clearCompensatingScroll(el);
    expect(isCompensatingScroll(el)).toBe(false);
  });

  it("absent input: no record, a non-element target, or null is never a compensation", () => {
    expect(isCompensatingScroll(scroller(40))).toBe(false);
    expect(isCompensatingScroll(window)).toBe(false);
    expect(isCompensatingScroll(null)).toBe(false);
  });
});

describe("useAnchoredPlacement onOutsideScroll and compensation (#3122)", () => {
  it("keeps the panel open on a compensating scroll and closes it on a real one", () => {
    const panel = document.createElement("div");
    vi.spyOn(panel, "offsetHeight", "get").mockReturnValue(100);
    const onOutsideScroll = vi.fn();
    const el = scroller(600);
    renderHook(() => useAnchoredPlacement({ current: panel }, { anchor: { top: 40, bottom: 80 }, onOutsideScroll }));

    el.scrollTop = 561;
    noteCompensatingScroll(el, 561);
    el.dispatchEvent(new Event("scroll"));
    expect(onOutsideScroll).not.toHaveBeenCalled();

    // The user scrolls the board: the content moves under the panel, which closes.
    el.scrollTop = 900;
    el.dispatchEvent(new Event("scroll"));
    expect(onOutsideScroll).toHaveBeenCalledTimes(1);
  });
});
