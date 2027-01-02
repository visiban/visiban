import { act, cleanup, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SummaryView from "../components/Board/SummaryView";
import SummaryWidgetTable from "../components/Board/SummaryWidgetTable";
import SummaryWidgets, { type SummaryWidgetsProps } from "../components/Board/SummaryWidgets";
import { useComputedValueResults } from "../hooks/useComputedValueResults";
import type { BoardFull, ComputedValueDefinition, ComputedValueGroupResult, ComputedValueResult } from "../types";
import {
  computedValueGroupKey, computedValueGroupName, computedValueSuffix, previewGroups, summaryWidgetMeta, summaryWidgetTotal,
} from "../utils/computedValues";
import { findFilledAlert } from './findAlert'

const getResults = vi.fn();
vi.mock("../api/computedValues", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/computedValues")>()),
  getComputedValueResults: (...args: unknown[]) => getResults(...args),
}));
const getSummary = vi.fn();
vi.mock("../api/boards", () => ({ getBoardSummary: (...args: unknown[]) => getSummary(...args) }));

const seats = { id: 5, name: "Seats", field_type: "number", number_prefix: "", number_suffix: "", number_decimals: null, choices: [] };
const region = { id: 6, name: "Region", field_type: "dropdown", choices: ["North", "South"] };
const cf = (seatsValue: string, regionValue = "") => [
  { field_definition: 5, value: seatsValue }, { field_definition: 6, value: regionValue },
];
const board = {
  id: 7,
  custom_field_definitions: [seats, region],
  labels: [],
  columns: [{ id: 10, name: "To do", is_done: false }, { id: 11, name: "Done", is_done: true }],
  swimlanes: [{ id: 1, name: "EMEA", color: "#f00" }, { id: 2, name: "APAC", color: "#0f0" }],
  cards: [
    { id: 1, swimlane: 1, column: 10, archived_at: null, labels: [], custom_field_values: cf("100", "North") },
    { id: 2, swimlane: 2, column: 11, archived_at: null, labels: [], custom_field_values: cf("20", "Gone") },
    { id: 3, swimlane: 1, column: 11, archived_at: null, labels: [], custom_field_values: cf("") },
  ],
} as unknown as BoardFull;

const def = (id: number, extra: Partial<ComputedValueDefinition> = {}): ComputedValueDefinition => ({
  id, uid: `u${id}`, position: id, label: `Widget ${id}`, aggregate: "sum", field: 5, card_scope: "all",
  scope_label: null, scope_column_ids: [], filter_mode: "follow", placement: "summary", group_by: "column", group_field: null, show_on_share_link: false,
  version: "v1", created_at: "", updated_at: "", ...extra,
});
const g = (kind: ComputedValueGroupResult["kind"], id: number | null, value: number | null, cards = 1, extra: Partial<ComputedValueGroupResult> = {}): ComputedValueGroupResult => ({
  kind, id, choice: null, value, cards, without_number: 0, ...extra,
});
const res = (id: number, groups: ComputedValueGroupResult[], group_by: ComputedValueResult["group_by"] = "column", version = "v1"): ComputedValueResult => ({
  id, uid: `u${id}`, version, shown_only: false, lanes: [], group_by, groups,
});

function table(props: Partial<Parameters<typeof SummaryWidgetTable>[0]> & { definition: ComputedValueDefinition }) {
  const onEdit = vi.fn();
  render(
    <SummaryWidgetTable board={board} result={null} filterActive={false} filterUnavailable={false} changed={new Set()} isAdmin onEdit={onEdit} {...props} />,
  );
  return onEdit;
}

const widgetsProps = (extra: Partial<SummaryWidgetsProps> = {}): SummaryWidgetsProps => ({
  board, definitions: [def(1)], definitionsFailed: false, results: new Map([[1, res(1, [g("column", 10, 5)])]]),
  resultsFailed: false, retrying: false, onRetry: vi.fn(), changed: new Set(), filterActive: false, filterUnavailable: false,
  resultCount: null, onClearFilter: vi.fn(), isAdmin: false, onOpenSettings: vi.fn(), removed: null, ...extra,
});

