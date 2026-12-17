import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CHROME_COLLAPSE_AT,
  CHROME_EXPAND_AT,
  USER_SCROLL_WINDOW_MS,
  PENDING_RECHECK_MS,
  useBoardChromeCollapse,
  type BoardChromeCollapseOptions,
} from "../hooks/useBoardChromeCollapse";

// #2927 — the tabs row collapses on real user scrolling only, freezes while something is in progress, and is
// forced open on phones, a degraded connection and an open drawer.

let now = 1000;
let scrollEl: HTMLDivElement;
let chromeEl: HTMLDivElement;

function setup(over: Partial<BoardChromeCollapseOptions> = {}) {
  const base: BoardChromeCollapseOptions = { scrollEl, chromeEl, frozen: false, forceExpanded: false, resetKey: 1, ...over };
  return renderHook((p: BoardChromeCollapseOptions) => useBoardChromeCollapse(p), { initialProps: base });
}

/** A user scroll: a wheel mark, then the scroll it causes. */
function wheelTo(top: number) {
  act(() => {
    scrollEl.dispatchEvent(new Event("wheel"));
    scrollEl.scrollTop = top;
    scrollEl.dispatchEvent(new Event("scroll"));
  });
}

/** A scroll with no input mark: focus moving, scrollIntoView, keyboard scrolling. */
function programmaticTo(top: number) {
  act(() => {
    scrollEl.scrollTop = top;
    scrollEl.dispatchEvent(new Event("scroll"));
  });
}

beforeEach(() => {
  now = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  scrollEl = document.createElement("div");
  chromeEl = document.createElement("div");
  chromeEl.appendChild(document.createElement("button"));
  document.body.append(chromeEl, scrollEl);
});

afterEach(() => {
  vi.restoreAllMocks();
  scrollEl.remove();
  chromeEl.remove();
});

