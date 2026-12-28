import { StrictMode } from "react";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, fireEvent, act, cleanup } from "@testing-library/react";
import MultiSelectDropdown from "../components/Common/MultiSelectDropdown";
import { stubVisualViewport, clearVisualViewport } from "./visualViewportStub"
import { filledAlert, filledAlerts } from "./findAlert";

/**
 * #1391 — the Common commit-on-close checklist primitive: ARIA wiring,
 * scroll-into-view on arrowing, the active-row ring, and positioning
 * (flip upward, close on scroll/resize). The value-editor behaviors built on
 * it are covered in multiSelectCustomField.test.tsx.
 */

const OPTIONS = ["alpha", "beta", "gamma", "delta"];

function renderDropdown(props: Partial<React.ComponentProps<typeof MultiSelectDropdown>> = {}) {
  const onCommit = vi.fn();
  render(
    <MultiSelectDropdown
      label="Tags"
      options={OPTIONS}
      selected={[]}
      onCommit={onCommit}
      escapePriority={39}
      {...props}
    />
  );
  return { onCommit };
}

async function open() {
  fireEvent.click(screen.getByRole("button", { name: /, Tags$/ }));
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  return screen.getByRole("combobox", { name: "Filter Tags choices" });
}

let scrollIntoView: ReturnType<typeof vi.fn>;

beforeEach(() => {
  scrollIntoView = vi.fn();
  Element.prototype.scrollIntoView = scrollIntoView as unknown as Element["scrollIntoView"];
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  // @ts-expect-error -- jsdom has no scrollIntoView; remove the stub again
  delete Element.prototype.scrollIntoView;
});

