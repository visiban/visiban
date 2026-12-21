import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import FilterPanel from "../components/Board/FilterPanel";
import { EMPTY_FILTER } from "../components/Board/FilterBar";
import ParentCardPicker from "../components/Card/ParentCardPicker";
import type { BoardFull } from "../types";

// #3256 — a phone sheet sized from the visual viewport sits on the soft keyboard, so its footer pads the
// home-indicator inset only while the keyboard is down; the header keeps the top inset either way (the keyboard does
// not hide the status bar). jsdom evaluates no env(), so these pin the class switch; e2e/soft-keyboard-insets-3256.spec.ts
// measures the padding.
vi.mock("../hooks/useIsPhoneViewport", () => ({ useIsPhoneViewport: () => true }));
vi.mock("../api/cards", () => ({
  getParentCandidates: vi.fn().mockResolvedValue([]),
  linkCardParent: vi.fn(),
}));

const BOTTOM_INSET = /env\(safe-area-inset-bottom\)/;
const board = {
  id: 1, uid: "b1", name: "B", cards: [], columns: [], swimlanes: [], labels: [], members: [],
  current_user_role: "admin", custom_field_definitions: [], swimlane_custom_field_definitions: [],
} as unknown as BoardFull;

let vv: EventTarget & { height: number; width: number; offsetTop: number; offsetLeft: number; scale: number };
const keyboard = (px: number) => act(() => { vv.height = window.innerHeight - px; vv.dispatchEvent(new Event("resize")); });
const realMatchMedia = window.matchMedia;

beforeEach(() => {
  vv = Object.assign(new EventTarget(), { height: window.innerHeight, width: window.innerWidth, offsetTop: 0, offsetLeft: 0, scale: 1 });
  Object.defineProperty(window, "visualViewport", { configurable: true, value: vv });
  // A touch device: useKeyboardUp counts a short visual viewport as the keyboard only on a coarse pointer.
  window.matchMedia = vi.fn().mockImplementation((q: string) => ({
    matches: q.includes("coarse"), media: q, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(),
  })) as never;
});
afterEach(() => {
  Object.defineProperty(window, "visualViewport", { configurable: true, value: undefined });
  window.matchMedia = realMatchMedia;
});

describe("soft keyboard and the safe-area insets (#3256)", () => {
  it("the Filters sheet footer drops the bottom inset while the keyboard is up; the header keeps the top inset", async () => {
    render(
      <FilterPanel
        board={board} filters={EMPTY_FILTER} onChange={vi.fn()} activeCount={0} icon={null}
        savedFilters={[]} activeFilterId={null} onLoadSaved={vi.fn()} filterBarShown={false}
        onToggleFilterBar={vi.fn()} onOpenLaneFilters={vi.fn()}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: /^Filters/ }));
    const footer = () => screen.getByTestId("filter-panel-footer");
    const header = () => screen.getByTestId("filter-panel-header");
    expect(footer().className).toContain("max-[599px]:pb-[max(0.5rem,env(safe-area-inset-bottom))]");

    keyboard(300);
    expect(footer().className).not.toMatch(BOTTOM_INSET);
    expect(footer()).toHaveClass("py-2");
    expect(header().className).toContain("max-[599px]:pt-[max(0.75rem,env(safe-area-inset-top))]");

    keyboard(0);
    expect(footer().className).toMatch(BOTTOM_INSET);
  });

  it("a pinch zoom shrinks the visual viewport but is not a keyboard, so the inset stays", async () => {
    render(
      <FilterPanel
        board={board} filters={EMPTY_FILTER} onChange={vi.fn()} activeCount={0} icon={null}
        savedFilters={[]} activeFilterId={null} onLoadSaved={vi.fn()} filterBarShown={false}
        onToggleFilterBar={vi.fn()} onOpenLaneFilters={vi.fn()}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: /^Filters/ }));
    act(() => { vv.scale = 2; vv.height = window.innerHeight / 2; vv.dispatchEvent(new Event("resize")); });
    expect(screen.getByTestId("filter-panel-footer").className).toMatch(BOTTOM_INSET);
  });

  it("the parent picker footer drops the bottom inset while the keyboard is up", () => {
    render(<ParentCardPicker boardId={7} cardId={51} parentBoards={[{ id: 12, name: "Pipeline", parent_name_singular: "", parent_name_plural: "" }]} onLinked={vi.fn()} onClose={vi.fn()} />);
    const footer = () => screen.getByTestId("parent-picker-footer");
    expect(footer().className).toContain("max-sm:pb-[max(1rem,env(safe-area-inset-bottom))]");
    keyboard(300);
    expect(footer().className).not.toMatch(BOTTOM_INSET);
    expect(footer()).toHaveClass("py-4");
    keyboard(0);
    expect(footer().className).toMatch(BOTTOM_INSET);
  });
});