describe("useBoardChromeCollapse (#2927)", () => {
  it("collapses past 120px and expands only under 8px", () => {
    const { result } = setup();
    expect(result.current.collapsed).toBe(false);
    wheelTo(CHROME_COLLAPSE_AT);
    expect(result.current.collapsed).toBe(false); // 120 is not past 120
    wheelTo(CHROME_COLLAPSE_AT + 1);
    expect(result.current.collapsed).toBe(true);
    wheelTo(60);
    expect(result.current.collapsed).toBe(true); // between the thresholds nothing changes
    wheelTo(CHROME_EXPAND_AT);
    expect(result.current.collapsed).toBe(true);
    wheelTo(CHROME_EXPAND_AT - 1);
    expect(result.current.collapsed).toBe(false);
  });

  it("counts touch and a scrollbar press as user scrolling", () => {
    const { result } = setup();
    act(() => {
      scrollEl.dispatchEvent(new Event("touchmove"));
      scrollEl.scrollTop = 300;
      scrollEl.dispatchEvent(new Event("scroll"));
    });
    expect(result.current.collapsed).toBe(true);
    // jsdom's client box is 0x0, so any press on the element itself is past it: the scrollbar.
    now += 10_000;
    act(() => {
      scrollEl.dispatchEvent(new MouseEvent("pointerdown", { clientX: 5, clientY: 5 }));
    });
    now += 10_000; // a long drag: the press, not the time window, keeps it the user's
    programmaticTo(0);
    expect(result.current.collapsed).toBe(false);
    act(() => { window.dispatchEvent(new Event("pointerup")); });
    now += USER_SCROLL_WINDOW_MS + 1; // the drag's scroll chain has ended
    programmaticTo(400);
    expect(result.current.collapsed).toBe(false);
  });

  it("ignores scrolls from focus or scrollIntoView, and input marks once they are stale", () => {
    const { result } = setup();
    programmaticTo(500);
    expect(result.current.collapsed).toBe(false);
    act(() => { scrollEl.dispatchEvent(new Event("wheel")); });
    now += USER_SCROLL_WINDOW_MS + 1;
    programmaticTo(600);
    expect(result.current.collapsed).toBe(false);
  });

  it("a press on a card (not the scrollbar) is not a scroll mark", () => {
    const { result } = setup();
    const card = document.createElement("div");
    scrollEl.appendChild(card);
    act(() => { card.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })); });
    now += USER_SCROLL_WINDOW_MS + 1;
    programmaticTo(500);
    expect(result.current.collapsed).toBe(false);
  });

  it("freezes while frozen and checks again when the freeze ends", () => {
    const { result, rerender } = setup({ frozen: true });
    wheelTo(500);
    expect(result.current.collapsed).toBe(false);
    rerender({ scrollEl, chromeEl, frozen: false, forceExpanded: false, resetKey: 1 });
    expect(result.current.collapsed).toBe(true);
  });

  it("does not re-check on unfreeze when no user scroll was held back", () => {
    const { result, rerender } = setup({ frozen: true });
    programmaticTo(500);
    rerender({ scrollEl, chromeEl, frozen: false, forceExpanded: false, resetKey: 1 });
    expect(result.current.collapsed).toBe(false);
  });

  it("freezes while focus is inside the tabs row", () => {
    const { result } = setup();
    act(() => { (chromeEl.firstChild as HTMLButtonElement).focus(); });
    wheelTo(500);
    expect(result.current.collapsed).toBe(false);
    act(() => { (document.activeElement as HTMLElement).blur(); });
    wheelTo(510);
    expect(result.current.collapsed).toBe(true);
  });

  it("focus in the row freezes only when it is keyboard focus (:focus-visible)", () => {
    const btn = chromeEl.firstChild as HTMLButtonElement;
    const visible = (v: boolean) => vi.spyOn(btn, "matches").mockImplementation((sel: string) => (sel === ":focus-visible" ? v : false));
    // A mouse click focuses the button without a focus ring: the row still collapses.
    const spy = visible(false);
    const { result, unmount } = setup();
    act(() => { btn.focus(); });
    wheelTo(500);
    expect(result.current.collapsed).toBe(true);
    unmount();
    // Keyboard focus holds it open.
    act(() => { btn.blur(); });
    spy.mockRestore();
    visible(true);
    const second = setup();
    act(() => { btn.focus(); });
    wheelTo(500);
    expect(second.result.current.collapsed).toBe(false);
  });

  it("falls back to freezing when :focus-visible throws", () => {
    const btn = chromeEl.firstChild as HTMLButtonElement;
    vi.spyOn(btn, "matches").mockImplementation(() => { throw new SyntaxError("bad selector"); });
    const { result } = setup();
    act(() => { btn.focus(); });
    wheelTo(500);
    expect(result.current.collapsed).toBe(false);
  });

  it("forceExpanded takes effect in the same render, not an effect later", () => {
    const seen: boolean[] = [];
    const { rerender } = renderHook((p: BoardChromeCollapseOptions) => {
      const out = useBoardChromeCollapse(p);
      seen.push(out.collapsed);
      return out;
    }, { initialProps: { scrollEl, chromeEl, frozen: false, forceExpanded: false, resetKey: 1 } as BoardChromeCollapseOptions });
    wheelTo(500);
    expect(seen[seen.length - 1]).toBe(true);
    seen.length = 0;
    rerender({ scrollEl, chromeEl, frozen: false, forceExpanded: true, resetKey: 1 });
    // The very first render with forceExpanded already reports expanded.
    expect(seen[0]).toBe(false);
  });

  it("forceExpanded (degraded connection, phone, drawer) expands and keeps it expanded", () => {
    const { result, rerender } = setup();
    wheelTo(500);
    expect(result.current.collapsed).toBe(true);
    rerender({ scrollEl, chromeEl, frozen: false, forceExpanded: true, resetKey: 1 });
    expect(result.current.collapsed).toBe(false);
    wheelTo(700);
    expect(result.current.collapsed).toBe(false);
  });

  it("resets to expanded when the reset key changes (board or tab switch)", () => {
    const { result, rerender } = setup();
    wheelTo(500);
    expect(result.current.collapsed).toBe(true);
    rerender({ scrollEl, chromeEl, frozen: false, forceExpanded: false, resetKey: 2 });
    expect(result.current.collapsed).toBe(false);
  });

  it("expand() shows the row and keeps it until the user is back near the top", () => {
    const { result } = setup();
    wheelTo(500);
    act(() => result.current.expand());
    expect(result.current.collapsed).toBe(false);
    wheelTo(700);
    expect(result.current.collapsed).toBe(false); // latched: `.` or Show board tabs is not undone by the next wheel
    wheelTo(0);
    wheelTo(300);
    expect(result.current.collapsed).toBe(true);
  });

  it("freezes while a menu or dialog is open anywhere in the document", () => {
    const { result } = setup();
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    document.body.appendChild(menu);
    wheelTo(500);
    expect(result.current.collapsed).toBe(false);
    menu.setAttribute("role", "dialog");
    wheelTo(510);
    expect(result.current.collapsed).toBe(false);
    menu.remove();
    wheelTo(520);
    expect(result.current.collapsed).toBe(true);
  });

  it("a closed panel kept mounted under `hidden` (the Lanes menu, #3124) does not freeze it", () => {
    const { result } = setup();
    const host = document.createElement("div");
    host.setAttribute("hidden", "");
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    host.appendChild(dialog);
    document.body.appendChild(host);
    wheelTo(500);
    expect(result.current.collapsed).toBe(true);
    host.remove();
  });

  it("re-checks a crossing held back by an open overlay once the overlay closes, with no further scrolling", () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { result, unmount } = setup();
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.appendChild(dialog);
    wheelTo(500);
    act(() => { vi.advanceTimersByTime(PENDING_RECHECK_MS); });
    expect(result.current.collapsed).toBe(false);
    dialog.remove();
    act(() => { vi.advanceTimersByTime(PENDING_RECHECK_MS); });
    expect(result.current.collapsed).toBe(true);
    unmount();
    vi.useRealTimers();
  });

  it("trackpad inertia: scroll events chained to a wheel stay the user's", () => {
    const { result } = setup();
    act(() => { scrollEl.dispatchEvent(new Event("wheel")); });
    for (let top = 20; top <= 200; top += 20) {
      now += USER_SCROLL_WINDOW_MS - 10;
      programmaticTo(top);
    }
    expect(result.current.collapsed).toBe(true);
  });

  it("undoes a collapse if focus is inside the row when it commits", () => {
    const { result } = setup();
    // Focus moved into the row between the decision and the commit: the decision reads focus before, so fake it.
    const btn = chromeEl.firstChild as HTMLButtonElement;
    vi.spyOn(btn, "matches").mockReturnValue(true); // keyboard focus; the button is not really focused here
    const spy = vi.spyOn(document, "activeElement", "get");
    spy.mockReturnValueOnce(document.body).mockReturnValueOnce(document.body).mockReturnValue(btn);
    wheelTo(500);
    expect(result.current.collapsed).toBe(false);
  });

  it("does nothing without a scroll container (absent input stays expanded)", () => {
    const { result } = setup({ scrollEl: null, chromeEl: null });
    expect(result.current.collapsed).toBe(false);
  });

  it("takes the row's height change off scrollTop so the cards do not jump", () => {
    let cb: ResizeObserverCallback = () => {};
    const observe = vi.fn();
    vi.stubGlobal("ResizeObserver", class { constructor(c: ResizeObserverCallback) { cb = c; } observe = observe; disconnect() {} });
    let h = 40;
    vi.spyOn(chromeEl, "getBoundingClientRect").mockImplementation(() => ({ height: h } as DOMRect));
    const { result } = setup();
    expect(observe).toHaveBeenCalledWith(chromeEl);
    scrollEl.scrollTop = 200;
    h = 0;
    act(() => cb([], {} as ResizeObserver));
    expect(scrollEl.scrollTop).toBe(160);
    // The compensating scroll is not a user scroll, even inside a wheel's window...
    act(() => { scrollEl.dispatchEvent(new Event("scroll")); });
    h = 40;
    act(() => cb([], {} as ResizeObserver));
    expect(scrollEl.scrollTop).toBe(200);
    // ...and a compensation whose scroll event never came does not swallow the user's next real scroll.
    wheelTo(500);
    expect(result.current.collapsed).toBe(true);
    vi.unstubAllGlobals();
  });

  it("a compensating scroll inside a wheel's window never crosses a threshold", () => {
    let cb: ResizeObserverCallback = () => {};
    vi.stubGlobal("ResizeObserver", class { constructor(c: ResizeObserverCallback) { cb = c; } observe() {} disconnect() {} });
    let h = 0;
    vi.spyOn(chromeEl, "getBoundingClientRect").mockImplementation(() => ({ height: h } as DOMRect));
    const { result } = setup();
    wheelTo(CHROME_COLLAPSE_AT - 20); // the user's scroll stops short of the threshold...
    h = 40; // ...and the row's growth pushes scrollTop past it, while the wheel's window is still open
    act(() => cb([], {} as ResizeObserver));
    expect(scrollEl.scrollTop).toBe(CHROME_COLLAPSE_AT + 20);
    act(() => { scrollEl.dispatchEvent(new Event("scroll")); });
    expect(result.current.collapsed).toBe(false);
    // The user's next real scroll still counts.
    wheelTo(500);
    expect(result.current.collapsed).toBe(true);
    vi.unstubAllGlobals();
  });
});