beforeEach(() => {
  getResults.mockReset();
  getSummary.mockReset();
});

describe("Summary widget utilities (#2664)", () => {
  it("names groups, skipping a gone column", () => {
    expect(computedValueGroupName(g("column", 10, 1), board)).toBe("To do");
    expect(computedValueGroupName(g("column", 99, 1), board)).toBeNull();
    expect(computedValueGroupName(g("swimlane", 2, 1), board)).toBe("APAC");
    expect(computedValueGroupName(g("choice", null, 1, 1, { choice: "North" }), board)).toBe("North");
    expect(computedValueGroupName(g("other", null, 1), board)).toBe("Not a current choice");
    expect(computedValueGroupName(g("none", null, 1), board)).toBe("No value");
  });

  it("totals by aggregate: none for an average, a dash for an all-empty sum, exact decimals", () => {
    expect(summaryWidgetTotal("average", [g("column", 1, 2)])).toBeNull();
    expect(summaryWidgetTotal("sum", [g("column", 1, null), g("column", 2, null)])).toEqual({ value: null, cards: 2 });
    expect(summaryWidgetTotal("sum", [g("column", 1, 0.1), g("column", 2, 0.2)])).toEqual({ value: 0.3, cards: 2 });
    expect(summaryWidgetTotal("count", [g("column", 1, 0, 0), g("column", 2, 3, 3)])).toEqual({ value: 3, cards: 3 });
    expect(summaryWidgetTotal("min", [g("column", 1, 4), g("column", 2, null), g("column", 3, 2)])?.value).toBe(2);
    expect(summaryWidgetTotal("max", [g("column", 1, 4), g("column", 3, 2)])?.value).toBe(4);
    expect(summaryWidgetTotal("max", [g("column", 1, null)])?.value).toBeNull();
  });

  it("writes the meta line, the suffix and the group key", () => {
    expect(summaryWidgetMeta(def(1, { card_scope: "open" }), board.custom_field_definitions!)).toBe("Sum of Seats by column · Cards not in a done column");
    expect(summaryWidgetMeta(def(1, { aggregate: "count", field: null, group_by: "field", group_field: 6 }), board.custom_field_definitions!)).toBe("Count of cards by Region · All cards");
    expect(summaryWidgetMeta(def(1, { aggregate: "average", group_by: "swimlane" }), board.custom_field_definitions!)).toBe("Average Seats by swimlane · All cards");
    expect(summaryWidgetMeta(def(1, { aggregate: "min", group_field: 99, group_by: "field" }), [])).toBe("Lowest a deleted field by a deleted field · All cards");
    expect(computedValueSuffix(def(1, { filter_mode: "whole_lane" }), true)).toBe("whole board");
    expect(computedValueSuffix(def(1, { filter_mode: "whole_lane", placement: "swimlane" }), true)).toBe("whole lane");
    expect(computedValueSuffix(def(1), false)).toBeNull();
    expect(computedValueGroupKey(3, g("choice", null, 1, 1, { choice: "North" }))).toBe("3:g:choice:North");
    expect(computedValueGroupKey(3, g("none", null, 1))).toBe("3:g:none:");
  });

  it("previews groups from loaded cards: choices, then other and no value only when they have cards", () => {
    const base = { aggregate: "sum" as const, field: 5, card_scope: "all" as const, scope_label: null, scope_column_ids: [] };
    expect(previewGroups({ ...base, group_by: "field", group_field: 6 }, board).map((x) => [x.name, x.value])).toEqual([
      ["North", 100], ["South", null], ["Not a current choice", 20], ["No value", null],
    ]);
    expect(previewGroups({ ...base, group_by: "column", group_field: null }, board).map((x) => x.value)).toEqual([100, 20]);
    expect(previewGroups({ ...base, group_by: "swimlane", group_field: null }, board).map((x) => x.name)).toEqual(["EMEA", "APAC"]);
    expect(previewGroups({ ...base, group_by: "field", group_field: 5 }, board)).toEqual([]);
  });
});

