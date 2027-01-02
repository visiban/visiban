import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import BoardSettingsFieldsTab from "../components/Board/BoardSettingsFieldsTab";
import BoardSettingsFieldSetsSection from "../components/Board/BoardSettingsFieldSetsSection";
import BoardSettingsEntryRequirementsSection from "../components/Board/BoardSettingsEntryRequirementsSection";
import type { BoardFull, Column, ColumnEntryRequirement, CustomFieldDefinition, CustomFieldSet } from "../types";
import * as api from "../api/boards";
import { conditionWarning, deleteFieldImpact, deleteSetImpact, requirementProblem, saveFieldImpact } from "../utils/fieldRequirementImpact";

// #3675: a field's delete and save name the columns whose entry requirements use it.

vi.mock("../api/boards", async (original) => ({
  ...(await original<typeof import("../api/boards")>()),
  updateCustomFieldDefinition: vi.fn(),
  deleteCustomFieldDefinition: vi.fn(),
  previewDeleteFieldSet: vi.fn().mockResolvedValue([]),
}));

const req = (over: Partial<ColumnEntryRequirement>): ColumnEntryRequirement =>
  ({ uid: "r", field_uid: null, field_set_uid: null, operator: "filled", operand: null, position: 0, ...over });
const col = (id: number, name: string, mode: Column["entry_enforcement"], reqs: ColumnEntryRequirement[]) =>
  ({ id, uid: `c${id}`, name, position: id, entry_enforcement: mode, entry_requirements: reqs }) as Column;
const field = (over: Partial<CustomFieldDefinition>) => ({
  id: 1, uid: "f1", name: "Tags", field_type: "multi_select", choices: ["a", "b", "c"], position: 0,
  show_on_card: false, is_required: false, help_text: "", number_prefix: "", number_suffix: "", number_decimals: null,
  number_style: "plain", choice_colors: {}, threshold_direction: "", threshold_warn: null, threshold_alert: null,
  threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, created_at: "", has_values: false, ...over,
}) as CustomFieldDefinition;

const columns = [
  col(3, "Commit", null, [req({ uid: "r3", field_uid: "f1" })]),
  col(2, "Proposal", "block", [req({ uid: "r2", field_uid: "f1", operator: "min_count", operand: "3" })]),
  col(1, "Discovery", "warn", [req({ uid: "r1", field_uid: "f2" })]),
  { id: 4, uid: "c4", name: "Old server", position: 4 } as Column,
];
const set = { id: 9, uid: "s9", name: "MEDDIC", field_ids: [1], scope: "all", swimlanes: [], position: 0, description: null, default_size: "summary", created_at: "" } as unknown as CustomFieldSet;
const boardOf = (fields: CustomFieldDefinition[], over: Partial<BoardFull> = {}) =>
  ({ id: 1, columns, cards: [], swimlanes: [], custom_field_definitions: fields, custom_field_sets: [], class_of_service_field: null, ...over }) as unknown as BoardFull;

