import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import ComputedValueForm from "../components/Board/ComputedValueForm";
import BoardSettingsSwimlaneValuesSection from "../components/Board/BoardSettingsSwimlaneValuesSection";
import type { BoardFull, ComputedValueDefinition } from "../types";
import { bandValueSentence } from "../utils/computedValues";

vi.mock("../hooks/useIsPhoneViewport", () => ({ useIsPhoneViewport: vi.fn(() => false) }));

const field = { id: 5, name: "Seats", field_type: "number", number_prefix: "", number_suffix: "", number_decimals: null };
const board = {
  id: 7,
  custom_field_definitions: [field],
  labels: [],
  columns: [{ id: 10, name: "Doing", is_done: false }],
  swimlanes: [{ id: 1, name: "North America" }],
  cards: [],
} as unknown as BoardFull;

const def = (id: number, extra: Partial<ComputedValueDefinition> = {}): ComputedValueDefinition => ({
  id, uid: `uid${id}`, position: id - 1, label: `V${id}`, aggregate: "sum", field: 5, card_scope: "all",
  scope_label: null, scope_column_ids: [], filter_mode: "follow", placement: "swimlane", group_by: "swimlane",
  group_field: null, show_on_share_link: false, version: "v1", created_at: "", updated_at: "", ...extra,
});

const CAVEAT = /minimum, a maximum, or a swimlane with one card/;

function renderForm(extra: Partial<Parameters<typeof ComputedValueForm>[0]> = {}) {
  const onSave = vi.fn();
  render(<ComputedValueForm board={board} saving={false} error={null} onSave={onSave} onCancel={() => {}} {...extra} />);
  return onSave;
}

describe("Public share opt-in on a swimlane value (#3224)", () => {
  it("is unchecked for a new value, with the warning always shown and tied to the checkbox", async () => {
    const onSave = renderForm();
    const box = screen.getByRole("checkbox", { name: "Show on public share links" });
    expect(box).not.toBeChecked();
    const warning = screen.getByTestId("computed-value-share-warning");
    expect(warning).toHaveTextContent(CAVEAT);
    expect(warning).toHaveTextContent(/sees this value and its label/);
    expect(warning).not.toHaveAttribute("data-checked");
    expect(box).toHaveAccessibleDescription(expect.stringMatching(CAVEAT));
    await userEvent.click(screen.getByRole("button", { name: "Save value" }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ show_on_share_link: false }));
  });

  it("sends the flag when checked, and the warning keeps its words in the warning tone", async () => {
    const onSave = renderForm();
    await userEvent.click(screen.getByRole("checkbox", { name: "Show on public share links" }));
    const warning = screen.getByTestId("computed-value-share-warning");
    expect(warning).toHaveAttribute("data-checked", "true");
    expect(warning).toHaveTextContent(CAVEAT);
    await userEvent.click(screen.getByRole("button", { name: "Save value" }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ show_on_share_link: true }));
  });

  it("preloads an opted-in value as checked", () => {
    renderForm({ initial: def(1, { show_on_share_link: true }) });
    expect(screen.getByRole("checkbox", { name: "Show on public share links" })).toBeChecked();
  });

  it("a Summary widget's form has no share control and never sends the flag", async () => {
    const onSave = renderForm({ placement: "summary" });
    expect(screen.queryByRole("checkbox", { name: "Show on public share links" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("computed-value-share-warning")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Save widget" }));
    expect(onSave.mock.calls[0][0]).not.toHaveProperty("show_on_share_link");
  });
});

describe("On share link in the list (#3224)", () => {
  const section = (definitions: ComputedValueDefinition[]) => render(
    <BoardSettingsSwimlaneValuesSection
      board={board}
      isAdmin
      onOpenRollupSetting={() => {}}
      values={{ definitions, failed: false, reload: () => {}, apply: () => {} }}
    />,
  );

  it("marks only opted-in swimlane values", () => {
    section([def(1, { show_on_share_link: true }), def(2)]);
    expect(screen.getAllByText(/on share link/i)).toHaveLength(1);
  });
});

describe("bandValueSentence (#3224)", () => {
  const base = {
    key: "a", label: "Seats total", aggregate: "sum" as const, format: null, hasField: true,
    lane: { swimlane_id: 1, value: 450, cards: 3, without_number: 1 }, suffix: null, spokenScope: null, changed: false,
  };
  it("speaks the value, the scope clause and the missing numbers", () => {
    expect(bandValueSentence(base)).toBe("Seats total, 450, 1 card has no number");
    expect(bandValueSentence({ ...base, spokenScope: "whole swimlane" })).toBe("Seats total, 450, whole swimlane, 1 card has no number");
    expect(bandValueSentence({ ...base, hasField: false })).toBe("Seats total, 450");
    expect(bandValueSentence({ ...base, lane: { ...base.lane, value: null } })).toBe("Seats total, no values, 1 card has no number");
    expect(bandValueSentence({ ...base, lane: null })).toBe("Seats total, loading");
  });
});
