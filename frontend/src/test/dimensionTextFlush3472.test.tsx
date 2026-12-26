import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, fireEvent } from "@testing-library/react";
import { ToastProvider } from "../contexts/ToastContext";
import CardDimensionsSection from "../components/Card/CardDimensionsSection";
import type { BoardFull, Card, CustomFieldDefinition } from "../types";

const putPlan = vi.fn();
vi.mock("../api/cards", () => ({
  getCardActivities: () => Promise.resolve([]),
  patchDimensionPlan: (...a: unknown[]) => putPlan(...a),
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
const card = (next_action = "Draft", updated_at = "t0", target_date = "2026-12-01") => ({
  id: 7, column: 1, swimlane: 1, version: 1, dimension_states: [], custom_field_values: [],
  dimension_plans: [{ field_id: 1, owner: null, next_action, target_date, updated_at }],
}) as unknown as Card;
const section = (c = card(), canEdit = true) =>
  <CardDimensionsSection board={board} card={c} canEdit={canEdit} onCardUpdated={vi.fn()} onSaveValue={vi.fn()} />;

const text = () => screen.getByLabelText("Next action") as HTMLTextAreaElement;
const date = () => screen.getByLabelText("Target date (optional)") as HTMLInputElement;
const type = (value: string) => fireEvent.change(text(), { target: { value } });
const pick = (value: string) => fireEvent.change(date(), { target: { value } });
const hidePage = () => act(() => { window.dispatchEvent(new Event("pagehide")); });
const sent = () => putPlan.mock.calls.map((c) => c[3]);
const settle = () => act(async () => {});

beforeEach(() => { putPlan.mockReset().mockReturnValue(new Promise(() => {})); });
afterEach(() => vi.restoreAllMocks());

describe("dimension Next action (#3472)", () => {
  it("saves typed text when the card closes", () => {
    const view = render(section());
    type("Call Ana");
    view.unmount();
    expect(sent()).toEqual([{ next_action: "Call Ana" }]);
  });

  it("saves once on page hide, and not again on close", () => {
    const view = render(section());
    type("Call Ana");
    hidePage();
    hidePage();
    view.unmount();
    expect(sent()).toEqual([{ next_action: "Call Ana" }]);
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

  it("sends one request with both when text and date are dirty", () => {
    const view = render(section());
    type("Call Ana");
    pick("2026-12-10");
    hidePage();
    view.unmount();
    expect(sent()).toEqual([{ next_action: "Call Ana", target_date: "2026-12-10" }]);
  });

  // #3479: the server keeps the parts a save leaves out, so overlapping saves cannot undo each other in any order.
  it("sends only the part that changed while another part's save is on its way", () => {
    render(section());
    type("Call Ana");
    fireEvent.blur(text());
    pick("2026-12-10");
    fireEvent.blur(date());
    fireEvent.click(screen.getByRole("combobox", { name: /Owner$/ }));
    fireEvent.click(screen.getByRole("option", { name: "Ana" }));
    expect(sent()).toEqual([{ next_action: "Call Ana" }, { target_date: "2026-12-10" }, { owner_id: 2 }]);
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
    expect(sent()[1]).toEqual({ next_action: "Call Ana", target_date: "2026-12-10" });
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
    const dateIsOwed = async () => {
      expect(date().value).toBe("2026-12-10");
      expect(screen.getByRole("alert")).toHaveTextContent("Couldn't save. Your date is kept here.");
      putPlan.mockClear();
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await settle();
      expect(sent()).toEqual([{ target_date: "2026-12-10" }]);
    };

    it("keeps its Retry when the text then saves alone on blur", async () => {
      await failBoth();
      putPlan.mockResolvedValueOnce(card("Call Ana", "t1"));
      fireEvent.blur(text());
      await settle();
      vi.mocked(getCard).mockResolvedValue(card("Call Ana", "t1"));
      await dateIsOwed();
    });

    it("keeps its Retry when the person takes the other person's text", async () => {
      const view = await failBoth();
      view.rerender(section(card("Theirs", "t1")));
      vi.mocked(getCard).mockResolvedValue(card("Theirs", "t1"));
      fireEvent.click(screen.getByRole("button", { name: "Use theirs" }));
      expect(text().value).toBe("Theirs");
      await dateIsOwed();
    });

    it("keeps its Retry when someone else saves the same text", async () => {
      const view = await failBoth();
      view.rerender(section(card("Call Ana", "t1")));
      vi.mocked(getCard).mockResolvedValue(card("Call Ana", "t1"));
      await dateIsOwed();
    });

    it("keeps its Retry when the text was typed back to the saved value", async () => {
      await failBoth();
      type("Draft");
      fireEvent.blur(text());
      await dateIsOwed();
    });

    it("is still sent by Retry when the text fails again on its own", async () => {
      await failBoth();
      putPlan.mockRejectedValueOnce(new Error("offline"));
      fireEvent.blur(text());
      await settle();
      expect(screen.getByRole("alert")).toHaveTextContent("Your text and date are kept here.");
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await settle();
      expect(sent().at(-1)).toEqual({ next_action: "Call Ana", target_date: "2026-12-10" });
    });
  });

  it.each(["text first", "date first"])("keeps the failed part and its Retry when the other part's save lands (%s)", async (order) => {
    let fail = (_: Error) => {};
    let save = (_: Card) => {};
    putPlan
      .mockReturnValueOnce(new Promise((_, no) => { fail = no; }))
      .mockReturnValueOnce(new Promise((yes) => { save = yes; }));
    const view = render(section());
    const textFails = order === "text first";
    const saveText = () => { type("Call Ana"); fireEvent.blur(text()); };
    const saveDate = () => { pick("2026-12-10"); fireEvent.blur(date()); };
    if (textFails) { saveText(); saveDate(); } else { saveDate(); saveText(); }
    await act(async () => fail(new Error("offline")));
    const landed = textFails ? card("Draft", "t1", "2026-12-10") : card("Call Ana", "t1");
    await act(async () => save(landed));
    view.rerender(section(landed));
    expect(text().value).toBe("Call Ana");
    expect(date().value).toBe("2026-12-10");
    expect(screen.getByRole("alert")).toHaveTextContent(`Your ${textFails ? "text" : "date"} is kept here.`);
    vi.mocked(getCard).mockResolvedValue(landed);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await settle();
    expect(sent().at(-1)).toEqual(textFails ? { next_action: "Call Ana" } : { target_date: "2026-12-10" });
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
    expect(sent().at(-1)).toEqual({ next_action: "Call Ana" });
  });

  it("still owes a newer date picked while the date save after a failed combined save was on its way", async () => {
    let saveDate = (_: Card) => {};
    putPlan.mockRejectedValueOnce(new Error("offline")).mockReturnValueOnce(new Promise((yes) => { saveDate = yes; }));
    const landed = { ...card("Draft", "t1") };
    landed.dimension_plans = [{ ...landed.dimension_plans![0], target_date: "2026-12-10" }];
    vi.mocked(getCard).mockResolvedValue(landed);
    const view = render(section());
    type("Call Ana");
    pick("2026-12-10");
    hidePage();
    await settle();
    fireEvent.blur(date());
    pick("2026-12-11");
    await act(async () => saveDate(landed));
    view.rerender(section(landed));
    expect(screen.getByRole("alert")).toHaveTextContent("Your text and date are kept here.");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await settle();
    expect(sent().at(-1)).toEqual({ next_action: "Call Ana", target_date: "2026-12-11" });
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
      expect(sent().slice(1)).toEqual([{ next_action: "Call Ana" }]);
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

// #3508: closing the card sends the draft, and closes the line that would have said it was refused.
describe("a plan save that fails after the card closed (#3508)", () => {
  const gone = <ToastProvider><div /></ToastProvider>;
  const open = () => render(<ToastProvider>{section({ ...card(), title: "Deal" } as Card)}</ToastProvider>);
  const pending = () => {
    const at: { fail: () => void; save: (c: Card) => void }[] = [];
    putPlan.mockImplementation(() => new Promise((yes, no) => { at.push({ save: yes, fail: () => no(new Error("offline")) }); }));
    return at;
  };
  const toasts = () => screen.queryByRole("region", { name: "Notifications" })?.textContent ?? "";

  it("is reported in a toast that names the check, the parts and the card", async () => {
    const saves = pending();
    const view = open();
    type("Call Ana");
    pick("2027-01-05");
    view.rerender(gone);
    await act(async () => saves[0].fail());
    expect(toasts()).toContain("Legal review next action and target date not saved on “Deal”");
    expect(toasts()).toContain("Check your connection and try again.");
  });

  it("says nothing about a save that a newer one of the same part replaced", async () => {
    const saves = pending();
    const view = open();
    type("Call");
    hidePage();
    type("Call Ana");
    view.rerender(gone);
    expect(sent()).toEqual([{ next_action: "Call" }, { next_action: "Call Ana" }]);
    await act(async () => saves[0].fail());
    expect(toasts()).not.toContain("not saved");
    await act(async () => saves[1].fail());
    expect(toasts()).toContain("Legal review next action not saved on “Deal”");
  });

  it("nor about one that fails after the newer one was saved", async () => {
    const saves = pending();
    const view = open();
    type("Call");
    hidePage();
    type("Call Ana");
    view.rerender(gone);
    await act(async () => saves[1].save(card("Call Ana", "t2")));
    await act(async () => saves[0].fail());
    expect(toasts()).not.toContain("not saved");
  });
});
