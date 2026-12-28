import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import client from "../api/client";
import * as api from "../api/computedValues";
import { buttonClasses } from "../components/Page/buttonClasses";
import ComputedValueForm from "../components/Board/ComputedValueForm";
import BoardSettingsSwimlaneValuesSection from "../components/Board/BoardSettingsSwimlaneValuesSection";
import ModalWrapper from "../components/shared/ModalWrapper";
import { computedValueEventUpdater, useComputedValueDefinitions } from "../hooks/useComputedValueDefinitions";
import { useIsPhoneViewport } from "../hooks/useIsPhoneViewport";
import type { BoardFull, ComputedValueDefinition } from "../types";
import { computedValueMeta, defaultComputedValueLabel, formatComputedValue, previewComputedValue } from "../utils/computedValues";

// setup.ts stubs this module for every other test; these tests reach `api/client` through it.
vi.unmock("../api/computedValues");
vi.mock("../api/client", () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } }));
vi.mock("../hooks/useIsPhoneViewport", () => ({ useIsPhoneViewport: vi.fn(() => false) }));

const get = vi.mocked(client.get);
const post = vi.mocked(client.post);
const patch = vi.mocked(client.patch);
const del = vi.mocked(client.delete);

const field = { id: 5, name: "Seats", field_type: "number", number_prefix: "", number_suffix: "", number_decimals: null };
const card = (id: number, value: string, extra: object = {}) => ({
  id, swimlane: 1, column: 10, archived_at: null, labels: [],
  custom_field_values: [{ field_definition: 5, value }], ...extra,
});
const board = {
  id: 7,
  swimlane_rollup_field: 5,
  custom_field_definitions: [field],
  labels: [{ id: 3, name: "Hot" }],
  columns: [{ id: 10, name: "Doing", is_done: false }, { id: 11, name: "Done", is_done: true }],
  swimlanes: [{ id: 1, name: "North America" }],
  cards: [card(1, "400"), card(2, "1000", { column: 11, labels: [{ id: 3 }] }), card(3, ""), card(4, "9", { archived_at: "2026-01-01" })],
} as unknown as BoardFull;

const def = (id: number, label: string, extra: Partial<ComputedValueDefinition> = {}): ComputedValueDefinition => ({
  id, uid: `uid${id}`, position: id - 1, label, aggregate: "sum", field: 5, card_scope: "all",
  scope_label: null, scope_column_ids: [], filter_mode: "follow", placement: "swimlane", group_by: "swimlane", group_field: null, show_on_share_link: false,
  version: "v1", created_at: "", updated_at: "", ...extra,
});

const reload = vi.fn();
const openRollup = vi.fn();

function Harness({ initial, isAdmin = true, failed = false }: { initial: ComputedValueDefinition[] | null; isAdmin?: boolean; failed?: boolean }) {
  const [definitions, setDefinitions] = useState(initial);
  return (
    <BoardSettingsSwimlaneValuesSection
      board={board}
      isAdmin={isAdmin}
      onOpenRollupSetting={openRollup}
      values={{ definitions, failed, reload, apply: (u) => setDefinitions((p) => p && u(p).slice().sort((a, b) => a.position - b.position)) }}
    />
  );
}

const rowLabels = () => screen.queryAllByRole("listitem").map((li) => li.getAttribute("data-row"));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(useIsPhoneViewport).mockReturnValue(false);
});

