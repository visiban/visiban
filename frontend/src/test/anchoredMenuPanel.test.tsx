import { describe, it, expect, vi, afterEach } from "vitest";
import { useRef } from "react";
import AnchoredMenuPanel from "../components/Common/AnchoredMenuPanel";
import { fireEvent, render, screen, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import CheckboxDropdown from "../components/Common/CheckboxDropdown";
import SavedFiltersDropdown from "../components/Board/SavedFiltersDropdown";
import { EMPTY_FILTER } from "../components/Board/FilterBar";
import { stubVisualViewport, clearVisualViewport } from "./visualViewportStub"

// #1482 — the in-flow `absolute top-full` menus became anchored `fixed` panels.
// jsdom does not clip or lay out, so these assert the structural contract that
// makes clipping impossible (fixed, portaled out of any scroll region) plus the
// dismissal/focus behavior; the real-browser hit-test is in e2e/anchored-menus-clip.spec.ts.

const OPTIONS = [
  { value: 1, label: "Alpha" },
  { value: 2, label: "Beta" },
];

function ScrollRegion({ children }: { children: React.ReactNode }) {
  return <div data-testid="region" style={{ overflow: "auto", height: 40 }}>{children}</div>;
}

describe("CheckboxDropdown menu (#1482)", () => {
  it("portals a fixed panel out of an overflow ancestor", async () => {
    render(<ScrollRegion><CheckboxDropdown label="Label" options={OPTIONS} selected={[]} onChange={() => {}} /></ScrollRegion>);
    await userEvent.setup().click(screen.getByRole("button", { name: /label/i }));
    const menu = screen.getByRole("group", { name: "Label" });
    expect(menu.style.position).toBe("fixed");
    expect(screen.getByTestId("region").contains(menu)).toBe(false);
    expect(document.body.contains(menu)).toBe(true);
  });

  it("focuses the first checkbox once placed", async () => {
    render(<CheckboxDropdown label="Label" options={OPTIONS} selected={[]} onChange={() => {}} />);
    await userEvent.setup().click(screen.getByRole("button", { name: /label/i }));
    expect(screen.getByRole("checkbox", { name: /alpha/i })).toHaveFocus();
  });

  it("clamps by the drawn width, so a menu wider than its minimum stays on screen (#2883)", async () => {
    const width = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(300);
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ left: 900, right: 980, top: 10, bottom: 40, width: 80, height: 30, x: 900, y: 10, toJSON: () => ({}) });
    try {
      render(<CheckboxDropdown label="Label" options={OPTIONS} selected={[]} onChange={() => {}} />);
      await userEvent.setup().click(screen.getByRole("button", { name: /label/i }));
      // 1024px jsdom window, 8px margin: 1024 - 8 - 300. Its 140px minimum alone would have allowed 876.
      expect(screen.getByRole("group", { name: "Label" }).style.left).toBe("716px");
    } finally {
      width.mockRestore();
      rect.mockRestore();
    }
  });

  it("keeps the menu open for a click inside the portaled panel and closes on an outside click", async () => {
    const onOpenChange = vi.fn();
    render(<CheckboxDropdown label="Label" options={OPTIONS} selected={[]} onChange={() => {}} onOpenChange={onOpenChange} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /label/i }));
    await user.click(screen.getByText("Beta"));
    expect(screen.getByRole("group")).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("group")).not.toBeInTheDocument();
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });

  it("closes on Escape, returning focus to the trigger", async () => {
    render(<CheckboxDropdown label="Label" options={OPTIONS} selected={[]} onChange={() => {}} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /label/i }));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("group")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /label/i })).toHaveFocus();
  });

  it("dismisses on window resize and on a scroll outside the panel, not inside it", async () => {
    render(<CheckboxDropdown label="Label" options={OPTIONS} selected={[]} onChange={() => {}} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /label/i }));
    fireEvent.scroll(screen.getByRole("group").firstElementChild!);
    expect(screen.getByRole("group")).toBeInTheDocument();
    fireEvent.scroll(document.body);
    expect(screen.queryByRole("group")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /label/i }));
    act(() => { window.dispatchEvent(new Event("resize")); });
    expect(screen.queryByRole("group")).not.toBeInTheDocument();
  });

  it("reports a resize or outside-scroll dismissal through onOpenChange (FilterBar collapses the facet)", async () => {
    const onOpenChange = vi.fn();
    render(<CheckboxDropdown label="Label" options={OPTIONS} selected={[]} onChange={() => {}} onOpenChange={onOpenChange} />);
    await userEvent.setup().click(screen.getByRole("button", { name: /label/i }));
    fireEvent.scroll(document.body);
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });

  it("Tab off the last control and Shift+Tab off the first close the menu and refocus the trigger", async () => {
    render(
      <div>
        <CheckboxDropdown label="Label" options={OPTIONS} selected={[]} onChange={() => {}} />
        <button type="button">next</button>
      </div>,
    );
    const user = userEvent.setup();
    const trigger = screen.getByRole("button", { name: /label/i });
    await user.click(trigger);
    expect(screen.getByRole("checkbox", { name: /alpha/i })).toHaveFocus();
    // Within the panel Tab is untouched.
    await user.tab();
    expect(screen.getByRole("checkbox", { name: /beta/i })).toHaveFocus();
    // fireEvent, not user.tab(): jsdom's default Tab action resolves from the
    // (now unmounted) checkbox. In a browser the default continues from the
    // trigger; e2e/anchored-menus-clip.spec.ts asserts that for real.
    fireEvent.keyDown(screen.getByRole("checkbox", { name: /beta/i }), { key: "Tab" });
    expect(screen.queryByRole("group")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();

    await user.click(trigger);
    expect(screen.getByRole("checkbox", { name: /alpha/i })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("checkbox", { name: /alpha/i }), { key: "Tab", shiftKey: true });
    expect(screen.queryByRole("group")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("caps the panel at the viewport so a long list scrolls", async () => {
    render(<CheckboxDropdown label="Label" options={OPTIONS} selected={[]} onChange={() => {}} />);
    await userEvent.setup().click(screen.getByRole("button", { name: /label/i }));
    expect(screen.getByRole("group").style.maxHeight).toBe(`${window.innerHeight - 16}px`);
  });
  it("caps the panel at the viewport so a long list scrolls with a visualViewport (#2161)", async () => {
    stubVisualViewport({ height: 300 });
    try {
    render(<CheckboxDropdown label="Label" options={OPTIONS} selected={[]} onChange={() => {}} />);
    await userEvent.setup().click(screen.getByRole("button", { name: /label/i }));
    expect(screen.getByRole("group").style.maxHeight).toBe("284px");
  
    } finally { clearVisualViewport(); }
  });
});

describe("AnchoredMenuPanel overflow fade (#2180)", () => {
  it("scrolls a focused control clear of the bottom fade", async () => {
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(500);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(100);
    render(<CheckboxDropdown label="Label" options={OPTIONS} selected={[]} onChange={() => {}} />);
    await userEvent.setup().click(screen.getByRole("button", { name: /label/i }));
    const fade = screen.getByTestId("menu-more-below");
    expect(fade.previousElementSibling).toHaveClass("scroll-pb-8");
    vi.restoreAllMocks();
  });
});

describe("AnchoredMenuPanel inputAnchored (#2163)", () => {
  // 700px of content in a 768px window: 346 below the anchor, 368 above it.
  const anchor = { top: 380, bottom: 410, left: 40, right: 240 };

  function Panel({ inputAnchored, at = anchor }: { inputAnchored?: boolean; at?: typeof anchor }) {
    const ref = useRef<HTMLDivElement>(null);
    return (
      <AnchoredMenuPanel anchor={at} panelRef={ref} onDismiss={() => {}} minWidth={200} inputAnchored={inputAnchored} data-testid="p">
        <div>rows</div>
      </AnchoredMenuPanel>
    );
  }
  const panel = () => document.querySelector("[data-anchored-menu]") as HTMLElement;

  afterEach(() => { clearVisualViewport(); vi.restoreAllMocks(); });

  it("caps to the larger side for a text-input anchor", () => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(700);
    render(<Panel inputAnchored />);
    expect(panel().style.top).toBe("8px");
    expect(panel().style.maxHeight).toBe("368px");
  });

  it("caps to the visible viewport when visualViewport is stubbed", () => {
    // Keyboard open: 400 visible. Anchor 100-130: 400 - 8 - 134 = 258 below beats 88 above.
    // Without the stub the 768px window would give 626 below, so this fails if visualViewport is ignored.
    stubVisualViewport({ height: 400 });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(700);
    render(<Panel inputAnchored at={{ top: 100, bottom: 130, left: 40, right: 240 }} />);
    expect(panel().style.top).toBe("134px");
    expect(panel().style.maxHeight).toBe("258px");
  });

  it("still pins a non-input anchor, with the viewport cap", () => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(700);
    render(<Panel />);
    expect(panel().style.top).toBe("60px");
    expect(panel().style.maxHeight).toBe(`${window.innerHeight - 16}px`);
  });
});

