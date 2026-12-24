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

  describe("a date still unsaved after a failed combined save", () => {
    // The combined save fails; the next saves are what each test drives.
    const failBoth = async () => {
      putPlan.mockRejectedValueOnce(new Error("offline"));
      vi.mocked(getCard).mockResolvedValue(card());
      const view = render(section());
      type("Call Ana");
      pick("2026-12-10");
      hidePage();
      await settle();
      return view;
    };
    const dateIsOwed = async (next_action: string) => {
      expect(date().value).toBe("2026-12-10");
      expect(screen.getByRole("alert")).toHaveTextContent("Couldn't save. Your date is kept here.");
      putPlan.mockClear();
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await settle();
      expect(sent()).toEqual([body(next_action, "2026-12-10")]);
    };

    it("keeps its Retry when the text then saves alone on blur", async () => {
      await failBoth();
      putPlan.mockResolvedValueOnce(card("Call Ana", "t1"));
      fireEvent.blur(text());
      await settle();
      vi.mocked(getCard).mockResolvedValue(card("Call Ana", "t1"));
      await dateIsOwed("Call Ana");
    });

    it("keeps its Retry when the person takes the other person's text", async () => {
      const view = await failBoth();
      view.rerender(section(card("Theirs", "t1")));
      vi.mocked(getCard).mockResolvedValue(card("Theirs", "t1"));
      fireEvent.click(screen.getByRole("button", { name: "Use theirs" }));
      expect(text().value).toBe("Theirs");
      await dateIsOwed("Theirs");
    });

    it("keeps its Retry when someone else saves the same text", async () => {
      const view = await failBoth();
      view.rerender(section(card("Call Ana", "t1")));
      vi.mocked(getCard).mockResolvedValue(card("Call Ana", "t1"));
      await dateIsOwed("Call Ana");
    });

    it("keeps its Retry when the text was typed back to the saved value", async () => {
      await failBoth();
      type("Draft");
      fireEvent.blur(text());
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await settle();
      await dateIsOwed("Draft");
    });

    it("is still sent by Retry when the text fails again on its own", async () => {
      await failBoth();
      putPlan.mockRejectedValueOnce(new Error("offline"));
      fireEvent.blur(text());
      await settle();
      expect(screen.getByRole("alert")).toHaveTextContent("Your text and date are kept here.");
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await settle();
      expect(sent().at(-1)).toEqual(body("Call Ana", "2026-12-10"));
    });
  });

  it("drops a failed text draft that a later date save carried", async () => {
    let failText = (_: Error) => {};
    let saveBoth = (_: Card) => {};
    putPlan
      .mockReturnValueOnce(new Promise((_, no) => { failText = no; }))
      .mockReturnValueOnce(new Promise((yes) => { saveBoth = yes; }));
    const view = render(section());
    type("Call Ana");
    fireEvent.blur(text());
    pick("2026-12-10");
    fireEvent.blur(date());
    await act(async () => failText(new Error("offline")));
    expect(screen.getByRole("alert")).toHaveTextContent("Your text is kept here.");
    await act(async () => saveBoth(card("Call Ana", "t1")));
    expect(screen.queryByRole("alert")).toBeNull();
    view.rerender(section(card("Theirs", "t2")));
    expect(text().value).toBe("Theirs");
      expect(screen.queryByRole("button", { name: "Keep mine" })).toBeNull();
  });

  it("drops a failed date draft that a later text save carried", async () => {
    let failDate = (_: Error) => {};
    putPlan
      .mockReturnValueOnce(new Promise((_, no) => { failDate = no; }))
      .mockResolvedValueOnce(card("Call Ana", "t1"));
    const view = render(section());
    pick("2026-12-10");
    fireEvent.blur(date());
    type("Call Ana");
    fireEvent.blur(text());
    await act(async () => failDate(new Error("offline")));
    view.rerender(section(card("Theirs", "t2")));
    expect(date().value).toBe("2026-12-01");
  });

  /** Two saves on their way: the text, then a date save that carries it. */
  const textThenDate = () => {
    let failText = (_: Error) => {};
    let saveDate = (_: Card) => {};
    putPlan
      .mockReturnValueOnce(new Promise((_, no) => { failText = no; }))
      .mockReturnValueOnce(new Promise((yes) => { saveDate = yes; }));
    render(section());
    type("Call Ana ");
    fireEvent.blur(text());
    pick("2026-12-10");
    fireEvent.blur(date());
    return { failText: (e: Error) => failText(e), saveDate: (c: Card) => saveDate(c) };
  };

  it("shows no failure for text that a later date save already landed", async () => {
    const saves = textThenDate();
    await act(async () => saves.saveDate(card("Call Ana", "t1")));
    await act(async () => saves.failText(new Error("timeout")));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says only the text is kept once the date saved alone after a failed combined save", async () => {
    putPlan.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(card("Draft", "t1"));
    vi.mocked(getCard).mockResolvedValue(card());
    render(section());
    type("Call Ana");
    pick("2026-12-10");
    hidePage();
    await settle();
    fireEvent.blur(date());
    await settle();
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't save. Your text is kept here.");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await settle();
    expect(sent().at(-1)).toEqual(body("Call Ana"));
  });

  it("still owes a newer date picked while the date save after a failed combined save was on its way", async () => {
    let saveDate = (_: Card) => {};
    putPlan.mockRejectedValueOnce(new Error("offline")).mockReturnValueOnce(new Promise((yes) => { saveDate = yes; }));
    const landed = { ...card("Draft", "t1") };
    landed.dimension_plans = [{ ...landed.dimension_plans![0], target_date: "2026-12-10" }];
    vi.mocked(getCard).mockResolvedValue(landed);
    render(section());
    type("Call Ana");
    pick("2026-12-10");
    hidePage();
    await settle();
    fireEvent.blur(date());
    pick("2026-12-11");
    await act(async () => saveDate(landed));
    expect(screen.getByRole("alert")).toHaveTextContent("Your text and date are kept here.");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await settle();
    expect(sent().at(-1)).toEqual(body("Call Ana", "2026-12-11"));
  });

  describe("text the server trims", () => {
    // "Call " is sent by a page hide and stored as "Call", while the person types on.
    const typeOn = () => {
      let save = (_: Card) => {};
      putPlan.mockReturnValueOnce(new Promise((yes) => { save = yes; }));
      const view = render(section());
      type("Call ");
      hidePage();
      type("Call Ana");
      return { view, save: (c: Card) => save(c) };
    };
    const noNotice = () => expect(screen.queryByRole("button", { name: "Keep mine" })).toBeNull();

    it("is not read as someone else's change, and the rest is sent on close", async () => {
      const { view, save } = typeOn();
      await act(async () => save(card("Call", "t1")));
      view.rerender(section(card("Call", "t1")));
      noNotice();
      view.unmount();
      expect(sent().slice(1)).toEqual([body("Call Ana")]);
    });

    it("is not read as someone else's change when the live update lands before the reply", () => {
      const { view } = typeOn();
      view.rerender(section(card("Call", "t1")));
      noNotice();
    });

    it("keeps the Retry of a later failed text save", async () => {
      const { view, save } = typeOn();
      putPlan.mockRejectedValueOnce(new Error("offline"));
      fireEvent.blur(text());
      await settle();
      await act(async () => save(card("Call", "t1")));
      view.rerender(section(card("Call", "t1")));
      expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    });
  });
});