describe("computed value utilities", () => {
  it("formats an average or sum with exact rounding (#3016)", () => {
    const two = { number_prefix: "", number_suffix: "", number_decimals: 2 };
    expect(formatComputedValue(1.005, "sum", two)).toBe("1.01");
    expect(formatComputedValue(0.30000000000000004, "sum", two)).toBe("0.30");
    expect(formatComputedValue(1.005, "average", { ...two, number_decimals: null })).toBe("1.01");
    expect(formatComputedValue(-0.004, "sum", two)).toBe("0.00");
  });

  const preview = (extra: Partial<ComputedValueDefinition>) =>
    previewComputedValue(def(1, "x", extra), 1, board.cards, board.columns, board.custom_field_definitions);

  it("aggregates like the server, skipping archived and non-numeric cards", () => {
    expect(preview({})).toMatchObject({ value: 1400, cards: 3, without_number: 1 });
    expect(preview({ aggregate: "average" }).value).toBe(700);
    expect(preview({ aggregate: "min" }).value).toBe(400);
    expect(preview({ aggregate: "max" }).value).toBe(1000);
    expect(preview({ aggregate: "count" }).value).toBe(2);
    expect(preview({ aggregate: "count", field: null }).value).toBe(3);
    expect(preview({ card_scope: "open" }).value).toBe(400);
    expect(preview({ card_scope: "label", scope_label: 3 }).value).toBe(1000);
    expect(preview({ card_scope: "columns", scope_column_ids: [10] }).value).toBe(400);
  });

  it("counts nothing when a scope input is absent, and null is never 0", () => {
    expect(preview({ card_scope: "label", scope_label: null })).toMatchObject({ value: null, cards: 0 });
    expect(preview({ card_scope: "columns", scope_column_ids: [] })).toMatchObject({ value: null, cards: 0 });
    expect(preview({ field: 99 }).value).toBeNull();
    expect(preview({ field: null }).value).toBeNull();
  });

  it("formats with the field's format; averages get one more decimal, at most 2", () => {
    const money = { number_prefix: "$", number_suffix: "", number_decimals: 0 };
    expect(formatComputedValue(null, "sum", money)).toBe("—");
    expect(formatComputedValue(1234, "sum", money)).toBe("$1,234");
    expect(formatComputedValue(12.345, "average", money)).toBe("$12.3");
    expect(formatComputedValue(1.2345, "average", { ...money, number_decimals: 3 })).toBe("$1.23");
    expect(formatComputedValue(1234.5, "sum", null)).toBe("1,234.5");
    expect(formatComputedValue(10 / 3, "average", null)).toBe("3.33");
    expect(formatComputedValue(1200, "count", money)).toBe("1,200");
  });

  it("derives labels and meta lines", () => {
    expect(defaultComputedValueLabel("sum", "Seats")).toBe("Seats total");
    expect(defaultComputedValueLabel("count", null)).toBe("Card count");
    const meta = (extra: Partial<ComputedValueDefinition>) =>
      computedValueMeta(def(1, "x", extra), board.custom_field_definitions, board.labels, board.columns);
    expect(meta({})).toBe("Sum of Seats · All cards · follows the board filter");
    expect(meta({ field: null, card_scope: "label", scope_label: 3, filter_mode: "whole_lane" })).toBe("Count of cards · Cards labeled Hot · whole swimlane");
    expect(meta({ card_scope: "label" })).toContain("Label deleted, counts no cards");
    expect(meta({ card_scope: "columns", scope_column_ids: [10] })).toContain("Cards in Doing");
    expect(meta({ card_scope: "columns" })).toContain("No columns left");
  });
});

