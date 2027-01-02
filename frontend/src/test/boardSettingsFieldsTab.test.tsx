import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import BoardSettingsFieldsTab from "../components/Board/BoardSettingsFieldsTab";
import type { BoardFull, CustomFieldDefinition, User } from "../types";
import * as boardsApi from "../api/boards";
import { announced, expectNoLiveRegionAncestor } from "./confirmAnnouncer";
import { findFilledAlert, filledAlert, filledAlerts } from "./findAlert";

vi.mock("../api/boards", () => ({
  createCustomFieldDefinition: vi.fn(),
  updateCustomFieldDefinition: vi.fn(),
  deleteCustomFieldDefinition: vi.fn(),
  reorderCustomFields: vi.fn(),
  listCustomFieldDefinitions: vi.fn(),
  getCustomFieldDefinition: vi.fn(),
  getChoiceUsage: vi.fn(),
}));

const fakeUser: User = {
  id: 1, username: "admin", email: "admin@example.com", first_name: "Admin", last_name: "User",
  avatar_url: "", display_name: "Admin User", is_site_admin: false,
  must_change_password: false, must_change_username: false, has_usable_password: true,
};

function makeDefinition(overrides: Partial<CustomFieldDefinition> = {}): CustomFieldDefinition {
  return {
    id: 1, uid: "cfuid001", name: "Sprint", field_type: "text", choices: [],
    position: 0, show_on_card: false, is_required: false, help_text: "",
    number_prefix: "", number_suffix: "", number_decimals: null, number_style: "plain" as const, choice_colors: {},
    threshold_direction: "", threshold_warn: null, threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, created_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function makeBoard(fields: CustomFieldDefinition[] = []): BoardFull {
  return {
    health_status: null, effective_health_status: null, health_status_source: null, health_status_changed_at: null, health_status_changed_by: null, health_status_note: null, health_review_days: null, health_review_due_at: null, health_auto_enabled: false, health_off_track_cards: 3, computed_health_status: null, health_computed_at: null, health_computed_counts: null, health_status_origin: null, default_preset: null,
    swimlane_rollup_field: null,
    commitment_column_uid: null,
    time_zone: null,
    cards_can_have_children: false,
    default_child_board: null,
    parent_name_singular: "",
    parent_name_plural: "",
    id: 1, uid: "boarduid0001", name: "Board", description: "", group: null, group_name: null,
    archived_card_count: 0,
    columns: [], swimlanes: [], cards: [], labels: [],
    members: [{ id: 10, user: fakeUser, role: "admin", is_moderator: false, joined_at: "" }],
    staleness_threshold_days: 7, stale_warning_pct: 50, allowed_priorities: [],
    enforce_wip_limits: false, enforce_wip_hard: false, enforce_weight_limits: false,
    show_wip_at_limit: false, show_row_chip_field_names: true, lane_details_cap: 6, export_min_role: "viewer", card_density: "comfortable",
    is_starred: false, created_at: "", updated_at: "", current_user_role: "admin",
    custom_field_definitions: fields, swimlane_custom_field_definitions: [],
    owner: fakeUser, capabilities: { movement_export: false },
    share_token: null, share_token_expires_at: null, share_link_active: false,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("BoardSettingsFieldsTab (#371)", () => {
  it("renders the admin empty state with an Add field CTA", () => {
    render(<BoardSettingsFieldsTab board={makeBoard()} isAdmin onFieldsUpdated={vi.fn()} />);
    expect(screen.getByText("No custom fields yet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "+ Add field" })).toBeInTheDocument();
  });

  it("renders the non-admin empty state without a CTA", () => {
    render(<BoardSettingsFieldsTab board={makeBoard()} isAdmin={false} onFieldsUpdated={vi.fn()} />);
    expect(screen.getByText("This board has no custom fields.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /add field/i })).not.toBeInTheDocument();
  });

  it("the drag handle is a named, ringed button with a working keyboard pick-up (#1739)", async () => {
    const user = userEvent.setup();
    const board = makeBoard([
      makeDefinition({ id: 1, name: "Sprint", field_type: "text" }),
      makeDefinition({ id: 2, name: "Cost", field_type: "number" }),
    ]);
    render(<BoardSettingsFieldsTab board={board} isAdmin onFieldsUpdated={vi.fn()} />);
    const handle = screen.getByRole("button", { name: "Drag to reorder Sprint" });
    expect(handle.tagName).toBe("BUTTON");
    expect(handle).toHaveAttribute("type", "button");
    expect(handle).toHaveAttribute("aria-roledescription", "sortable");
    expect(handle).toHaveClass("focus:opacity-100", "focus:ring-2", "focus:ring-primary-emphasis");
    // Reachable by Tab, and the KeyboardSensor picks it up on Space.
    await user.tab(); // the tab's docs link is the first stop (#2593)
    expect(screen.getByRole("link", { name: /Learn more about card fields/ })).toHaveFocus();
    await user.tab();
    expect(handle).toHaveFocus();
    await user.keyboard(" ");
    expect(await screen.findByText(/Picked up field Sprint, at position 1 of 2/)).toBeInTheDocument();
    await user.keyboard("{Escape}");
  });

  it("lists existing fields with name, type, and pin state", () => {
    const board = makeBoard([
      makeDefinition({ id: 1, name: "Sprint", field_type: "text", show_on_card: true }),
      makeDefinition({ id: 2, name: "Cost", field_type: "number", show_on_card: false }),
    ]);
    render(<BoardSettingsFieldsTab board={board} isAdmin onFieldsUpdated={vi.fn()} />);
    expect(screen.getByText("Sprint")).toBeInTheDocument();
    expect(screen.getByText("Cost")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Pinned, unpin Sprint/ })).toBeInTheDocument();
    // Pinned = persistent state: theme-aware primary-emphasis, not info (#1353)
    expect(screen.getByRole("button", { name: /Pinned, unpin Sprint/ })).toHaveClass("bg-primary-emphasis/10", "border-primary-emphasis/25");
    expect(screen.getByRole("button", { name: /Pin Cost/ })).toBeInTheDocument();
    expect(screen.getByText((_, el) => el?.textContent === "2 of 30 · 1 of 2 pinned")).toBeInTheDocument();
  });

  it("non-admin rows carry no pin/edit/delete affordances", () => {
    const board = makeBoard([makeDefinition({ id: 1, name: "Sprint", show_on_card: true })]);
    render(<BoardSettingsFieldsTab board={board} isAdmin={false} onFieldsUpdated={vi.fn()} />);
    expect(screen.queryByRole("button", { name: /Pinned, unpin/ })).not.toBeInTheDocument();
    expect(screen.getByText("Pinned")).toBeInTheDocument(); // static tag, not a control
  });

  it("creating a field validates a blank name and makes no API call", async () => {
    const user = userEvent.setup();
    render(<BoardSettingsFieldsTab board={makeBoard()} isAdmin onFieldsUpdated={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "+ Add field" }));
    await user.click(screen.getByRole("button", { name: "Save field" }));
    expect(await screen.findByText("Name is required.")).toBeInTheDocument();
    expect(boardsApi.createCustomFieldDefinition).not.toHaveBeenCalled();
  });

  it("styles the hint placeholder with the theme token (#3585)", async () => {
    const user = userEvent.setup();
    render(<BoardSettingsFieldsTab board={makeBoard()} isAdmin onFieldsUpdated={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "+ Add field" }));
    expect(screen.getByPlaceholderText("Shown as hint text")).toHaveClass("placeholder-fg-muted");
  });

  it("names each choice's remove button (#1737)", async () => {
    const user = userEvent.setup();
    render(<BoardSettingsFieldsTab board={makeBoard()} isAdmin onFieldsUpdated={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "+ Add field" }));
    await user.click(screen.getByRole("button", { name: /Dropdown/ }));
    await user.click(screen.getByRole("button", { name: "+ Add choice" }));
    const remove = screen.getByRole("button", { name: "Remove choice 1" });
    expect(remove).toHaveAttribute("type", "button");
    await user.type(screen.getAllByRole("textbox").at(-1)!, "Alpha");
    expect(screen.getByRole("button", { name: "Remove choice Alpha" })).toBe(remove);
  });

  it("each choice row has a named, ringed drag-handle button with a keyboard pick-up (#2190)", async () => {
    const user = userEvent.setup();
    render(<BoardSettingsFieldsTab board={makeBoard()} isAdmin onFieldsUpdated={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "+ Add field" }));
    await user.click(screen.getByRole("button", { name: /Dropdown/ }));
    await user.click(screen.getByRole("button", { name: "+ Add choice" }));
    await user.click(screen.getByRole("button", { name: "+ Add choice" }));
    const handle = screen.getByRole("button", { name: "Drag to reorder choice 1" });
    expect(handle.tagName).toBe("BUTTON");
    expect(handle).toHaveAttribute("type", "button");
    expect(handle).toHaveAttribute("aria-roledescription", "sortable");
    expect(handle).not.toHaveAttribute("draggable");
    expect(handle).toHaveClass("focus:ring-2", "focus:ring-primary-emphasis");
    // Named by the choice text once typed, like the Remove button.
    await user.type(screen.getAllByRole("textbox").at(-2)!, "Alpha");
    expect(screen.getByRole("button", { name: "Drag to reorder choice Alpha" })).toBe(handle);
    // A tab stop the KeyboardSensor picks up, announced by choice name, not by id.
    handle.focus();
    await user.keyboard(" ");
    expect(await screen.findByText("Picked up choice Alpha, at position 1 of 2.")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(await screen.findByText(/Reorder canceled\. Choice Alpha returned to position 1 of 2\./)).toBeInTheDocument();
  });

  it("a dropdown field requires at least one choice before it can be saved", async () => {
    const user = userEvent.setup();
    render(<BoardSettingsFieldsTab board={makeBoard()} isAdmin onFieldsUpdated={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "+ Add field" }));
    await user.type(screen.getByPlaceholderText("e.g. Sprint"), "Stage");
    await user.click(screen.getByRole("button", { name: /Dropdown/ }));
    await user.click(screen.getByRole("button", { name: "Save field" }));
    expect(await screen.findByText("A dropdown field needs at least one choice.")).toBeInTheDocument();
    expect(boardsApi.createCustomFieldDefinition).not.toHaveBeenCalled();
  });

  it("creates a field and calls onFieldsUpdated with the new definition", async () => {
    const user = userEvent.setup();
    const created = makeDefinition({ id: 9, name: "Region", field_type: "text" });
    vi.mocked(boardsApi.createCustomFieldDefinition).mockResolvedValue(created);
    const onFieldsUpdated = vi.fn();

    render(<BoardSettingsFieldsTab board={makeBoard()} isAdmin onFieldsUpdated={onFieldsUpdated} />);
    await user.click(screen.getByRole("button", { name: "+ Add field" }));
    await user.type(screen.getByPlaceholderText("e.g. Sprint"), "Region");
    await user.click(screen.getByRole("button", { name: "Save field" }));

    await waitFor(() => {
      expect(boardsApi.createCustomFieldDefinition).toHaveBeenCalledWith(1, {
        name: "Region",
        field_type: "text",
        choices: undefined,
        help_text: undefined,
      });
    });
    await waitFor(() => expect(onFieldsUpdated).toHaveBeenCalledWith([created]));
  });

  it("rejects a duplicate field name (case-insensitive) without calling the API", async () => {
    const user = userEvent.setup();
    const board = makeBoard([makeDefinition({ id: 1, name: "Sprint" })]);
    render(<BoardSettingsFieldsTab board={board} isAdmin onFieldsUpdated={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "+ Add field" }));
    await user.type(screen.getByPlaceholderText("e.g. Sprint"), "sprint");
    await user.click(screen.getByRole("button", { name: "Save field" }));
    expect(await screen.findByText("A field with this name already exists.")).toBeInTheDocument();
    expect(boardsApi.createCustomFieldDefinition).not.toHaveBeenCalled();
  });

  it("pins a field directly when under the pin cap", async () => {
    const user = userEvent.setup();
    const board = makeBoard([makeDefinition({ id: 1, name: "Sprint", show_on_card: false })]);
    const pinned = { ...board.custom_field_definitions[0], show_on_card: true };
    vi.mocked(boardsApi.updateCustomFieldDefinition).mockResolvedValue(pinned);
    const onFieldsUpdated = vi.fn();

    render(<BoardSettingsFieldsTab board={board} isAdmin onFieldsUpdated={onFieldsUpdated} />);
    await user.click(screen.getByRole("button", { name: /Pin Sprint/ }));

    await waitFor(() => {
      expect(boardsApi.updateCustomFieldDefinition).toHaveBeenCalledWith(1, 1, { show_on_card: true });
    });
    await waitFor(() => expect(onFieldsUpdated).toHaveBeenCalledWith([pinned]));
  });

  it.each([
    ["both saved", true, [true, true]],
    ["the first refused and the re-read failed", false, [false, true]],
  ])("keeps two fields' pins when replies land in reverse, %s (#3524)", async (_name, firstOk, pins) => {
    const defs = [makeDefinition({ id: 1, name: "Sprint" }), makeDefinition({ id: 2, name: "Cost", position: 1 })];
    const land: (() => void)[] = [];
    vi.mocked(boardsApi.updateCustomFieldDefinition).mockImplementation((_b, id) => new Promise((resolve, reject) => {
      land.push(() => (id === 1 && !firstOk ? reject(new Error("400")) : resolve({ ...defs[id - 1], show_on_card: true })));
    }));
    vi.mocked(boardsApi.listCustomFieldDefinitions).mockRejectedValue(new Error("offline"));
    const onFieldsUpdated = vi.fn();
    render(<BoardSettingsFieldsTab board={makeBoard(defs)} isAdmin onFieldsUpdated={onFieldsUpdated} />);
    fireEvent.click(screen.getByRole("button", { name: "Pin Sprint to card face" }));
    fireEvent.click(screen.getByRole("button", { name: "Pin Cost to card face" }));
    await act(async () => land[1]());
    await act(async () => land[0]());
    expect(screen.queryByRole("button", { name: /unpin Sprint/ }) !== null).toBe(pins[0]);
    expect(screen.getByRole("button", { name: /unpin Cost/ })).toBeInTheDocument();
    expect(onFieldsUpdated.mock.lastCall?.[0].map((f: CustomFieldDefinition) => f.show_on_card)).toEqual(pins);
  });

  it("ignores a second pin click until the first is saved, so the two cannot land in reverse (#3524)", async () => {
    const def = makeDefinition({ id: 1, name: "Sprint", show_on_card: false });
    let land: () => void = () => {};
    vi.mocked(boardsApi.updateCustomFieldDefinition).mockClear();
    vi.mocked(boardsApi.updateCustomFieldDefinition).mockReturnValue(new Promise((resolve) => { land = () => resolve({ ...def, show_on_card: true }); }));
    render(<BoardSettingsFieldsTab board={makeBoard([def])} isAdmin onFieldsUpdated={vi.fn()} />);
    const pin = () => screen.getByRole("button", { name: /(Pin|unpin) Sprint/ });
    fireEvent.click(pin());
    fireEvent.click(pin());
    expect(boardsApi.updateCustomFieldDefinition).toHaveBeenCalledTimes(1);
    await act(async () => land());
    fireEvent.click(pin());
    expect(boardsApi.updateCustomFieldDefinition).toHaveBeenLastCalledWith(1, 1, { show_on_card: false });
  });

  it("shows the swap prompt instead of pinning directly when already at the 2-field cap", async () => {
    const user = userEvent.setup();
    const board = makeBoard([
      makeDefinition({ id: 1, name: "Sprint", show_on_card: true }),
      makeDefinition({ id: 2, name: "Status", show_on_card: true }),
      makeDefinition({ id: 3, name: "Cost", show_on_card: false }),
    ]);
    render(<BoardSettingsFieldsTab board={board} isAdmin onFieldsUpdated={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: /Pin Cost/ }));

    expect(screen.getByText("The card face holds 2 fields.")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /Replace/ })).toHaveLength(2);
    expect(boardsApi.updateCustomFieldDefinition).not.toHaveBeenCalled();
  });

  it("swapping replaces one pinned field with the newly chosen one", async () => {
    const user = userEvent.setup();
    const board = makeBoard([
      makeDefinition({ id: 1, name: "Sprint", show_on_card: true }),
      makeDefinition({ id: 2, name: "Status", show_on_card: true }),
      makeDefinition({ id: 3, name: "Cost", show_on_card: false }),
    ]);
    vi.mocked(boardsApi.updateCustomFieldDefinition).mockImplementation((_boardId, fieldId, data) =>
      Promise.resolve({ ...board.custom_field_definitions.find((f) => f.id === fieldId)!, ...data })
    );
    const onFieldsUpdated = vi.fn();

    render(<BoardSettingsFieldsTab board={board} isAdmin onFieldsUpdated={onFieldsUpdated} />);
    await user.click(screen.getByRole("button", { name: /Pin Cost/ }));
    const replaceButtons = screen.getAllByRole("button", { name: /Replace/ });
    await user.click(replaceButtons[0]); // replaces Sprint (listed first)

    await waitFor(() => {
      expect(boardsApi.updateCustomFieldDefinition).toHaveBeenCalledWith(1, 1, { show_on_card: false });
      expect(boardsApi.updateCustomFieldDefinition).toHaveBeenCalledWith(1, 3, { show_on_card: true });
    });
  });

  describe("swap ordering and failure (#2193)", () => {
    const defs = () => [
      makeDefinition({ id: 1, name: "Sprint", show_on_card: true }),
      makeDefinition({ id: 2, name: "Status", show_on_card: true }),
      makeDefinition({ id: 3, name: "Cost", show_on_card: false }),
    ];

    it("sends the unpin and waits for it to resolve before sending the pin", async () => {
      const user = userEvent.setup();
      const d = defs();
      let resolveUnpin!: (v: CustomFieldDefinition) => void;
      vi.mocked(boardsApi.updateCustomFieldDefinition)
        .mockImplementationOnce(() => new Promise((r) => { resolveUnpin = r; }))
        .mockImplementationOnce(() => Promise.resolve({ ...d[2], show_on_card: true }));
      render(<BoardSettingsFieldsTab board={makeBoard(d)} isAdmin onFieldsUpdated={vi.fn()} />);
      await user.click(screen.getByRole("button", { name: /Pin Cost/ }));
      await user.click(screen.getAllByRole("button", { name: /Replace/ })[0]);

      await waitFor(() => expect(boardsApi.updateCustomFieldDefinition).toHaveBeenCalledTimes(1));
      expect(boardsApi.updateCustomFieldDefinition).toHaveBeenLastCalledWith(1, 1, { show_on_card: false });
      resolveUnpin({ ...d[0], show_on_card: false });
      await waitFor(() => expect(boardsApi.updateCustomFieldDefinition).toHaveBeenCalledTimes(2));
      expect(boardsApi.updateCustomFieldDefinition).toHaveBeenLastCalledWith(1, 3, { show_on_card: true });
    });

    it("re-syncs from the server and shows an error when the pin fails after the unpin succeeded", async () => {
      const user = userEvent.setup();
      const d = defs();
      const serverState = [{ ...d[0], show_on_card: false }, d[1], d[2]];
      vi.mocked(boardsApi.updateCustomFieldDefinition)
        .mockResolvedValueOnce(serverState[0])
        .mockRejectedValueOnce(new Error("400"));
      vi.mocked(boardsApi.listCustomFieldDefinitions).mockResolvedValue(serverState);
      const onFieldsUpdated = vi.fn();
      render(<BoardSettingsFieldsTab board={makeBoard(d)} isAdmin onFieldsUpdated={onFieldsUpdated} />);
      await user.click(screen.getByRole("button", { name: /Pin Cost/ }));
      await user.click(screen.getAllByRole("button", { name: /Replace/ })[0]);

      await waitFor(() => expect(filledAlert()).toHaveTextContent(/Couldn't finish replacing the pinned field/));
      expect(boardsApi.listCustomFieldDefinitions).toHaveBeenCalledWith(1);
      expect(onFieldsUpdated).toHaveBeenCalledWith(serverState);
      expect(screen.getByRole("button", { name: /Pin Sprint/ })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Pin Cost/ })).toBeInTheDocument();
    });

    it("keeps only the confirmed unpin when the re-sync itself fails", async () => {
      const user = userEvent.setup();
      const d = defs();
      const unpinned = { ...d[0], show_on_card: false };
      vi.mocked(boardsApi.updateCustomFieldDefinition)
        .mockResolvedValueOnce(unpinned)
        .mockRejectedValueOnce(new Error("400"));
      vi.mocked(boardsApi.listCustomFieldDefinitions).mockRejectedValue(new Error("offline"));
      const onFieldsUpdated = vi.fn();
      render(<BoardSettingsFieldsTab board={makeBoard(d)} isAdmin onFieldsUpdated={onFieldsUpdated} />);
      await user.click(screen.getByRole("button", { name: /Pin Cost/ }));
      await user.click(screen.getAllByRole("button", { name: /Replace/ })[0]);

      expect(await findFilledAlert()).toBeInTheDocument();
      await waitFor(() => expect(onFieldsUpdated).toHaveBeenCalledTimes(1));
      expect(onFieldsUpdated).toHaveBeenCalledWith([unpinned, d[1], d[2]]);
    });

    it("never sends the pin and shows an alert when the unpin itself fails", async () => {
      const user = userEvent.setup();
      const d = defs();
      vi.mocked(boardsApi.updateCustomFieldDefinition).mockRejectedValueOnce(new Error("500"));
      vi.mocked(boardsApi.listCustomFieldDefinitions).mockResolvedValue(d);
      render(<BoardSettingsFieldsTab board={makeBoard(d)} isAdmin onFieldsUpdated={vi.fn()} />);
      await user.click(screen.getByRole("button", { name: /Pin Cost/ }));
      await user.click(screen.getAllByRole("button", { name: /Replace/ })[0]);

      expect(await findFilledAlert()).toBeInTheDocument();
      expect(boardsApi.updateCustomFieldDefinition).toHaveBeenCalledTimes(1);
      expect(boardsApi.updateCustomFieldDefinition).toHaveBeenCalledWith(1, 1, { show_on_card: false });
    });
  });

  describe("refused pins on the other paths (#2193)", () => {
    it("the row Pin button shows an alert and re-syncs when the server refuses", async () => {
      const user = userEvent.setup();
      const d = [makeDefinition({ id: 1, name: "Sprint" }), makeDefinition({ id: 2, name: "Cost", position: 1 })];
      vi.mocked(boardsApi.updateCustomFieldDefinition).mockRejectedValue(new Error("400"));
      vi.mocked(boardsApi.listCustomFieldDefinitions).mockResolvedValue(d);
      render(<BoardSettingsFieldsTab board={makeBoard(d)} isAdmin onFieldsUpdated={vi.fn()} />);
      await user.click(screen.getByRole("button", { name: /Pin Sprint/ }));

      await waitFor(() => expect(filledAlert()).toHaveTextContent(/Couldn't change that pin/));
      expect(boardsApi.listCustomFieldDefinitions).toHaveBeenCalledWith(1);
      expect(screen.getByRole("button", { name: /Pin Sprint/ })).toBeInTheDocument();
    });

    it("a created field stays in the list, is not re-created, and an alert shows when its follow-up pin is refused", async () => {
      const user = userEvent.setup();
      const defs = [makeDefinition({ id: 1, name: "Sprint", show_on_card: true })];
      const created = makeDefinition({ id: 9, name: "Region", position: 1 });
      vi.mocked(boardsApi.createCustomFieldDefinition).mockResolvedValue(created);
      vi.mocked(boardsApi.updateCustomFieldDefinition).mockRejectedValue(new Error("400"));
      vi.mocked(boardsApi.listCustomFieldDefinitions).mockResolvedValue([...defs, created]);
      const onFieldsUpdated = vi.fn();
      render(<BoardSettingsFieldsTab board={makeBoard(defs)} isAdmin onFieldsUpdated={onFieldsUpdated} />);

      await user.click(screen.getByRole("button", { name: "+ Add field" }));
      await user.type(screen.getByPlaceholderText("e.g. Sprint"), "Region");
      await user.click(screen.getByRole("switch", { name: "Pin to card face" }));
      await user.click(screen.getByRole("button", { name: "Save field" }));

      await waitFor(() => expect(filledAlert()).toHaveTextContent(/Couldn't change that pin/));
      expect(boardsApi.listCustomFieldDefinitions).toHaveBeenCalledWith(1);
      expect(onFieldsUpdated).toHaveBeenLastCalledWith([...defs, created]);
      expect(screen.getByRole("button", { name: /Pin Region/ })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Save field" })).not.toBeInTheDocument();
      expect(boardsApi.createCustomFieldDefinition).toHaveBeenCalledTimes(1);
    });
  });

  // #2193: the field editor's "Pin to card face" toggle was only read on
  // create. Saving an existing field dropped it, so the editor could neither
  // unpin, re-pin nor pin a different field, and at the cap the editor's
  // "you'll pick a swap" promise was never kept.
  describe("the editor's pin toggle (#2193)", () => {
    const echo = (defs: CustomFieldDefinition[]) =>
      vi.mocked(boardsApi.updateCustomFieldDefinition).mockImplementation((_boardId, fieldId, data) =>
        // Undefined keys (e.g. `choices` on a text field) are not sent, so not echoed.
        Promise.resolve({
          ...defs.find((f) => f.id === fieldId)!,
          ...Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined)),
        } as CustomFieldDefinition)
      );

    it("unpins an existing pinned field, then re-pins it, from the editor", async () => {
      const user = userEvent.setup();
      const defs = [
        makeDefinition({ id: 1, name: "Sprint", show_on_card: true }),
        makeDefinition({ id: 2, name: "Status", show_on_card: true }),
      ];
      echo(defs);
      const onFieldsUpdated = vi.fn();
      render(<BoardSettingsFieldsTab board={makeBoard(defs)} isAdmin onFieldsUpdated={onFieldsUpdated} />);

      await user.click(screen.getByTitle("Edit Sprint"));
      await user.click(screen.getByRole("switch", { name: "Pin to card face" }));
      await user.click(screen.getByRole("button", { name: "Save field" }));
      await waitFor(() => expect(boardsApi.updateCustomFieldDefinition).toHaveBeenCalledWith(
        1, 1, expect.objectContaining({ show_on_card: false }),
      ));
      await waitFor(() => expect(screen.getByRole("button", { name: "Pin Sprint to card face" })).toBeInTheDocument());

      vi.mocked(boardsApi.updateCustomFieldDefinition).mockClear();
      echo([{ ...defs[0], show_on_card: false }, defs[1]]);
      await user.click(screen.getByTitle("Edit Sprint"));
      await user.click(screen.getByRole("switch", { name: "Pin to card face" }));
      await user.click(screen.getByRole("button", { name: "Save field" }));
      await waitFor(() => expect(boardsApi.updateCustomFieldDefinition).toHaveBeenCalledWith(
        1, 1, expect.objectContaining({ show_on_card: true }),
      ));
      expect(await screen.findByRole("button", { name: "Pinned, unpin Sprint from card face" })).toBeInTheDocument();
    });

    it("pins a different field from the editor when under the cap", async () => {
      const user = userEvent.setup();
      const defs = [
        makeDefinition({ id: 1, name: "Sprint", show_on_card: true }),
        makeDefinition({ id: 2, name: "Cost", show_on_card: false }),
      ];
      echo(defs);
      render(<BoardSettingsFieldsTab board={makeBoard(defs)} isAdmin onFieldsUpdated={vi.fn()} />);

      await user.click(screen.getByTitle("Edit Cost"));
      await user.click(screen.getByRole("switch", { name: "Pin to card face" }));
      await user.click(screen.getByRole("button", { name: "Save field" }));
      await waitFor(() => expect(boardsApi.updateCustomFieldDefinition).toHaveBeenCalledWith(
        1, 2, expect.objectContaining({ show_on_card: true }),
      ));
      expect(await screen.findByRole("button", { name: "Pinned, unpin Cost from card face" })).toBeInTheDocument();
    });

    it("leaves the pin alone when the toggle was not touched", async () => {
      const user = userEvent.setup();
      const defs = [makeDefinition({ id: 1, name: "Sprint", show_on_card: true })];
      echo(defs);
      render(<BoardSettingsFieldsTab board={makeBoard(defs)} isAdmin onFieldsUpdated={vi.fn()} />);

      await user.click(screen.getByTitle("Edit Sprint"));
      await user.click(screen.getByRole("button", { name: "Save field" }));
      await waitFor(() => expect(boardsApi.updateCustomFieldDefinition).toHaveBeenCalled());
      expect(vi.mocked(boardsApi.updateCustomFieldDefinition).mock.calls[0][2]).not.toHaveProperty("show_on_card");
    });

    it("at the cap, saves the field without the pin and opens the swap prompt for it", async () => {
      const user = userEvent.setup();
      const defs = [
        makeDefinition({ id: 1, name: "Sprint", show_on_card: true }),
        makeDefinition({ id: 2, name: "Status", show_on_card: true }),
        makeDefinition({ id: 3, name: "Cost", show_on_card: false }),
      ];
      echo(defs);
      render(<BoardSettingsFieldsTab board={makeBoard(defs)} isAdmin onFieldsUpdated={vi.fn()} />);

      await user.click(screen.getByTitle("Edit Cost"));
      expect(screen.getByText(/you'll pick a swap/)).toBeInTheDocument();
      await user.click(screen.getByRole("switch", { name: "Pin to card face" }));
      await user.click(screen.getByRole("button", { name: "Save field" }));

      expect(await screen.findByText("The card face holds 2 fields.")).toBeInTheDocument();
      expect(vi.mocked(boardsApi.updateCustomFieldDefinition).mock.calls[0][2]).not.toHaveProperty("show_on_card");
      await user.click(screen.getAllByRole("button", { name: /Replace/ })[0]);
      await waitFor(() => {
        expect(boardsApi.updateCustomFieldDefinition).toHaveBeenCalledWith(1, 1, { show_on_card: false });
        expect(boardsApi.updateCustomFieldDefinition).toHaveBeenCalledWith(1, 3, { show_on_card: true });
      });
    });

    it("under the cap, a new field with the toggle on is pinned with a PATCH after the create", async () => {
      const user = userEvent.setup();
      const defs = [makeDefinition({ id: 1, name: "Sprint", show_on_card: true })];
      const created = makeDefinition({ id: 9, name: "Region", position: 1, show_on_card: false });
      const pinned = { ...created, show_on_card: true };
      vi.mocked(boardsApi.createCustomFieldDefinition).mockResolvedValue(created);
      vi.mocked(boardsApi.updateCustomFieldDefinition).mockResolvedValue(pinned);
      const onFieldsUpdated = vi.fn();
      render(<BoardSettingsFieldsTab board={makeBoard(defs)} isAdmin onFieldsUpdated={onFieldsUpdated} />);

      await user.click(screen.getByRole("button", { name: "+ Add field" }));
      await user.type(screen.getByPlaceholderText("e.g. Sprint"), "Region");
      await user.click(screen.getByRole("switch", { name: "Pin to card face" }));
      await user.click(screen.getByRole("button", { name: "Save field" }));

      await waitFor(() => expect(boardsApi.updateCustomFieldDefinition).toHaveBeenCalledWith(1, 9, { show_on_card: true }));
      await waitFor(() => expect(onFieldsUpdated).toHaveBeenCalledWith([...defs, pinned]));
      expect(screen.queryByText("The card face holds 2 fields.")).not.toBeInTheDocument();
    });

    it("at the cap, a new field asking to be pinned opens the swap prompt instead of a refused pin", async () => {
      const user = userEvent.setup();
      const defs = [
        makeDefinition({ id: 1, name: "Sprint", show_on_card: true }),
        makeDefinition({ id: 2, name: "Status", show_on_card: true }),
      ];
      const created = makeDefinition({ id: 9, name: "Region", position: 2, show_on_card: false });
      vi.mocked(boardsApi.createCustomFieldDefinition).mockResolvedValue(created);
      const onFieldsUpdated = vi.fn();
      render(<BoardSettingsFieldsTab board={makeBoard(defs)} isAdmin onFieldsUpdated={onFieldsUpdated} />);

      await user.click(screen.getByRole("button", { name: "+ Add field" }));
      await user.type(screen.getByPlaceholderText("e.g. Sprint"), "Region");
      await user.click(screen.getByRole("switch", { name: "Pin to card face" }));
      await user.click(screen.getByRole("button", { name: "Save field" }));

      await waitFor(() => expect(onFieldsUpdated).toHaveBeenCalledWith([...defs, created]));
      expect(boardsApi.updateCustomFieldDefinition).not.toHaveBeenCalled();
      expect(await screen.findByText("The card face holds 2 fields.")).toBeInTheDocument();
      expect(screen.queryByText(/Couldn't save this field/)).not.toBeInTheDocument();
    });
  });

  it("deletion requires typing the exact field name before Delete is enabled", async () => {
    const user = userEvent.setup();
    const board = makeBoard([makeDefinition({ id: 1, name: "Sprint" })]);
    render(<BoardSettingsFieldsTab board={board} isAdmin onFieldsUpdated={vi.fn()} />);

    await user.click(screen.getByTitle("Delete Sprint"));
    const dialog = await screen.findByRole("dialog", { name: "Delete field?" });
    const deleteButton = within(dialog).getByRole("button", { name: "Delete" });
    expect(deleteButton).toBeDisabled();

    await user.type(within(dialog).getByLabelText(/Type/), "Sprint");
    expect(deleteButton).toBeEnabled();
  });

  it("the delete dialog names dimension plans for a dropdown only (#3488)", async () => {
    const user = userEvent.setup();
    // Not a dimension now: it may still hold plans hidden when Dimension was turned off.
    const board = makeBoard([
      makeDefinition({ id: 1, name: "Security", field_type: "dropdown", choices: ["Pending"] }),
      makeDefinition({ id: 2, name: "Notes", field_type: "text" }),
    ]);
    render(<BoardSettingsFieldsTab board={board} isAdmin onFieldsUpdated={vi.fn()} />);
    const textFor = async (name: string) => {
      await user.click(screen.getByTitle(`Delete ${name}`));
      const dialog = await screen.findByRole("dialog", { name: "Delete field?" });
      const text = dialog.textContent;
      await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
      return text;
    };
    expect(await textFor("Security")).toContain("This removes the field and any values and check plans stored on cards for it.");
    expect(await textFor("Notes")).toContain("This removes the field and any values stored on cards for it.");
  });

  it("confirming deletion calls deleteCustomFieldDefinition and updates the list", async () => {
    const user = userEvent.setup();
    // deleteCustomFieldDefinition resolves to an AxiosResponse the component
    // never reads — the default vi.fn() (implicitly resolving `undefined`
    // when awaited) is enough here, no explicit mockResolvedValue needed.
    const board = makeBoard([makeDefinition({ id: 1, name: "Sprint" })]);
    const onFieldsUpdated = vi.fn();

    render(<BoardSettingsFieldsTab board={board} isAdmin onFieldsUpdated={onFieldsUpdated} />);
    await user.click(screen.getByTitle("Delete Sprint"));
    const dialog = await screen.findByRole("dialog", { name: "Delete field?" });
    await user.type(within(dialog).getByLabelText(/Type/), "Sprint");
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(boardsApi.deleteCustomFieldDefinition).toHaveBeenCalledWith(1, 1));
    await waitFor(() => expect(onFieldsUpdated).toHaveBeenCalledWith([]));
  });

  describe("focus after deleting a field (#2204)", () => {
    const deleteVia = async (user: ReturnType<typeof userEvent.setup>, opener: HTMLElement) => {
      await user.click(opener);
      const dialog = await screen.findByRole("dialog", { name: "Delete field?" });
      await user.type(within(dialog).getByLabelText(/Type/), "Sprint");
      await user.click(within(dialog).getByRole("button", { name: "Delete" }));
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "Delete field?" })).not.toBeInTheDocument());
    };
    const fields = () => [makeDefinition({ id: 1, name: "Sprint" }), makeDefinition({ id: 2, name: "Budget" })];

    it("row ✕: focus moves to + Add field, not <body>", async () => {
      const user = userEvent.setup();
      render(<BoardSettingsFieldsTab board={makeBoard(fields())} isAdmin onFieldsUpdated={vi.fn()} />);
      await deleteVia(user, screen.getByTitle("Delete Sprint"));
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "+ Add field" }));
    });

    it("row ✕ on the last field: focus moves to the empty state's + Add field", async () => {
      const user = userEvent.setup();
      render(<BoardSettingsFieldsTab board={makeBoard([makeDefinition({ id: 1, name: "Sprint" })])} isAdmin onFieldsUpdated={vi.fn()} />);
      await deleteVia(user, screen.getByTitle("Delete Sprint"));
      expect(screen.getByText("No custom fields yet")).toBeInTheDocument();
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "+ Add field" }));
    });

    it("Delete field in the editor: focus moves to + Add field once the editor closes", async () => {
      const user = userEvent.setup();
      render(<BoardSettingsFieldsTab board={makeBoard(fields())} isAdmin onFieldsUpdated={vi.fn()} />);
      await user.click(screen.getByTitle("Edit Sprint"));
      await deleteVia(user, screen.getByRole("button", { name: "Delete field" }));
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "+ Add field" }));
    });

    it("at the field cap no Add field button is enabled: focus falls back to the tab heading", async () => {
      const user = userEvent.setup();
      const many = Array.from({ length: 31 }, (_, i) => makeDefinition({ id: i + 1, name: `F${i}` }));
      render(<BoardSettingsFieldsTab board={makeBoard(many)} isAdmin onFieldsUpdated={vi.fn()} />);
      const dialogOpener = screen.getByTitle("Delete F0");
      await user.click(dialogOpener);
      const dialog = await screen.findByRole("dialog", { name: "Delete field?" });
      await user.type(within(dialog).getByLabelText(/Type/), "F0");
      await user.click(within(dialog).getByRole("button", { name: "Delete" }));
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "Delete field?" })).not.toBeInTheDocument());
      const heading = screen.getByText("Custom fields");
      expect(heading).toHaveAttribute("tabindex", "-1");
      expect(document.activeElement).toBe(heading);
    });

    it("canceling returns focus to the row ✕ that opened it (the fallback is unused)", async () => {
      const user = userEvent.setup();
      render(<BoardSettingsFieldsTab board={makeBoard(fields())} isAdmin onFieldsUpdated={vi.fn()} />);
      const opener = screen.getByTitle("Delete Sprint");
      await user.click(opener);
      const dialog = await screen.findByRole("dialog", { name: "Delete field?" });
      await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
      expect(document.activeElement).toBe(opener);
    });
  });

  describe("type lock reason and Delete in the editor (#2194)", () => {
    const LOCK_RE = /The type can't be changed because cards already have values/;

    it("explains the lock when the server rejects a type change", async () => {
      const user = userEvent.setup();
      vi.mocked(boardsApi.updateCustomFieldDefinition).mockRejectedValue({ response: { data: { field_type: ["locked"] } } });
      render(<BoardSettingsFieldsTab board={makeBoard([makeDefinition()])} isAdmin onFieldsUpdated={vi.fn()} />);
      await user.click(screen.getByTitle("Edit Sprint"));
      expect(screen.queryByText(LOCK_RE)).not.toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: /# Number/ }));
      await waitFor(() => expect(announced()).toMatch(/^If cards already have values for this field, the save will be refused\./));
      expectNoLiveRegionAncestor(screen.getByText(/^If cards already have values/));
      await user.click(screen.getByRole("button", { name: "Change type" }));
      await user.click(screen.getByRole("button", { name: "Save field" }));
      const reason = await screen.findByText(LOCK_RE);
      expect(reason).toHaveTextContent("add a new field of that type, then delete this one");
      expect(reason).toHaveTextContent("permanently deletes all of its values");
      expect(reason).toHaveTextContent("can't be recovered");
    });

    it("keeps the generic message for other save failures", async () => {
      const user = userEvent.setup();
      vi.mocked(boardsApi.updateCustomFieldDefinition).mockRejectedValue(new Error("boom"));
      render(<BoardSettingsFieldsTab board={makeBoard([makeDefinition()])} isAdmin onFieldsUpdated={vi.fn()} />);
      await user.click(screen.getByTitle("Edit Sprint"));
      await user.click(screen.getByRole("button", { name: "Save field" }));
      expect(await screen.findByText("Couldn't save this field. Check the values and try again.")).toBeInTheDocument();
      expect(screen.queryByText(LOCK_RE)).not.toBeInTheDocument();
    });

    it("offers Delete field only when editing an existing field", async () => {
      const user = userEvent.setup();
      render(<BoardSettingsFieldsTab board={makeBoard([makeDefinition()])} isAdmin onFieldsUpdated={vi.fn()} />);
      expect(screen.queryByRole("button", { name: "Delete field" })).not.toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "+ Add field" }));
      expect(screen.queryByRole("button", { name: "Delete field" })).not.toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Cancel" }));
      await user.click(screen.getByTitle("Edit Sprint"));
      expect(screen.getByRole("button", { name: "Delete field" })).toBeInTheDocument();
    });

    it("opens the existing confirmation, deletes, and closes the editor", async () => {
      const user = userEvent.setup();
      const onFieldsUpdated = vi.fn();
      render(<BoardSettingsFieldsTab board={makeBoard([makeDefinition()])} isAdmin onFieldsUpdated={onFieldsUpdated} />);
      await user.click(screen.getByTitle("Edit Sprint"));
      await user.click(screen.getByRole("button", { name: "Delete field" }));
      const dialog = await screen.findByRole("dialog", { name: "Delete field?" });
      await user.type(within(dialog).getByLabelText(/Type/), "Sprint");
      await user.click(within(dialog).getByRole("button", { name: "Delete" }));
      await waitFor(() => expect(boardsApi.deleteCustomFieldDefinition).toHaveBeenCalledWith(1, 1));
      await waitFor(() => expect(onFieldsUpdated).toHaveBeenCalledWith([]));
      expect(screen.queryByPlaceholderText("e.g. Sprint")).not.toBeInTheDocument();
      // A stale editingId would hide both the empty state and "+ Add field".
      expect(screen.getByRole("button", { name: "+ Add field" })).toBeInTheDocument();
    });

    it("disables Delete field while a save is in flight", async () => {
      const user = userEvent.setup();
      vi.mocked(boardsApi.updateCustomFieldDefinition).mockReturnValue(new Promise(() => {}));
      render(<BoardSettingsFieldsTab board={makeBoard([makeDefinition()])} isAdmin onFieldsUpdated={vi.fn()} />);
      await user.click(screen.getByTitle("Edit Sprint"));
      await user.click(screen.getByRole("button", { name: "Save field" }));
      expect(screen.getByRole("button", { name: "Delete field" })).toBeDisabled();
    });

    it("announces a save error in a polite status region", async () => {
      const user = userEvent.setup();
      vi.mocked(boardsApi.updateCustomFieldDefinition).mockRejectedValue(new Error("boom"));
      render(<BoardSettingsFieldsTab board={makeBoard([makeDefinition()])} isAdmin onFieldsUpdated={vi.fn()} />);
      await user.click(screen.getByTitle("Edit Sprint"));
      await user.click(screen.getByRole("button", { name: "Save field" }));
      const msg = "Couldn't save this field. Check the values and try again.";
      await screen.findByText(msg);
      // Other role=status regions exist (dnd live region); pick ours by text.
      const status = screen.getAllByRole("status").find((el) => el.textContent === msg);
      expect(status).toBeDefined();
      expect(status).toHaveAttribute("aria-live", "polite");
    });

    it("does not prompt when the type is changed back to the saved type", async () => {
      const user = userEvent.setup();
      render(<BoardSettingsFieldsTab board={makeBoard([makeDefinition()])} isAdmin onFieldsUpdated={vi.fn()} />);
      await user.click(screen.getByTitle("Edit Sprint"));
      await user.click(screen.getByRole("button", { name: /# Number/ }));
      await user.click(screen.getByRole("button", { name: "Change type" }));
      await user.click(screen.getByRole("button", { name: /Aa\s*Text/ }));
      expect(screen.queryByRole("button", { name: "Change type" })).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Aa\s*Text/ }).className).toContain("bg-primary/10");
      expect(screen.getByRole("button", { name: /# Number/ }).className).not.toContain("bg-primary/10");
    });

    it("keeps the editor and its edits open when the DELETE fails", async () => {
      const user = userEvent.setup();
      vi.mocked(boardsApi.deleteCustomFieldDefinition).mockRejectedValue(new Error("boom"));
      const onFieldsUpdated = vi.fn();
      render(<BoardSettingsFieldsTab board={makeBoard([makeDefinition()])} isAdmin onFieldsUpdated={onFieldsUpdated} />);
      await user.click(screen.getByTitle("Edit Sprint"));
      await user.type(screen.getByPlaceholderText("e.g. Sprint"), " 2");
      await user.click(screen.getByRole("button", { name: "Delete field" }));
      const dialog = await screen.findByRole("dialog", { name: "Delete field?" });
      await user.type(within(dialog).getByLabelText(/Type/), "Sprint");
      await user.click(within(dialog).getByRole("button", { name: "Delete" }));
      await waitFor(() => expect(boardsApi.deleteCustomFieldDefinition).toHaveBeenCalled());
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "Delete field?" })).not.toBeInTheDocument());
      expect(screen.getByPlaceholderText("e.g. Sprint")).toHaveValue("Sprint 2");
      expect(onFieldsUpdated).not.toHaveBeenCalled();
    });

    it("keeps Delete off the default focus, left of Cancel and Save, in danger styling", async () => {
      const user = userEvent.setup();
      render(<BoardSettingsFieldsTab board={makeBoard([makeDefinition()])} isAdmin onFieldsUpdated={vi.fn()} />);
      await user.click(screen.getByTitle("Edit Sprint"));
      const del = screen.getByRole("button", { name: "Delete field" });
      const cancel = screen.getByRole("button", { name: "Cancel" });
      const save = screen.getByRole("button", { name: "Save field" });
      expect(del).not.toHaveFocus();
      expect(screen.getByPlaceholderText("e.g. Sprint")).toHaveFocus();
      expect(del.compareDocumentPosition(cancel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(cancel.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(del.className).toContain("bg-danger-bg");
      expect(del.className).toContain("mr-auto");
    });
  });

  it("shows an amber warning near the 30-field cap", () => {
    const near = makeBoard(Array.from({ length: 28 }, (_, i) => makeDefinition({ id: i + 1, name: `Field ${i + 1}` })));
    render(<BoardSettingsFieldsTab board={near} isAdmin onFieldsUpdated={vi.fn()} />);
    expect(screen.getByText("2 fields left on this board.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "+ Add field" })).toBeEnabled();
  });

  it("disables Add field with an explanation at the 30-field cap", () => {
    const atCap = makeBoard(Array.from({ length: 30 }, (_, i) => makeDefinition({ id: i + 1, name: `Field ${i + 1}` })));
    render(<BoardSettingsFieldsTab board={atCap} isAdmin onFieldsUpdated={vi.fn()} />);
    expect(screen.getByRole("button", { name: "+ Add field" })).toBeDisabled();
    expect(screen.getByText(/reached its 30-field limit/)).toBeInTheDocument();
  });

  it("re-syncs from an updated board prop when no row is being edited (e.g. another admin's concurrent edit arriving via WS)", () => {
    const board = makeBoard([makeDefinition({ id: 1, name: "Sprint" })]);
    const { rerender } = render(<BoardSettingsFieldsTab board={board} isAdmin onFieldsUpdated={vi.fn()} />);
    expect(screen.getByText("Sprint")).toBeInTheDocument();

    const updatedBoard = makeBoard([
      makeDefinition({ id: 1, name: "Sprint" }),
      makeDefinition({ id: 2, name: "Added by someone else" }),
    ]);
    rerender(<BoardSettingsFieldsTab board={updatedBoard} isAdmin onFieldsUpdated={vi.fn()} />);
    expect(screen.getByText("Added by someone else")).toBeInTheDocument();
  });

  it("does not clobber an in-progress edit when the board prop updates concurrently", async () => {
    const user = userEvent.setup();
    const board = makeBoard([makeDefinition({ id: 1, name: "Sprint" })]);
    const { rerender } = render(<BoardSettingsFieldsTab board={board} isAdmin onFieldsUpdated={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: "+ Add field" }));
    await user.type(screen.getByPlaceholderText("e.g. Sprint"), "In progress");

    const updatedBoard = makeBoard([
      makeDefinition({ id: 1, name: "Sprint" }),
      makeDefinition({ id: 2, name: "Added by someone else" }),
    ]);
    rerender(<BoardSettingsFieldsTab board={updatedBoard} isAdmin onFieldsUpdated={vi.fn()} />);

    expect(screen.getByPlaceholderText("e.g. Sprint")).toHaveValue("In progress");
  });
});

