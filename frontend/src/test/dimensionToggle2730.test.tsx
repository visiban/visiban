import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import BoardSettingsFieldsTab from "../components/Board/BoardSettingsFieldsTab";
import type { BoardFull, CustomFieldDefinition } from "../types";
import * as boardsApi from "../api/boards";
import { ownResolution } from "../utils/choiceResolution";
import { announced, expectNoLiveRegionAncestor } from "./confirmAnnouncer";

vi.mock("../api/boards", () => ({
  createCustomFieldDefinition: vi.fn(),
  updateCustomFieldDefinition: vi.fn(),
  deleteCustomFieldDefinition: vi.fn(),
  reorderCustomFields: vi.fn(),
  listCustomFieldDefinitions: vi.fn(),
  getCustomFieldDefinition: vi.fn(),
}));

// jsdom has no layout for a real drag, so the reorder test calls the list's `onMove` directly.
const choiceList = vi.hoisted(() => ({ move: (_from: number, _to: number): void => {} }));
vi.mock("../components/Board/SortableChoiceList", async (importOriginal) => {
  const { default: Actual } = await importOriginal<typeof import("../components/Board/SortableChoiceList")>();
  return {
    default: (props: Parameters<typeof Actual>[0]) => {
      choiceList.move = props.onMove;
      return <Actual {...props} />;
    },
  };
});

