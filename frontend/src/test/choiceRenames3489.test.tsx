import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import BoardSettingsFieldsTab from "../components/Board/BoardSettingsFieldsTab";
import type { BoardFull, CustomFieldDefinition } from "../types";
import * as boardsApi from "../api/boards";
import { choiceRenames } from "../utils/choiceRenames";

vi.mock("../api/boards", () => ({
  createCustomFieldDefinition: vi.fn(),
  updateCustomFieldDefinition: vi.fn(),
  deleteCustomFieldDefinition: vi.fn(),
  reorderCustomFields: vi.fn(),
  listCustomFieldDefinitions: vi.fn(),
  getCustomFieldDefinition: vi.fn(),
  getChoiceUsage: vi.fn(),
}));

describe("choiceRenames (#3489)", () => {
  const saved = ["A", "B", "C"];
  const pairs = (choices: string[], origins: (string | null)[]) => {
    const { renames, blocked } = choiceRenames(saved, choices, origins);
    const text = (list: { from: string; to: string }[]) => list.map((r) => `${r.from}>${r.to}`).sort();
    return { renames: text(renames), blocked: text(blocked) };
  };

  it("reads a rename from the row, trimmed, whatever its position", () => {
    expect(pairs(["C", " A2 ", "B"], ["C", "A", "B"])).toEqual({ renames: ["A>A2"], blocked: [] });
  });

  it("ignores unchanged, blank, added and removed rows", () => {
    expect(pairs(["A ", " ", "New"], ["A", "B", null])).toEqual({ renames: [], blocked: [] });
  });

  it("accepts a swap and a chain", () => {
    expect(pairs(["B", "A", "C"], saved)).toEqual({ renames: ["A>B", "B>A"], blocked: [] });
    expect(pairs(["B", "C", "D"], saved)).toEqual({ renames: ["A>B", "B>C", "C>D"], blocked: [] });
  });

  it("accepts a new row that reuses a renamed choice's old name", () => {
    expect(pairs(["A2", "B", "C", "A"], ["A", "B", "C", null])).toEqual({ renames: ["A>A2"], blocked: [] });
  });

  it("blocks taking a removed or kept choice's name", () => {
    expect(pairs(["A", "C"], ["A", "B"])).toEqual({ renames: [], blocked: ["B>C"] });
    expect(pairs(["B", "B", "C"], saved)).toEqual({ renames: [], blocked: ["A>B"] });
  });

  it("blocks two choices renamed to the same name", () => {
    expect(pairs(["X", "X", "C"], saved)).toEqual({ renames: [], blocked: ["A>X", "B>X"] });
  });

  it("blocks a pair that relied on a blocked one", () => {
    // C is removed, so B cannot take its name; B then stays, so A cannot take B's.
    expect(pairs(["B", "C"], ["A", "B"])).toEqual({ renames: [], blocked: ["A>B", "B>C"] });
  });
});

const field = (overrides: Partial<CustomFieldDefinition> = {}): CustomFieldDefinition => ({
  id: 7, uid: "cfuid007", name: "Approval", field_type: "dropdown", choices: ["Pending", "Approved", "Waived"],
  position: 0, show_on_card: false, is_required: false, help_text: "", number_prefix: "", number_suffix: "",
  number_decimals: null, number_style: "plain", choice_colors: {}, threshold_direction: "", threshold_warn: null,
  threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, created_at: "2026-01-01T00:00:00Z",
  is_dimension: true, choice_resolutions: { Approved: "satisfied" }, ...overrides,
});

const usage = (approved: [number, number], waived: [number, number] = [0, 0]) => ({
  choices: [
    { choice: "Pending", cards: 0, archived_cards: 0 },
    { choice: "Approved", cards: approved[0], archived_cards: approved[1] },
    { choice: "Waived", cards: waived[0], archived_cards: waived[1] },
  ],
});