describe("BoardSettingsFieldsTab — URL type (#1390)", () => {
  it("offers URL last in the type picker and creates a url field", async () => {
    const user = userEvent.setup();
    const created = makeDefinition({ id: 9, name: "Runbook", field_type: "url" });
    vi.mocked(boardsApi.createCustomFieldDefinition).mockResolvedValue(created);

    render(<BoardSettingsFieldsTab board={makeBoard()} isAdmin onFieldsUpdated={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "+ Add field" }));
    const typeButtons = ["Aa Text", "# Number", "📅 Date", "Dropdown", "☑ Checkbox", "↗ URL"].map((name) =>
      screen.getByRole("button", { name })
    );
    expect(typeButtons[typeButtons.length - 1]).toHaveTextContent("URL");
    await user.type(screen.getByPlaceholderText("e.g. Sprint"), "Runbook");
    await user.click(screen.getByRole("button", { name: "↗ URL" }));
    await user.click(screen.getByRole("button", { name: "Save field" }));

    await waitFor(() => {
      expect(boardsApi.createCustomFieldDefinition).toHaveBeenCalledWith(1, {
        name: "Runbook",
        field_type: "url",
        choices: undefined,
        help_text: undefined,
      });
    });
  });

  it("lists an existing url field with the URL label and glyph", () => {
    render(<BoardSettingsFieldsTab board={makeBoard([makeDefinition({ field_type: "url", name: "Runbook" })])} isAdmin onFieldsUpdated={vi.fn()} />);
    expect(screen.getByText("URL")).toBeInTheDocument();
    expect(screen.getByText("↗")).toBeInTheDocument();
  });
});