describe("MultiSelectDropdown (#1391)", () => {
  it("wires the search as a combobox controlling a multiselectable listbox", async () => {
    renderDropdown();
    const search = await open();
    expect(search).toHaveAttribute("aria-expanded", "true");
    expect(search).toHaveAttribute("aria-autocomplete", "list");
    expect(search).toHaveAttribute("aria-haspopup", "listbox");
    const listbox = screen.getByRole("listbox", { name: "Tags" });
    expect(listbox).toHaveAttribute("aria-multiselectable", "true");
    expect(search).toHaveAttribute("aria-controls", listbox.id);
  });

  it("scrolls the active option into view as the arrows move it", async () => {
    renderDropdown();
    const search = await open();
    scrollIntoView.mockClear();
    fireEvent.keyDown(search, { key: "ArrowDown" });
    fireEvent.keyDown(search, { key: "ArrowDown" });
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: "nearest" });
    const active = screen.getByRole("option", { name: "gamma" });
    expect(search).toHaveAttribute("aria-activedescendant", active.id);
    expect(scrollIntoView.mock.contexts.at(-1)).toBe(active);
  });

  it("marks the active row with a ring, not a second background", async () => {
    renderDropdown({ selected: ["alpha"] });
    await open();
    const active = screen.getByRole("option", { name: "alpha" });
    expect(active.className).toContain("ring-2");
    expect(active.className).toContain("bg-primary-emphasis/20");
    expect(active.className).not.toContain("hover:bg-surface-hover");
    expect(screen.getByRole("option", { name: "beta" }).className).not.toContain("ring-2");
  });

  it("keeps the empty-results message outside the listbox", async () => {
    renderDropdown();
    const search = await open();
    fireEvent.change(search, { target: { value: "zzz" } });
    const message = screen.getByText("No matching choices");
    expect(screen.getByRole("listbox").contains(message)).toBe(false);
    expect(search).not.toHaveAttribute("aria-activedescendant");
  });

  it("closes and commits when the page scrolls, but not when the list scrolls", async () => {
    const { onCommit } = renderDropdown();
    await open();
    fireEvent.mouseDown(screen.getByRole("option", { name: "beta" }));
    fireEvent.scroll(screen.getByRole("listbox"));
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    fireEvent.scroll(document);
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(onCommit).toHaveBeenCalledWith(["beta"]);
  });

  it("closes on resize", async () => {
    renderDropdown();
    await open();
    fireEvent(window, new Event("resize"));
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  describe("viewport fit (#1457)", () => {
    const rectAt = (top: number, bottom: number) =>
      ({ top, bottom, left: 20, width: 100, height: bottom - top, right: 120, x: 20, y: top, toJSON: () => ({}) }) as DOMRect;
    const menu = () => screen.getByTestId("multiselect-menu");
    const withTrigger = async (top: number, bottom: number) => {
      renderDropdown();
      const trigger = screen.getByRole("button", { name: /, Tags$/ });
      trigger.getBoundingClientRect = () => rectAt(top, bottom);
      await open();
    };

    it("opens below the trigger when the measured height fits", async () => {
      vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(200);
      await withTrigger(100, 130);
      expect(menu().style.top).toBe("134px");
      expect(menu().style.bottom).toBe("");
      expect(menu().style.visibility).toBe("");
    });

    it("opens upward when there is no room below the trigger", async () => {
      vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(200);
      await withTrigger(window.innerHeight - 40, window.innerHeight - 10);
      expect(menu().style.top).toBe(`${window.innerHeight - 40 - 4 - 200}px`);
    });

    it("keeps the side chosen at open while filtering shrinks the list", async () => {
      // 20 options; the menu's measured height follows the rendered rows.
      const many = Array.from({ length: 20 }, (_, i) => `opt${i}`);
      vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
        return this.dataset.testid === "multiselect-menu"
          ? 40 + 20 * this.querySelectorAll("[role='option']").length
          : 0;
      });
      renderDropdown({ options: many });
      const trigger = screen.getByRole("button", { name: /, Tags$/ });
      const triggerTop = window.innerHeight - 200;
      trigger.getBoundingClientRect = () => rectAt(triggerTop, triggerTop + 30);
      const search = await open();
      // 440px does not fit below, so it opens upward, flush above the trigger.
      expect(menu().style.top).toBe(`${triggerTop - 4 - 440}px`);
      fireEvent.change(search, { target: { value: "opt19" } });
      // One row (60px) would now fit below; it must stay above, its bottom
      // edge still at the trigger, rather than jumping across it.
      expect(screen.getAllByRole("option")).toHaveLength(1);
      expect(menu().style.top).toBe(`${triggerTop - 4 - 60}px`);
    });

    it("pins to the bottom edge when it fits neither below nor above", async () => {
      const height = window.innerHeight - 60;
      vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(height);
      await withTrigger(100, 130);
      expect(menu().style.top).toBe(`${window.innerHeight - 8 - height}px`);
    });

    it("caps the menu at the viewport rather than a fixed height", async () => {
      await withTrigger(100, 130);
      expect(menu().style.maxHeight).toBe(`${window.innerHeight - 16}px`);
    });
    it("caps the menu at the viewport rather than a fixed height with a visualViewport (#2161)", async () => {
      stubVisualViewport({ height: 300 });
      try {
      await withTrigger(100, 130);
      expect(menu().style.maxHeight).toBe("284px");
    
      } finally { clearVisualViewport(); }
    });

    it("focuses the search only after placement", async () => {
      let visibilityAtFocus: string | undefined;
      const real = HTMLElement.prototype.focus;
      vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (this: HTMLElement, ...args) {
        if (this.getAttribute("role") === "combobox") {
          visibilityAtFocus = (this.closest("[data-testid='multiselect-menu']") as HTMLElement).style.visibility;
        }
        real.apply(this, args);
      });
      await withTrigger(100, 130);
      expect(visibilityAtFocus).toBe("");
    });

    it("shows the overflow fade only while more options are below the fold", async () => {
      vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(500);
      vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(200);
      await withTrigger(100, 130);
      expect(screen.getByTestId("multiselect-more-below")).toBeInTheDocument();
      // The fade covers the bottom 32px, so the active option scrolls clear of it (#2180).
      expect(screen.getByRole("listbox")).toHaveClass("scroll-pb-8");
      const list = screen.getByRole("listbox");
      list.scrollTop = 300;
      fireEvent.scroll(list);
      expect(screen.queryByTestId("multiselect-more-below")).not.toBeInTheDocument();
    });
  });

  it("commits a set comparison: re-checking the same entries is not a change", async () => {
    const { onCommit } = renderDropdown({ selected: ["beta", "alpha"] });
    await open();
    fireEvent.mouseDown(screen.getByRole("option", { name: "alpha" }));
    fireEvent.mouseDown(screen.getByRole("option", { name: "alpha" }));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("uses the generic save error message when none is given", async () => {
    const onCommit = vi.fn(() => Promise.reject(new Error("no")));
    renderDropdown({ onCommit });
    await open();
    fireEvent.mouseDown(screen.getByRole("option", { name: "beta" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Done" })); });
    expect(filledAlert()).toHaveTextContent("Couldn't save. Try again.");
  });
});

describe("MultiSelectDropdown phone targets (#2350)", () => {
  it("carries max-sm:min-h-11 on its options, search box and Done, since its menu is portaled out of any container rule", async () => {
    renderDropdown();
    const search = await open();
    expect(search).toHaveClass("max-sm:min-h-11");
    expect(screen.getAllByRole("option")[0]).toHaveClass("max-sm:min-h-11");
    expect(screen.getByRole("button", { name: "Done" })).toHaveClass("max-sm:min-h-11");
  });
});

// #3487: picks were kept only until the list closed, so a card that went away with it open lost them.
describe("MultiSelectDropdown unmounted while open (#3487)", () => {
  const mount = (strict = false) => {
    const onCommit = vi.fn();
    const ui = <MultiSelectDropdown label="Tags" options={OPTIONS} selected={[]} onCommit={onCommit} escapePriority={39} />;
    const view = render(strict ? <StrictMode>{ui}</StrictMode> : ui);
    return { onCommit, ...view };
  };
  const pick = (name: string) => fireEvent.mouseDown(screen.getByRole("option", { name }));

  it.each([false, true])("commits the picks once (StrictMode %s)", async (strict) => {
    const { onCommit, unmount } = mount(strict);
    await open();
    pick("beta");
    expect(onCommit).not.toHaveBeenCalled();
    unmount();
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith(["beta"]);
  });

  it("does not commit again after a normal close, in the same batch or later", async () => {
    const { onCommit, unmount } = mount();
    await open();
    pick("beta");
    act(() => { fireEvent.mouseDown(document.body); unmount(); });
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it("commits nothing when nothing changed, open or closed", async () => {
    const first = mount();
    await open();
    first.unmount();
    expect(first.onCommit).not.toHaveBeenCalled();
    const second = mount(true);
    second.unmount();
    expect(second.onCommit).not.toHaveBeenCalled();
  });

  it("does not write back over a change that arrived while the list was open and untouched", async () => {
    const onCommit = vi.fn();
    const props = { label: "Tags", options: OPTIONS, onCommit, escapePriority: 39 };
    const { rerender, unmount } = render(<MultiSelectDropdown {...props} selected={[]} />);
    await open();
    rerender(<MultiSelectDropdown {...props} selected={["gamma"]} />);
    unmount();
    expect(onCommit).not.toHaveBeenCalled();
  });
});

/** Two quick picks (#3509): the reply to the first must not take the second one off the screen, or out of the next pick. */
describe("a pick while an earlier one is still being saved (#3509)", () => {
  let saves: { picked: string[]; done: () => void; refuse: () => void }[];
  const field = (selected: string[]) => (
    <MultiSelectDropdown
      label="Tags" options={OPTIONS} selected={selected} escapePriority={39} saveErrorMessage="Not saved."
      onCommit={(picked) => new Promise<void>((done, reject) => { saves.push({ picked, done, refuse: () => reject(new Error("offline")) }); })}
    />
  );
  const pick = async (name: string) => {
    await open();
    fireEvent.mouseDown(screen.getByRole("option", { name }));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
  };
  const shown = () => screen.getByRole("button", { name: /, Tags$/ }).textContent;
  const settle = (i: number, how: "done" | "refuse") => act(async () => { saves[i][how](); });
  beforeEach(() => { saves = []; });

  const twoPicks = async () => {
    const view = render(field([]));
    await pick("alpha");
    await pick("beta");
    expect(saves.map((s) => s.picked)).toEqual([["alpha"], ["alpha", "beta"]]);
    return view;
  };

  it("keeps showing the second pick, and builds the third on it", async () => {
    const { rerender } = await twoPicks();
    rerender(field(["alpha"]));
    await settle(0, "done");
    expect(shown()).toContain("beta");
    await pick("gamma");
    expect(saves[2].picked).toEqual(["alpha", "beta", "gamma"]);
  });

  it("goes back to what is saved when the second one fails", async () => {
    const { rerender } = await twoPicks();
    rerender(field(["alpha"]));
    await settle(0, "done");
    await settle(1, "refuse");
    expect(shown()).toContain("alpha");
    expect(shown()).not.toContain("beta");
    expect(screen.getByText("Not saved.")).toBeInTheDocument();
  });

  it("says nothing when only the first one fails: the second holds both", async () => {
    const { rerender } = await twoPicks();
    await settle(0, "refuse");
    expect(shown()).toContain("beta");
    expect(screen.queryByText("Not saved.")).not.toBeInTheDocument();
    rerender(field(["alpha", "beta"]));
    await settle(1, "done");
    expect(shown()).toContain("beta");
  });

  it("follows a change made elsewhere once both are saved", async () => {
    const { rerender } = await twoPicks();
    rerender(field(["alpha"]));
    await settle(0, "done");
    rerender(field(["alpha", "beta"]));
    await settle(1, "done");
    rerender(field(["delta"]));
    expect(shown()).toContain("delta");
    expect(shown()).not.toContain("beta");
  });

  it("follows a change that came with the last reply", async () => {
    const { rerender } = await twoPicks();
    rerender(field(["alpha", "delta"]));
    await settle(0, "done");
    await settle(1, "done");
    expect(shown()).toContain("delta");
    expect(shown()).not.toContain("beta");
  });
});

// #3508: one stored value holds every choice, so saving the viewer's copy of the list undid a teammate's change.
describe("a change made elsewhere while the list is open (#3508)", () => {
  const onCommit = vi.fn();
  const field = (selected: string[], options = OPTIONS) => (
    <MultiSelectDropdown label="Tags" options={options} selected={selected} onCommit={onCommit} escapePriority={39} />
  );
  const pick = (name: string) => fireEvent.mouseDown(screen.getByRole("option", { name }));
  const checked = () => screen.getAllByRole("option", { selected: true }).map((o) => o.textContent);
  const done = () => fireEvent.click(screen.getByRole("button", { name: "Done" }));
  beforeEach(() => { onCommit.mockReset(); });

  it("saves the viewer's picks on top of it, and the open list shows both", async () => {
    const { rerender } = render(field(["alpha", "beta"]));
    await open();
    pick("alpha");
    pick("gamma");
    rerender(field(["alpha", "beta", "delta"]));
    expect(checked()).toEqual(["beta", "gamma", "delta"]);
    done();
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(["beta", "delta", "gamma"]);
  });

  it("does not put back a choice a teammate removed", async () => {
    const { rerender } = render(field(["alpha", "beta"]));
    await open();
    pick("gamma");
    rerender(field(["beta"]));
    done();
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(["beta", "gamma"]);
  });

  it("saves nothing when the teammate made the same change", async () => {
    const { rerender } = render(field([]));
    await open();
    pick("gamma");
    rerender(field(["gamma"]));
    done();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("lists a value that is no longer a choice when it arrives", async () => {
    const { rerender } = render(field([]));
    await open();
    pick("gamma");
    rerender(field(["old"]));
    expect(screen.getByRole("group", { name: "No longer a choice" })).toHaveTextContent("old");
    done();
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(["old", "gamma"]);
  });
});

// #3508: no unmount effect runs when the page goes away.
describe("the page is hidden or unloaded with the list open (#3508)", () => {
  const hide = () => act(() => { window.dispatchEvent(new Event("pagehide")); });
  const pick = (name: string) => fireEvent.mouseDown(screen.getByRole("option", { name }));
  afterEach(() => { Reflect.deleteProperty(document, "visibilityState"); });

  it("saves the picks once, keeps the list open, and later picks save on closing", async () => {
    const { onCommit } = renderDropdown();
    await open();
    pick("beta");
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    // Both events, before React can render in between.
    act(() => { document.dispatchEvent(new Event("visibilitychange")); window.dispatchEvent(new Event("pagehide")); });
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(["beta"]);
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    hide();
    expect(onCommit).toHaveBeenCalledTimes(1);
    pick("gamma");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onCommit).toHaveBeenCalledTimes(2);
    expect(onCommit).toHaveBeenLastCalledWith(["beta", "gamma"]);
  });

  it("saves nothing with no picks, a closed list, or an add menu", async () => {
    const first = renderDropdown();
    hide();
    await open();
    hide();
    expect(first.onCommit).not.toHaveBeenCalled();
    cleanup();
    const onCommit = vi.fn();
    render(<MultiSelectDropdown addOnly placeholder="+ Add" label="Tags" options={OPTIONS} selected={[]} onCommit={onCommit} escapePriority={39} />);
    fireEvent.click(screen.getByRole("button", { name: "+ Add" }));
    pick("beta");
    hide();
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(["beta"]);
  });

  it("keeps the picks of a save that failed in the open list, with a change made elsewhere, and saves them on closing", async () => {
    const onCommit = vi.fn<(picked: string[]) => Promise<void>>().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
    const field = (selected: string[]) => <MultiSelectDropdown label="Tags" options={OPTIONS} selected={selected} onCommit={onCommit} escapePriority={39} />;
    const { rerender } = render(field([]));
    await open();
    pick("beta");
    hide();
    rerender(field(["gamma"]));
    await act(async () => {});
    expect(filledAlert()).toHaveTextContent("Couldn't save. Try again.");
    expect(screen.getAllByRole("option", { selected: true }).map((o) => o.textContent)).toEqual(["beta", "gamma"]);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Done" })); });
    expect(onCommit).toHaveBeenLastCalledWith(["gamma", "beta"]);
    expect((filledAlerts()[0] ?? null)).toBeNull();
  });
});