describe("rename offer in the card-field editor (#3489)", () => {
  const update = vi.mocked(boardsApi.updateCustomFieldDefinition);
  const count = vi.mocked(boardsApi.getChoiceUsage);
  const checkbox = () => screen.queryByRole("checkbox", { name: "Update these cards to the new name" });
  const sentBody = () => update.mock.calls[0][2];

  beforeEach(() => {
    vi.clearAllMocks();
    update.mockResolvedValue(field());
    count.mockResolvedValue(usage([12, 3]));
  });

  const open = async (def = field(), over: Partial<BoardFull> = {}) => {
    const user = userEvent.setup();
    const board = { id: 1, columns: [], swimlanes: [], cards: [], custom_field_definitions: [def], ...over } as unknown as BoardFull;
    render(<BoardSettingsFieldsTab board={board} isAdmin onFieldsUpdated={vi.fn()} />);
    await user.click(screen.getByTitle("Edit Approval"));
    const rename = async (from: string, to: string) => {
      const input = screen.getByDisplayValue(from);
      await user.clear(input);
      await user.type(input, to);
    };
    const save = async () => {
      await user.click(screen.getByRole("button", { name: "Save field" }));
      await waitFor(() => expect(update).toHaveBeenCalled());
    };
    return { user, rename, save };
  };

  it("offers the same on the class of service field, in its own words (#1103)", async () => {
    const def = field({ is_dimension: false, choice_resolutions: {} });
    const { user, rename, save } = await open(def, { class_of_service_field: 7 });
    expect(screen.getByText("A renamed class keeps its column limits. Removing a class removes its limits.")).toBeInTheDocument();
    await rename("Approved", "Signed off");
    await user.click(await screen.findByRole("checkbox", { name: "Update these cards to the new name" }));
    expect(screen.getByText(/will be in no class, and the class's column limits will be removed/)).toBeInTheDocument();
    expect(screen.queryByText(/A renamed class keeps its column limits/)).toBeNull();
    await user.click(checkbox()!);
    await save();
    expect(sentBody()).toMatchObject({ choices: ["Pending", "Signed off", "Waived"], choice_renames: { Approved: "Signed off" } });
    expect(sentBody()).not.toHaveProperty("choice_resolutions");
  });

  it("offers nothing on an ordinary dropdown", async () => {
    const { rename, save } = await open(field({ is_dimension: false, choice_resolutions: {} }));
    await rename("Approved", "Signed off");
    await save();
    expect(count).not.toHaveBeenCalled();
    expect(sentBody()).not.toHaveProperty("choice_renames");
  });

  it("shows the count for the renamed choice and sends the map by default", async () => {
    const { rename, save } = await open();
    expect(count).not.toHaveBeenCalled();
    await rename("Approved", "Signed off");
    expect(await screen.findByText("Approved → Signed off: 12 cards and 3 archived cards")).toBeInTheDocument();
    expect(screen.getByText("15 cards hold a name you changed.")).toHaveAttribute("role", "status");
    expect(checkbox()).toBeChecked();
    expect(count).toHaveBeenCalledTimes(1);
    expect(count).toHaveBeenCalledWith(1, 7);
    await save();
    expect(sentBody()).toMatchObject({
      choices: ["Pending", "Signed off", "Waived"],
      choice_renames: { Approved: "Signed off" },
      choice_resolutions: { "Signed off": "satisfied" },
    });
  });

  it("unchecked, warns and omits the map", async () => {
    const { user, rename, save } = await open();
    await rename("Approved", "Signed off");
    await waitFor(() => expect(checkbox()).toBeInTheDocument());
    await user.click(checkbox()!);
    expect(screen.getByText("Cards that hold the old name will read as open until their value is updated.")).toBeInTheDocument();
    expect(checkbox()).toHaveAccessibleDescription(/read as open until their value is updated/);
    await save();
    expect(sentBody()).not.toHaveProperty("choice_renames");
  });

  it("makes no offer when no card holds the old name, but still sends the map", async () => {
    count.mockResolvedValue(usage([0, 0]));
    const { rename, save } = await open();
    await rename("Approved", "Signed off");
    await waitFor(() => expect(screen.queryByText("Counting cards…")).not.toBeInTheDocument());
    expect(checkbox()).not.toBeInTheDocument();
    await save();
    expect(sentBody()).toHaveProperty("choice_renames", { Approved: "Signed off" });
  });

  it("keeps the offer when the count fails, and Retry reads it again", async () => {
    count.mockRejectedValueOnce(new Error("offline"));
    count.mockResolvedValue(usage([1, 0]));
    const { user, rename } = await open();
    await rename("Approved", "Signed off");
    expect(await screen.findByText("Couldn't count the affected cards.")).toBeInTheDocument();
    expect(checkbox()).toBeChecked();
    const retry = screen.getByRole("button", { name: "Retry" });
    expect(retry).toHaveClass("hover:no-underline");
    expect(checkbox()!.closest("label")).toHaveClass("max-sm:min-h-11");
    await user.click(retry);
    expect(document.activeElement).toBe(screen.getByText(/Counting cards|a name you changed/));
    expect(document.activeElement).toHaveAttribute("role", "status");
    expect(await screen.findByText("Approved → Signed off: 1 card")).toBeInTheDocument();
    expect(screen.getByText("1 card holds a name you changed.")).toBeInTheDocument();
  });

  it("follows the row through a removal and an added choice", async () => {
    const { user, rename, save } = await open();
    await user.click(screen.getByRole("button", { name: "Remove choice Pending" }));
    await user.click(screen.getByRole("button", { name: "+ Add choice" }));
    await rename("Approved", "Signed off");
    await user.click(screen.getByRole("button", { name: "Paste a list" }));
    await user.type(screen.getByPlaceholderText("One choice per line"), "Later");
    await save();
    expect(sentBody()).toMatchObject({
      choices: ["Signed off", "Waived", "Later"], choice_renames: { Approved: "Signed off" },
    });
  });

  it("says when a name is taken and leaves that pair out", async () => {
    count.mockResolvedValue(usage([2, 0], [4, 0]));
    const { user, rename, save } = await open();
    await user.click(screen.getByRole("button", { name: "Remove choice Waived" }));
    await rename("Approved", "Waived");
    expect(await screen.findByText("Cards holding “Approved” won't be updated: “Waived” is already in use on this field.")).toBeInTheDocument();
    expect(screen.getByText("Some cards won't be updated.")).toHaveAttribute("role", "status");
    expect(checkbox()).not.toBeInTheDocument();
    await save();
    expect(sentBody()).not.toHaveProperty("choice_renames");
  });

  it("says some cards won't be updated when the count fails", async () => {
    count.mockRejectedValue(new Error("offline"));
    const { user, rename } = await open();
    await user.click(screen.getByRole("button", { name: "Remove choice Waived" }));
    await rename("Approved", "Waived");
    expect(await screen.findByText("Couldn't count the affected cards. Some cards won't be updated.")).toHaveAttribute("role", "status");
  });

  it("counts one archived card in words", async () => {
    count.mockResolvedValue(usage([3, 1]));
    const { rename } = await open();
    await rename("Approved", "Signed off");
    expect(await screen.findByText("Approved → Signed off: 3 cards and 1 archived card")).toBeInTheDocument();
  });

  it("drops the helper's read-as-open sentence while the offer is showing", async () => {
    const { rename } = await open();
    const sentence = /Cards that hold the old name read as open unless you update them/;
    expect(screen.getByText(sentence)).toBeInTheDocument();
    await rename("Approved", "Signed off");
    await screen.findByRole("checkbox", { name: "Update these cards to the new name" });
    expect(screen.queryByText(sentence)).not.toBeInTheDocument();
    expect(screen.getByText("A renamed choice keeps its setting. Removing a choice drops its setting.")).toBeInTheDocument();
  });

  it("shows the server's reason when it refuses duplicate names", async () => {
    update.mockRejectedValue({ response: { data: { choices: "Choices must be unique." } } });
    const { rename, save } = await open();
    await rename("Approved", "Waived");
    await save();
    expect(await screen.findByText("Choices must be unique.")).toBeInTheDocument();
  });

  it("shows the server's reason when it refuses the map", async () => {
    const reason = "This field's choices have changed. Reload and try again.";
    update.mockRejectedValue({ response: { data: { choice_renames: [reason] } } });
    const { rename, save } = await open();
    await rename("Approved", "Signed off");
    await save();
    expect(await screen.findByText(reason)).toBeInTheDocument();
  });

  it("offers nothing on a plain dropdown", async () => {
    const { rename, save } = await open(field({ is_dimension: false, choice_resolutions: {} }));
    await rename("Approved", "Signed off");
    await save();
    expect(count).not.toHaveBeenCalled();
    expect(sentBody()).not.toHaveProperty("choice_renames");
  });

  describe("an edit that leaves the choices alone cannot undo a rename saved elsewhere", () => {
    const colored = field({ choice_colors: { Approved: "green" } });
    const pick = async (user: ReturnType<typeof userEvent.setup>, choice: string, label: string) => {
      await user.click(screen.getByRole("combobox", { name: (n: string) => n.endsWith(`, Resolution for ${choice}`) }));
      await user.click(screen.getByRole("option", { name: label }));
    };
    const listKeys = () => {
      const { choices, choice_colors, choice_resolutions } = sentBody();
      return { choices, choice_colors, choice_resolutions };
    };

    it("omits the list and both maps when only another setting changed", async () => {
      const { user, save } = await open(colored);
      await user.type(screen.getByDisplayValue("Approval"), " gate");
      await save();
      expect(sentBody()).toMatchObject({ name: "Approval gate" });
      expect(listKeys()).toEqual({});
    });

    it("sends only the map that changed", async () => {
      const { user, save } = await open(colored);
      await pick(user, "Waived", "Not applicable");
      await save();
      expect(listKeys()).toEqual({ choice_resolutions: { Approved: "satisfied", Waived: "not_applicable" } });
    });

    it("sends the list when a choice was added, and leaves the maps out", async () => {
      const { user, save } = await open(colored);
      await user.click(screen.getByRole("button", { name: "Paste a list" }));
      await user.type(screen.getByPlaceholderText("One choice per line"), "Later");
      await save();
      expect(listKeys()).toEqual({ choices: ["Pending", "Approved", "Waived", "Later"] });
    });

    it("compares with the definition the edit started from, not one that arrived since", async () => {
      const user = userEvent.setup();
      const board = (def: CustomFieldDefinition) =>
        ({ id: 1, columns: [], swimlanes: [], cards: [], custom_field_definitions: [def] }) as unknown as BoardFull;
      const { rerender } = render(<BoardSettingsFieldsTab board={board(colored)} isAdmin onFieldsUpdated={vi.fn()} />);
      await user.click(screen.getByTitle("Edit Approval"));
      const renamed = field({ choices: ["Pending", "Signed off", "Waived"], choice_resolutions: { "Signed off": "satisfied" } });
      rerender(<BoardSettingsFieldsTab board={board(renamed)} isAdmin onFieldsUpdated={vi.fn()} />);
      await user.click(screen.getByRole("button", { name: "Save field" }));
      await waitFor(() => expect(update).toHaveBeenCalled());
      expect(listKeys()).toEqual({});
    });

    it("sends the settings with a rename even when the map reads the same", async () => {
      // Approved and Pending swap names, then the settings are put back by name: the server must not move them.
      const settings = { Pending: "open", Approved: "satisfied" } as const;
      const { user, rename, save } = await open(field({ choice_resolutions: settings }));
      await rename("Approved", "Swap");
      await rename("Pending", "Approved");
      await rename("Swap", "Pending");
      await pick(user, "Approved", "Done");
      await pick(user, "Pending", "Open");
      await save();
      expect(sentBody()).toMatchObject({
        choice_renames: { Approved: "Pending", Pending: "Approved" }, choice_resolutions: settings,
      });
    });
  });
});