describe("fieldRequirementImpact", () => {
  it("finds the conditions no card can meet", () => {
    const f = field({});
    expect(requirementProblem(req({ operator: "min_count", operand: "3" }), f)).toBeNull();
    expect(requirementProblem(req({ operator: "min_count", operand: "4" }), f)).toBe("too_few_choices");
    expect(requirementProblem(req({ operator: "min_count", operand: null }), f)).toBe("too_few_choices");
    expect(requirementProblem(req({ operator: "gte", operand: "4" }), f)).toBe("field_type");
    const check = field({ field_type: "dropdown", is_dimension: true, choices: ["Done", "To do"], choice_resolutions: { Done: "satisfied" } });
    expect(requirementProblem(req({ operator: "satisfied" }), check)).toBeNull();
    expect(requirementProblem(req({ operator: "satisfied" }), { ...check, choices: ["To do"] })).toBe("no_done_choice");
    expect(requirementProblem(req({ operator: "satisfied" }), { ...check, choice_resolutions: undefined })).toBe("no_done_choice");
  });

  it("names columns in board order and marks the ones that are off", () => {
    expect(deleteFieldImpact(columns, { uid: "f1" })).toBe(
      "This also removes the entry requirements that use it on Proposal, Commit (off). Cards will no longer need it to enter.");
    expect(deleteFieldImpact(columns, { uid: "f2" })).toContain("the entry requirement that uses it on Discovery.");
    expect(deleteFieldImpact(columns, { uid: "nope" })).toBeNull();
    expect(deleteSetImpact(columns, { uid: "s9" })).toBeNull();
  });

  it("separates impossible requirements from the ones that only use the field", () => {
    const before = field({});
    expect(saveFieldImpact(columns, "f1", before, { ...before, choices: ["a"] }, true)).toBe(
      "No card can meet the entry requirement on Proposal (needs at least 3 choices, and the field will have 1). Change it in Rules & limits. Entry requirements on Commit (off) also use this field and stay as they are.");
    expect(saveFieldImpact(columns, "f1", before, before, false)).toBeNull();
    // Already impossible, and this edit is not what broke it.
    const broken = { ...before, choices: ["a"] };
    expect(saveFieldImpact(columns, "f1", broken, broken, false)).toBeNull();
    const amount = [col(2, "Proposal", "warn", [req({ field_uid: "f1", operator: "gte", operand: "5" })])];
    expect(saveFieldImpact(amount, "f1", field({ field_type: "number", choices: [] }), field({ field_type: "text", choices: [] }), false))
      .toContain('Proposal ("is at least" doesn\'t work with a Text field)');
    const check = [col(2, "Proposal", "warn", [req({ field_uid: "f1", operator: "satisfied" })])];
    const done = field({ field_type: "dropdown", is_dimension: true, choices: ["Done"], choice_resolutions: { Done: "satisfied" } });
    expect(saveFieldImpact(check, "f1", done, { ...done, choice_resolutions: {} }, false))
      .toContain("Proposal (needs this check to be done, and no choice will count as done)");
  });

  it("claims no effect on cards when every affected column has requirements off", () => {
    const off = [col(3, "Commit", null, [req({ uid: "r3", field_uid: "f1", operator: "min_count", operand: "3" })])];
    expect(deleteFieldImpact(off, { uid: "f1" })).toBe("This also removes the entry requirement that uses it on Commit (off).");
    const before = field({});
    expect(saveFieldImpact(off, "f1", before, { ...before, choices: ["a"] }, true)).toBe(
      "The entry requirement on Commit (off) (needs at least 3 choices, and the field will have 1) can no longer be met. Change it in Rules & limits.");
  });

  it("words the note under a condition", () => {
    expect(conditionWarning(req({ operator: "min_count", operand: "" }), field({}))).toBeNull();
    expect(conditionWarning(req({ operator: "min_count", operand: "2" }), field({ choices: ["a"] }))).toBe("Tags has only 1 choice, so no card can meet this.");
    expect(conditionWarning(req({ operator: "gt", operand: "2" }), field({}))).toContain("doesn't work with a Multi-select field");
    expect(conditionWarning(req({ operator: "satisfied" }), field({ field_type: "dropdown", is_dimension: true }))).toBe("No choice of Tags counts as done, so no card can meet this.");
  });
});

