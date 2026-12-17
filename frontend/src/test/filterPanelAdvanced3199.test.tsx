import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import FilterPanel from "../components/Board/FilterPanel";
import { EMPTY_FILTER, countActiveFilters } from "../components/Board/FilterBar";
import type { FilterState } from "../components/Board/FilterBar";
import type { BoardFull, Column } from "../types";
import { advancedSeedDone, filterUsesAdvancedField, markAdvancedSeedDone, recentUsesAdvancedField, shouldSeedAdvancedOpen } from "../utils/advancedFiltersSeed";
import { recentKey } from "../utils/filterRecent";

// #3199 — Advanced holds Match, Priority, Parent, custom fields, Entry requirements, Sub-column, Track state, Lane filters,
// and its open state lives on the account.
const review = {
  id: 10, name: "Review", position: 1,
  sub_columns: [{ id: 101, uid: "s1", position: 0, name: "Doing" }, { id: 102, uid: "s2", position: 1, name: "Ready" }],
  tracks: [{ id: 1, field_id: 7, field_uid: "f7", name: "Technical", position: 0 }],
  entry_enforcement: "warn", entry_requirements: [{ field_id: 7 }],
} as unknown as Column;
// A linked parent (child board), two lanes and an entry-requirement column make every Advanced row available.
const linkedCard = { id: 1, title: "C", description: "", parent: { id: 50, title: "P", hidden: false, swimlane_id: 9 } };
const defs = [{ id: 7, name: "Region", field_type: "text", position: 0, show_on_card: false }];
const board = () => ({ id: 1, uid: "b", name: "B", cards: [linkedCard], swimlanes: [{ id: 1, name: "L1", position: 0 }, { id: 2, name: "L2", position: 1 }], labels: [], members: [], columns: [review], custom_field_definitions: defs, swimlane_custom_field_definitions: [] }) as unknown as BoardFull;

function setup(filters: FilterState = EMPTY_FILTER, extra: { advancedOpenSaved?: boolean; onAdvancedOpenChange?: (o: boolean) => void; onAdvancedChoice?: (o: boolean) => void } = {}) {
  render(
    <FilterPanel
      board={board()} filters={filters} onChange={vi.fn()} activeCount={countActiveFilters(filters)} icon={null}
      savedFilters={[]} activeFilterId={null} onLoadSaved={vi.fn()} filterBarShown={false}
      onToggleFilterBar={vi.fn()} onOpenLaneFilters={vi.fn()} {...extra}
    />,
  );
}
const openPanel = async (u: ReturnType<typeof userEvent.setup>) => { await u.click(screen.getByRole("button", { name: /^Filters/ })); };
const advancedButton = () => screen.getByRole("button", { name: /^Advanced/ });
const labelsIn = (el: HTMLElement) => Array.from(el.querySelectorAll("[data-fp-row]")).map((r) => (r.textContent ?? "").replace(/Any$/, ""));

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });

describe("Filters Advanced membership and order (#3199)", () => {
  it("keeps Search, Assignee, Label, Due date and Blocked up front and the rest in Advanced, in spec order", async () => {
    const u = userEvent.setup();
    setup(EMPTY_FILTER, { advancedOpenSaved: true });
    await openPanel(u);
    const advanced = screen.getByTestId("filter-panel-advanced");
    expect(labelsIn(screen.getByRole("list", { name: "Filterable fields" }))).toEqual(["Search", "Assignee", "Label", "Due date", "Blocked"]);
    expect(labelsIn(advanced)).toEqual(["Priority", "Parent", "Parent lane", "Region", "Entry requirements", "Sub-column", "Track state", "Lane filters"]);
    expect(labelsIn(screen.getByRole("list", { name: "Filterable fields" }))).not.toContain("Entry requirements");
    expect(labelsIn(screen.getByRole("list", { name: "Filterable fields" }))).not.toContain("Parent");
    expect(screen.queryAllByText("Card fields").filter((e) => e.tagName !== "BUTTON")).toEqual([]);
    expect(screen.queryByText("Custom fields")).toBeNull();
  });

  it("puts the Match And/Or switch before the first Advanced row once two filters are active", async () => {
    const u = userEvent.setup();
    setup({ ...EMPTY_FILTER, assigneeIds: [-1], blockedOnly: true }, { advancedOpenSaved: true });
    await openPanel(u);
    const join = document.querySelector("[data-fp-join]") as HTMLElement;
    const first = screen.getByTestId("filter-panel-advanced").querySelector("[data-fp-row]") as HTMLElement;
    expect(join.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("opens by itself for Priority (now Advanced) and shows the Match switch first with two filters", async () => {
    const u = userEvent.setup();
    setup({ ...EMPTY_FILTER, assigneeIds: [-1], priorities: ["high"] });
    await openPanel(u);
    expect(advancedButton()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("filter-panel-advanced-count")).toHaveTextContent("1 active");
    expect(document.querySelector("[data-fp-join]")).not.toBeNull();
  });

  it("collapsed with one active shows '1 active' and a short summary", async () => {
    const u = userEvent.setup();
    setup({ ...EMPTY_FILTER, priorities: ["high"] });
    await openPanel(u);
    await u.click(advancedButton());
    expect(advancedButton()).toHaveAccessibleName("Advanced, 1 active");
    expect(screen.getByTestId("filter-panel-advanced-summary")).toHaveTextContent("Priority: High");
  });
});

describe("Advanced open state on the account (#3199)", () => {
  it("starts open from the stored account value", async () => {
    const u = userEvent.setup();
    setup(EMPTY_FILTER, { advancedOpenSaved: true });
    await openPanel(u);
    expect(advancedButton()).toHaveAttribute("aria-expanded", "true");
  });

  it("writes once per open, when the panel closes with a changed state, not on every toggle", async () => {
    const u = userEvent.setup();
    const save = vi.fn();
    setup(EMPTY_FILTER, { advancedOpenSaved: false, onAdvancedOpenChange: save });
    await openPanel(u);
    await u.click(advancedButton());
    await u.click(advancedButton());
    await u.click(advancedButton());
    expect(save).not.toHaveBeenCalled();
    await u.keyboard("{Escape}");
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(true);
  });

  it("does not write when the state ends where it started, nor for an auto-open", async () => {
    const u = userEvent.setup();
    const save = vi.fn();
    setup({ ...EMPTY_FILTER, priorities: ["high"] }, { advancedOpenSaved: false, onAdvancedOpenChange: save });
    await openPanel(u);
    await u.keyboard("{Escape}");
    await openPanel(u);
    await u.click(advancedButton());
    await u.click(advancedButton());
    await u.keyboard("{Escape}");
    expect(save).not.toHaveBeenCalled();
  });

  it("keeps the state local when there is no save handler (the demo)", async () => {
    const u = userEvent.setup();
    setup(EMPTY_FILTER, { advancedOpenSaved: false });
    await openPanel(u);
    await u.click(advancedButton());
    await u.keyboard("{Escape}");
    await openPanel(u);
    expect(advancedButton()).toHaveAttribute("aria-expanded", "true");
    expect(sessionStorage.length).toBe(0);
  });
});

describe("The person's own Advanced choice (#3212)", () => {
  it("reports a collapse of an auto-opened Advanced even when the stored value does not change", async () => {
    const u = userEvent.setup();
    const save = vi.fn();
    const choice = vi.fn();
    // Stored closed; the active Priority filter auto-opens Advanced, and the person collapses it.
    setup({ ...EMPTY_FILTER, priorities: ["high"] }, { advancedOpenSaved: false, onAdvancedOpenChange: save, onAdvancedChoice: choice });
    await openPanel(u);
    expect(advancedButton()).toHaveAttribute("aria-expanded", "true");
    await u.click(advancedButton());
    await u.keyboard("{Escape}");
    expect(choice).toHaveBeenCalledWith(false);
    expect(save).not.toHaveBeenCalled();
  });

  it("does not report a choice when the state ends where it started, nor for an auto-open", async () => {
    const u = userEvent.setup();
    const choice = vi.fn();
    setup({ ...EMPTY_FILTER, priorities: ["high"] }, { advancedOpenSaved: false, onAdvancedChoice: choice });
    await openPanel(u);
    await u.click(advancedButton());
    await u.click(advancedButton());
    await u.keyboard("{Escape}");
    expect(choice).not.toHaveBeenCalled();
  });

  it("reports a choice that also changes the stored value", async () => {
    const u = userEvent.setup();
    const save = vi.fn();
    const choice = vi.fn();
    setup(EMPTY_FILTER, { advancedOpenSaved: false, onAdvancedOpenChange: save, onAdvancedChoice: choice });
    await openPanel(u);
    await u.click(advancedButton());
    await u.keyboard("{Escape}");
    expect(choice).toHaveBeenCalledWith(true);
    expect(save).toHaveBeenCalledWith(true);
  });
});

describe("Advanced toggle edge cases (#3199)", () => {
  it("writes a toggle made while the panel is open when the board unmounts", async () => {
    const u = userEvent.setup();
    const save = vi.fn();
    const { unmount } = render(
      <FilterPanel
        board={board()} filters={EMPTY_FILTER} onChange={vi.fn()} activeCount={0} icon={null} savedFilters={[]} activeFilterId={null}
        onLoadSaved={vi.fn()} filterBarShown={false} onToggleFilterBar={vi.fn()} onOpenLaneFilters={vi.fn()}
        advancedOpenSaved={false} onAdvancedOpenChange={save}
      />,
    );
    await openPanel(u);
    await u.click(advancedButton());
    expect(save).not.toHaveBeenCalled();
    unmount();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(true);
  });

  it("a search-opened Advanced that the person then collapses writes nothing", async () => {
    const u = userEvent.setup();
    const save = vi.fn();
    setup(EMPTY_FILTER, { advancedOpenSaved: false, onAdvancedOpenChange: save });
    await openPanel(u);
    await u.type(screen.getByRole("textbox", { name: "Search fields and values to filter" }), "Region");
    await u.clear(screen.getByRole("textbox", { name: "Search fields and values to filter" }));
    expect(advancedButton()).toHaveAttribute("aria-expanded", "true");
    await u.click(advancedButton());
    expect(advancedButton()).toHaveAttribute("aria-expanded", "false");
    await u.keyboard("{Escape}");
    expect(save).not.toHaveBeenCalled();
  });
});

describe("Panel search opens Advanced (#3199)", () => {
  it("clicking an Advanced result row opens Advanced and focuses the field, like Enter", async () => {
    const u = userEvent.setup();
    setup();
    await openPanel(u);
    await u.type(screen.getByRole("textbox", { name: "Search fields and values to filter" }), "Region");
    await u.click(screen.getByRole("button", { name: /^Card Region/ }));
    expect(screen.getByRole("textbox", { name: "Search fields and values to filter" })).toHaveValue("");
    expect(advancedButton()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: /^Region/ })).toHaveAttribute("aria-expanded", "true");
  });

  it("an auto-open after a manual close is not stored as a choice", async () => {
    const u = userEvent.setup();
    const save = vi.fn();
    setup(EMPTY_FILTER, { advancedOpenSaved: false, onAdvancedOpenChange: save });
    await openPanel(u);
    await u.click(advancedButton());
    await u.click(advancedButton());
    await u.type(screen.getByRole("textbox", { name: "Search fields and values to filter" }), "Region");
    await u.keyboard("{Enter}");
    expect(advancedButton()).toHaveAttribute("aria-expanded", "true");
    await u.keyboard("{Escape}");
    await u.keyboard("{Escape}");
    expect(save).not.toHaveBeenCalled();
  });

  it("typing an Advanced field name opens Advanced; Enter lands on that field", async () => {
    const u = userEvent.setup();
    setup();
    await openPanel(u);
    expect(advancedButton()).toHaveAttribute("aria-expanded", "false");
    await u.type(screen.getByRole("textbox", { name: "Search fields and values to filter" }), "Region");
    await u.keyboard("{Enter}");
    expect(screen.getByRole("textbox", { name: "Search fields and values to filter" })).toHaveValue("");
    expect(advancedButton()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: /^Region/ })).toHaveAttribute("aria-expanded", "true");
  });
});

