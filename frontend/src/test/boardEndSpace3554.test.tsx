import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useBoardEndSpace } from "../hooks/useBoardEndSpace";
import { boardEndSpace, type BoardEndSpaceInput } from "../utils/boardEndSpace";

const OVERFLOWS: BoardEndSpaceInput = { viewHeight: 600, headerHeight: 36, contentHeight: 1000, lastLaneTop: 900, scrollTop: 0, currentSpace: 0, previousContentHeight: 1000 };

describe("boardEndSpace (#3554)", () => {
  it("fills what is left under the last lane so it can reach the headers", () => {
    expect(boardEndSpace(OVERFLOWS)).toBe(600 - 36 - 100);
  });
  it("adds nothing to a board that fits", () => {
    expect(boardEndSpace({ ...OVERFLOWS, contentHeight: 600, lastLaneTop: 500 })).toBe(0);
  });
  it("adds nothing when the last lane is taller than the view", () => {
    expect(boardEndSpace({ ...OVERFLOWS, contentHeight: 1700 })).toBe(0);
  });
  it.each([
    ["no lane", { lastLaneTop: null }],
    ["no view height", { viewHeight: 0 }],
    ["no header height", { headerHeight: 0 }],
    ["no content height", { contentHeight: 0 }],
    ["a height that is not a number", { viewHeight: NaN }],
  ])("is 0 with %s", (_, over) => {
    expect(boardEndSpace({ ...OVERFLOWS, ...over, currentSpace: 400 })).toBe(0);
  });
  // The tabs row folding: same content, a view that now holds it all.
  const folded = { ...OVERFLOWS, viewHeight: 1040, currentSpace: 464, scrollTop: 130 };
  it("keeps the last lane reachable when only the view grew and the board is scrolled", () => {
    expect(boardEndSpace(folded)).toBe(1040 - 36 - 100);
  });
  it("keeps the space when the content of a scrolled board grew", () => {
    expect(boardEndSpace({ ...folded, previousContentHeight: 900 })).toBe(1040 - 36 - 100);
  });
  it.each([
    ["the content got shorter", { previousContentHeight: 1400 }],
    ["the board is at the top", { scrollTop: 0 }],
    ["there was no space", { currentSpace: 0 }],
  ])("adds nothing to a board that fits when %s", (_, over) => {
    expect(boardEndSpace({ ...folded, ...over })).toBe(0);
  });
});

describe("useBoardEndSpace (#3554)", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  // jsdom has no layout: rects and the view height come from data attributes, relative to the scroll position.
  function setup() {
    let notify = () => {};
    const observed = new Set<Element>();
    vi.stubGlobal("ResizeObserver", class {
      constructor(cb: () => void) { notify = cb; }
      observe(el: Element) { observed.add(el); }
      disconnect() { observed.clear(); }
    });
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const scroller = this.closest("[data-scroller]") as HTMLElement;
      const top = Number((this as HTMLElement).dataset.top ?? 0);
      return { top: this === scroller ? 0 : top - scroller.scrollTop } as DOMRect;
    });
    vi.spyOn(window, "getComputedStyle").mockReturnValue({ getPropertyValue: () => "36px" } as unknown as CSSStyleDeclaration);

    function Grid({ scrollEl }: { scrollEl: HTMLElement }) {
      const ref = useBoardEndSpace(scrollEl);
      return (
        <div>
          <div data-lane-row="1" data-top="36" />
          <div data-lane-row="2" data-top="900" />
          <div ref={ref} data-testid="space" data-top="1000" />
        </div>
      );
    }
    const scroller = document.body.appendChild(document.createElement("div"));
    scroller.setAttribute("data-scroller", "");
    let viewHeight = 600;
    Object.defineProperty(scroller, "clientHeight", { get: () => viewHeight });
    const view = render(<Grid scrollEl={scroller} />, { container: scroller });
    const space = view.getByTestId("space");
    return { scroller, space, observed, view, resize: (h: number) => { viewHeight = h; act(() => notify()); } };
  }

  it("writes the height, watching the scroller and every grid child but the spacer", () => {
    const { scroller, space, observed, view } = setup();
    expect(space.style.height).toBe("464px");
    expect(observed.has(scroller)).toBe(true);
    expect(observed.has(space)).toBe(false);
    expect(observed.has(space.parentElement!)).toBe(false);
    expect(observed.size).toBe(3);
    view.unmount();
    expect(observed.size).toBe(0);
  });

  it("follows the view height, keeps the space on a scrolled board that now fits, and releases it at the top", () => {
    const { scroller, space, resize } = setup();
    resize(700);
    expect(space.style.height).toBe("564px");
    scroller.scrollTop = 130;
    resize(1040);
    expect(space.style.height).toBe("904px");
    scroller.scrollTop = 0;
    act(() => { scroller.dispatchEvent(new Event("scroll")); });
    expect(space.style.height).toBe("0px");
  });

  it("measures again when the last lane goes away", async () => {
    const { space } = setup();
    await act(async () => { space.parentElement!.querySelector('[data-lane-row="2"]')!.remove(); });
    // Lane 1 is now last: 964px of content from its top, taller than the view.
    expect(space.style.height).toBe("0px");
  });
});