describe("SummaryWidgetTable (#2664)", () => {
  it("renders a column table with dash, total, footnote and caption", () => {
    table({
      definition: def(1, { label: "Seats total" }),
      result: res(1, [g("column", 10, 120, 6, { without_number: 1 }), g("column", 99, 5), g("column", 11, null, 0, { without_number: 1 })]),
    });
    const t = screen.getByRole("table");
    expect(within(t).getByText("Seats total, sum of Seats by column", { selector: "caption" })).toBeInTheDocument();
    expect(within(t).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Column", "Total", "Cards"]);
    const rows = within(t).getAllByRole("row").map((r) => r.textContent);
    // The gone column (99) is skipped; an empty sum is a dash, read as "no values".
    expect(rows).toEqual(["ColumnTotalCards", "To do1206", "Done—no values0", "Total1206"]);
    expect(screen.getByText("2 cards have no Seats number and are left out.")).toBeInTheDocument();
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
  });

  it("shows 0 for a zero count, no Cards column, and the singular footnote is never shown for a count", () => {
    table({ definition: def(1, { aggregate: "count", field: null, group_by: "swimlane" }), result: res(1, [g("swimlane", 1, 0, 0), g("swimlane", 2, 2, 2)], "swimlane") });
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Swimlane", "Cards"]);
    expect(screen.getAllByRole("row").map((r) => r.textContent)).toEqual(["SwimlaneCards", "EMEA0", "APAC2", "Total2"]);
  });

  it("names Lowest overall and Highest overall, and has no total for an average", () => {
    const { unmount } = render(<SummaryWidgetTable board={board} definition={def(1, { aggregate: "min" })} result={res(1, [g("column", 10, 3)])} filterActive={false} filterUnavailable={false} changed={new Set()} isAdmin={false} onEdit={vi.fn()} />);
    expect(screen.getByText("Lowest overall")).toBeInTheDocument();
    unmount();
    const r2 = render(<SummaryWidgetTable board={board} definition={def(1, { aggregate: "max" })} result={res(1, [g("column", 10, 3)])} filterActive={false} filterUnavailable={false} changed={new Set()} isAdmin={false} onEdit={vi.fn()} />);
    expect(screen.getByText("Highest overall")).toBeInTheDocument();
    r2.unmount();
    table({ definition: def(1, { aggregate: "average" }), result: res(1, [g("column", 10, 3)]) });
    expect(screen.getAllByRole("columnheader")[1]).toHaveTextContent("Average");
    expect(screen.queryByRole("rowheader", { name: "Total" })).not.toBeInTheDocument();
  });

  it("orders field groups as sent, with Not a current choice before No value, and the 1-card footnote", () => {
    table({
      definition: def(1, { group_by: "field", group_field: 6 }),
      result: res(1, [
        g("choice", null, 1, 1, { choice: "North" }), g("other", null, 2, 1),
        g("none", null, null, 1, { without_number: 1 }),
      ], "field"),
    });
    expect(screen.getAllByRole("rowheader").map((h) => h.textContent)).toEqual([
      "North", "Not a current choice, Cards whose Region value is no longer one of its choices", "No value", "Total",
    ]);
    expect(screen.getByText("1 card has no Seats number and is left out.")).toBeInTheDocument();
  });

  it("adds the suffix and caption tail only while filtered", () => {
    table({ definition: def(1, { label: "S" }), result: res(1, [g("column", 10, 1)]), filterActive: true });
    expect(screen.getByRole("heading", { level: 3 })).toHaveTextContent("Sof shown");
    expect(screen.getByText("S, sum of Seats by column, shown cards only")).toBeInTheDocument();
  });

  it("says whole board for a whole-board widget while filtered", () => {
    table({ definition: def(1, { label: "S", filter_mode: "whole_lane" }), result: res(1, [g("column", 10, 1)]), filterActive: true });
    expect(screen.getByRole("heading", { level: 3 })).toHaveTextContent("Swhole board");
    expect(screen.getByText("S, sum of Seats by column, whole board")).toBeInTheDocument();
  });

  it("scrolls in a focusable region above 12 groups, never at 12", () => {
    const many = (n: number) => res(1, Array.from({ length: n }, (_, i) => g("choice", null, i, 1, { choice: `c${i}` })), "field");
    const { unmount } = render(<SummaryWidgetTable board={board} definition={def(1, { label: "W", group_by: "field", group_field: 6 })} result={many(12)} filterActive={false} filterUnavailable={false} changed={new Set()} isAdmin={false} onEdit={vi.fn()} />);
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
    unmount();
    table({ definition: def(1, { label: "W", group_by: "field", group_field: 6 }), result: many(13) });
    expect(screen.getByRole("region", { name: "W, by Region" })).toHaveAttribute("tabindex", "0");
  });

  it("shows placeholders and aria-busy while loading, with no total", () => {
    table({ definition: def(1, { group_by: "field", group_field: 6 }) });
    expect(screen.getByRole("table")).toHaveAttribute("aria-busy", "true");
    expect(screen.getAllByRole("rowheader").map((h) => h.textContent)).toEqual(["North", "South"]);
    expect(screen.queryByRole("rowheader", { name: "Total" })).not.toBeInTheDocument();
  });

  it("explains a grouping field that is no longer a dropdown, with Edit for admins only", async () => {
    const onEdit = table({ definition: def(1, { label: "By region", group_by: "field", group_field: 5 }), result: res(1, [], "field") });
    expect(screen.getByText("Seats is no longer a dropdown field, so this widget has nothing to group by.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Edit By region" }));
    expect(onEdit).toHaveBeenCalled();
  });

  it("hides Edit for members when the grouping is gone", () => {
    render(<SummaryWidgetTable board={board} definition={def(1, { label: "By region", group_by: "field", group_field: 5 })} result={null} filterActive={false} filterUnavailable={false} changed={new Set()} isAdmin={false} onEdit={vi.fn()} />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("says a follow widget is not shown when the filtered read is impossible", () => {
    table({ definition: def(1), result: null, filterActive: true, filterUnavailable: true });
    expect(screen.getByText(/Not shown while the board filter is on/)).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("underlines a changed cell", () => {
    table({ definition: def(1), result: res(1, [g("column", 10, 7)]), changed: new Set([computedValueGroupKey(1, g("column", 10, 7))]) });
    expect(screen.getByText("7", { selector: "span" })).toHaveClass("underline");
  });
});

describe("Threshold marks in a Summary widget (#2221)", () => {
  const markBoard = {
    ...board, custom_field_definitions: [{ ...seats, threshold_direction: "above", threshold_warn: 50, threshold_alert: 100, threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null }, region],
  } as unknown as BoardFull;
  const result = res(1, [g("column", 10, 120, 6), g("column", 11, 60, 2)]);

  it("marks a highest per group and in the overall row, with words and no hue", () => {
    table({ board: markBoard, definition: def(1, { aggregate: "max" }), result });
    const cells = screen.getAllByRole("row").slice(1).map((r) => r.querySelector("td") as HTMLElement);
    expect(cells.map((c) => c.querySelector("svg")?.getAttribute("data-threshold-mark"))).toEqual(["alert", "warn", "alert"]);
    expect(cells[0]).toHaveTextContent("120, Alert: at or above 100");
    expect(cells[0].querySelector("[data-threshold-level]")).toHaveClass("font-semibold", "text-fg");
    expect(cells[0].querySelector("[title]")).toHaveAttribute("title", "120 (Alert: at or above 100)");
    expect(cells[0].innerHTML).not.toMatch(/(text|bg|border)-(danger|warning)/);
  });

  it("says what a marked cell means in the meta line, only for a lowest or a highest", () => {
    table({ board: markBoard, definition: def(1, { aggregate: "max" }), result });
    expect(screen.getByText(/Marked cells are past a warn or alert threshold\./)).toBeInTheDocument();
    cleanup();
    table({ board: markBoard, definition: def(1, { aggregate: "sum" }), result });
    expect(screen.queryByText(/Marked cells are past/)).not.toBeInTheDocument();
  });

  it("marks a lowest too, and leaves an uncrossed one alone", () => {
    table({ board: markBoard, definition: def(1, { aggregate: "min" }), result: res(1, [g("column", 10, 55), g("column", 11, 3)]) });
    const marks = screen.getAllByRole("row").slice(1).map((r) => r.querySelector("svg")?.getAttribute("data-threshold-mark") ?? null);
    expect(marks).toEqual(["warn", null, null]);
  });

  it("never marks a sum, an average or a count", () => {
    for (const aggregate of ["sum", "average", "count"] as const) {
      const { container, unmount } = render(<SummaryWidgetTable board={markBoard} definition={def(1, { aggregate })} result={result} filterActive={false} filterUnavailable={false} changed={new Set()} isAdmin={false} onEdit={vi.fn()} />);
      expect(container.querySelector("svg[data-threshold-mark]")).toBeNull();
      unmount();
    }
  });

  it("keeps the just-changed underline on a marked value", () => {
    table({ board: markBoard, definition: def(1, { aggregate: "max" }), result, changed: new Set([computedValueGroupKey(1, result.groups[0])]) });
    expect(screen.getAllByText("120")[0]).toHaveClass("underline");
  });
});

describe("SummaryWidgets states (#2664)", () => {
  it("renders nothing while definitions load, or for a member with no widgets", () => {
    const { container, rerender } = render(<SummaryWidgets {...widgetsProps({ definitions: null })} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<SummaryWidgets {...widgetsProps({ definitions: [] })} />);
    expect(container).toHaveTextContent("");
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
  });

  it("shows admins an empty note with Add a widget", async () => {
    const props = widgetsProps({ definitions: [], isAdmin: true });
    render(<SummaryWidgets {...props} />);
    expect(screen.getByRole("note")).toHaveTextContent("No Summary widgets yet. Add a table of totals by column, swimlane or dropdown value.");
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Add a widget" }));
    expect(props.onOpenSettings).toHaveBeenCalledWith({ openAdd: true });
  });

  it("renders one card per widget in order, and Edit widgets for admins", async () => {
    const props = widgetsProps({ definitions: [def(2), def(1)], isAdmin: true, results: new Map() });
    render(<SummaryWidgets {...props} />);
    expect(screen.getByRole("heading", { level: 2, name: "Summary widgets" })).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["Widget 2", "Widget 1"]);
    await userEvent.click(screen.getByRole("button", { name: "Edit widgets" }));
    expect(props.onOpenSettings).toHaveBeenCalledWith();
  });

  it("on failure shows one notice and no cards; Retry reads Retrying while busy", async () => {
    const props = widgetsProps({ resultsFailed: true });
    const { rerender } = render(<SummaryWidgets {...props} />);
    expect(screen.getByTestId("summary-widgets-status")).toHaveTextContent("Summary widgets didn't load. The swimlane table is up to date.");
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    const retry = screen.getByRole("button", { name: "Retry" });
    retry.focus();
    await userEvent.click(retry);
    expect(props.onRetry).toHaveBeenCalledTimes(1);
    rerender(<SummaryWidgets {...props} retrying />);
    const busy = screen.getByRole("button", { name: "Retrying…" });
    expect(busy).toHaveAttribute("aria-busy", "true");
    expect(busy).toHaveFocus();
    await userEvent.click(busy);
    expect(props.onRetry).toHaveBeenCalledTimes(1);
  });

  it("moves focus from Retry to the heading when the read lands", () => {
    const props = widgetsProps({ resultsFailed: true });
    const { rerender } = render(<SummaryWidgets {...props} retrying />);
    screen.getByRole("button", { name: "Retrying…" }).focus();
    rerender(<SummaryWidgets {...props} resultsFailed={false} />);
    expect(screen.getByRole("heading", { level: 2, name: "Summary widgets" })).toHaveFocus();
  });

  it("does not call an empty dropdown's groups a lost grouping", () => {
    render(<SummaryWidgetTable board={board} definition={def(1, { group_by: "field", group_field: 6 })} result={res(1, [], "field")} filterActive={false} filterUnavailable={false} changed={new Set()} isAdmin onEdit={vi.fn()} />);
    expect(screen.queryByText(/no longer a dropdown/)).not.toBeInTheDocument();
    expect(screen.getByRole("table")).toBeInTheDocument();
  });

  it("a definitions failure also shows the notice, and it wins over the filter notice", () => {
    render(<SummaryWidgets {...widgetsProps({ definitions: null, definitionsFailed: true, filterActive: true, resultCount: { shown: 1, total: 3 } })} />);
    expect(screen.getByTestId("summary-widgets-failed")).toBeInTheDocument();
    expect(screen.queryByTestId("summary-filter-notice")).not.toBeInTheDocument();
  });

  it("names a removed widget for 3 seconds", () => {
    vi.useFakeTimers();
    try {
      render(<SummaryWidgets {...widgetsProps({ removed: { label: "Seats total", seq: 1 } })} />);
      expect(screen.getByTestId("summary-widgets-status")).toHaveTextContent("Seats total was removed. An admin removed it, or deleted a field it used.");
      act(() => { vi.advanceTimersByTime(3000); });
      expect(screen.getByTestId("summary-widgets-status")).toHaveTextContent("");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("Summary filter notice (#2664)", () => {
  it("is hidden with no filter", () => {
    render(<SummaryWidgets {...widgetsProps()} />);
    expect(screen.queryByTestId("summary-filter-notice")).not.toBeInTheDocument();
  });

  it("says the counts, and Clear filter calls the clear", async () => {
    const props = widgetsProps({ filterActive: true, resultCount: { shown: 24, total: 61 } });
    render(<SummaryWidgets {...props} />);
    expect(screen.getByTestId("summary-filter-notice")).toHaveTextContent(
      "Board filter on: 24 of 61 cards shown. Widgets marked “of shown” count only those cards; the swimlane table below counts every card.",
    );
    await userEvent.click(screen.getByRole("button", { name: "Clear filter" }));
    expect(props.onClearFilter).toHaveBeenCalled();
  });

  it("uses whole-board wording and the singular", () => {
    render(<SummaryWidgets {...widgetsProps({ definitions: [def(1, { filter_mode: "whole_lane" })], filterActive: true, resultCount: { shown: 1, total: 1 } })} />);
    expect(screen.getByTestId("summary-filter-notice")).toHaveTextContent(
      "Board filter on: 1 of 1 card shown. These widgets count the whole board; the swimlane table below counts every card.",
    );
  });

  it("has an unavailable variant when the filtered read is impossible", () => {
    render(<SummaryWidgets {...widgetsProps({ filterActive: true, filterUnavailable: true, resultCount: { shown: 2000, total: 4000 } })} />);
    expect(screen.getByTestId("summary-filter-unavailable")).toHaveTextContent(/too many cards to count only the shown ones/);
    expect(screen.getByRole("button", { name: "Clear filter" })).toBeInTheDocument();
  });
});

describe("SummaryView before slot (#2664)", () => {
  it("renders before above the table, and keeps it through loading and an error", async () => {
    let fail: (e: unknown) => void = () => {};
    getSummary.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    render(<SummaryView boardId={1} columns={[]} before={<p>widgets here</p>} />);
    expect(screen.getByText("widgets here")).toBeInTheDocument();
    expect(screen.getByText("Loading summary…")).toBeInTheDocument();
    await act(async () => { fail(new Error("boom")); });
    expect(await findFilledAlert()).toBeInTheDocument();
    expect(screen.getByText("widgets here")).toBeInTheDocument();
  });

  it("renders before first, then the table", async () => {
    getSummary.mockResolvedValueOnce({ swimlanes: [], extension_panels: [] });
    const { container } = render(<SummaryView boardId={1} columns={[]} before={<p data-testid="b">b</p>} />);
    await waitFor(() => expect(container.querySelector("table")).not.toBeNull());
    const root = container.firstElementChild!;
    expect(root.firstElementChild).toHaveAttribute("data-testid", "b");
  });
});

describe("useComputedValueResults placement (#2664)", () => {
  it("reads the summary placement, and a disabled hook reads nothing", async () => {
    getResults.mockResolvedValue([res(1, [g("column", 10, 5)])]);
    renderHook(() => useComputedValueResults(1, null, undefined, "", 0, "summary"));
    const { result } = renderHook(() => useComputedValueResults(1, [def(1)], undefined, "", 0, "summary"));
    await waitFor(() => expect(result.current.results?.get(1)).toBeDefined());
    expect(getResults).toHaveBeenCalledTimes(1);
    expect(getResults).toHaveBeenCalledWith(1, undefined, "summary");
  });

  it("marks a changed group cell, and a regrouped widget drops to placeholders", async () => {
    getResults.mockResolvedValueOnce([res(1, [g("column", 10, 5), g("column", 11, 1)])]);
    const { result, rerender } = renderHook(({ d, t }) => useComputedValueResults(1, d, undefined, "", t, "summary"), {
      initialProps: { d: [def(1)], t: 0 },
    });
    await waitFor(() => expect(result.current.results?.get(1)).toBeDefined());
    getResults.mockResolvedValueOnce([res(1, [g("column", 10, 6), g("column", 11, 1)])]);
    rerender({ d: [def(1)], t: 1 });
    await waitFor(() => expect(result.current.changed.has("1:g:column:10")).toBe(true));
    expect(result.current.changed.has("1:g:column:11")).toBe(false);
    let resolve: (v: ComputedValueResult[]) => void = () => {};
    getResults.mockImplementationOnce(() => new Promise((r) => { resolve = r; }));
    // A regrouping is a new definition version on the server (#3228), so the column table's
    // result no longer matches it.
    rerender({ d: [def(1, { group_by: "swimlane", version: "v2" })], t: 2 });
    expect(result.current.results?.get(1)).toBeUndefined();
    await waitFor(() => expect(getResults).toHaveBeenCalledTimes(3));
    await act(async () => { resolve([res(1, [g("swimlane", 1, 2)], "swimlane", "v2")]); });
    await waitFor(() => expect(result.current.results?.get(1)?.group_by).toBe("swimlane"));
  });

  it("drops cached numbers when turned off: on return placeholders show and nothing is underlined", async () => {
    getResults.mockReset();
    getResults.mockResolvedValueOnce([res(1, [g("column", 10, 5)])]);
    const { result, rerender } = renderHook(({ d }) => useComputedValueResults(1, d, undefined, "", 0, "summary"), {
      initialProps: { d: [def(1)] as ComputedValueDefinition[] | null },
    });
    await waitFor(() => expect(result.current.results?.get(1)).toBeDefined());
    rerender({ d: null });
    await waitFor(() => expect(result.current.results).toBeNull());
    let resolve: (v: ComputedValueResult[]) => void = () => {};
    getResults.mockImplementationOnce(() => new Promise((r) => { resolve = r; }));
    rerender({ d: [def(1)] });
    expect(result.current.results).toBeNull();
    await waitFor(() => expect(getResults).toHaveBeenCalledTimes(2));
    await act(async () => { resolve([res(1, [g("column", 10, 9)])]); });
    await waitFor(() => expect(result.current.results?.get(1)).toBeDefined());
    expect(result.current.changed.size).toBe(0);
  });

  it.each([["resolves", false], ["rejects", true]])(
    "discards a read started before the hook was turned off when it %s after a quick re-enable",
    async (_n, rejects) => {
      getResults.mockReset();
      let settle: (v?: ComputedValueResult[]) => void = () => {};
      getResults.mockImplementationOnce(() => new Promise((res, rej) => { settle = rejects ? () => rej(new Error("x")) : res as never; }));
      const { result, rerender } = renderHook(({ d }) => useComputedValueResults(1, d, undefined, "", 0, "summary"), {
        initialProps: { d: [def(1)] as ComputedValueDefinition[] | null },
      });
      await waitFor(() => expect(getResults).toHaveBeenCalledTimes(1));
      rerender({ d: null });
      rerender({ d: [def(1)] });
      // Re-enabled inside the debounce window: the new read has not started yet.
      expect(getResults).toHaveBeenCalledTimes(1);
      await act(async () => { settle(rejects ? undefined : [res(1, [g("column", 10, 5)])]); });
      expect(result.current.results).toBeNull();
      expect(result.current.failed).toBe(false);
      getResults.mockResolvedValueOnce([res(1, [g("column", 10, 9)])]);
      await waitFor(() => expect(result.current.results?.get(1)).toBeDefined());
      expect(result.current.changed.size).toBe(0);
      expect(result.current.failed).toBe(false);
    },
  );
});