describe("BoardSettingsFieldsTab — multi-select type (#1391)", () => {
  it("offers Multi-select with the choices editor and helper text, and sends choices", async () => {
    const user = userEvent.setup();
    const created = makeDefinition({ id: 9, name: "Platforms", field_type: "multi_select", choices: ["web", "ios"] });
    vi.mocked(boardsApi.createCustomFieldDefinition).mockResolvedValue(created);

    render(<BoardSettingsFieldsTab board={makeBoard()} isAdmin onFieldsUpdated={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "+ Add field" }));
    await user.type(screen.getByPlaceholderText("e.g. Sprint"), "Platforms");
    await user.click(screen.getByRole("button", { name: "☰ Multi-select" }));
    expect(screen.getByText("People can pick more than one choice.")).toBeInTheDocument();
    expect(screen.getByText("Choices")).toBeInTheDocument();

    // Like a dropdown, a multi-select needs a choice before it can be saved.
    await user.click(screen.getByRole("button", { name: "Save field" }));
    expect(await screen.findByText("A multi-select field needs at least one choice.")).toBeInTheDocument();
    expect(boardsApi.createCustomFieldDefinition).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "+ Add choice" }));
    await user.click(screen.getByRole("button", { name: "+ Add choice" }));
    const [first, second] = screen.getAllByRole("textbox").filter((el) => !el.getAttribute("placeholder"));
    await user.type(first, "web");
    await user.type(second, "ios");
    await user.click(screen.getByRole("button", { name: "Save field" }));

    await waitFor(() => {
      expect(boardsApi.createCustomFieldDefinition).toHaveBeenCalledWith(1, {
        name: "Platforms",
        field_type: "multi_select",
        choices: ["web", "ios"],
        choice_colors: {},
        help_text: undefined,
      });
    });
  });

  it("lists an existing multi-select field with its label and glyph", () => {
    render(<BoardSettingsFieldsTab board={makeBoard([makeDefinition({ field_type: "multi_select", name: "Platforms", choices: ["web"] })])} isAdmin onFieldsUpdated={vi.fn()} />);
    expect(screen.getByText("Multi-select")).toBeInTheDocument();
    expect(screen.getByText("☰")).toBeInTheDocument();
  });
});

