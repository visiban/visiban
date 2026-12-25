import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { useEscapeStack } from "../hooks/useEscapeStack";
import CustomFieldQuickEditPopover from "../components/Card/CustomFieldQuickEditPopover";
import { stubVisualViewport, clearVisualViewport } from "./visualViewportStub"

// jsdom returns a zeroed DOMRect from getBoundingClientRect by default, but
// this component takes anchorRect as a prop rather than measuring the DOM
// itself, so tests just build the rect object directly (same shape used by
// CardPeekPopover's tests in cardPeek.test.tsx).
function makeRect(overrides: Partial<DOMRect> = {}): DOMRect {
  return {
    top: 260,
    left: 100,
    bottom: 300,
    right: 150,
    width: 50,
    height: 40,
    x: 100,
    y: 260,
    toJSON: () => ({}),
    ...overrides,
  } as DOMRect;
}

const CHOICES = ["Low", "Medium", "High"];

function setInnerWidth(width: number) {
  Object.defineProperty(window, "innerWidth", { writable: true, configurable: true, value: width });
}

const ORIGINAL_INNER_WIDTH = window.innerWidth;

describe("CustomFieldQuickEditPopover", () => {
  afterEach(() => {
    setInnerWidth(ORIGINAL_INNER_WIDTH);
    vi.restoreAllMocks();
  });

  it("marks the selected row with a check, including the no-value row (#2171)", () => {
    const { rerender } = render(
      <CustomFieldQuickEditPopover anchorRect={makeRect()} choices={CHOICES} selected="" onSelect={() => {}} onDismiss={() => {}} />
    );
    const noValue = screen.getByRole("option", { name: /No value/ });
    expect(noValue).toHaveAttribute("aria-selected", "true");
    expect(noValue.querySelector('[data-status-icon="check"]')).not.toBeNull();
    expect(screen.getByRole("option", { name: "Low" }).querySelector('[data-status-icon="check"]')).toBeNull();
    rerender(
      <CustomFieldQuickEditPopover anchorRect={makeRect()} choices={CHOICES} selected="Low" onSelect={() => {}} onDismiss={() => {}} />
    );
    expect(screen.getByRole("option", { name: /No value/ }).querySelector('[data-status-icon="check"]')).toBeNull();
    expect(screen.getByRole("option", { name: /Low/ }).querySelector('[data-status-icon="check"]')).not.toBeNull();
  });

  it("focuses the selected option once placed, even in a short list, and moves with the arrows, Home and End without wrapping (#3491)", () => {
    const onBoardKey = vi.fn();
    document.addEventListener("keydown", onBoardKey);
    render(<CustomFieldQuickEditPopover anchorRect={makeRect()} choices={CHOICES} selected={CHOICES[0]} onSelect={() => {}} onDismiss={() => {}} />);
    const options = screen.getAllByRole("option");
    expect(options[1]).toHaveFocus();
    const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });
    press("ArrowUp"); expect(options[0]).toHaveFocus();
    press("ArrowUp"); expect(options[0]).toHaveFocus();
    press("End"); expect(options.at(-1)).toHaveFocus();
    press("ArrowDown"); expect(options.at(-1)).toHaveFocus();
    press("Home"); expect(options[0]).toHaveFocus();
    press("ArrowDown"); expect(options[1]).toHaveFocus();
    press("f");
    expect(onBoardKey).not.toHaveBeenCalled();
    document.removeEventListener("keydown", onBoardKey);
  });

  it("picks with Enter or Space, closes on Tab, and returns focus to its trigger (#3491)", () => {
    const trigger = document.body.appendChild(document.createElement("button"));
    const onSelect = vi.fn();
    const onDismiss = vi.fn();
    render(<CustomFieldQuickEditPopover anchorRect={makeRect()} choices={CHOICES} selected="" onSelect={onSelect} onDismiss={onDismiss} returnFocusTo={() => trigger} />);
    const options = screen.getAllByRole("option");
    fireEvent.keyDown(options[0], { key: "Enter", repeat: true });
    expect(onSelect).not.toHaveBeenCalled();
    options[1].focus();
    fireEvent.keyDown(options[1], { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith(CHOICES[0]);
    expect(trigger).toHaveFocus();
    options[0].focus();
    fireEvent.keyDown(options[0], { key: "Tab" });
    expect(trigger).toHaveFocus();
    options[0].focus();
    fireEvent.keyDown(options[0], { key: "Escape" });
    expect(trigger).toHaveFocus();
    expect(onDismiss).toHaveBeenCalledTimes(3);
    // A press on the trigger is left to its own click; a resize gives focus back only from inside.
    fireEvent.mouseDown(trigger);
    expect(onDismiss).toHaveBeenCalledTimes(3);
    trigger.blur();
    fireEvent(window, new Event("resize"));
    expect(onDismiss).toHaveBeenCalledTimes(4);
    expect(trigger).not.toHaveFocus();
    options[0].focus();
    fireEvent(window, new Event("resize"));
    expect(trigger).toHaveFocus();
    trigger.remove();
  });

  it("calls onDismiss when Escape is pressed", () => {
    const onDismiss = vi.fn();
    render(
      <CustomFieldQuickEditPopover
        anchorRect={makeRect()}
        choices={CHOICES}
        selected="Low"
        onSelect={() => {}}
        onDismiss={onDismiss}
      />
    );

    fireEvent.keyDown(document, { key: "Escape" });

    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("consumes Escape so board-level handlers (selection-clear 10, focus-exit 12, view-toggle 15) never fire (#1856); stack-ordering proxy, the real BoardView case is in boardView.test.tsx", () => {
    const onDismiss = vi.fn();
    const clearSelection = vi.fn();
    const exitFocus = vi.fn();
    const viewToggle = vi.fn();
    function Board({ open }: { open: boolean }) {
      useEscapeStack(() => { clearSelection(); }, 10);
      useEscapeStack(() => { exitFocus(); }, 12);
      useEscapeStack(() => { viewToggle(); }, 15);
      return open ? (
        <CustomFieldQuickEditPopover
          anchorRect={makeRect()}
          choices={CHOICES}
          selected="Low"
          onSelect={() => {}}
          onDismiss={onDismiss}
        />
      ) : null;
    }
    const { rerender } = render(<Board open />);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(clearSelection).not.toHaveBeenCalled();
    expect(exitFocus).not.toHaveBeenCalled();
    expect(viewToggle).not.toHaveBeenCalled();

    // Once the popover is gone it no longer consumes Escape.
    rerender(<Board open={false} />);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(viewToggle).toHaveBeenCalledTimes(1);
  });

  it("does not call onDismiss for a non-Escape key", () => {
    const onDismiss = vi.fn();
    render(
      <CustomFieldQuickEditPopover
        anchorRect={makeRect()}
        choices={CHOICES}
        selected="Low"
        onSelect={() => {}}
        onDismiss={onDismiss}
      />
    );

    fireEvent.keyDown(document, { key: "Enter" });

    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("calls onDismiss when a mousedown occurs outside the popover", () => {
    const onDismiss = vi.fn();
    render(
      <CustomFieldQuickEditPopover
        anchorRect={makeRect()}
        choices={CHOICES}
        selected="Low"
        onSelect={() => {}}
        onDismiss={onDismiss}
      />
    );

    fireEvent.mouseDown(document.body);

    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("does NOT call onDismiss when a mousedown occurs inside the popover", () => {
    const onDismiss = vi.fn();
    render(
      <CustomFieldQuickEditPopover
        anchorRect={makeRect()}
        choices={CHOICES}
        selected="Low"
        onSelect={() => {}}
        onDismiss={onDismiss}
      />
    );

    fireEvent.mouseDown(screen.getAllByRole("option")[0]);

    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("removes the keydown and mousedown listeners on unmount", () => {
    const addSpy = vi.spyOn(document, "addEventListener");
    const removeSpy = vi.spyOn(document, "removeEventListener");
    const onDismiss = vi.fn();

    const { unmount } = render(
      <CustomFieldQuickEditPopover
        anchorRect={makeRect()}
        choices={CHOICES}
        selected="Low"
        onSelect={() => {}}
        onDismiss={onDismiss}
      />
    );

    const keydownHandler = addSpy.mock.calls.find((call) => call[0] === "keydown")?.[1];
    const mousedownHandler = addSpy.mock.calls.find((call) => call[0] === "mousedown")?.[1];
    expect(keydownHandler).toBeDefined();
    expect(mousedownHandler).toBeDefined();

    unmount();

    expect(removeSpy).toHaveBeenCalledWith("keydown", keydownHandler);
    expect(removeSpy).toHaveBeenCalledWith("mousedown", mousedownHandler);

    // Belt-and-suspenders: a regression where the listener is added but never
    // actually removed (e.g. a dependency-array mismatch producing a new
    // handler on each render) would still pass the mock-call assertions above
    // if removeEventListener is called with *a* handler, just not the live
    // one. Firing Escape post-unmount and confirming onDismiss stays silent
    // catches that case directly.
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("flips to right-anchored positioning when the anchor is near the right edge of the viewport", () => {
    setInnerWidth(320);
    // left (200) + POPOVER_WIDTH (190) = 390 > 320 → must overflow and flip.
    const anchorRect = makeRect({ left: 200, right: 250 });

    render(
      <CustomFieldQuickEditPopover
        anchorRect={anchorRect}
        choices={CHOICES}
        selected="Low"
        onSelect={() => {}}
        onDismiss={() => {}}
      />
    );

    const popover = screen.getByTestId("custom-field-quick-edit-popover");
    expect(popover.style.right).toBe(`${320 - 250}px`);
    expect(popover.style.left).toBe("");
  });

  it("does not flip positioning when the anchor is not near the right edge of the viewport", () => {
    setInnerWidth(1024);
    // left (100) + POPOVER_WIDTH (190) = 290 < 1024 → stays left-anchored.
    const anchorRect = makeRect({ left: 100, right: 150 });

    render(
      <CustomFieldQuickEditPopover
        anchorRect={anchorRect}
        choices={CHOICES}
        selected="Low"
        onSelect={() => {}}
        onDismiss={() => {}}
      />
    );

    const popover = screen.getByTestId("custom-field-quick-edit-popover");
    expect(popover.style.left).toBe("100px");
    expect(popover.style.right).toBe("");
  });

  it("flips exactly at the overflow boundary (left + 190 === innerWidth stays left-anchored)", () => {
    setInnerWidth(340);
    // left (150) + POPOVER_WIDTH (190) = 340 === innerWidth → not `>`, so no flip.
    const anchorRect = makeRect({ left: 150, right: 200 });

    render(
      <CustomFieldQuickEditPopover
        anchorRect={anchorRect}
        choices={CHOICES}
        selected="Low"
        onSelect={() => {}}
        onDismiss={() => {}}
      />
    );

    const popover = screen.getByTestId("custom-field-quick-edit-popover");
    expect(popover.style.left).toBe("150px");
    expect(popover.style.right).toBe("");
  });

  describe("viewport fit (#1457)", () => {
    const panel = () => screen.getByTestId("custom-field-quick-edit-popover");
    const mount = (anchorRect: DOMRect) =>
      render(
        <CustomFieldQuickEditPopover
          anchorRect={anchorRect}
          choices={CHOICES}
          selected="Low"
          onSelect={() => {}}
          onDismiss={vi.fn()}
        />
      );

    it("places below the anchor when the measured height fits", () => {
      vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(200);
      mount(makeRect({ top: 100, bottom: 120 }));
      expect(panel().style.top).toBe("124px");
      expect(panel().style.visibility).toBe("");
    });

    it("places above the anchor when it does not fit below", () => {
      vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(200);
      mount(makeRect({ top: window.innerHeight - 40, bottom: window.innerHeight - 20 }));
      expect(panel().style.top).toBe(`${window.innerHeight - 40 - 4 - 200}px`);
    });

    it("pins to the bottom edge when it fits neither below nor above", () => {
      const height = window.innerHeight - 60;
      vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(height);
      mount(makeRect({ top: 100, bottom: 120 }));
      expect(panel().style.top).toBe(`${window.innerHeight - 8 - height}px`);
    });

    it("caps the panel at the viewport rather than a fixed height", () => {
      mount(makeRect());
      expect(panel().style.maxHeight).toBe(`${window.innerHeight - 16}px`);
    });
    it("caps the panel at the viewport rather than a fixed height with a visualViewport (#2161)", () => {
      stubVisualViewport({ height: 300 });
      try {
      mount(makeRect());
      expect(panel().style.maxHeight).toBe("284px");
    
      } finally { clearVisualViewport(); }
    });

    it("dismisses on window resize", () => {
      const onDismiss = vi.fn();
      render(
        <CustomFieldQuickEditPopover
          anchorRect={makeRect()}
          choices={CHOICES}
          selected="Low"
          onSelect={() => {}}
          onDismiss={onDismiss}
        />
      );
      fireEvent(window, new Event("resize"));
      expect(onDismiss).toHaveBeenCalled();
    });

    it("dismisses on a scroll outside the panel, but not on a scroll of its own list", () => {
      const onDismiss = vi.fn();
      render(
        <CustomFieldQuickEditPopover
          anchorRect={makeRect()}
          choices={CHOICES}
          selected="Low"
          onSelect={() => {}}
          onDismiss={onDismiss}
        />
      );
      fireEvent.scroll(screen.getByRole("listbox", { name: "Choices" }));
      expect(onDismiss).not.toHaveBeenCalled();
      fireEvent.scroll(document);
      expect(onDismiss).toHaveBeenCalled();
    });

    it("exposes a keyboard-focusable, labeled scroll region", () => {
      mount(makeRect());
      const list = screen.getByRole("listbox", { name: "Choices" });
      expect(list).toHaveAttribute("tabindex", "0");
    });

    it("focuses the list only when it overflows, and only after placement", () => {
      vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(500);
      vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(200);
      let visibilityAtFocus: string | undefined;
      const focusSpy = vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (this: HTMLElement) {
        visibilityAtFocus = (this.closest("[data-testid='custom-field-quick-edit-popover']") as HTMLElement).style.visibility;
      });
      mount(makeRect());
      expect(focusSpy).toHaveBeenCalledTimes(1);
      expect(visibilityAtFocus).toBe("");
    });

    it("shows the overflow fade only while more is below the fold", () => {
      vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(500);
      vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(200);
      mount(makeRect());
      expect(screen.getByTestId("quick-edit-more-below")).toBeInTheDocument();
      const list = screen.getByRole("listbox", { name: "Choices" });
      // The fade covers the bottom 32px, so a focused choice scrolls clear of it (#2180).
      expect(list).toHaveClass("scroll-pb-8");
      list.scrollTop = 300;
      fireEvent.scroll(list);
      expect(screen.queryByTestId("quick-edit-more-below")).not.toBeInTheDocument();
    });
  });
});

describe("CustomFieldQuickEditPopover multi-select (#3487)", () => {
  it("Save pressed with the list still open saves the picks", () => {
    const onSave = vi.fn();
    render(
      <CustomFieldQuickEditPopover
        anchorRect={makeRect()} choices={[]} selected="" onSelect={() => {}} onDismiss={() => {}}
        editor={{
          definition: { id: 1, name: "Platforms", field_type: "multi_select", choices: ["iOS", "Web"] } as never,
          value: "", onSave, notice: null,
        }}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: /Platforms/ }));
    fireEvent.mouseDown(screen.getByRole("option", { name: "Web" }));
    const saveButton = screen.getByTestId("quick-edit-save");
    fireEvent.mouseDown(saveButton);
    fireEvent.click(saveButton);
    expect(onSave).toHaveBeenCalledWith(expect.stringContaining("Web"));
  });
});
