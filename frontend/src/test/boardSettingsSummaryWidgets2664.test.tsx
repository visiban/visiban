import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import client from "../api/client";
import BoardSettingsSummaryWidgetsSection from "../components/Board/BoardSettingsSummaryWidgetsSection";
import ComputedValueForm from "../components/Board/ComputedValueForm";
import { buttonClasses } from "../components/Page/buttonClasses";
import { SECTION_GROUPS, SECTION_LABELS, SETTINGS_INDEX } from "../components/Board/boardSettingsSections";
import { useIsPhoneViewport } from "../hooks/useIsPhoneViewport";
import type { BoardFull, ComputedValueDefinition } from "../types";
import { filledAlert } from "./findAlert";

vi.unmock("../api/computedValues");
vi.mock("../api/client", () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } }));
vi.mock("../hooks/useIsPhoneViewport", () => ({ useIsPhoneViewport: vi.fn(() => false) }));

const post = vi.mocked(client.post);
const del = vi.mocked(client.delete);

const seats = { id: 5, name: "Seats", field_type: "number", number_prefix: "", number_suffix: "", number_decimals: null, choices: [] };
const region = { id: 6, name: "Region", field_type: "dropdown", choices: ["North", "South", "East", "West"] };
const card = (id: number, column: number, s: string, r: string) => ({
  id, swimlane: 1, column, archived_at: null, labels: [],
  custom_field_values: [{ field_definition: 5, value: s }, { field_definition: 6, value: r }],
});
const board = {
  id: 7,
  custom_field_definitions: [seats, region],
  labels: [],
  columns: [{ id: 10, name: "To do", is_done: false }, { id: 11, name: "Done", is_done: true }],
  swimlanes: [{ id: 1, name: "EMEA", color: "#f00" }],
  cards: [card(1, 10, "100", "North"), card(2, 11, "20", "South"), card(3, 10, "", "East"), card(4, 10, "5", "West")],
} as unknown as BoardFull;

const def = (id: number, extra: Partial<ComputedValueDefinition> = {}): ComputedValueDefinition => ({
  id, uid: `u${id}`, position: id, label: `Widget ${id}`, aggregate: "sum", field: 5, card_scope: "all",
  scope_label: null, scope_column_ids: [], filter_mode: "follow", placement: "summary", group_by: "column", group_field: null, show_on_share_link: false,
  version: "v1", created_at: "", updated_at: "", ...extra,
});

const reload = vi.fn();
const onSelfRemove = vi.fn();
function Harness({ initial, isAdmin = true, openAdd = false, openEditId }: { initial: ComputedValueDefinition[] | null; isAdmin?: boolean; openAdd?: boolean; openEditId?: number }) {
  const [definitions, setDefinitions] = useState(initial);
  return (
    <BoardSettingsSummaryWidgetsSection
      board={board}
      isAdmin={isAdmin}
      openAdd={openAdd}
      openEditId={openEditId}
      onSelfRemove={onSelfRemove}
      values={{ definitions, failed: false, reload, apply: (u) => setDefinitions((p) => p && u(p).slice().sort((a, b) => a.position - b.position)) }}
    />
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(useIsPhoneViewport).mockReturnValue(false);
});

