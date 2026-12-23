import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, fireEvent } from "@testing-library/react";
import CardDimensionsSection from "../components/Card/CardDimensionsSection";
import type { BoardFull, Card, CustomFieldDefinition } from "../types";

const putPlan = vi.fn();
vi.mock("../api/cards", () => ({
  getCardActivities: () => Promise.resolve([]),
  putDimensionPlan: (...a: unknown[]) => putPlan(...a),
  getCard: vi.fn(),
}));
import { getCard } from "../api/cards";

/** #3472: a typed Next action survives the card closing and the page being hidden. */
const board = {
  id: 3, columns: [{ id: 1, name: "Todo", position: 0 }], swimlanes: [{ id: 1, name: "EMEA", not_applicable_field_ids: [] }],
  members: [{ user: { id: 2, username: "ana", display_name: "Ana" }, role: "member" }],
  custom_field_definitions: [{
    id: 1, name: "Legal review", field_type: "dropdown", choices: ["Pending"], position: 1, is_dimension: true, choice_resolutions: {},
  }] as unknown as CustomFieldDefinition[],
} as unknown as BoardFull;
const card = (next_action = "Draft", updated_at = "t0") => ({
  id: 7, column: 1, swimlane: 1, version: 1, dimension_states: [], custom_field_values: [],
  dimension_plans: [{ field_id: 1, owner: null, next_action, target_date: "2026-12-01", updated_at }],
}) as unknown as Card;
const section = (c = card(), canEdit = true) =>
  <CardDimensionsSection board={board} card={c} canEdit={canEdit} onCardUpdated={vi.fn()} onChangeValue={vi.fn()} />;

const text = () => screen.getByLabelText("Next action") as HTMLTextAreaElement;
const date = () => screen.getByLabelText("Target date (optional)") as HTMLInputElement;
const type = (value: string) => fireEvent.change(text(), { target: { value } });
const pick = (value: string) => fireEvent.change(date(), { target: { value } });
const hidePage = () => act(() => { window.dispatchEvent(new Event("pagehide")); });
const body = (next_action: string, target_date = "2026-12-01", owner_id: number | null = null) =>
  ({ owner_id, next_action, target_date });
const sent = () => putPlan.mock.calls.map((c) => c[3]);
const settle = () => act(async () => {});

beforeEach(() => { putPlan.mockReset().mockReturnValue(new Promise(() => {})); });
afterEach(() => vi.restoreAllMocks());

describe("dimension Next action (#3472)", () => {
  it("saves typed text when the card closes", () => {
    const view = render(section());
    type("Call Ana");
    view.unmount();
    expect(sent()).toEqual([body("Call Ana")]);
  });

  it("saves once on page hide, and not again on close", () => {
    const view = render(section());
    type("Call Ana");
    hidePage();
    hidePage();
    view.unmount();
    expect(sent()).toEqual([body("Call Ana")]);
  });

  it("does not resend text that blur already sent", () => {
    const view = render(section());
    type("Call Ana");
    fireEvent.blur(text());
    view.unmount();
    expect(putPlan).toHaveBeenCalledTimes(1);
  });

  it("sends nothing when unchanged, read-only, or changed elsewhere", () => {
    let view = render(section());
    type("x");
    type("Draft");
    view.unmount();
    view = render(section(card(), false));
    view.unmount();
    view = render(section());
    type("Mine");
    view.rerender(section(card("Theirs", "t1")));
    hidePage();
    view.unmount();
    expect(putPlan).not.toHaveBeenCalled();
  });

  it("sends nothing after the server refused this person", async () => {
    putPlan.mockRejectedValue({ response: { status: 403 } });
    const view = render(section());
    type("Call Ana");
    fireEvent.blur(text());
    await settle();
    hidePage();
    view.unmount();
    expect(putPlan).toHaveBeenCalledTimes(1);
  });

  it("sends one PUT with both when text and date are dirty", () => {
    const view = render(section());
    type("Call Ana");
    pick("2026-12-10");
    hidePage();
    view.unmount();
    expect(sent()).toEqual([body("Call Ana", "2026-12-10")]);
  });

  it("carries text in flight on a date save, and a date in flight on a text save", () => {
    const view = render(section());
    type("Call Ana");
    fireEvent.blur(text());
    pick("2026-12-10");
    view.unmount();
    expect(sent()).toEqual([body("Call Ana"), body("Call Ana", "2026-12-10")]);
    putPlan.mockClear();
    render(section());
    pick("2026-12-10");
    fireEvent.blur(date());
    type("Call Ana");
    fireEvent.blur(text());
    expect(sent()).toEqual([body("Draft", "2026-12-10"), body("Call Ana", "2026-12-10")]);
  });

  it("carries text in flight on an owner save", () => {
    render(section());
    type("Call Ana");
    fireEvent.blur(text());
    fireEvent.click(screen.getByRole("combobox", { name: /Owner$/ }));
    fireEvent.click(screen.getByRole("option", { name: "Ana" }));
    expect(sent()[1]).toEqual(body("Call Ana", "2026-12-01", 2));
  });

  it("does not carry a save that already failed", async () => {
    putPlan.mockRejectedValueOnce(new Error("offline"));
    render(section());
    type("Call Ana");
    fireEvent.blur(text());
    await settle();
    pick("2026-12-10");
    fireEvent.blur(date());
    expect(sent()[1]).toEqual(body("Draft", "2026-12-10"));
  });

  it("keeps both drafts after a failed combined save, and Retry sends both", async () => {
    putPlan.mockRejectedValueOnce(new Error("offline"));
    vi.mocked(getCard).mockResolvedValue(card());
    render(section());
    type("Call Ana");
    pick("2026-12-10");
    hidePage();
    await settle();
    expect(text().value).toBe("Call Ana");
    expect(date().value).toBe("2026-12-10");
    expect(screen.getByRole("alert")).toHaveTextContent("Your text and date are kept here.");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await settle();
    expect(sent()[1]).toEqual(body("Call Ana", "2026-12-10"));
  });
});