describe("computed value API", () => {
  it("sends the shorter filter list and refuses when both are too long", () => {
    expect(api.computedValueFilterParams([1, 2, 3], new Set([1]))).toEqual({ cards: [1] });
    expect(api.computedValueFilterParams([1, 2, 3], new Set([1, 2]))).toEqual({ hidden: [3] });
    expect(api.computedValueFilterParams([1], new Set())).toEqual({ cards: [] });
    const all = Array.from({ length: 2100 }, (_, i) => i);
    expect(api.computedValueFilterParams(all, new Set(all.slice(0, 1050)))).toBeNull();
  });

  // #2859: the limit is inclusive, so the degraded display starts only past 1,000 ids on both sides.
  it("still sends a list of exactly 1,000 ids, and falls back only past it", () => {
    const all = Array.from({ length: 2002 }, (_, i) => i + 1);
    const shown1000 = api.computedValueFilterParams(all, new Set(all.slice(0, 1000)));
    expect(shown1000).toEqual({ cards: all.slice(0, 1000) });
    const hidden1000 = api.computedValueFilterParams(all, new Set(all.slice(0, 1002)));
    expect(hidden1000).toEqual({ hidden: all.slice(1002) });
    expect(api.COMPUTED_VALUE_MAX_CARD_IDS).toBe(1000);
    // 1,001 shown and 1,001 hidden: no request can carry either list.
    expect(api.computedValueFilterParams(all, new Set(all.slice(0, 1001)))).toBeNull();
  });

  it("calls the board's routes", async () => {
    get.mockResolvedValue({ data: [] });
    patch.mockResolvedValue({ data: {} });
    await api.getComputedValueResults(7);
    await api.getComputedValueResults(7, { cards: [1, 2] });
    await api.getComputedValueResults(7, { hidden: [3] });
    await api.getComputedValueResults(7, undefined, "swimlane");
    await api.getComputedValueResults(7, { cards: [1] }, "summary");
    expect(get.mock.calls.map((c) => c[1])).toEqual([
      { params: undefined }, { params: { cards: "1,2" } }, { params: { hidden: "3" } },
      { params: { placement: "swimlane" } }, { params: { cards: "1", placement: "summary" } },
    ]);
    await api.updateComputedValue(7, 2, { label: "a" });
    expect(patch).toHaveBeenCalledWith("/api/v1/boards/7/computed-values/2/", { label: "a" });
  });
});

describe("useComputedValueDefinitions", () => {
  it("replays events that arrive during a read, and handles every event type", async () => {
    let resolve!: (v: { data: ComputedValueDefinition[] }) => void;
    get.mockReturnValue(new Promise((r) => { resolve = r; }) as never);
    const { result } = renderHook(() => useComputedValueDefinitions(7, true));
    act(() => result.current.apply(computedValueEventUpdater("computed_value.created", def(2, "B"))!));
    await act(async () => resolve({ data: [def(1, "A")] }));
    expect(result.current.definitions?.map((d) => d.label)).toEqual(["A", "B"]);
    act(() => result.current.apply(computedValueEventUpdater("computed_value.updated", def(2, "B2"))!));
    act(() => result.current.apply(computedValueEventUpdater("computed_value.deleted", { id: 1, uid: "uid1" })!));
    expect(result.current.definitions?.map((d) => d.label)).toEqual(["B2"]);
    act(() => result.current.apply(computedValueEventUpdater("computed_value.reordered", { computed_values: [def(3, "C")] })!));
    expect(result.current.definitions?.map((d) => d.label)).toEqual(["C"]);
    expect(computedValueEventUpdater("card.updated", {})).toBeNull();
  });

  it("does not read while disabled, reports failure and reloads", async () => {
    get.mockRejectedValueOnce(new Error("no"));
    get.mockResolvedValue({ data: [def(1, "A")] });
    const { result, rerender } = renderHook(({ on }) => useComputedValueDefinitions(7, on), { initialProps: { on: false } });
    expect(get).not.toHaveBeenCalled();
    rerender({ on: true });
    await waitFor(() => expect(result.current.failed).toBe(true));
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.definitions).toHaveLength(1));
  });
});