describe("Board settings: Summary widgets section (#2664)", () => {
  it("sits in the Fields group after Swimlane values, and is in Find a setting", () => {
    expect(SECTION_GROUPS.find((x) => x.label === "Fields")?.sections).toEqual(["fields", "field-sets", "swimlane-fields", "swimlane-values", "summary-widgets"]);
    expect(SECTION_LABELS["summary-widgets"]).toBe("Summary widgets");
    expect(SETTINGS_INDEX.filter((e) => e.section === "summary-widgets").map((e) => e.target)).toEqual(["Summary widgets", "Widgets, in Summary order", "Add widget"]);
  });

  it("lists only Summary widgets with their meta, and its own count", () => {
    render(<Harness initial={[def(1, { label: "Seats total" }), def(2, { placement: "swimlane", label: "Band" }), def(3, { filter_mode: "whole_lane", group_by: "field", group_field: 6, aggregate: "count", field: null })]} />);
    expect(screen.getByText(/Every board member sees them, viewers included. Public share links do not show them./)).toBeInTheDocument();
    expect(screen.getByText("Widgets, in Summary order")).toBeInTheDocument();
    expect(screen.getByTestId("computed-value-count")).toHaveTextContent("2 of 8");
    expect(screen.queryByText("Band")).not.toBeInTheDocument();
    expect(screen.getByText("Sum of Seats by column · All cards · follows the board filter")).toBeInTheDocument();
    expect(screen.getByText("Count of cards by Region · All cards · whole board")).toBeInTheDocument();
    // No band concepts: no sample value and no "behind +N".
    expect(screen.queryByText("behind +N")).not.toBeInTheDocument();
    expect(screen.getByText("Reorder with the arrow buttons or drag a row. Summary shows widgets in this order.")).toBeInTheDocument();
  });

  it("is read-only for a member or viewer", () => {
    render(<Harness initial={[def(1)]} isAdmin={false} />);
    expect(screen.getByRole("note")).toHaveTextContent("Only board admins can change Summary widgets. You can see what each one counts.");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("caps at 8 Summary widgets, independent of 8 swimlane values", () => {
    const summary = Array.from({ length: 8 }, (_, i) => def(i + 1));
    const band = Array.from({ length: 8 }, (_, i) => def(i + 20, { placement: "swimlane" }));
    render(<Harness initial={[...summary, ...band]} />);
    expect(screen.getByTestId("computed-value-count")).toHaveTextContent("8 of 8, at the limit");
    const add = screen.getByRole("button", { name: "Add widget" });
    expect(add).toBeDisabled();
    expect(add).toHaveClass(...buttonClasses("secondary").split(" ")); // #3042
    expect(add).toHaveAccessibleDescription("This board has 8 of 8 Summary widgets, the most allowed. Remove one to add another.");
  });

  it("says when there are no widgets yet, and loading", () => {
    const { unmount } = render(<Harness initial={[]} />);
    expect(screen.getByText("No Summary widgets yet.")).toBeInTheDocument();
    unmount();
    render(<Harness initial={null} />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading Summary widgets…");
  });

  it("reorders with Summary ids only", async () => {
    const all = [def(1), def(2, { placement: "swimlane" }), def(3)];
    post.mockResolvedValueOnce({ data: [def(3, { position: 0 }), def(1, { position: 1 }), def(2, { placement: "swimlane", position: 2 })] });
    render(<Harness initial={all} />);
    await userEvent.click(screen.getByRole("button", { name: "Move Widget 3 up" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/v1/boards/7/computed-values/reorder/", { order: [3, 1] }));
  });

  it("removes with Undo that restores a widget as a widget, in its place", async () => {
    del.mockResolvedValueOnce({});
    post.mockResolvedValueOnce({ data: def(9, { label: "Widget 1", group_by: "field", group_field: 6 }) })
      .mockResolvedValueOnce({ data: [def(9, { label: "Widget 1", position: 0, group_by: "field", group_field: 6 }), def(2, { position: 1 })] });
    render(<Harness initial={[def(1, { group_by: "field", group_field: 6 }), def(2)]} />);
    await userEvent.click(screen.getByRole("button", { name: "Remove Widget 1" }));
    expect(onSelfRemove).toHaveBeenCalledWith(1);
    await screen.findByText("Removed Widget 1 from Summary.");
    expect(document.querySelector('[data-row="2"]')).toHaveFocus();
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/v1/boards/7/computed-values/", expect.objectContaining({ placement: "summary", group_by: "field", group_field: 6 })));
    await waitFor(() => expect(post).toHaveBeenLastCalledWith("/api/v1/boards/7/computed-values/reorder/", { order: [9, 2] }));
  });

  it("forgets the self-removal when the delete fails, so a later real removal is still named", async () => {
    const forget = vi.fn();
    onSelfRemove.mockReturnValueOnce(forget);
    del.mockRejectedValueOnce(new Error("boom"));
    render(<Harness initial={[def(1), def(2)]} />);
    await userEvent.click(screen.getByRole("button", { name: "Remove Widget 1" }));
    expect(onSelfRemove).toHaveBeenCalledWith(1);
    await screen.findByText("Couldn't remove Widget 1.");
    expect(forget).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Widget 1")).toBeInTheDocument();
  });

  it("keeps the self-removal when the delete succeeds", async () => {
    const forget = vi.fn();
    onSelfRemove.mockReturnValueOnce(forget);
    del.mockResolvedValueOnce({});
    render(<Harness initial={[def(1), def(2)]} />);
    await userEvent.click(screen.getByRole("button", { name: "Remove Widget 1" }));
    await screen.findByText("Removed Widget 1 from Summary.");
    expect(forget).not.toHaveBeenCalled();
  });

  it("opens the Add form on mount with the calculation focused", () => {
    render(<Harness initial={[]} openAdd />);
    expect(screen.getByRole("form", { name: "Add a Summary widget" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Sum" })).toHaveFocus();
  });

  it("opens one widget's Edit form on mount", () => {
    render(<Harness initial={[def(1, { label: "Seats total" })]} openEditId={1} />);
    expect(screen.getByRole("form", { name: "Edit Seats total" })).toBeInTheDocument();
  });

  it("creates a widget with its placement and grouping, then focuses Add", async () => {
    post.mockResolvedValueOnce({ data: def(4) });
    render(<Harness initial={[]} />);
    await userEvent.click(screen.getByRole("button", { name: "Add widget" }));
    await userEvent.click(screen.getByRole("button", { name: "Save widget" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/v1/boards/7/computed-values/", expect.objectContaining({ placement: "summary", group_by: "column", group_field: null })));
    await waitFor(() => expect(screen.getByRole("button", { name: "Add widget" })).toHaveFocus());
  });
});

describe("ComputedValueForm: Group by (#2664)", () => {
  const form = (extra: Partial<Parameters<typeof ComputedValueForm>[0]> = {}) => {
    const onSave = vi.fn();
    render(<ComputedValueForm board={board} placement="summary" saving={false} error={null} onSave={onSave} onCancel={vi.fn()} {...extra} />);
    return onSave;
  };

  it("defaults to Column, previews the first three groups, and says whole board", () => {
    form();
    expect(screen.getByRole("radio", { name: "Column" })).toBeChecked();
    expect(screen.getByText("Label on Summary")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Whole board" })).toHaveAccessibleDescription("Always count every card on the board. Summary adds “whole board” while a filter is on.");
    expect(screen.getByTestId("computed-value-preview")).toHaveTextContent("Preview: To do 105, Done 20 (1 card has no number)");
  });

  it("reveals the dropdown select for Dropdown field, needs a field, then previews with and N more", async () => {
    const onSave = form();
    await userEvent.click(screen.getByRole("radio", { name: "Dropdown field" }));
    expect(screen.getAllByText("Choose a dropdown field to group by.").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Save widget" })).toBeDisabled();
    await userEvent.click(screen.getByRole("combobox", { name: /, Dropdown field to group by$/ }));
    await userEvent.click(screen.getByRole("option", { name: "Region" }));
    expect(screen.getByTestId("computed-value-preview")).toHaveTextContent("Preview: North 100, South 20, East —, and 1 more (1 card has no number)");
    await userEvent.click(screen.getByRole("button", { name: "Save widget" }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ placement: "summary", group_by: "field", group_field: 6 }));
  });

  it("blocks Dropdown field with a reason when the board has none", async () => {
    render(<ComputedValueForm board={{ ...board, custom_field_definitions: [seats] } as unknown as BoardFull} placement="summary" saving={false} error={null} onSave={vi.fn()} onCancel={vi.fn()} />);
    const pill = screen.getByRole("radio", { name: "Dropdown field" });
    expect(pill).toHaveAttribute("aria-disabled", "true");
    expect(pill).toHaveAccessibleDescription("This board has no dropdown fields. Add one in Card fields to group by its values.");
    await userEvent.click(pill);
    expect(screen.getByRole("radio", { name: "Column" })).toBeChecked();
  });

  it("on Edit says the grouping field is gone, and never sends placement", async () => {
    const onSave = form({ initial: def(1, { group_by: "field", group_field: 5 }) });
    expect(filledAlert()).toHaveTextContent("The field this widget grouped by is no longer a dropdown. Choose a dropdown field, or group by column or swimlane.");
    await userEvent.click(screen.getByRole("radio", { name: "Swimlane" }));
    await userEvent.click(screen.getByRole("button", { name: "Save widget" }));
    const sent = onSave.mock.calls[0][0];
    expect(sent).toMatchObject({ group_by: "swimlane", group_field: null });
    expect(sent).not.toHaveProperty("placement");
  });

  it("says when the board has no cards to preview", () => {
    render(<ComputedValueForm board={{ ...board, cards: [] } as unknown as BoardFull} placement="summary" saving={false} error={null} onSave={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByTestId("computed-value-preview")).toHaveTextContent("Preview: no cards on this board yet.");
    expect(within(screen.getByRole("form")).getByRole("heading", { name: "Add a Summary widget" })).toBeInTheDocument();
  });
});
