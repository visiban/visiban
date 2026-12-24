import { describe, it, expect, vi, beforeEach } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import FilterPanel from "../components/Board/FilterPanel";
import { EMPTY_FILTER, countActiveFilters } from "../components/Board/FilterBar";
import type { FilterState } from "../components/Board/FilterBar";
import type { BoardFull, Column } from "../types";

// #3176 — Search, Assignee and Label stay up front; custom fields, Lane filters, tracks, sub-columns and the And/Or
// switch sit behind an "Advanced" disclosure that an active filter inside always opens.
const review = {
  id: 10, name: "Review", position: 1,
  sub_columns: [{ id: 101, uid: "s1", position: 0, name: "Doing" }, { id: 102, uid: "s2", position: 1, name: "Ready" }],
  tracks: [{ id: 1, field_id: 7, field_uid: "f7", name: "Technical", position: 0 }],
} as unknown as Column;
const defs = [{ id: 7, name: "Region", field_type: "text", position: 0, show_on_card: false }];

function setup(filters: FilterState = EMPTY_FILTER) {
  const onChange = vi.fn();
  render(
    <FilterPanel
      board={{ id: 1, uid: "b", name: "B", cards: [], swimlanes: [], labels: [], members: [], columns: [review], custom_field_definitions: defs, swimlane_custom_field_definitions: [] } as unknown as BoardFull}
      filters={filters} onChange={onChange} activeCount={countActiveFilters(filters)} icon={null}
      savedFilters={[]} activeFilterId={null} onLoadSaved={vi.fn()} filterBarShown={false}
      onToggleFilterBar={vi.fn()} onOpenLaneFilters={vi.fn()}
    />,
  );
  return onChange;
}
function setupWithRerender() {
  const make = (filters: FilterState) => (
    <FilterPanel
      board={{ id: 1, uid: "b", name: "B", cards: [], swimlanes: [], labels: [], members: [], columns: [review], custom_field_definitions: defs, swimlane_custom_field_definitions: [] } as unknown as BoardFull}
      filters={filters} onChange={vi.fn()} activeCount={countActiveFilters(filters)} icon={null}
      savedFilters={[]} activeFilterId={null} onLoadSaved={vi.fn()} filterBarShown={false}
      onToggleFilterBar={vi.fn()} onOpenLaneFilters={vi.fn()}
    />
  );
  const r = render(make(EMPTY_FILTER));
  return { rerender: (f: FilterState) => r.rerender(make(f)) };
}
const openPanel = async (u: ReturnType<typeof userEvent.setup>) => { await u.click(screen.getByRole("button", { name: /^Filters/ })); };
const advancedButton = () => screen.getByRole("button", { name: /^Advanced/ });