describe("SavedFiltersDropdown menu (#1482)", () => {
  const props = {
    boardId: 1, filters: EMPTY_FILTER, savedFilters: [], loading: false,
    onLoad: vi.fn(), onSave: vi.fn().mockResolvedValue({}), onDelete: vi.fn(),
  };

  it("portals a fixed panel out of an overflow ancestor", async () => {
    render(<ScrollRegion><SavedFiltersDropdown {...props} /></ScrollRegion>);
    await userEvent.setup().click(screen.getByRole("button", { name: /saved filters/i }));
    const text = screen.getByText(/no saved filters yet/i);
    const panel = text.closest("div[style]") as HTMLElement;
    expect(panel.style.position).toBe("fixed");
    expect(screen.getByTestId("region").contains(panel)).toBe(false);
  });

  it("moves focus into the portaled panel once placed", async () => {
    render(<SavedFiltersDropdown {...props} filters={{ ...EMPTY_FILTER, search: "x" }} />);
    await userEvent.setup().click(screen.getByRole("button", { name: /saved filters/i }));
    expect(screen.getByText(/save current filters/i).closest("button")).toHaveFocus();
  });

  it("focuses the help link when the empty menu has no enabled control (#2593)", async () => {
    render(<SavedFiltersDropdown {...props} />);
    await userEvent.setup().click(screen.getByRole("button", { name: /saved filters/i }));
    expect(screen.getByRole("link", { name: /learn more about saved filters/i })).toHaveFocus();
  });

  it("closes on an outside scroll and leaves save mode", async () => {
    render(<SavedFiltersDropdown {...props} filters={{ ...EMPTY_FILTER, search: "x" }} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /saved filters/i }));
    await user.click(screen.getByText(/save current filters/i));
    expect(screen.getByPlaceholderText(/filter name/i)).toBeInTheDocument();
    fireEvent.scroll(document.body);
    expect(screen.queryByPlaceholderText(/filter name/i)).not.toBeInTheDocument();
  });

  it("Tab off the last control closes the Saved filters menu and Shift+Tab off the first refocuses the trigger", async () => {
    render(
      <div>
        <SavedFiltersDropdown {...props} savedFilters={[{ id: 1, name: "One" } as never]} filters={{ ...EMPTY_FILTER, search: "x" }} />
        <button type="button">next</button>
      </div>,
    );
    const user = userEvent.setup();
    const trigger = screen.getByRole("button", { name: /saved filters/i });
    await user.click(trigger);
    fireEvent.keyDown(screen.getByText(/save current filters/i), { key: "Tab", shiftKey: true });
    expect(screen.queryByRole("group", { name: "Saved filters" })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    await user.click(trigger);
    // The last tabbable is the footer help link (#2593).
    const help = screen.getByRole("link", { name: /learn more about saved filters/i });
    help.focus();
    fireEvent.keyDown(help, { key: "Tab" });
    expect(screen.queryByRole("group", { name: "Saved filters" })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("a click on the portaled panel does not count as an outside click", async () => {
    render(<SavedFiltersDropdown {...props} filters={{ ...EMPTY_FILTER, search: "x" }} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /saved filters/i }));
    await user.click(screen.getByText(/save current filters/i));
    await user.click(screen.getByPlaceholderText(/filter name/i));
    expect(screen.getByPlaceholderText(/filter name/i)).toBeInTheDocument();
  });
});

describe('AnchoredMenuPanel closed by a resize (#3593)', () => {
  const open = async () => {
    render(<><input aria-label="other" /><CheckboxDropdown label="Label" options={OPTIONS} selected={[]} onChange={() => {}} /></>)
    await userEvent.setup().click(screen.getByRole("button", { name: /label/i }))
  }

  it("moves focus from inside the menu to its trigger", async () => {
    await open()
    expect(screen.getByRole("checkbox", { name: /alpha/i })).toHaveFocus()
    act(() => { window.dispatchEvent(new Event("resize")) })
    expect(screen.queryByRole("group", { name: "Label" })).toBeNull()
    expect(screen.getByRole("button", { name: /label/i })).toHaveFocus()
  })

  it("leaves focus that was elsewhere alone", async () => {
    await open()
    screen.getByRole("textbox", { name: "other" }).focus()
    act(() => { window.dispatchEvent(new Event("resize")) })
    expect(screen.queryByRole("group", { name: "Label" })).toBeNull()
    expect(screen.getByRole("textbox", { name: "other" })).toHaveFocus()
  })
})
