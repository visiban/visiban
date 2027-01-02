import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import BoardSettingsFieldsTab from "../components/Board/BoardSettingsFieldsTab";
import type { BoardFull, CustomFieldDefinition } from "../types";
import * as api from "../api/boards";

// Captures onDragEnd so a test can drive a reorder without a pointer drag in jsdom.
const dnd = vi.hoisted(() => ({
  onDragEnd: undefined as undefined | ((e: { active: { id: number }; over: { id: number } }) => void),
}));
vi.mock("@dnd-kit/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@dnd-kit/core")>()),
  DndContext: ({ children, onDragEnd }: { children: React.ReactNode; onDragEnd?: typeof dnd.onDragEnd }) => {
    dnd.onDragEnd = onDragEnd;
    return <div>{children}</div>;
  },
}));

vi.mock("../api/boards", () => ({
  createCustomFieldDefinition: vi.fn(),
  updateCustomFieldDefinition: vi.fn(),
  deleteCustomFieldDefinition: vi.fn(),
  reorderCustomFields: vi.fn(),
  listCustomFieldDefinitions: vi.fn(),
  getCustomFieldDefinition: vi.fn(),
  getChoiceUsage: vi.fn(),
}));

const def = (id: number, name: string, show_on_card = false): CustomFieldDefinition => ({
  id, uid: `cfuid00${id}`, name, field_type: "text", choices: [], position: id - 1, show_on_card,
  is_required: false, help_text: "", number_prefix: "", number_suffix: "", number_decimals: null,
  number_style: "plain", choice_colors: {}, threshold_direction: "", threshold_warn: null, threshold_alert: null,
  threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, created_at: "2026-01-01T00:00:00Z",
});

const sprint = def(1, "Sprint");
const cost = def(2, "Cost");

/** A reply held until the test lands or fails it. */
let held: { land: () => void; fail: () => void }[] = [];
const hold = (value: unknown) => () =>
  new Promise<never>((resolve, reject) => {
    held.push({ land: () => resolve(value as never), fail: () => reject(new Error("x")) });
  });

beforeEach(() => {
  vi.resetAllMocks();
  held = [];
  vi.mocked(api.updateCustomFieldDefinition).mockImplementation((_b, id, d) =>
    Promise.resolve({ ...[sprint, cost][id - 1], ...(d as object) } as CustomFieldDefinition));
});

function setup(defs = [sprint, cost]) {
  const onFieldsUpdated = vi.fn<(f: CustomFieldDefinition[]) => void>();
  const board = { id: 1, cards: [], columns: [], custom_field_definitions: defs, class_of_service_field: null } as unknown as BoardFull;
  render(<BoardSettingsFieldsTab board={board} isAdmin onFieldsUpdated={onFieldsUpdated} />);
  const pins = () => Object.fromEntries(onFieldsUpdated.mock.lastCall![0].map((f) => [f.name, f.show_on_card]));
  return { pins };
}

const click = (name: string) => act(async () => { fireEvent.click(screen.getByRole("button", { name, hidden: true })); });
const pinSprint = () => click("Pin Sprint to card face");