describe("Card fields tab", () => {
  const user = userEvent.setup();
  const mount = (f = field({}), over: Partial<BoardFull> = {}) => {
    const onFieldsUpdated = vi.fn();
    render(<BoardSettingsFieldsTab board={boardOf([f], over)} isAdmin onFieldsUpdated={onFieldsUpdated} />);
    return { onFieldsUpdated };
  };
  const openEditor = () => user.click(screen.getByRole("button", { name: /^Edit/ }));
  const confirm = () => screen.queryByRole("group", { name: "Save field" });
  beforeEach(() => {
    vi.mocked(api.updateCustomFieldDefinition).mockReset().mockResolvedValue(field({ choices: ["a", "c"] }));
  });

  it("the delete confirm names every column, and the input is described by it", async () => {
    mount();
    await openEditor();
    await user.click(screen.getByRole("button", { name: "Delete field" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete field?" });
    expect(within(dialog).getByText(/entry requirements that use it on Proposal, Commit \(off\)/)).toBeInTheDocument();
    expect(within(dialog).getByRole("textbox")).toHaveAccessibleDescription(/Proposal, Commit/);
  });

  it("the delete confirm says nothing about requirements when no column uses the field", async () => {
    mount(field({ uid: "free" }));
    await openEditor();
    await user.click(screen.getByRole("button", { name: "Delete field" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete field?" });
    expect(within(dialog).queryByText(/entry requirement/)).not.toBeInTheDocument();
  });

  it("removing a choice asks before saving; Cancel and Escape save nothing and return to Save", async () => {
    mount();
    await openEditor();
    await user.click(screen.getByRole("button", { name: "Remove choice b" }));
    for (const leave of [() => user.click(within(confirm()!).getByRole("button", { name: "Cancel" })), () => user.keyboard("{Escape}")]) {
      await user.click(screen.getByRole("button", { name: "Save field" }));
      expect(confirm()).toHaveAccessibleDescription(/^Save Tags\? No card can meet the entry requirement on Proposal \(needs at least 3 choices, and the field will have 2\)/);
      expect(within(confirm()!).getByRole("button", { name: "Cancel" })).toHaveFocus();
      await leave();
      expect(confirm()).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Save field" })).toHaveFocus();
    }
    expect(api.updateCustomFieldDefinition).not.toHaveBeenCalled();
  });

  it("confirming saves the same body, without touching the requirement", async () => {
    const { onFieldsUpdated } = mount();
    await openEditor();
    await user.click(screen.getByRole("button", { name: "Remove choice b" }));
    await user.click(screen.getByRole("button", { name: "Save field" }));
    await user.click(within(confirm()!).getByRole("button", { name: "Save field" }));
    await waitFor(() => expect(onFieldsUpdated).toHaveBeenCalled());
    expect(api.updateCustomFieldDefinition).toHaveBeenCalledWith(1, 1, expect.objectContaining({ choices: ["a", "c"] }));
    expect(confirm()).not.toBeInTheDocument();
  });

  it("a refused save closes the confirm, shows the error and returns to Save", async () => {
    vi.mocked(api.updateCustomFieldDefinition).mockRejectedValue(new Error("no"));
    mount();
    await openEditor();
    await user.click(screen.getByRole("button", { name: "Remove choice b" }));
    await user.click(screen.getByRole("button", { name: "Save field" }));
    await user.click(within(confirm()!).getByRole("button", { name: "Save field" }));
    expect(await screen.findByText(/Couldn't save this field/)).toBeInTheDocument();
    expect(confirm()).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save field" })).toHaveFocus();
  });

  it("putting the choice back closes the confirm", async () => {
    mount();
    await openEditor();
    await user.click(screen.getByRole("button", { name: "Remove choice b" }));
    await user.click(screen.getByRole("button", { name: "Save field" }));
    await user.click(screen.getByRole("button", { name: "+ Add choice" }));
    const rows = screen.getAllByRole("textbox").filter((el) => (el as HTMLInputElement).value === "");
    for (const el of rows) if (!el.getAttribute("placeholder")) await user.type(el, "b");
    await waitFor(() => expect(confirm()).not.toBeInTheDocument());
  });

  it("renaming a choice or the field saves without asking", async () => {
    mount();
    await openEditor();
    await user.type(screen.getByDisplayValue("b"), "2");
    await user.type(screen.getByDisplayValue("Tags"), "!");
    await user.click(screen.getByRole("button", { name: "Save field" }));
    await waitFor(() => expect(api.updateCustomFieldDefinition).toHaveBeenCalled());
    expect(confirm()).not.toBeInTheDocument();
  });

  it("a type change that breaks a condition asks too", async () => {
    mount(field({ name: "Amount", field_type: "number", choices: [] }), {
      columns: [col(2, "Proposal", "block", [req({ field_uid: "f1", operator: "gte", operand: "5" })])],
    });
    await openEditor();
    await user.click(screen.getByRole("button", { name: /Text$/ }));
    await user.click(screen.getByRole("button", { name: "Save field" }));
    expect(confirm()).toHaveAccessibleDescription(/Proposal \("is at least" doesn't work with a Text field\)/);
    expect(api.updateCustomFieldDefinition).not.toHaveBeenCalled();
  });
});

describe("Field sets and the requirement editor", () => {
  it("deleting a set names the columns that lose its whole-set requirement", async () => {
    const user = userEvent.setup();
    const board = boardOf([field({})], {
      custom_field_sets: [set], columns: [col(2, "Proposal", "block", [req({ field_set_uid: "s9", operator: "set_complete" })])],
    });
    render(<BoardSettingsFieldSetsSection board={board} isAdmin onFieldSetsUpdated={vi.fn()} onFieldsUpdated={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: /^MEDDIC/ }));
    await user.click(screen.getByRole("button", { name: "Delete set" }));
    expect(await screen.findByText(/This also removes the whole-set entry requirement on Proposal\./)).toBeInTheDocument();
  });

  it("the editor flags a saved condition the field can no longer meet and describes its value by it", () => {
    render(<BoardSettingsEntryRequirementsSection columns={columns} fields={[field({ choices: ["a"] })]} sets={[]} swimlanes={[]} isAdmin onSave={vi.fn()} initialColumnId={2} />);
    expect(screen.getByText("Tags has only 1 choice, so no card can meet this.")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Condition 1 value" })).toHaveAccessibleDescription(/only 1 choice/);
  });
});