describe("Advanced seeding until a write lands or the person toggles (#3199, #3212)", () => {
  it("a filter state using an Advanced field counts; Assignee and Label alone do not", () => {
    expect(filterUsesAdvancedField({ ...EMPTY_FILTER, priorities: ["high"] })).toBe(true);
    expect(filterUsesAdvancedField({ ...EMPTY_FILTER, subColumnIds: [1] })).toBe(true);
    expect(filterUsesAdvancedField({ ...EMPTY_FILTER, customFields: { 7: { kind: "text", value: "x" } } as never })).toBe(true);
    expect(filterUsesAdvancedField({ ...EMPTY_FILTER, assigneeIds: [1], labelIds: [2], blockedOnly: true })).toBe(false);
    // One case per clause, so dropping any one of them fails here.
    expect(filterUsesAdvancedField({ ...EMPTY_FILTER, parentFilter: "any" })).toBe(true);
    expect(filterUsesAdvancedField({ ...EMPTY_FILTER, parentLaneFilter: 9 })).toBe(true);
    expect(filterUsesAdvancedField({ ...EMPTY_FILTER, entryFilter: "unmet" })).toBe(true);
    expect(filterUsesAdvancedField({ ...EMPTY_FILTER, trackStates: ["pending"] as never })).toBe(true);
    expect(filterUsesAdvancedField({ ...EMPTY_FILTER, laneFilter: { items: [{ kind: "rule", field: "name", op: "contains", value: "x" }] } as never })).toBe(true);
    // "Or" counts only where the panel, chip and "N active" count honor it: two or more filters.
    expect(filterUsesAdvancedField({ ...EMPTY_FILTER, cardJoin: "or", assigneeIds: [1], labelIds: [2] })).toBe(true);
    expect(filterUsesAdvancedField({ ...EMPTY_FILTER, cardJoin: "or", assigneeIds: [1] })).toBe(false);
  });

  it("recents of Priority or a custom field seed; Assignee or Label recents do not; other users' recents are ignored", () => {
    localStorage.setItem(recentKey(1, 9), JSON.stringify([{ kind: "assignee", value: "2" }, { kind: "label", value: "3" }]));
    expect(recentUsesAdvancedField(9)).toBe(false);
    localStorage.setItem(recentKey(2, 8), JSON.stringify([{ kind: "cf", defId: 7, value: "x" }]));
    expect(recentUsesAdvancedField(9)).toBe(false);
    localStorage.setItem(recentKey(2, 9), JSON.stringify([{ kind: "priority", value: "high" }]));
    expect(recentUsesAdvancedField(9)).toBe(true);
    expect(shouldSeedAdvancedOpen(9, [])).toBe(true);
    expect(shouldSeedAdvancedOpen(5, [{ ...EMPTY_FILTER, trackStates: ["open"] }])).toBe(true);
    expect(shouldSeedAdvancedOpen(5, [EMPTY_FILTER])).toBe(false);
  });

  it("remembers per account that seeding ran, and tolerates unreadable recents", () => {
    expect(advancedSeedDone(9)).toBe(false);
    markAdvancedSeedDone(9);
    expect(advancedSeedDone(9)).toBe(true);
    expect(advancedSeedDone(10)).toBe(false);
    localStorage.setItem(recentKey(3, 9), "not json");
    expect(recentUsesAdvancedField(9)).toBe(false);
  });
});

describe("Advanced header accessibility (#3214)", () => {
  it("the collapsed header is described by its summary, and the wrapper is not a labelled group", async () => {
    const u = userEvent.setup()
    setup({ ...EMPTY_FILTER, priorities: ["high"] } as FilterState)
    await openPanel(u)
    await u.click(advancedButton()) // an active Advanced filter opens the section; collapse it to show the summary
    const summary = screen.getByTestId("filter-panel-advanced-summary")
    expect(summary.id).not.toBe("")
    expect(advancedButton().getAttribute("aria-describedby")).toBe(summary.id)
    expect(screen.getByTestId("filter-panel-advanced").getAttribute("role")).toBeNull()
  })

  it("has no description when there is no summary", async () => {
    const u = userEvent.setup()
    setup()
    await openPanel(u)
    expect(advancedButton().hasAttribute("aria-describedby")).toBe(false)
  })

  it("the sheet header carries the top safe-area inset class (inert until #3217 adds viewport-fit=cover)", async () => {
    const u = userEvent.setup()
    setup()
    await openPanel(u)
    expect(screen.getByTestId("filter-panel-header").className).toContain("max-sm:pt-[max(0.75rem,env(safe-area-inset-top))]")
  })
})