describe("BoardSettingsFieldsTab — a late reply keeps what other fields saved (#3524)", () => {
  it("a refused pin's re-read keeps a pin that was saving when it was asked for", async () => {
    vi.mocked(api.updateCustomFieldDefinition).mockImplementationOnce(hold(null)).mockImplementationOnce(hold({ ...cost, show_on_card: true }));
    vi.mocked(api.listCustomFieldDefinitions).mockImplementation(hold([sprint, cost]));
    const { pins } = setup();
    await pinSprint();
    await click("Pin Cost to card face");
    await act(async () => held[0].fail());
    await act(async () => held[1].land());
    await act(async () => held[2].land());
    expect(pins()).toEqual({ Sprint: false, Cost: true });
  });

  it("a failed swap's re-read keeps a pin changed while it was out", async () => {
    const owner = def(3, "Owner", true);
    const defs = [def(1, "Sprint"), def(2, "Cost", true), owner];
    vi.mocked(api.updateCustomFieldDefinition)
      .mockRejectedValueOnce(new Error("400"))
      .mockResolvedValueOnce({ ...owner, show_on_card: false });
    vi.mocked(api.listCustomFieldDefinitions).mockImplementation(hold(defs));
    const { pins } = setup(defs);
    await pinSprint();
    await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: /Replace/ })[0]); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /unpin Owner/ })); });
    await act(async () => held[0].land());
    expect(pins()).toEqual({ Sprint: false, Cost: true, Owner: false });
  });

  it("field editor Save", async () => {
    vi.mocked(api.updateCustomFieldDefinition).mockImplementationOnce(hold(cost));
    const { pins } = setup();
    await click("Edit Cost");
    await click("Save field");
    await pinSprint();
    await act(async () => held[0].land());
    expect(pins()).toEqual({ Sprint: true, Cost: false });
  });

  async function addPinnedField(pinSprintNow = true) {
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "+ Add field" }));
    await user.type(screen.getByPlaceholderText("e.g. Sprint"), "New");
    await user.click(screen.getByRole("switch", { name: /Pin to card face/ }));
    await user.click(screen.getByRole("button", { name: "Save field" }));
    if (pinSprintNow) await pinSprint();
  }
  const added = def(3, "New");

  it("create, then its pin", async () => {
    vi.mocked(api.createCustomFieldDefinition).mockImplementation(hold(added));
    vi.mocked(api.updateCustomFieldDefinition).mockImplementation((_b, id) =>
      id === 3 ? (hold({ ...added, show_on_card: true })() as ReturnType<typeof api.updateCustomFieldDefinition>) : Promise.resolve({ ...sprint, show_on_card: true }));
    const { pins } = setup([sprint]);
    await addPinnedField();
    await act(async () => held[0].land());
    expect(pins()).toEqual({ Sprint: true, New: false });
    await act(async () => held[1].land());
    expect(pins()).toEqual({ Sprint: true, New: true });
  });

  it("create whose pin is refused", async () => {
    vi.mocked(api.createCustomFieldDefinition).mockResolvedValue(added);
    vi.mocked(api.updateCustomFieldDefinition).mockImplementation((_b, id) =>
      id === 3 ? Promise.reject(new Error("400")) : Promise.resolve({ ...sprint, show_on_card: true }));
    vi.mocked(api.listCustomFieldDefinitions).mockImplementation(hold([sprint, added]));
    const { pins } = setup([sprint]);
    await addPinnedField(false);
    await pinSprint();
    await act(async () => held[0].land());
    expect(pins()).toEqual({ Sprint: true, New: false });
  });

  it.each([["saved", true, { Sprint: true }], ["refused", false, { Sprint: true, Cost: false }]])("delete, %s", async (_n, ok, expected) => {
    const user = userEvent.setup();
    vi.mocked(api.deleteCustomFieldDefinition).mockImplementation(hold(undefined));
    const { pins } = setup();
    await user.click(screen.getByTitle("Delete Cost"));
    const dialog = await screen.findByRole("dialog", { name: "Delete field?" });
    await user.type(within(dialog).getByPlaceholderText("Cost"), "Cost");
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    await pinSprint();
    await act(async () => (ok ? held[0].land() : held[0].fail()));
    expect(pins()).toEqual(expected);
  });

  it.each([["saved", true], ["refused", false]])("drag reorder, %s", async (_n, ok) => {
    vi.mocked(api.reorderCustomFields).mockImplementation(hold([{ ...cost, position: 0 }, { ...sprint, position: 1 }]));
    const { pins } = setup();
    await act(async () => { dnd.onDragEnd!({ active: { id: 2 }, over: { id: 1 } }); });
    await pinSprint();
    await act(async () => (ok ? held[0].land() : held[0].fail()));
    expect(screen.getByRole("button", { name: /unpin Sprint/ })).toBeInTheDocument();
    expect(pins()).toEqual({ Sprint: true, Cost: false });
  });
});