function def(overrides: Partial<CustomFieldDefinition> = {}): CustomFieldDefinition {
  return {
    id: 1, uid: "cfuid001", name: "Security", field_type: "dropdown", choices: ["Pending", "Approved", "Waived"],
    position: 0, show_on_card: false, is_required: false, help_text: "",
    number_prefix: "", number_suffix: "", number_decimals: null, number_style: "plain" as const, choice_colors: {},
    threshold_direction: "", threshold_warn: null, threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null,
    created_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

const dimension = (o: Partial<CustomFieldDefinition> = {}) =>
  def({ is_dimension: true, choice_resolutions: { Approved: "satisfied", Waived: "not_applicable" }, ...o });

function board(fields: CustomFieldDefinition[], extra: { columns?: unknown[]; swimlanes?: unknown[] } = {}): BoardFull {
  return {
    id: 1, columns: [], swimlanes: [], cards: [], custom_field_definitions: fields, ...extra,
  } as unknown as BoardFull;
}

const update = () => vi.mocked(boardsApi.updateCustomFieldDefinition);
const body = () => update().mock.calls[0][2] as Record<string, unknown>;
const toggle = () => screen.getByRole("switch", { name: "Use as a check" });
const save = () => screen.getByRole("button", { name: "Save field" });

async function edit(b: BoardFull, name = "Security") {
  const user = userEvent.setup();
  render(<BoardSettingsFieldsTab board={b} isAdmin onFieldsUpdated={vi.fn()} />);
  await user.click(screen.getByTitle(`Edit ${name}`));
  return user;
}

async function pick(user: ReturnType<typeof userEvent.setup>, choice: string, label: string) {
  await user.click(screen.getByRole("combobox", { name: (n: string) => n.endsWith(`, Resolution for ${choice}`) }));
  await user.click(screen.getByRole("option", { name: label }));
}

beforeEach(() => {
  vi.clearAllMocks();
  update().mockImplementation(async (_b, id, data) => ({ ...def({ id }), ...data }) as CustomFieldDefinition);
});

describe("Dimension toggle in Card fields (#2730)", () => {
  it('says the section it adds the way the card names it, "To finish" (#2974)', async () => {
    await edit(board([def({ name: "Security" })]));
    expect(toggle()).toHaveAccessibleDescription(/adds the Matrix layout and a "To finish" section on cards\./);
  });

  it("is offered for dropdown fields only", async () => {
    const user = await edit(board([def({ name: "Notes", field_type: "text", choices: [], has_values: false })]), "Notes");
    expect(screen.queryByRole("switch", { name: "Use as a check" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Multi-select/ }));
    expect(screen.queryByRole("switch", { name: "Use as a check" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Dropdown/ }));
    expect(toggle()).toHaveAttribute("aria-checked", "false");
    expect(toggle()).toHaveAccessibleDescription(/every choice counts as open, done or not applicable/);
  });

  it("turns an existing dropdown into a dimension with a resolution per choice", async () => {
    const user = await edit(board([def()]));
    expect(screen.queryByRole("combobox", { name: /Resolution for/ })).not.toBeInTheDocument();
    await user.click(toggle());
    expect(screen.getByRole("combobox", { name: "Open, Resolution for Pending" })).toBeInTheDocument();
    await pick(user, "Approved", "Done");
    await pick(user, "Waived", "Not applicable");
    await user.click(save());
    await waitFor(() => expect(update()).toHaveBeenCalledTimes(1));
    expect(body()).toMatchObject({
      is_dimension: true,
      choice_resolutions: { Approved: "satisfied", Waived: "not_applicable" },
    });
    expect(body()).not.toHaveProperty("show_on_card");
  });

  it("creates a new dropdown as a dimension in one request, and locks the other types while on", async () => {
    vi.mocked(boardsApi.createCustomFieldDefinition).mockResolvedValue(dimension({ id: 9, name: "Legal" }));
    const user = userEvent.setup();
    render(<BoardSettingsFieldsTab board={board([])} isAdmin onFieldsUpdated={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "+ Add field" }));
    await user.type(screen.getByPlaceholderText("e.g. Sprint"), "Legal");
    await user.click(screen.getByRole("button", { name: /Dropdown/ }));
    await user.click(screen.getByRole("switch", { name: "Pin to card face" }));
    await user.click(toggle());
    expect(screen.getByRole("switch", { name: "Pin to card face" })).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("button", { name: /Text/ })).toBeDisabled();
    expect(screen.getByText("Only a dropdown can be a check. Turn off Use as a check to change the type.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "+ Add choice" }));
    expect(screen.getByRole("combobox", { name: "Open, Resolution for choice 1" })).toBeInTheDocument();
    // Name, help text, then the one choice row.
    await user.type(screen.getAllByRole("textbox")[2], "Signed");
    await pick(user, "Signed", "Done");
    await user.click(save());
    await waitFor(() => expect(boardsApi.createCustomFieldDefinition).toHaveBeenCalledTimes(1));
    expect(boardsApi.createCustomFieldDefinition).toHaveBeenCalledWith(1, expect.objectContaining({
      field_type: "dropdown", choices: ["Signed"], is_dimension: true, choice_resolutions: { Signed: "satisfied" },
    }));
    expect(update()).not.toHaveBeenCalled();
    // A new "on" is not a saved dimension: nothing to confirm.
    expect(screen.queryByRole("group", { name: "Stop using as a check" })).not.toBeInTheDocument();
  });

  it("a removed choice takes its resolution with it, and the rows below keep theirs", async () => {
    const user = await edit(board([dimension()]));
    await user.click(screen.getByRole("button", { name: "Remove choice Approved" }));
    await user.click(save());
    await waitFor(() => expect(update()).toHaveBeenCalledTimes(1));
    expect(body().choices).toEqual(["Pending", "Waived"]);
    expect(body().choice_resolutions).toEqual({ Waived: "not_applicable" });
  });

  it("a reordered choice keeps its resolution", async () => {
    const user = await edit(board([dimension()]));
    act(() => choiceList.move(1, 0));
    await user.click(save());
    await waitFor(() => expect(update()).toHaveBeenCalledTimes(1));
    expect(body().choices).toEqual(["Approved", "Pending", "Waived"]);
    // #3489: the map is keyed by name and did not change, so it is left out and the server keeps it.
    expect(body()).not.toHaveProperty("choice_resolutions");
  });

  it("an unsaved dimension turns off again without a confirmation", async () => {
    const user = await edit(board([def()]));
    await user.click(toggle());
    await user.click(toggle());
    expect(toggle()).toHaveAttribute("aria-checked", "false");
    expect(screen.queryByRole("group", { name: "Stop using as a check" })).not.toBeInTheDocument();
    await user.click(save());
    await waitFor(() => expect(update()).toHaveBeenCalledTimes(1));
    expect(body()).not.toHaveProperty("is_dimension");
    expect(body()).not.toHaveProperty("choice_resolutions");
  });

  it("turning off a saved dimension confirms first, names what is hidden, and Cancel keeps it", async () => {
    const user = await edit(board([dimension()]));
    await user.click(toggle());
    const confirm = screen.getByRole("group", { name: "Stop using as a check" });
    expect(confirm).toHaveTextContent("Every card's plan (owner, next action, target date) for Security is hidden, not deleted, and comes back if you use it as a check again. Card values are kept. Each choice's open, done or not applicable setting is cleared.");
    expect(confirm).not.toHaveTextContent("Entry requirements");
    await waitFor(() => expect(announced()).toContain("Stop using this as a check?"));
    expectNoLiveRegionAncestor(screen.getByText(/Stop using this as a check\?/));
    expect(document.activeElement).toHaveTextContent("Cancel");
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("group", { name: "Stop using as a check" })).not.toBeInTheDocument();
    expect(toggle()).toHaveAttribute("aria-checked", "true");
    expect(toggle()).toHaveFocus();
  });

  it("Escape cancels the confirmation", async () => {
    const user = await edit(board([dimension()]));
    await user.click(toggle());
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("group", { name: "Stop using as a check" })).not.toBeInTheDocument();
    expect(toggle()).toHaveAttribute("aria-checked", "true");
  });

  it("confirming sends is_dimension false and no resolutions", async () => {
    // An "is filled" requirement stays meetable on a plain dropdown, so it does not lock the switch (#2831).
    const column = { id: 3, name: "Release", tracks: [], entry_requirements: [{ operator: "filled", field_uid: "cfuid001" }] };
    const user = await edit(board([dimension()], { columns: [column] }));
    await user.click(toggle());
    expect(screen.getByRole("group", { name: "Stop using as a check" })).not.toHaveTextContent("Entry requirements");
    await user.click(screen.getByRole("button", { name: "Stop using as a check" }));
    expect(toggle()).toHaveAttribute("aria-checked", "false");
    expect(toggle()).toHaveFocus();
    expect(screen.getByText("Saving hides every card's plan for this field. They come back if you use it as a check again.")).toBeInTheDocument();
    await user.click(save());
    await waitFor(() => expect(update()).toHaveBeenCalledTimes(1));
    expect(body()).toMatchObject({ is_dimension: false });
    expect(body()).not.toHaveProperty("choice_resolutions");
  });

  it("is locked with the reason on a stage track", async () => {
    const column = { id: 3, name: "Review", tracks: [{ field_id: 1 }] };
    const user = await edit(board([dimension()], { columns: [column] }));
    expect(toggle()).toHaveAttribute("aria-disabled", "true");
    expect(toggle()).toHaveAccessibleDescription(/This check is shown in Review\. Remove it there first, in Column settings/);
    await user.click(toggle());
    expect(toggle()).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByRole("group", { name: "Stop using as a check" })).not.toBeInTheDocument();
  });

  it("is locked naming the stages whose entry requirements need it done (#2831)", async () => {
    const satisfied = { operator: "satisfied", field_uid: "cfuid001" };
    const columns = [
      { id: 3, name: "Build", tracks: [], entry_requirements: [satisfied] },
      { id: 4, name: "Test", tracks: [], entry_requirements: [{ operator: "satisfied", field_uid: "other" }] },
      { id: 5, name: "Release", tracks: [], entry_requirements: [{ operator: "filled", field_uid: "cfuid001" }, satisfied] },
    ];
    const user = await edit(board([dimension()], { columns }));
    expect(toggle()).toHaveAttribute("aria-disabled", "true");
    expect(toggle()).toHaveAccessibleDescription(
      /Entry requirements on Build, Release need this check to be done\. Change them in Rules & limits first, then turn this off\./,
    );
    await user.click(toggle());
    expect(toggle()).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByRole("group", { name: "Stop using as a check" })).not.toBeInTheDocument();
  });

  it("a track's reason comes before an entry requirement's", async () => {
    const column = { id: 3, name: "Review", tracks: [{ field_id: 1 }], entry_requirements: [{ operator: "satisfied", field_uid: "cfuid001" }] };
    await edit(board([dimension()], { columns: [column] }));
    expect(toggle()).toHaveAccessibleDescription(/This check is shown in Review/);
    expect(toggle()).not.toHaveAccessibleDescription(/Entry requirements/);
  });

  it("an entry requirement on a field that is not yet a dimension does not lock turning it on", async () => {
    const column = { id: 3, name: "Release", tracks: [], entry_requirements: [{ operator: "satisfied", field_uid: "cfuid001" }] };
    const user = await edit(board([def()], { columns: [column] }));
    expect(toggle()).not.toHaveAttribute("aria-disabled", "true");
    await user.click(toggle());
    expect(toggle()).toHaveAttribute("aria-checked", "true");
  });

  it("is not locked by a swimlane exception left without a track (#2832)", async () => {
    const user = await edit(board([dimension()], { swimlanes: [{ id: 2, name: "Acme", not_applicable_field_ids: [1] }] }));
    expect(toggle()).not.toHaveAttribute("aria-disabled", "true");
    await user.click(toggle());
    expect(screen.getByRole("group", { name: "Stop using as a check" })).toBeInTheDocument();
  });

  it("shows the server's refusal when the lock was not known yet", async () => {
    update().mockRejectedValue({ response: { data: { is_dimension: ["This check is shown in."] } } });
    const user = await edit(board([dimension()]));
    await user.click(toggle());
    await user.click(screen.getByRole("button", { name: "Stop using as a check" }));
    await user.click(save());
    expect(await screen.findByText("This check is shown in.")).toBeInTheDocument();
  });

  it("shows the server's refusal naming the stages when the requirement was not known yet (#2831)", async () => {
    const refusal = "Entry requirements on Release need this check to be done. Change them in Rules & limits first, then turn this off.";
    update().mockRejectedValue({ response: { data: { is_dimension: [refusal] } } });
    const user = await edit(board([dimension()]));
    await user.click(toggle());
    await user.click(screen.getByRole("button", { name: "Stop using as a check" }));
    await user.click(save());
    expect(await screen.findByText(refusal)).toBeInTheDocument();
  });

  it("keeps a pin when the new pool has room", async () => {
    const user = await edit(board([def({ show_on_card: true })]));
    await user.click(toggle());
    expect(screen.getByRole("switch", { name: "Pin to card face" })).toHaveAttribute("aria-checked", "true");
    await user.click(save());
    await waitFor(() => expect(update()).toHaveBeenCalledTimes(1));
    expect(body()).toMatchObject({ is_dimension: true });
    expect(body()).not.toHaveProperty("show_on_card");
  });

  it("unpins on save, with a notice, when the dimension pool is full; toggling back restores the pin", async () => {
    const others = [2, 3, 4].map((id) => dimension({ id, uid: `u${id}`, name: `D${id}`, position: id, show_on_card: true }));
    const user = await edit(board([def({ show_on_card: true }), ...others]));
    await user.click(toggle());
    expect(screen.getByText(/3 of 3 checks are already pinned, so saving will unpin this field/)).toBeInTheDocument();
    await user.click(toggle());
    expect(screen.queryByText(/already pinned, so saving/)).not.toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Pin to card face" })).toHaveAttribute("aria-checked", "true");
    await user.click(toggle());
    await user.click(save());
    await waitFor(() => expect(update()).toHaveBeenCalledTimes(1));
    expect(body()).toMatchObject({ is_dimension: true, show_on_card: false });
  });

  it("leaving the dimension pool with 2 fields pinned unpins, and re-pinning goes through the swap", async () => {
    const others = [2, 3].map((id) => def({ id, uid: `u${id}`, name: `P${id}`, position: id, show_on_card: true }));
    const user = await edit(board([dimension({ show_on_card: true }), ...others]));
    await user.click(toggle());
    await user.click(screen.getByRole("button", { name: "Stop using as a check" }));
    expect(screen.getByText(/2 of 2 fields are already pinned, so saving will unpin this field/)).toBeInTheDocument();
    await user.click(screen.getByRole("switch", { name: "Pin to card face" }));
    await user.click(save());
    await waitFor(() => expect(update()).toHaveBeenCalledTimes(1));
    // The held pin is released first; the swap prompt then pins into the plain pool.
    expect(body()).toMatchObject({ is_dimension: false, show_on_card: false });
    expect(await screen.findByText("The card face holds 2 fields.")).toBeInTheDocument();
  });

  it("gives the pin back when a slot frees while the editor is open", async () => {
    const others = [2, 3, 4].map((id) => dimension({ id, uid: `u${id}`, name: `D${id}`, position: id, show_on_card: true }));
    update().mockImplementation(async (_b, id, data) => ({ ...(others.find((o) => o.id === id) ?? def({ id })), ...data }) as CustomFieldDefinition);
    const user = await edit(board([def({ show_on_card: true }), ...others]));
    await user.click(toggle());
    const pinSwitch = () => screen.getByRole("switch", { name: "Pin to card face" });
    expect(pinSwitch()).toHaveAttribute("aria-checked", "false");
    await user.click(screen.getByRole("button", { name: "Pinned, unpin D2 from card face" }));
    await waitFor(() => expect(pinSwitch()).toHaveAttribute("aria-checked", "true"));
    expect(screen.queryByText(/already pinned, so saving/)).not.toBeInTheDocument();
    await user.click(save());
    await waitFor(() => expect(update()).toHaveBeenCalledTimes(2));
    expect(update().mock.calls[1][2]).toMatchObject({ is_dimension: true });
    expect(update().mock.calls[1][2]).not.toHaveProperty("show_on_card");
  });

  it("says a draft pin is dropped for a dimension, and keeps it for when Dimension goes off again", async () => {
    const user = await edit(board([def()]));
    const pinSwitch = () => screen.getByRole("switch", { name: "Pin to card face" });
    await user.click(pinSwitch());
    await user.click(toggle());
    expect(pinSwitch()).toHaveAttribute("aria-checked", "false");
    expect(screen.getByText("Saving will not pin this field: a check is pinned from its row.")).toBeInTheDocument();
    await user.click(toggle());
    expect(pinSwitch()).toHaveAttribute("aria-checked", "true");
  });

  it("names the full plain pool when an unsaved pin is dropped from a field leaving the dimension pool", async () => {
    const others = [2, 3].map((id) => def({ id, uid: `u${id}`, name: `P${id}`, position: id, show_on_card: true }));
    const user = await edit(board([dimension(), ...others]));
    const turnOff = async () => {
      await user.click(toggle());
      await user.click(screen.getByRole("button", { name: "Stop using as a check" }));
    };
    await turnOff();
    await user.click(screen.getByRole("switch", { name: "Pin to card face" }));
    await user.click(toggle());
    await turnOff();
    expect(screen.getByText("2 of 2 fields are already pinned, so saving will not pin this field. Turn Pin to card face on to pick a swap.")).toBeInTheDocument();
    expect(screen.queryByText(/a dimension is pinned from its row/)).not.toBeInTheDocument();
  });

  it("withdraws the confirmation for good when the field becomes a track meanwhile", async () => {
    const user = userEvent.setup();
    const track = { id: 3, name: "Review", tracks: [{ field_id: 1 }] };
    const fields = [dimension()];
    const props = { isAdmin: true, onFieldsUpdated: vi.fn() };
    const { rerender } = render(<BoardSettingsFieldsTab board={board(fields)} {...props} />);
    await user.click(screen.getByTitle("Edit Security"));
    await user.click(toggle());
    rerender(<BoardSettingsFieldsTab board={board(fields, { columns: [track] })} {...props} />);
    expect(screen.queryByRole("group", { name: "Stop using as a check" })).not.toBeInTheDocument();
    expect(screen.getByText("The type stays Dropdown while this field is a check.")).toBeInTheDocument();
    rerender(<BoardSettingsFieldsTab board={board(fields)} {...props} />);
    expect(screen.queryByRole("group", { name: "Stop using as a check" })).not.toBeInTheDocument();
  });

  it("opens a dimension whose choices are named like Object members, reading them as open", async () => {
    await edit(board([dimension({ choices: ["__proto__", "constructor"], choice_resolutions: {} })]));
    expect(screen.getByRole("combobox", { name: "Open, Resolution for __proto__" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Open, Resolution for constructor" })).toBeInTheDocument();
  });

  it("reads an unmapped choice named like an Object member as unmapped", () => {
    expect(ownResolution({}, "constructor")).toBeUndefined();
    expect(ownResolution({}, "__proto__")).toBeUndefined();
    expect(ownResolution(null, "Approved")).toBeUndefined();
    expect(ownResolution({ Approved: "satisfied" }, "Approved")).toBe("satisfied");
  });

  it("marks a dimension in the list, for admins and non-admins, and gives non-admins no control", () => {
    const fields = [dimension(), def({ id: 2, uid: "u2", name: "Size", position: 1 })];
    const { unmount } = render(<BoardSettingsFieldsTab board={board(fields)} isAdmin onFieldsUpdated={vi.fn()} />);
    expect(screen.getAllByText("Check")).toHaveLength(1);
    unmount();
    render(<BoardSettingsFieldsTab board={board(fields)} isAdmin={false} onFieldsUpdated={vi.fn()} />);
    expect(screen.getAllByText("Check")).toHaveLength(1);
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });
});