describe("Swimlane values section", () => {
  const three = [def(1, "Seats total"), def(2, "Open seats", { card_scope: "open" }), def(3, "Top", { aggregate: "max" })];

  it("lists values in band order with count, samples and the pinned open total", async () => {
    render(<Harness initial={three} />);
    expect(screen.getByTestId("computed-value-count")).toHaveTextContent("3 of 8");
    expect(screen.getByTestId("open-total-row")).toHaveTextContent("Sum of Seats over cards not in a done column");
    expect(screen.getByTestId("open-total-row")).toHaveTextContent("400 open");
    const rows = screen.getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("1,400");
    expect(rows[0]).not.toHaveTextContent("behind +N");
    expect(rows[2]).toHaveTextContent("behind +N");
    expect(screen.getByRole("button", { name: "Move Seats total up (already first)" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("button", { name: "Move Top down (already last)" })).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(screen.getByRole("button", { name: "Change in Rules & limits" }));
    expect(openRollup).toHaveBeenCalled();
  });

  it("is read-only for members", () => {
    render(<Harness initial={three} isAdmin={false} />);
    expect(screen.getByRole("note")).toHaveTextContent("Only board admins can change swimlane values.");
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("neither lists nor counts Summary widgets (#2664)", () => {
    const summary = Array.from({ length: 8 }, (_, i) => def(10 + i, `W${i}`, { placement: "summary", group_by: "column" }));
    render(<Harness initial={[...three, ...summary]} />);
    expect(screen.getByTestId("computed-value-count")).toHaveTextContent("3 of 8");
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(screen.queryByText("W0")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add value" })).not.toBeDisabled();
  });

  it("disables Add at the limit and says why", () => {
    render(<Harness initial={Array.from({ length: 8 }, (_, i) => def(i + 1, `V${i}`))} />);
    expect(screen.getByTestId("computed-value-count")).toHaveTextContent("8 of 8, at the limit");
    const add = screen.getByRole("button", { name: "Add value" });
    expect(add).toBeDisabled();
    expect(add).toHaveClass(...buttonClasses("secondary").split(" ")); // #3042
    expect(add).toHaveAccessibleDescription(/Remove one to add another/);
  });

  it("shows loading, then failure with Retry", async () => {
    const { unmount } = render(<Harness initial={null} />);
    expect(screen.getByText("Loading swimlane values…")).toBeInTheDocument();
    unmount();
    render(<Harness initial={null} failed />);
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(reload).toHaveBeenCalled();
  });

  it("keeps the Summary widgets in the shared list while reordering optimistically", async () => {
    const shared = [def(1, "Seats total"), def(2, "Top"), def(3, "Widget", { placement: "summary" })];
    const apply = vi.fn();
    post.mockReturnValue(new Promise(() => {}));
    render(
      <BoardSettingsSwimlaneValuesSection board={board} isAdmin onOpenRollupSetting={openRollup}
        values={{ definitions: shared, failed: false, reload, apply }} />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Move Seats total down" }));
    const next: ComputedValueDefinition[] = apply.mock.calls[0][0](shared);
    expect(next.map((d) => d.id)).toEqual([2, 1, 3]);
  });

  it("reorders with the arrows, and reloads when the server refuses", async () => {
    post.mockResolvedValueOnce({ data: [def(2, "Open seats", { position: 0 }), def(1, "Seats total", { position: 1 })] });
    render(<Harness initial={three.slice(0, 2)} />);
    await userEvent.click(screen.getByRole("button", { name: "Move Seats total down" }));
    expect(post).toHaveBeenCalledWith("/api/v1/boards/7/computed-values/reorder/", { order: [2, 1] });
    expect(rowLabels()).toEqual(["2", "1"]);
    post.mockRejectedValueOnce({ response: { data: { detail: "Nope." } } });
    await userEvent.click(screen.getByRole("button", { name: "Move Seats total up" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Nope."));
    expect(reload).toHaveBeenCalled();
  });

  it("removes without a confirm, moves focus to the next row, and Undo restores the position", async () => {
    del.mockResolvedValue({ data: null });
    post.mockResolvedValueOnce({ data: def(9, "Seats total", { position: 5 }) });
    post.mockResolvedValueOnce({ data: [def(9, "Seats total", { position: 0 }), def(2, "Open seats", { position: 1 })] });
    render(<Harness initial={three.slice(0, 2)} />);
    await userEvent.click(screen.getByRole("button", { name: "Remove Seats total" }));
    expect(del).toHaveBeenCalledWith("/api/v1/boards/7/computed-values/1/");
    expect(screen.getByText("Removed Seats total from every band.")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("listitem")).toHaveFocus());
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(post).toHaveBeenLastCalledWith("/api/v1/boards/7/computed-values/reorder/", { order: [9, 2] });
    await waitFor(() => expect(rowLabels()).toEqual(["9", "2"]));
    expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
  });

  it("says the value is back at the end when Undo's reorder is refused, and re-reads the list", async () => {
    del.mockResolvedValue({ data: null });
    post.mockResolvedValueOnce({ data: def(9, "Seats total", { position: 5 }) });
    post.mockRejectedValueOnce({ response: { data: { detail: "Nope." } } });
    render(<Harness initial={three.slice(0, 2)} />);
    await userEvent.click(screen.getByRole("button", { name: "Remove Seats total" }));
    reload.mockClear();
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(post).toHaveBeenLastCalledWith("/api/v1/boards/7/computed-values/reorder/", { order: [9, 2] });
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(
      "Restored Seats total at the end of the list, but couldn't move it back to its place. Nope.",
    ));
    expect(screen.queryByText(/Couldn't restore/)).not.toBeInTheDocument();
    expect(rowLabels()).toEqual(["2", "9"]);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
  });

  it("still says Couldn't restore when the create itself is refused", async () => {
    del.mockResolvedValue({ data: null });
    post.mockRejectedValueOnce(new Error("offline"));
    render(<Harness initial={three.slice(0, 2)} />);
    await userEvent.click(screen.getByRole("button", { name: "Remove Seats total" }));
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Couldn't restore Seats total."));
    expect(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument();
  });

  it("adds a value with a default label and a live preview", async () => {
    post.mockResolvedValue({ data: def(1, "Average Seats", { aggregate: "average" }) });
    render(<Harness initial={[]} />);
    await userEvent.click(screen.getByRole("button", { name: "Add value" }));
    const form = screen.getByRole("form", { name: "Add a swimlane value" });
    expect(within(form).getByRole("textbox", { name: "Label on the band" })).toHaveValue("Seats total");
    await userEvent.click(within(form).getByRole("radio", { name: "Average" }));
    expect(within(form).getByRole("textbox", { name: "Label on the band" })).toHaveValue("Average Seats");
    expect(screen.getByTestId("computed-value-preview")).toHaveTextContent("Preview on North America: Average Seats 700 (1 card has no number)");
    await userEvent.click(within(form).getByRole("radio", { name: "Whole swimlane" }));
    await userEvent.click(within(form).getByRole("button", { name: "Save value" }));
    expect(post).toHaveBeenCalledWith("/api/v1/boards/7/computed-values/", {
      label: "", aggregate: "average", field: 5, card_scope: "all", scope_label: null, scope_column_ids: [], filter_mode: "whole_lane", show_on_share_link: false,
    });
    await waitFor(() => expect(screen.queryByRole("form")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Add value" })).toHaveFocus();
  });

  it("edits a value, needs a column for the columns scope, and shows the server's refusal", async () => {
    patch.mockRejectedValueOnce({ response: { data: { field: ["Only number fields can be aggregated."] } } });
    render(<Harness initial={[def(1, "My seats")]} />);
    await userEvent.click(screen.getByRole("button", { name: "Edit My seats" }));
    const form = screen.getByRole("form", { name: "Edit My seats" });
    await userEvent.click(within(form).getByRole("combobox", { name: /Cards included/ }));
    await userEvent.click(screen.getByRole("option", { name: "Cards in chosen columns" }));
    expect(within(form).getByRole("button", { name: "Save value" })).toBeDisabled();
    await userEvent.click(within(form).getByRole("checkbox", { name: "Doing" }));
    await userEvent.click(within(form).getByRole("button", { name: "Save value" }));
    expect(patch).toHaveBeenCalledWith("/api/v1/boards/7/computed-values/1/", expect.objectContaining({ label: "My seats", card_scope: "columns", scope_column_ids: [10] }));
    await waitFor(() => expect(within(form).getByRole("alert")).toHaveTextContent("Only number fields can be aggregated."));
    await userEvent.click(within(form).getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Edit My seats" })).toHaveFocus();
  });

  it("on a phone offers Move up and a row menu, and edits full screen", async () => {
    vi.mocked(useIsPhoneViewport).mockReturnValue(true);
    render(<Harness initial={three.slice(0, 2)} />);
    expect(screen.queryByRole("button", { name: "Edit Seats total" })).not.toBeInTheDocument();
    // The name lists what the menu holds: no "move down" on the last row, no trailing glyph.
    expect(screen.getByRole("button", { name: "More for Open seats: edit, remove" })).toBeInTheDocument();
    const more = screen.getByRole("button", { name: "More for Seats total: move down, edit, remove" });
    await userEvent.click(more);
    await userEvent.click(screen.getByRole("menuitem", { name: "Edit" }));
    const dialog = screen.getByRole("dialog", { name: "Edit Seats total" });
    expect(within(dialog).getByRole("form", { name: "Edit Seats total" })).toBeInTheDocument();
    // The dialog title names the form; no second heading inside it.
    expect(within(dialog).getAllByText("Edit Seats total")).toHaveLength(1);
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(more).toHaveFocus());
  });

  it("on a phone, Escape in the row menu or the editor closes only that, never Board settings", async () => {
    vi.mocked(useIsPhoneViewport).mockReturnValue(true);
    const closeSettings = vi.fn();
    render(
      <ModalWrapper open onClose={closeSettings} title="Board settings">
        <Harness initial={three.slice(0, 2)} />
      </ModalWrapper>,
    );
    await userEvent.click(screen.getByRole("button", { name: /More for Seats total/ }));
    expect(screen.getByRole("menu")).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(closeSettings).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Add value" }));
    expect(screen.getByRole("dialog", { name: "Add a swimlane value" })).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Add a swimlane value" })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Board settings" })).toBeInTheDocument();
    expect(closeSettings).not.toHaveBeenCalled();
  });

  it("lets the label be cleared and retyped, and focuses the chosen calculation", async () => {
    render(<Harness initial={[def(1, "Top", { aggregate: "max" })]} />);
    await userEvent.click(screen.getByRole("button", { name: "Edit Top" }));
    const form = screen.getByRole("form", { name: "Edit Top" });
    expect(within(form).getByRole("radio", { name: "Maximum" })).toHaveFocus();
    const box = within(form).getByRole("textbox", { name: "Label on the band" });
    await userEvent.clear(box);
    expect(box).toHaveValue("");
    await userEvent.type(box, "Peak");
    expect(box).toHaveValue("Peak");
  });

  it("explains in words when the board has no number fields, and Count still works", async () => {
    post.mockResolvedValue({ data: def(1, "Count") });
    const noNumbers = { ...board, custom_field_definitions: [] } as unknown as BoardFull;
    render(
      <BoardSettingsSwimlaneValuesSection board={noNumbers} isAdmin onOpenRollupSetting={openRollup}
        values={{ definitions: [], failed: false, reload, apply: () => {} }} />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Add value" }));
    const form = screen.getByRole("form", { name: "Add a swimlane value" });
    expect(screen.getByTestId("computed-value-no-number-fields")).toHaveTextContent("only Count works");
    expect(within(form).queryByRole("combobox", { name: /Number field/ })).not.toBeInTheDocument();
    expect(within(form).getByRole("radio", { name: "Count" })).toBeChecked();
    await userEvent.click(within(form).getByRole("radio", { name: "Sum" }));
    // The reason is said once, in the preview, and the disabled Save points at it.
    expect(within(form).getAllByText("Choose a number field.")).toHaveLength(1);
    expect(within(form).getByRole("button", { name: "Save value" })).toHaveAccessibleDescription("Choose a number field.");
  });

  it("refuses to save a Count over a field that is no longer a number field until None or a field is chosen", async () => {
    const gone = "The field this value counted is no longer a number field. Choose a number field, or None to count every card.";
    render(<Harness initial={[def(1, "Deals counted", { aggregate: "count", field: 99 })]} />);
    await userEvent.click(screen.getByRole("button", { name: "Edit Deals counted" }));
    const form = screen.getByRole("form", { name: "Edit Deals counted" });
    const save = within(form).getByRole("button", { name: "Save value" });
    expect(save).toBeDisabled();
    expect(save).toHaveAccessibleDescription(gone);
    // The dropdown does not pretend None was chosen.
    expect(within(form).getByRole("combobox", { name: /Number field/ })).toHaveTextContent("Choose a number field");
    // A label rename alone is still refused: it would silently count every card.
    const label = within(form).getByRole("textbox", { name: "Label on the band" });
    await userEvent.clear(label);
    await userEvent.type(label, "Deals");
    expect(save).toBeDisabled();
    expect(patch).not.toHaveBeenCalled();
    await userEvent.click(within(form).getByRole("combobox", { name: /Number field/ }));
    await userEvent.click(screen.getByRole("option", { name: "None (count cards)" }));
    expect(save).toBeEnabled();
    patch.mockResolvedValueOnce({ data: def(1, "Deals", { aggregate: "count", field: null }) });
    await userEvent.click(save);
    expect(patch).toHaveBeenCalledWith("/api/v1/boards/7/computed-values/1/", expect.objectContaining({ label: "Deals", aggregate: "count", field: null }));
  });

  it("offers None for a Count over a gone field even when the board has no number fields left", async () => {
    const noNumbers = { ...board, custom_field_definitions: [] } as unknown as BoardFull;
    render(
      <BoardSettingsSwimlaneValuesSection board={noNumbers} isAdmin onOpenRollupSetting={openRollup}
        values={{ definitions: [def(1, "Counted", { aggregate: "count", field: 5 })], failed: false, reload, apply: () => {} }} />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Edit Counted" }));
    const form = screen.getByRole("form", { name: "Edit Counted" });
    expect(within(form).getByRole("button", { name: "Save value" })).toBeDisabled();
    await userEvent.click(within(form).getByRole("combobox", { name: /Number field/ }));
    await userEvent.click(screen.getByRole("option", { name: "None (count cards)" }));
    expect(within(form).getByRole("button", { name: "Save value" })).toBeEnabled();
  });

  it("says so and moves focus to Add when someone else removes the value being edited", async () => {
    const props = { board, isAdmin: true, onOpenRollupSetting: openRollup };
    const both = [def(1, "My seats"), def(2, "Other")];
    const { rerender } = render(<BoardSettingsSwimlaneValuesSection {...props} values={{ definitions: both, failed: false, reload, apply: () => {} }} />);
    await userEvent.click(screen.getByRole("button", { name: "Edit My seats" }));
    await userEvent.type(within(screen.getByRole("form", { name: "Edit My seats" })).getByRole("textbox", { name: "Label on the band" }), "!");
    rerender(<BoardSettingsSwimlaneValuesSection {...props} values={{ definitions: [def(2, "Other")], failed: false, reload, apply: () => {} }} />);
    expect(screen.queryByRole("form")).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Add value" })).toHaveFocus());
    expect(screen.getByText("Someone else removed My seats while you were editing it. Your changes were not saved.")).toHaveAttribute("role", "status");
    // Opening another editor clears the message.
    await userEvent.click(screen.getByRole("button", { name: "Edit Other" }));
    expect(screen.queryByText(/Someone else removed/)).not.toBeInTheDocument();
  });
});

// #3471: a picked label or column that is removed while the form is open counts as not picked.
describe("ComputedValueForm stale picks (#3471)", () => {
  it.each([
    ["label", { card_scope: "label" as const, scope_label: 3 }, { ...board, labels: [] }, "Choose a label."],
    ["column", { card_scope: "columns" as const, scope_column_ids: [10] }, { ...board, columns: [board.columns[1]] }, "Choose at least one column."],
  ])("asks for a %s again and does not save the removed one", async (_kind, extra, next, message) => {
    const onSave = vi.fn();
    const form = (b: BoardFull) => <ComputedValueForm board={b} initial={def(1, "Seats", extra)} saving={false} error={null} onSave={onSave} onCancel={vi.fn()} />;
    const view = render(form(board));
    expect(screen.queryByText(message)).toBeNull();
    view.rerender(form(next));
    expect(screen.getByText(message)).toBeInTheDocument();
    fireEvent.submit(screen.getByRole("form"));
    expect(onSave).not.toHaveBeenCalled();
  });
});