describe("BoardSettingsFieldsTab — number format (#1391)", () => {
  it("shows the Format block only for a number field, with a live preview, and sends the options", async () => {
    const user = userEvent.setup();
    const created = makeDefinition({ id: 9, name: "Budget", field_type: "number", number_prefix: "$", number_decimals: 2, number_style: "plain" as const });
    vi.mocked(boardsApi.createCustomFieldDefinition).mockResolvedValue(created);

    render(<BoardSettingsFieldsTab board={makeBoard()} isAdmin onFieldsUpdated={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "+ Add field" }));
    await user.type(screen.getByPlaceholderText("e.g. Sprint"), "Budget");
    // Text is the default type: no Format block.
    expect(screen.queryByText("Format")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "# Number" }));
    expect(screen.getByText("Format")).toBeInTheDocument();
    // All defaults: the number exactly as typed.
    expect(screen.getByText("Preview: 1234.5")).toBeInTheDocument();
    // Only the error is announced; the preview is not an alert.
    expect((filledAlerts()[0] ?? null)).not.toBeInTheDocument();
    expect(screen.getByLabelText("Prefix")).toHaveAttribute("maxLength", "10");
    expect(screen.getByLabelText("Suffix")).toHaveAttribute("maxLength", "10");

    await user.type(screen.getByLabelText("Prefix"), "$");
    await user.type(screen.getByLabelText("Decimals"), "2");
    expect(screen.getByText("Preview: $1,234.50")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Suffix"), " USD");
    expect(screen.getByText("Preview: $1,234.50 USD")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Save field" }));
    await waitFor(() => {
      expect(boardsApi.createCustomFieldDefinition).toHaveBeenCalledWith(1, {
        name: "Budget",
        field_type: "number",
        choices: undefined,
        help_text: undefined,
        number_prefix: "$",
        number_suffix: " USD",
        number_decimals: 2, number_style: "plain" as const,
        // #1122: a number field always sends its (here: off) thresholds.
        threshold_direction: "",
        threshold_warn: null,
        threshold_alert: null,
        threshold_warn_days: null,
        threshold_alert_days: null,
        threshold_low_alert: null,
        threshold_low_warn: null,
        threshold_high_warn: null,
        threshold_high_alert: null,
        threshold_warn_date: null,
        threshold_alert_date: null,
      });
    });
  });

  it("a Percent preset sends number_style with suffix % and hides the free inputs (#3017)", async () => {
    const user = userEvent.setup();
    vi.mocked(boardsApi.createCustomFieldDefinition).mockResolvedValue(makeDefinition({ id: 9, field_type: "number" }));
    render(<BoardSettingsFieldsTab board={makeBoard()} isAdmin onFieldsUpdated={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "+ Add field" }));
    await user.type(screen.getByPlaceholderText("e.g. Sprint"), "Done");
    await user.click(screen.getByRole("button", { name: "# Number" }));
    await user.click(screen.getByRole("radio", { name: "Percent" }));
    expect(screen.queryByLabelText("Prefix")).not.toBeInTheDocument();
    expect(screen.getByText("Preview: 12.5 shows as 12.5%")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save field" }));
    await waitFor(() => {
      expect(boardsApi.createCustomFieldDefinition).toHaveBeenCalledWith(1, expect.objectContaining({
        number_prefix: "", number_suffix: "%", number_decimals: null, number_style: "percent",
      }));
    });
  });

  it("sends null decimals when the Decimals input is left empty", async () => {
    const user = userEvent.setup();
    vi.mocked(boardsApi.createCustomFieldDefinition).mockResolvedValue(makeDefinition({ id: 9, field_type: "number" }));
    render(<BoardSettingsFieldsTab board={makeBoard()} isAdmin onFieldsUpdated={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "+ Add field" }));
    await user.type(screen.getByPlaceholderText("e.g. Sprint"), "Hours");
    await user.click(screen.getByRole("button", { name: "# Number" }));
    await user.type(screen.getByLabelText("Suffix"), " h");
    await user.click(screen.getByRole("button", { name: "Save field" }));
    await waitFor(() => {
      expect(boardsApi.createCustomFieldDefinition).toHaveBeenCalledWith(1, expect.objectContaining({
        number_prefix: "", number_suffix: " h", number_decimals: null, number_style: "plain" as const,
      }));
    });
  });

  it("flags decimals outside 0-10 inline and refuses to save", async () => {
    const user = userEvent.setup();
    render(<BoardSettingsFieldsTab board={makeBoard()} isAdmin onFieldsUpdated={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "+ Add field" }));
    await user.type(screen.getByPlaceholderText("e.g. Sprint"), "Budget");
    await user.click(screen.getByRole("button", { name: "# Number" }));
    await user.type(screen.getByLabelText("Decimals"), "11");
    expect(filledAlert()).toHaveTextContent("Enter 0 to 10.");
    expect(screen.getByLabelText("Decimals")).toHaveAttribute("aria-invalid", "true");
    expect(screen.queryByText(/^Preview:/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save field" }));
    expect(boardsApi.createCustomFieldDefinition).not.toHaveBeenCalled();

    await user.clear(screen.getByLabelText("Decimals"));
    await user.type(screen.getByLabelText("Decimals"), "10");
    expect(screen.queryByText("Enter 0 to 10.")).not.toBeInTheDocument();
  });

  it("Cancel on the Change type prompt returns focus to the type button (#1367)", async () => {
    const user = userEvent.setup();
    const def = makeDefinition({ id: 4, name: "Budget", field_type: "number", number_prefix: "$", number_suffix: "", number_decimals: 0, number_style: "plain" as const });
    render(<BoardSettingsFieldsTab board={makeBoard([def])} isAdmin onFieldsUpdated={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Edit Budget" }));

    await user.click(screen.getByRole("button", { name: "Aa Text" }));
    const prompt = screen.getByText(/the save will be refused/).parentElement as HTMLElement;
    await user.click(within(prompt).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText(/the save will be refused/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Aa Text" })).toHaveFocus();
  });

  it("loads an existing format, and retyping away from number hides the block and omits the options", async () => {
    const user = userEvent.setup();
    const def = makeDefinition({ id: 4, name: "Budget", field_type: "number", number_prefix: "$", number_suffix: "", number_decimals: 0, number_style: "plain" as const });
    vi.mocked(boardsApi.updateCustomFieldDefinition).mockResolvedValue({ ...def, field_type: "text", number_prefix: "", number_decimals: null, number_style: "plain" as const });
    render(<BoardSettingsFieldsTab board={makeBoard([def])} isAdmin onFieldsUpdated={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Edit Budget" }));
    expect(screen.getByLabelText("Prefix")).toHaveValue("$");
    expect(screen.getByLabelText("Decimals")).toHaveValue(0);
    expect(screen.getByText("Preview: $1,235")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Aa Text" }));
    await user.click(screen.getByRole("button", { name: "Change type" }));
    expect(screen.queryByText("Format")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save field" }));
    await waitFor(() => {
      // The server clears a stored format on a retype away from number.
      expect(boardsApi.updateCustomFieldDefinition).toHaveBeenCalledWith(1, 4, {
        name: "Budget", field_type: "text", choices: undefined, help_text: undefined,
      });
    });
  });
});

describe("BoardSettingsFieldsTab — Paste a list (#2192)", () => {
  const stage = makeDefinition({ id: 5, name: "Stage", field_type: "dropdown", choices: ["Old A", "Old B"] });
  const choiceLabels = () =>
    screen.queryAllByRole("button", { name: /^Remove choice / }).map((b) => b.getAttribute("aria-label"));

  async function openStage(user: ReturnType<typeof userEvent.setup>, { removeOriginals = true } = {}) {
    vi.mocked(boardsApi.updateCustomFieldDefinition).mockImplementation(async (_b, id, p) => ({ ...stage, id, ...p }) as CustomFieldDefinition);
    render(<BoardSettingsFieldsTab board={makeBoard([stage])} isAdmin onFieldsUpdated={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Edit Stage" }));
    if (removeOriginals) {
      await user.click(screen.getByRole("button", { name: "Remove choice Old A" }));
      await user.click(screen.getByRole("button", { name: "Remove choice Old B" }));
      expect(choiceLabels()).toEqual([]);
    }
    await user.click(screen.getByRole("button", { name: "Paste a list" }));
    await user.click(screen.getByPlaceholderText("One choice per line"));
  }

  it("Add moves the pasted choices into the list after the originals were removed, and Save sends them", async () => {
    const user = userEvent.setup();
    await openStage(user);
    await user.paste("New 1\nNew 2");
    await user.click(screen.getByRole("button", { name: "Add 2 choices" }));
    expect(choiceLabels()).toEqual(["Remove choice New 1", "Remove choice New 2"]);
    expect(screen.queryByPlaceholderText("One choice per line")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save field" }));
    await waitFor(() => expect(boardsApi.updateCustomFieldDefinition).toHaveBeenCalledWith(
      1, 5, expect.objectContaining({ choices: ["New 1", "New 2"] }),
    ));
  });

  it("Add drops duplicates within one paste, and Save sends each choice once", async () => {
    const user = userEvent.setup();
    await openStage(user);
    await user.paste("New 1\nNew 1\nNew 2");
    await user.click(screen.getByRole("button", { name: "Add 2 choices" }));
    await user.click(screen.getByRole("button", { name: "Save field" }));
    await waitFor(() => expect(boardsApi.updateCustomFieldDefinition).toHaveBeenCalledWith(
      1, 5, expect.objectContaining({ choices: ["New 1", "New 2"] }),
    ));
  });

  it("Save refuses more than 100 choices with a specific error and sends nothing", async () => {
    const user = userEvent.setup();
    await openStage(user);
    await user.paste(Array.from({ length: 101 }, (_, i) => `Opt ${i}`).join("\n"));
    await user.click(screen.getByRole("button", { name: "Save field" }));
    expect(await screen.findByText("A dropdown field may have at most 100 choices.")).toBeInTheDocument();
    expect(boardsApi.updateCustomFieldDefinition).not.toHaveBeenCalled();
  });

  it("Save with the text still in the paste box saves the pasted choices", async () => {
    const user = userEvent.setup();
    await openStage(user);
    await user.paste("New 1\r\nNew 2\rNew 3");
    await user.click(screen.getByRole("button", { name: "Save field" }));
    await waitFor(() => expect(boardsApi.updateCustomFieldDefinition).toHaveBeenCalledWith(
      1, 5, expect.objectContaining({ choices: ["New 1", "New 2", "New 3"] }),
    ));
    expect(screen.queryByText("A dropdown field needs at least one choice.")).not.toBeInTheDocument();
  });

  it("closing the paste box with text in it applies the text, and opening it changes nothing", async () => {
    const user = userEvent.setup();
    await openStage(user);
    expect(choiceLabels()).toEqual([]);
    await user.paste("New 1\nNew 2");
    await user.click(screen.getByRole("button", { name: "Paste a list" }));
    expect(screen.queryByPlaceholderText("One choice per line")).not.toBeInTheDocument();
    expect(choiceLabels()).toEqual(["Remove choice New 1", "Remove choice New 2"]);
    await user.click(screen.getByRole("button", { name: "Save field" }));
    await waitFor(() => expect(boardsApi.updateCustomFieldDefinition).toHaveBeenCalledWith(
      1, 5, expect.objectContaining({ choices: ["New 1", "New 2"] }),
    ));
  });

  it("editing another field does not carry the paste box or its text over", async () => {
    const user = userEvent.setup();
    const other = makeDefinition({ id: 6, name: "Other", field_type: "dropdown", choices: ["X"] });
    vi.mocked(boardsApi.updateCustomFieldDefinition).mockImplementation(async (_b, id, p) => ({ ...other, id, ...p }) as CustomFieldDefinition);
    render(<BoardSettingsFieldsTab board={makeBoard([stage, other])} isAdmin onFieldsUpdated={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Edit Stage" }));
    await user.click(screen.getByRole("button", { name: "Paste a list" }));
    await user.click(screen.getByPlaceholderText("One choice per line"));
    await user.paste("Leaked");
    await user.click(screen.getByRole("button", { name: "Edit Other" }));
    expect(screen.queryByPlaceholderText("One choice per line")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save field" }));
    // #3489: an untouched list is not sent at all, so nothing leaked into it.
    await waitFor(() => expect(boardsApi.updateCustomFieldDefinition).toHaveBeenCalledWith(
      1, 6, expect.objectContaining({ name: "Other", choices: undefined }),
    ));
  });

  it("a pending paste is kept in the list when Save stops on another validation error", async () => {
    const user = userEvent.setup();
    await openStage(user);
    await user.paste("New 1");
    await user.clear(screen.getByDisplayValue("Stage"));
    await user.click(screen.getByRole("button", { name: "Save field" }));
    expect(await screen.findByText("Name is required.")).toBeInTheDocument();
    expect(choiceLabels()).toEqual(["Remove choice New 1"]);
    expect(boardsApi.updateCustomFieldDefinition).not.toHaveBeenCalled();
  });

  it("splits spreadsheet cells on tabs and counts only what Add will add", async () => {
    const user = userEvent.setup();
    await openStage(user, { removeOriginals: false });
    await user.paste("Old A\tNew 1\tNew 1\n");
    await user.click(screen.getByRole("button", { name: "Add 1 choice" }));
    expect(choiceLabels()).toEqual(["Remove choice Old A", "Remove choice Old B", "Remove choice New 1"]);
  });

  it("says so instead of offering Add when every pasted choice is already listed", async () => {
    const user = userEvent.setup();
    await openStage(user, { removeOriginals: false });
    await user.paste("Old A\nOld B");
    expect(screen.queryByRole("button", { name: /^Add \d/ })).not.toBeInTheDocument();
    expect(screen.getByText("Every pasted choice is already in the list.")).toBeInTheDocument();
  });
});


describe("BoardSettingsFieldsTab — thresholds (#1122)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("offers Thresholds for number and date fields only, blocks an invalid draft, and sends the values", async () => {
    const user = userEvent.setup();
    vi.mocked(boardsApi.createCustomFieldDefinition).mockResolvedValue(makeDefinition({ id: 9, name: "Spend", field_type: "number" }));
    render(<BoardSettingsFieldsTab board={makeBoard()} isAdmin onFieldsUpdated={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "+ Add field" }));
    await user.type(screen.getByPlaceholderText("e.g. Sprint"), "Spend");
    expect(screen.queryByText("Thresholds")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "# Number" }));
    expect(screen.getByText("Thresholds")).toBeInTheDocument();
    expect(screen.getByTestId("threshold-legend")).toHaveTextContent(/warning,\s*alert, shown in bold on cards\./);
    expect(screen.getByLabelText("Warn at")).toBeDisabled();

    // A type switch starts the draft fresh.
    await user.click(screen.getByRole("radio", { name: "Below" }));
    await user.click(screen.getByRole("button", { name: "📅 Date" }));
    expect(screen.getByRole("radio", { name: "Off" })).toBeChecked();
    await user.click(screen.getByRole("button", { name: "# Number" }));

    await user.click(screen.getByRole("radio", { name: "Above" }));
    await user.click(screen.getByRole("button", { name: "Save field" }));
    expect(filledAlert()).toHaveTextContent("Enter a warning or an alert threshold.");
    expect(boardsApi.createCustomFieldDefinition).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText("Warn at"), "5000");
    await user.type(screen.getByLabelText("Alert at"), "4000");
    expect(filledAlert()).toHaveTextContent("The alert threshold must be above the warning threshold.");
    await user.clear(screen.getByLabelText("Alert at"));
    await user.type(screen.getByLabelText("Alert at"), "6000");
    expect((filledAlerts()[0] ?? null)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Save field" }));
    await waitFor(() => {
      expect(boardsApi.createCustomFieldDefinition).toHaveBeenCalledWith(1, expect.objectContaining({
        field_type: "number",
        threshold_direction: "above",
        threshold_warn: 5000,
        threshold_alert: 6000,
        threshold_warn_days: null,
        threshold_alert_days: null,
        threshold_low_alert: null,
        threshold_low_warn: null,
        threshold_high_warn: null,
        threshold_high_alert: null,
        threshold_warn_date: null,
        threshold_alert_date: null,
      }));
    });
  });

  it("loads stored date thresholds into the editor", async () => {
    const user = userEvent.setup();
    const field = makeDefinition({ id: 4, name: "Renewal", field_type: "date", threshold_direction: "below", threshold_warn_days: 14, threshold_alert_days: 0 });
    render(<BoardSettingsFieldsTab board={makeBoard([field])} isAdmin onFieldsUpdated={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Edit Renewal" }));
    expect(screen.getByRole("radio", { name: "On or before" })).toBeChecked();
    expect(screen.queryByRole("radio", { name: "Below" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Warn at (days from today)")).toHaveValue(14);
    expect(screen.getByLabelText("Alert at (days from today)")).toHaveValue(0);
    expect(screen.getByTestId("threshold-legend")).toHaveTextContent("Negative days are in the past.");
  });
});

describe("BoardSettingsFieldsTab — type lock from has_values (#2202)", () => {
  const LOCK_RE = /The type can't be changed because cards already have values/;

  async function openEditor(board: BoardFull, name = "Sprint") {
    const user = userEvent.setup();
    render(<BoardSettingsFieldsTab board={board} isAdmin onFieldsUpdated={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: `Edit ${name}` }));
    return user;
  }

  it("disables every other type and shows the reason up front when the field has values", async () => {
    await openEditor(makeBoard([makeDefinition({ has_values: true })]));
    const group = screen.getByRole("group", { name: "Field type" });
    expect(within(group).getByRole("button", { name: /Text/ })).toBeEnabled();
    for (const label of [/Number/, /Date/, /Dropdown/, /Checkbox/, /URL/, /Multi-select/]) {
      expect(within(group).getByRole("button", { name: label })).toBeDisabled();
    }
    const reason = screen.getByText(LOCK_RE);
    expect(group).toHaveAttribute("aria-describedby", reason.id);
    expect(screen.queryByRole("button", { name: "Change type" })).not.toBeInTheDocument();
  });

  it("changes the type straight away, with no prompt, when the field has no values", async () => {
    const user = await openEditor(makeBoard([makeDefinition({ has_values: false })]));
    const group = screen.getByRole("group", { name: "Field type" });
    await user.click(within(group).getByRole("button", { name: /Number/ }));
    expect(screen.queryByRole("button", { name: "Change type" })).not.toBeInTheDocument();
    expect(screen.queryByText(LOCK_RE)).not.toBeInTheDocument();
    vi.mocked(boardsApi.updateCustomFieldDefinition).mockResolvedValue(makeDefinition({ field_type: "number", has_values: false }));
    await user.click(screen.getByRole("button", { name: "Save field" }));
    await waitFor(() => expect(boardsApi.updateCustomFieldDefinition).toHaveBeenCalledWith(
      1, 1, expect.objectContaining({ field_type: "number" }),
    ));
  });

  it("locks on a value already on a card on screen, even when has_values is stale", async () => {
    const board = makeBoard([makeDefinition({ has_values: false })]);
    board.cards = [{ id: 5, custom_field_values: [{ field_definition: 1, value: "S1" }] } as unknown as BoardFull["cards"][number]];
    await openEditor(board);
    expect(within(screen.getByRole("group", { name: "Field type" })).getByRole("button", { name: /Number/ })).toBeDisabled();
    expect(screen.getByText(LOCK_RE)).toBeInTheDocument();
  });

  it("ignores a cleared (empty) value on a card", async () => {
    const board = makeBoard([makeDefinition({ has_values: false })]);
    board.cards = [{ id: 5, custom_field_values: [{ field_definition: 1, value: "" }] } as unknown as BoardFull["cards"][number]];
    await openEditor(board);
    expect(within(screen.getByRole("group", { name: "Field type" })).getByRole("button", { name: /Number/ })).toBeEnabled();
  });

  it("re-reads a stale has_values when no value is on screen, and unlocks once the last value was cleared", async () => {
    vi.mocked(boardsApi.getCustomFieldDefinition).mockResolvedValueOnce(makeDefinition({ has_values: false }));
    const board = makeBoard([makeDefinition({ has_values: true })]);
    board.cards = [{ id: 5, custom_field_values: [{ field_definition: 1, value: "" }] } as unknown as BoardFull["cards"][number]];
    await openEditor(board);
    expect(boardsApi.getCustomFieldDefinition).toHaveBeenCalledWith(1, 1);
    await waitFor(() => expect(within(screen.getByRole("group", { name: "Field type" })).getByRole("button", { name: /Number/ })).toBeEnabled());
    expect(screen.queryByText(LOCK_RE)).not.toBeInTheDocument();
  });

  it("keeps the lock when the re-read fails", async () => {
    vi.mocked(boardsApi.getCustomFieldDefinition).mockRejectedValueOnce(new Error("network"));
    await openEditor(makeBoard([makeDefinition({ has_values: true })]));
    await waitFor(() => expect(boardsApi.getCustomFieldDefinition).toHaveBeenCalledTimes(1));
    expect(within(screen.getByRole("group", { name: "Field type" })).getByRole("button", { name: /Number/ })).toBeDisabled();
    expect(screen.getByText(LOCK_RE)).toBeInTheDocument();
  });

  it("does not re-read has_values when a value on screen already backs the lock", async () => {
    const board = makeBoard([makeDefinition({ has_values: true })]);
    board.cards = [{ id: 5, custom_field_values: [{ field_definition: 1, value: "S1" }] } as unknown as BoardFull["cards"][number]];
    await openEditor(board);
    expect(boardsApi.getCustomFieldDefinition).not.toHaveBeenCalled();
  });

  it("never locks the type of a new field", async () => {
    const user = userEvent.setup();
    render(<BoardSettingsFieldsTab board={makeBoard([makeDefinition({ has_values: true })])} isAdmin onFieldsUpdated={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "+ Add field" }));
    const groups = screen.getAllByRole("group", { name: "Field type" });
    expect(within(groups[groups.length - 1]).getByRole("button", { name: /Number/ })).toBeEnabled();
    expect(screen.queryByText(LOCK_RE)).not.toBeInTheDocument();
  });
});

describe("BoardSettingsFieldsTab — track (dimension) fields (#2278)", () => {
  const track = (overrides: Partial<CustomFieldDefinition> = {}) => makeDefinition({
    id: 7, name: "Approval", field_type: "dropdown", choices: ["Pending", "Approved", "Waived"],
    is_dimension: true, choice_resolutions: { Approved: "satisfied", Waived: "not_applicable" },
    ...overrides,
  });

  it("a dimension pins from its own pool and never counts against the 2 generic pins (#1922)", async () => {
    const user = userEvent.setup();
    const def = track();
    vi.mocked(boardsApi.updateCustomFieldDefinition).mockResolvedValue({ ...def, show_on_card: true });
    render(<BoardSettingsFieldsTab board={makeBoard([def])} isAdmin onFieldsUpdated={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Pin Approval to card face" }));
    await waitFor(() => expect(boardsApi.updateCustomFieldDefinition).toHaveBeenCalledWith(1, 7, { show_on_card: true }));
    expect(screen.getByText(/0 of 2 pinned/)).toBeInTheDocument();
  });

  it("a pinned dimension can be unpinned", async () => {
    const user = userEvent.setup();
    const def = track({ show_on_card: true });
    vi.mocked(boardsApi.updateCustomFieldDefinition).mockResolvedValue({ ...def, show_on_card: false });
    render(<BoardSettingsFieldsTab board={makeBoard([makeDefinition({ id: 1, name: "Sprint", show_on_card: true }), def])} isAdmin onFieldsUpdated={vi.fn()} />);
    expect(screen.getByText(/1 of 2 pinned/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Pinned, unpin Approval from card face" }));
    await waitFor(() => expect(boardsApi.updateCustomFieldDefinition).toHaveBeenCalledWith(1, 7, { show_on_card: false }));
  });

  it("at 3 pinned dimensions the next Pin is disabled with a visible, described reason (#1922)", async () => {
    const user = userEvent.setup();
    const defs = [
      track({ id: 7, name: "Approval", show_on_card: true, position: 0 }),
      track({ id: 8, name: "Budget", show_on_card: true, position: 1 }),
      track({ id: 9, name: "Legal", show_on_card: true, position: 2 }),
      track({ id: 10, name: "Tech", position: 3 }),
    ];
    render(<BoardSettingsFieldsTab board={makeBoard(defs)} isAdmin onFieldsUpdated={vi.fn()} />);
    const pin = screen.getByRole("button", { name: "Pin Tech to card face" });
    expect(pin).toHaveAttribute("aria-disabled", "true");
    expect(pin).toHaveAttribute("aria-describedby", "dimension-pin-cap-reason");
    expect(document.getElementById("dimension-pin-cap-reason")).toHaveTextContent("Up to 3 checks can be pinned to the card. Unpin one to pin another.");
    expect(screen.getByText(/3 of 3 checks pinned to the card/)).toBeInTheDocument();
    await user.click(pin);
    expect(boardsApi.updateCustomFieldDefinition).not.toHaveBeenCalled();
  });

  it("a track in the editor has its pin switch disabled with a described reason", async () => {
    const user = userEvent.setup();
    render(<BoardSettingsFieldsTab board={makeBoard([track()])} isAdmin onFieldsUpdated={vi.fn()} />);
    await user.click(screen.getByTitle("Edit Approval"));
    const pin = screen.getByRole("switch", { name: "Pin to card face" });
    expect(pin).toHaveAttribute("aria-disabled", "true");
    expect(pin).toHaveAttribute("aria-describedby", "track-pin-reason-edit");
    expect(document.getElementById("track-pin-reason-edit")).toHaveTextContent("Save, then use Pin on this field's row");
  });

  it("an already-pinned track's editor switch is live so the pin can be cleared", async () => {
    const user = userEvent.setup();
    const def = track({ show_on_card: true });
    vi.mocked(boardsApi.updateCustomFieldDefinition).mockResolvedValue({ ...def, show_on_card: false });
    render(<BoardSettingsFieldsTab board={makeBoard([def])} isAdmin onFieldsUpdated={vi.fn()} />);
    await user.click(screen.getByTitle("Edit Approval"));
    const pin = screen.getByRole("switch", { name: "Pin to card face" });
    expect(pin).not.toHaveAttribute("aria-disabled", "true");
    expect(pin).toBeChecked();
    await user.click(pin);
    await user.click(screen.getByRole("button", { name: "Save field" }));
    await waitFor(() => expect(boardsApi.updateCustomFieldDefinition).toHaveBeenCalledTimes(1));
    expect(boardsApi.updateCustomFieldDefinition).toHaveBeenCalledWith(1, 7, expect.objectContaining({ show_on_card: false }));
  });

  it("renaming a choice carries its resolution to the new name and sends the map", async () => {
    const user = userEvent.setup();
    const def = track();
    vi.mocked(boardsApi.updateCustomFieldDefinition).mockResolvedValue({ ...def, choices: ["Pending", "Signed", "Waived"] });
    render(<BoardSettingsFieldsTab board={makeBoard([def])} isAdmin onFieldsUpdated={vi.fn()} />);
    await user.click(screen.getByTitle("Edit Approval"));
    const input = screen.getByDisplayValue("Approved");
    await user.clear(input);
    await user.type(input, "Signed");
    await user.click(screen.getByRole("button", { name: "Save field" }));
    await waitFor(() => expect(boardsApi.updateCustomFieldDefinition).toHaveBeenCalledTimes(1));
    expect(boardsApi.updateCustomFieldDefinition).toHaveBeenCalledWith(1, 7, expect.objectContaining({
      choices: ["Pending", "Signed", "Waived"],
      choice_resolutions: { Signed: "satisfied", Waived: "not_applicable" },
    }));
  });

  it("typing a rename through a sibling's name never deletes the sibling's resolution", async () => {
    const user = userEvent.setup();
    const def = track({ choices: ["Review", "Reviewed"], choice_resolutions: { Review: "open", Reviewed: "satisfied" } });
    vi.mocked(boardsApi.updateCustomFieldDefinition).mockResolvedValue(def);
    render(<BoardSettingsFieldsTab board={makeBoard([def])} isAdmin onFieldsUpdated={vi.fn()} />);
    await user.click(screen.getByTitle("Edit Approval"));
    // "Reviewed" -> "Review" (matches the sibling) -> "Reviewe" -> "Reviewed ok": the sibling's entry must survive the detour.
    const input = screen.getByDisplayValue("Reviewed");
    await user.type(input, "{Backspace}{Backspace}");
    expect(input).toHaveValue("Review");
    await user.type(input, "ed ok");
    await user.click(screen.getByRole("button", { name: "Save field" }));
    await waitFor(() => expect(boardsApi.updateCustomFieldDefinition).toHaveBeenCalledTimes(1));
    expect(boardsApi.updateCustomFieldDefinition).toHaveBeenCalledWith(1, 7, expect.objectContaining({
      choice_resolutions: { Review: "open", "Reviewed ok": "satisfied" },
    }));
  });

  it("a rename with a trailing space keeps the resolution under the trimmed name", async () => {
    const user = userEvent.setup();
    const def = track({ choices: ["Pending", "Done"], choice_resolutions: { Done: "satisfied" } });
    vi.mocked(boardsApi.updateCustomFieldDefinition).mockResolvedValue(def);
    render(<BoardSettingsFieldsTab board={makeBoard([def])} isAdmin onFieldsUpdated={vi.fn()} />);
    await user.click(screen.getByTitle("Edit Approval"));
    const input = screen.getByDisplayValue("Done");
    await user.clear(input);
    await user.type(input, "Complete ");
    await user.click(screen.getByRole("button", { name: "Save field" }));
    await waitFor(() => expect(boardsApi.updateCustomFieldDefinition).toHaveBeenCalledTimes(1));
    expect(boardsApi.updateCustomFieldDefinition).toHaveBeenCalledWith(1, 7, expect.objectContaining({
      choices: ["Pending", "Complete"],
      choice_resolutions: { Complete: "satisfied" },
    }));
  });

  it("removing a choice drops only its resolution, and the editor says so", async () => {
    const user = userEvent.setup();
    const def = track();
    vi.mocked(boardsApi.updateCustomFieldDefinition).mockResolvedValue(def);
    render(<BoardSettingsFieldsTab board={makeBoard([def])} isAdmin onFieldsUpdated={vi.fn()} />);
    await user.click(screen.getByTitle("Edit Approval"));
    expect(screen.getByText(/Cards that hold the old name read as open unless you update them/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Remove choice Waived" }));
    await user.click(screen.getByRole("button", { name: "Save field" }));
    await waitFor(() => expect(boardsApi.updateCustomFieldDefinition).toHaveBeenCalledTimes(1));
    expect(boardsApi.updateCustomFieldDefinition).toHaveBeenCalledWith(1, 7, expect.objectContaining({
      choice_resolutions: { Approved: "satisfied" },
    }));
  });

  it("a plain dropdown never sends choice_resolutions", async () => {
    const user = userEvent.setup();
    const def = makeDefinition({ id: 8, name: "Size", field_type: "dropdown", choices: ["S", "M"] });
    vi.mocked(boardsApi.updateCustomFieldDefinition).mockResolvedValue(def);
    render(<BoardSettingsFieldsTab board={makeBoard([def])} isAdmin onFieldsUpdated={vi.fn()} />);
    await user.click(screen.getByTitle("Edit Size"));
    await user.click(screen.getByRole("button", { name: "Save field" }));
    await waitFor(() => expect(boardsApi.updateCustomFieldDefinition).toHaveBeenCalledTimes(1));
    expect(vi.mocked(boardsApi.updateCustomFieldDefinition).mock.calls[0][2]).not.toHaveProperty("choice_resolutions");
  });
});
