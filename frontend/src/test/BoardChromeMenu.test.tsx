import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BoardChromeMenu, {
  BoardTabsRowReveal,
  CHROME_HINT_SEEN_KEY,
  CHROME_HINT_TEXT,
  type BoardChromeMenuProps,
} from "../components/Board/BoardChromeMenu";

// #2927 — `● Board ▾`: the menu that holds the collapsed tabs row, its first-collapse hint and the reveal wrapper.

function Harness(over: Partial<BoardChromeMenuProps>) {
  const [open, setOpen] = useState(false);
  const props: BoardChromeMenuProps = {
    view: "board", showLens: false, canExport: true, isAdmin: true,
    onView: vi.fn(), onActivity: vi.fn(), onExport: vi.fn(), onSettings: vi.fn(), onShortcuts: vi.fn(), onShowTabs: vi.fn(),
    open, onOpenChange: setOpen, ...over,
  };
  return <BoardChromeMenu {...props} />;
}

const trigger = () => screen.getByRole("button", { name: "Board menu" });

beforeEach(() => {
  window.sessionStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers(); // a failed fake-timer test must not hang the tests after it
});

describe("BoardChromeMenu (#2927)", () => {
  it("lists the tabs (current checked), the board actions and Show board tabs, with a Live line", async () => {
    const onView = vi.fn();
    render(<Harness view="summary" onView={onView} />);
    fireEvent.click(trigger());
    const menu = await screen.findByRole("menu", { name: "Board" });
    const radios = screen.getAllByRole("menuitemradio");
    expect(radios.map((r) => r.textContent?.replace(/[A-Z]$/, ""))).toEqual(["Board", "Summary", "Analytics"]);
    expect(screen.getByRole("menuitemradio", { name: /Summary/ })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("menuitemradio", { name: /Board/ })).toHaveAttribute("aria-checked", "false");
    const items = screen.getAllByRole("menuitem").map((m) => m.textContent);
    expect(items).toEqual([
      expect.stringMatching(/^Activity/), "Export", "Settings", expect.stringMatching(/^Full historyH$/),
      expect.stringMatching(/^Keyboard shortcuts\?$/), "Show board tabs",
    ]);
    const footer = screen.getByTestId("overflow-menu-footer");
    expect(footer).toHaveTextContent("Live: connected");
    expect(menu).toHaveAttribute("aria-describedby", footer.id);
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Analytics/ }));
    expect(onView).toHaveBeenCalledWith("analytics");
  });

  it("offers Add column after Settings only when given onAddColumn (#3025)", () => {
    const onAddColumn = vi.fn();
    const { unmount } = render(<Harness onAddColumn={onAddColumn} />);
    fireEvent.click(trigger());
    const items = screen.getAllByRole("menuitem").map((m) => m.textContent);
    expect(items.indexOf("Add column")).toBe(items.indexOf("Settings") + 1);
    fireEvent.click(screen.getByRole("menuitem", { name: "Add column" }));
    expect(onAddColumn).toHaveBeenCalledTimes(1);
    unmount();
    render(<Harness />);
    fireEvent.click(trigger());
    expect(screen.queryByRole("menuitem", { name: "Add column" })).toBeNull();
  });

  it("drops Export and Settings for viewers who cannot use them, and adds Lens when connected", () => {
    render(<Harness canExport={false} isAdmin={false} showLens />);
    fireEvent.click(trigger());
    expect(screen.queryByRole("menuitem", { name: "Export" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Settings" })).toBeNull();
    expect(screen.getByRole("menuitemradio", { name: /Lens/ })).toBeInTheDocument();
  });

  it("wires every action", () => {
    const fns = { onActivity: vi.fn(), onExport: vi.fn(), onSettings: vi.fn(), onShortcuts: vi.fn(), onShowTabs: vi.fn(), onView: vi.fn() };
    render(<Harness {...fns} />);
    for (const [name, fn] of [
      [/^Activity/, fns.onActivity], ["Export", fns.onExport], ["Settings", fns.onSettings],
      [/^Keyboard shortcuts/, fns.onShortcuts], ["Show board tabs", fns.onShowTabs],
    ] as const) {
      fireEvent.click(trigger());
      fireEvent.click(screen.getByRole("menuitem", { name }));
      expect(fn).toHaveBeenCalledTimes(1);
    }
    fireEvent.click(trigger());
    fireEvent.click(screen.getByRole("menuitem", { name: /^Full history/ }));
    expect(fns.onView).toHaveBeenCalledWith("history");
  });

  it("keeps the name stable and puts the live state in the description", () => {
    render(<Harness />);
    const t = trigger();
    const desc = (t.getAttribute("aria-describedby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent);
    expect(desc).toContain("Live: connected");
    // Only ever drawn while connected and fresh (BoardView forces the row open otherwise): one color, one meaning.
    expect(screen.getByTestId("board-chrome-live-dot").className).toContain("bg-success-emphasis");
  });

  it("shows the first-collapse hint once per session, with a static ring, until the menu opens", () => {
    const { unmount } = render(<Harness />);
    const note = screen.getByRole("note");
    expect(note).toHaveTextContent(CHROME_HINT_TEXT);
    expect(trigger().getAttribute("aria-describedby")).toContain(note.id);
    expect(trigger().className).toContain("ring-[3px]");
    expect(trigger().className).not.toMatch(/animate-/);
    expect(window.sessionStorage.getItem(CHROME_HINT_SEEN_KEY)).toBe("true");
    fireEvent.click(trigger());
    expect(screen.queryByRole("note")).toBeNull();
    unmount();
    render(<Harness />); // the next collapse in the same session
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("blocked sessionStorage counts as seen and never throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    render(<Harness />);
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("a failed setItem still shows the hint this time", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
    render(<Harness />);
    expect(screen.getByRole("note")).toBeInTheDocument();
  });
});

describe("BoardTabsRowReveal (#2927)", () => {
  it("is inert and aria-hidden while collapsed, clipped while moving, and unclipped at rest", () => {
    vi.useFakeTimers();
    const { rerender } = render(<BoardTabsRowReveal collapsed={false}><button>Board</button></BoardTabsRowReveal>);
    const row = screen.getByTestId("board-tabs-row");
    expect(row).not.toHaveAttribute("aria-hidden");
    expect(row.className).toContain("grid-rows-[1fr]");
    expect(row.className).toContain("motion-reduce:transition-none");
    expect((row.firstChild as HTMLElement).className).not.toContain("overflow-clip");
    rerender(<BoardTabsRowReveal collapsed><button>Board</button></BoardTabsRowReveal>);
    expect(row).toHaveAttribute("aria-hidden", "true");
    expect(row).toHaveAttribute("inert");
    expect(row.className).toContain("grid-rows-[0fr]");
    rerender(<BoardTabsRowReveal collapsed={false}><button>Board</button></BoardTabsRowReveal>);
    expect((row.firstChild as HTMLElement).className).toContain("overflow-clip");
    act(() => { vi.advanceTimersByTime(200); });
    expect((row.firstChild as HTMLElement).className).not.toContain("overflow-clip");
    vi.useRealTimers();
  });

  describe("onSettled", () => {
    const transitionEnd = (el: Element, propertyName: string, type = "transitionend") => {
      const e = new Event(type, { bubbles: true });
      Object.defineProperty(e, "propertyName", { value: propertyName });
      el.dispatchEvent(e);
    };
    const withTransition = (duration: string) => {
      const real = window.getComputedStyle;
      vi.spyOn(window, "getComputedStyle").mockImplementation((el, p) => {
        const cs = real(el, p);
        return new Proxy(cs, { get: (t, k) => (k === "transitionDuration" ? duration : Reflect.get(t, k)) });
      });
    };
    const frames = () => vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => { cb(0); return 1; });

    it("fires a frame after the row's own grid-template-rows transition ends, not on a timer", () => {
      vi.useFakeTimers();
      withTransition("0.15s");
      frames();
      const onSettled = vi.fn();
      const { rerender } = render(<BoardTabsRowReveal collapsed onSettled={onSettled}><button>Board</button></BoardTabsRowReveal>);
      rerender(<BoardTabsRowReveal collapsed={false} onSettled={onSettled}><button>Board</button></BoardTabsRowReveal>);
      const row = screen.getByTestId("board-tabs-row");
      act(() => { vi.advanceTimersByTime(400); });
      transitionEnd(screen.getByRole("button"), "grid-template-rows"); // bubbled from a child: not the row's
      transitionEnd(row, "opacity");
      // Reversing a row still moving cancels its old transition as the new one starts: not at rest yet.
      transitionEnd(row, "grid-template-rows", "transitioncancel");
      expect(onSettled).not.toHaveBeenCalled();
      transitionEnd(row, "grid-template-rows");
      expect(onSettled).toHaveBeenCalledTimes(1);
      expect(onSettled).toHaveBeenCalledWith(false);
      act(() => { vi.advanceTimersByTime(1000); }); // the fallback does not fire it again
      expect(onSettled).toHaveBeenCalledTimes(1);
      vi.useRealTimers();
    });

    it("fires at once (a frame later) under reduced motion, when no transition runs", () => {
      withTransition("0s");
      frames();
      const onSettled = vi.fn();
      const { rerender } = render(<BoardTabsRowReveal collapsed onSettled={onSettled}><button>Board</button></BoardTabsRowReveal>);
      expect(onSettled).not.toHaveBeenCalled(); // not on mount
      rerender(<BoardTabsRowReveal collapsed={false} onSettled={onSettled}><button>Board</button></BoardTabsRowReveal>);
      expect(onSettled).toHaveBeenCalledWith(false);
    });

    it("falls back after 600ms when the transition never reports its end", () => {
      vi.useFakeTimers();
      withTransition("0.15s");
      frames();
      const onSettled = vi.fn();
      const { rerender } = render(<BoardTabsRowReveal collapsed={false} onSettled={onSettled}><button>Board</button></BoardTabsRowReveal>);
      rerender(<BoardTabsRowReveal collapsed onSettled={onSettled}><button>Board</button></BoardTabsRowReveal>);
      act(() => { vi.advanceTimersByTime(599); });
      expect(onSettled).not.toHaveBeenCalled();
      act(() => { vi.advanceTimersByTime(1); });
      expect(onSettled).toHaveBeenCalledWith(true);
      vi.useRealTimers();
    });
  });
});

describe("BoardChromeMenu focus on unmount (#2927)", () => {
  // The row expands with no user action on the menu (a wheel back to the top, a dropped connection), so Board ▾
  // unmounts under the user's focus; the caller must get the chance to move it, or it falls to <body>.
  it("calls onUnmountWithFocus when it unmounts with focus on the trigger", () => {
    const onUnmountWithFocus = vi.fn();
    const { unmount } = render(<Harness onUnmountWithFocus={onUnmountWithFocus} />);
    trigger().focus();
    expect(trigger()).toHaveFocus();
    unmount();
    expect(onUnmountWithFocus).toHaveBeenCalledTimes(1);
  });

  it("calls onUnmountWithFocus when focus is inside the open menu, which is portaled outside its root", async () => {
    const onUnmountWithFocus = vi.fn();
    const { unmount } = render(<Harness onUnmountWithFocus={onUnmountWithFocus} />);
    fireEvent.click(trigger());
    const menu = await screen.findByRole("menu", { name: "Board" });
    expect(screen.getByTestId("board-chrome-menu").contains(menu)).toBe(false);
    const item = screen.getByRole("menuitem", { name: "Show board tabs" });
    act(() => item.focus());
    expect(item).toHaveFocus();
    unmount();
    expect(onUnmountWithFocus).toHaveBeenCalledTimes(1);
  });

  it("does not call it when focus is elsewhere", () => {
    const onUnmountWithFocus = vi.fn();
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    const { unmount } = render(<Harness onUnmountWithFocus={onUnmountWithFocus} />);
    outside.focus();
    unmount();
    expect(onUnmountWithFocus).not.toHaveBeenCalled();
    outside.remove();
  });
});