describe("Filters panel Advanced disclosure (#3176)", () => {

  it("is closed with no advanced filter: common rows up front, advanced rows out of the tree", async () => {
    const u = userEvent.setup();
    setup();
    await openPanel(u);
    expect(screen.getByRole("button", { name: /^Assignee/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Label/ })).toBeInTheDocument();
    expect(advancedButton()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: /^Region/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Sub-column/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Column checks/ })).toBeNull();
    expect(screen.queryByTestId("filter-panel-advanced-count")).toBeNull();
  });

  it("toggles with the keyboard (Enter and Space) and reflects aria-expanded", async () => {
    const u = userEvent.setup();
    setup();
    await openPanel(u);
    advancedButton().focus();
    await u.keyboard("{Enter}");
    expect(advancedButton()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: /^Region/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Sub-column/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Column checks/ })).toBeInTheDocument();
    await u.keyboard(" ");
    expect(advancedButton()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: /^Region/ })).toBeNull();
  });

  it("opens by itself when an advanced filter is active, and lists it under Active", async () => {
    const u = userEvent.setup();
    setup({ ...EMPTY_FILTER, subColumnIds: [101] });
    await openPanel(u);
    expect(advancedButton()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("filter-panel-advanced-count")).toHaveTextContent("1");
    expect(within(screen.getByTestId("filter-panel-active")).getByRole("button", { name: /^Sub-column/ })).toBeInTheDocument();
  });

  it("opens for an active custom field filter and for Matching any", async () => {
    const u = userEvent.setup();
    setup({ ...EMPTY_FILTER, customFields: { 7: { kind: "text", value: "EMEA" } } as never });
    await openPanel(u);
    expect(advancedButton()).toHaveAttribute("aria-expanded", "true");
  });

  it("holds the And/Or switch, and Matching any opens Advanced and shows in its header", async () => {
    const u = userEvent.setup();
    setup({ ...EMPTY_FILTER, assigneeIds: [-1], priorities: ["high"], cardJoin: "or" });
    await openPanel(u);
    expect(advancedButton()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("filter-panel-advanced-any")).toHaveTextContent("Matching any");
    expect(document.querySelector("[data-fp-join]")).not.toBeNull();
    // the switch is no longer in the Active section
    expect(within(screen.getByTestId("filter-panel-active")).queryByText("Match filters with")).toBeNull();
  });

  it("ignores f_join=or with fewer than two filters: Advanced stays closed, no Matching any, no count", async () => {
    for (const extra of [{}, { assigneeIds: [-1] }]) {
      const u = userEvent.setup();
      cleanup();
      setup({ ...EMPTY_FILTER, ...extra, cardJoin: "or" } as FilterState);
      await openPanel(u);
      expect(advancedButton()).toHaveAttribute("aria-expanded", "false");
      expect(screen.queryByTestId("filter-panel-advanced-any")).toBeNull();
      expect(screen.queryByTestId("filter-panel-advanced-count")).toBeNull();
      expect(advancedButton().getAttribute("aria-label") ?? "").not.toMatch(/matching any/);
    }
  });

  it("lists Region, Sub-column and Column checks in the flat Advanced fields list on a small board", async () => {
    const u = userEvent.setup();
    setup();
    await openPanel(u);
    await u.click(advancedButton());
    const list = screen.getByRole("list", { name: "Advanced fields" });
    expect(within(list).getByRole("button", { name: /^Region/ })).toBeInTheDocument();
    expect(within(list).getByRole("button", { name: /^Sub-column/ })).toBeInTheDocument();
    expect(within(list).getByRole("button", { name: /^Column checks/ })).toBeInTheDocument();
  });

  it("keeps the active count and Active row after the user closes Advanced", async () => {
    const u = userEvent.setup();
    setup({ ...EMPTY_FILTER, trackStates: ["open"] });
    await openPanel(u);
    await u.click(advancedButton());
    expect(advancedButton()).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByTestId("filter-panel-advanced-count")).toHaveTextContent("1");
    expect(within(screen.getByTestId("filter-panel-active")).getByRole("button", { name: /^Column checks/ })).toBeInTheDocument();
  });

  it("still finds an advanced field by typing its name while Advanced is closed", async () => {
    const u = userEvent.setup();
    setup();
    await openPanel(u);
    await u.type(screen.getByRole("textbox", { name: "Search fields and values to filter" }), "Region");
    expect(screen.getAllByRole("button", { name: /Region/ }).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: /^Advanced/ })).toBeNull();
  });

  it("a filter set while open shows as \"1 active\" with a short summary once Advanced is closed (#3199)", async () => {
    const u = userEvent.setup();
    const { rerender } = setupWithRerender();
    await openPanel(u);
    await u.click(advancedButton());
    rerender({ ...EMPTY_FILTER, trackStates: ["open"] });
    await u.click(advancedButton());
    expect(advancedButton()).toHaveAccessibleName("Advanced, 1 active");
    expect(screen.getByTestId("filter-panel-advanced-summary")).toHaveTextContent("Column checks");
  });

  // From 10 fields the panel is grouped; the session key is deliberately NOT set in these tests.
  describe("on a grouped board (10 or more fields)", () => {
    const manyDefs = Array.from({ length: 8 }, (_, i) => ({ id: 50 + i, name: `Field ${i + 1}`, field_type: "dropdown", choices: ["Gold", "Silver"], position: i, show_on_card: false }));
    const groupedBoard = () => ({ id: 7, uid: "b7", name: "B", cards: [], swimlanes: [], labels: [], members: [], columns: [review], custom_field_definitions: manyDefs, swimlane_custom_field_definitions: [] }) as unknown as BoardFull;
    const mount = (filters: FilterState = EMPTY_FILTER) => render(
      <FilterPanel
        board={groupedBoard()} filters={filters} onChange={vi.fn()} activeCount={countActiveFilters(filters)} icon={null}
        savedFilters={[]} activeFilterId={null} onLoadSaved={vi.fn()} filterBarShown={false}
        onToggleFilterBar={vi.fn()} onOpenLaneFilters={vi.fn()} currentUserId={9}
      />,
    );
    beforeEach(() => { localStorage.clear(); });

    it("is closed by default: no Advanced fields list", async () => {
      const u = userEvent.setup();
      mount();
      await openPanel(u);
      expect(advancedButton()).toHaveAttribute("aria-expanded", "false");
      expect(screen.queryByRole("list", { name: "Advanced fields" })).toBeNull();
    });

    it("an active custom field filter opens Advanced and lists the field", async () => {
      const u = userEvent.setup();
      mount({ ...EMPTY_FILTER, customFields: { 50: { kind: "choice", values: ["Gold"] } } as never });
      await openPanel(u);
      expect(advancedButton()).toHaveAttribute("aria-expanded", "true");
      expect(screen.getByRole("button", { name: /^Field 1/ })).toBeInTheDocument();
    });

    it("lists Sub-column and Column checks in the Tracks and sub-columns list once opened", async () => {
      const u = userEvent.setup();
      mount();
      await openPanel(u);
      await u.click(advancedButton());
      const list = screen.getByRole("list", { name: "Advanced fields" });
      expect(within(list).getByRole("button", { name: /^Sub-column/ })).toBeInTheDocument();
      expect(within(list).getByRole("button", { name: /^Column checks/ })).toBeInTheDocument();
    });
  });
});
