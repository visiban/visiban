import { useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import CardDimensionsSection from "../components/Card/CardDimensionsSection";
import { changedAgo, planEditFor, shortDate } from "../utils/dimensionPanel";
import type { BoardFull, Card, CardActivity, CustomFieldDefinition } from "../types";
import { findFilledAlert } from './findAlert'
import { pickOption } from "./pickOption";

/**
 * #2617 remainder: the concurrent-edit notice (Keep mine / Use theirs; a draft is never overwritten),
 * "Updated by {person} just now" on fields not being edited, Retry on reconnect, and the History pointer.
 */

const getActivities = vi.fn();
const putPlan = vi.fn();
const fetchCard = vi.fn();
vi.mock("../api/cards", () => ({
  getCardActivities: (...a: unknown[]) => getActivities(...a),
  putDimensionPlan: (...a: unknown[]) => putPlan(...a),
  getCard: (...a: unknown[]) => fetchCard(...a),
}));

const user = (id: number, name: string) => ({ id, username: name.toLowerCase().replace(" ", ""), display_name: name });
const marcus = user(1, "Marcus Hale");
const priya = user(2, "Priya Raman");
const defs = [{
  id: 1, name: "Legal review", field_type: "dropdown", choices: ["Pending", "Approved"], position: 1, is_dimension: true,
  choice_resolutions: { Approved: "satisfied" },
}] as unknown as CustomFieldDefinition[];
const board = {
  id: 3, custom_field_definitions: defs, columns: [{ id: 1, name: "Todo", position: 0 }],
  swimlanes: [{ id: 1, name: "EMEA", not_applicable_field_ids: [] }],
  members: [{ role: "member", user: marcus }, { role: "member", user: priya }],
} as unknown as BoardFull;

const T0 = "2026-11-21T10:00:00Z";
const T1 = "2026-11-21T10:05:00Z";
const plan = (extra: Record<string, unknown> = {}) => ({ field_id: 1, owner: marcus, next_action: "Draft MSA", target_date: null, updated_at: T0, ...extra });
const card = (p: unknown) => ({
  id: 7, column: 1, swimlane: 1, version: 1, dimension_states: [], custom_field_values: [], dimension_plans: [p],
}) as unknown as Card;
const edit = (event_type: string, created_at: string, actor = priya) =>
  ({ id: 9, event_type, item_text: "Legal review", from_value: "", to_value: "", created_at, actor }) as unknown as CardActivity;

const props = { board, canEdit: true, onCardUpdated: vi.fn(), onSaveValue: vi.fn() };

const OWNERS: Record<string, string> = { "": "Unassigned", "1": "Marcus Hale", "2": "Priya Raman" };
/** Owner is a `SelectDropdown` (#3463), keyed here by user id like the fields beside it. */
const byLabel = (label: string) => screen.getByLabelText(label === "Owner" ? /, Owner$/ : label);
const setField = (control: HTMLElement, value: string) => {
  if (control.getAttribute("role") === "combobox") pickOption(control, OWNERS[value]);
  else fireEvent.change(control, { target: { value } });
};
const expectValue = (control: HTMLElement, value: string) => {
  if (control.getAttribute("role") === "combobox") expect(control).toHaveTextContent(OWNERS[value]);
  else expect(control).toHaveValue(value);
};

beforeEach(() => {
  getActivities.mockReset().mockResolvedValue([]);
  putPlan.mockReset();
  fetchCard.mockReset().mockResolvedValue(card(plan()));
});
afterEach(() => vi.useRealTimers());

describe("planEditFor and changedAgo", () => {
  it("names the editor only when the activity row matches the plan version", () => {
    const rows = [edit("dimension_next_action_changed", T1)];
    expect(planEditFor(rows, "Legal review", T1)?.actor).toEqual(priya);
    expect(planEditFor(rows, "Legal review", "2026-11-21T11:00:00Z")).toBeNull();
    expect(planEditFor(rows, "Legal review", undefined)).toBeNull();
    expect(planEditFor([], "Legal review", T1)).toBeNull();
  });

  it("words the age in minutes, then defers to the relative-time helper", () => {
    const now = Date.parse(T1);
    expect(changedAgo(T1, now)).toBe("just now");
    expect(changedAgo(T0, now)).toBe("5 min ago");
    expect(changedAgo("2026-11-21T07:00:00Z", now)).toBe("3h ago");
    expect(changedAgo("", now)).toBe("just now");
  });
});

describe("concurrent-edit notice", () => {
  const startDraft = async () => {
    const view = render(<CardDimensionsSection {...props} card={card(plan())} />);
    const box = screen.getByLabelText("Next action");
    fireEvent.change(box, { target: { value: "Mine" } });
    getActivities.mockResolvedValue([edit("dimension_next_action_changed", T1)]);
    view.rerender(<CardDimensionsSection {...props} card={card(plan({ next_action: "Theirs", updated_at: T1 }))} />);
    await screen.findByText(/Priya Raman changed this/);
    return { box, view };
  };

  it("keeps the draft, shows theirs, and does not save on blur", async () => {
    const { box } = await startDraft();
    expect(box).toHaveValue("Mine");
    expect(screen.getByTestId("dimension-conflict-1")).toHaveTextContent('Your draft is kept.Theirs: "Theirs"');
    fireEvent.blur(box);
    expect(putPlan).not.toHaveBeenCalled();
    // A field with a draft never shows the in-place "Updated by" note.
    expect(screen.queryByTestId("dimension-remote-next-1")).toBeNull();
  });

  it("Use theirs drops the draft without saving and returns focus to the field", async () => {
    const { box } = await startDraft();
    fireEvent.click(screen.getByRole("button", { name: "Use theirs" }));
    expect(box).toHaveValue("Theirs");
    expect(screen.queryByTestId("dimension-conflict-1")).toBeNull();
    expect(document.activeElement).toBe(box);
    expect(putPlan).not.toHaveBeenCalled();
  });

  it("Keep mine saves the draft over theirs", async () => {
    putPlan.mockResolvedValue(card(plan({ next_action: "Mine", updated_at: "2026-11-21T10:06:00Z" })));
    await startDraft();
    fireEvent.click(screen.getByRole("button", { name: "Keep mine" }));
    await waitFor(() => expect(putPlan).toHaveBeenCalledWith(3, 7, 1, { owner_id: 1, next_action: "Mine", target_date: null }));
    expect(screen.queryByTestId("dimension-conflict-1")).toBeNull();
  });

  it("names nobody when the activity rows have not caught up", async () => {
    const view = render(<CardDimensionsSection {...props} card={card(plan())} />);
    fireEvent.change(screen.getByLabelText("Next action"), { target: { value: "Mine" } });
    view.rerender(<CardDimensionsSection {...props} card={card(plan({ next_action: "Theirs", updated_at: T1 }))} />);
    expect(screen.getByTestId("dimension-conflict-1")).toHaveTextContent(/^Someone changed this/);
  });

  it("shows no notice when their text equals the draft", () => {
    const view = render(<CardDimensionsSection {...props} card={card(plan())} />);
    fireEvent.change(screen.getByLabelText("Next action"), { target: { value: "Same" } });
    view.rerender(<CardDimensionsSection {...props} card={card(plan({ next_action: "Same", updated_at: T1 }))} />);
    expect(screen.queryByTestId("dimension-conflict-1")).toBeNull();
  });
});

describe("concurrent-edit notice on Target date", () => {
  const startDraft = async (mine = "2026-12-10", theirs: string | null = "2026-12-20") => {
    const base = plan({ target_date: "2026-12-01" });
    const view = render(<CardDimensionsSection {...props} card={card(base)} />);
    const input = screen.getByLabelText("Target date (optional)");
    fireEvent.change(input, { target: { value: mine } });
    getActivities.mockResolvedValue([edit("dimension_target_date_changed", T1)]);
    view.rerender(<CardDimensionsSection {...props} card={card(plan({ target_date: theirs, updated_at: T1 }))} />);
    await screen.findByText(/changed this/);
    return input;
  };

  it("keeps the draft, shows theirs, and does not save on blur", async () => {
    const input = await startDraft();
    expect(input).toHaveValue("2026-12-10");
    expect(screen.getByTestId("dimension-conflict-date-1")).toHaveTextContent(`Your draft is kept.Theirs: ${shortDate("2026-12-20")}`);
    fireEvent.blur(input);
    expect(putPlan).not.toHaveBeenCalled();
    expect(screen.queryByTestId("dimension-remote-date-1")).toBeNull();
    expect(screen.queryByTestId("dimension-conflict-1")).toBeNull();
  });

  it("Use theirs drops the draft without saving and returns focus to the field", async () => {
    const input = await startDraft();
    fireEvent.click(screen.getByRole("button", { name: "Use theirs" }));
    expect(input).toHaveValue("2026-12-20");
    expect(screen.queryByTestId("dimension-conflict-date-1")).toBeNull();
    expect(document.activeElement).toBe(input);
    expect(putPlan).not.toHaveBeenCalled();
  });

  it("Keep mine saves the draft over theirs", async () => {
    putPlan.mockResolvedValue(card(plan({ target_date: "2026-12-10", updated_at: "2026-11-21T10:06:00Z" })));
    await startDraft();
    fireEvent.click(screen.getByRole("button", { name: "Keep mine" }));
    await waitFor(() => expect(putPlan).toHaveBeenCalledWith(3, 7, 1, { owner_id: 1, next_action: "Draft MSA", target_date: "2026-12-10" }));
    expect(screen.queryByTestId("dimension-conflict-date-1")).toBeNull();
  });

  it("says No target date when they cleared it", async () => {
    await startDraft("2026-12-10", null);
    expect(screen.getByTestId("dimension-conflict-date-1")).toHaveTextContent("Theirs: No target date");
  });

  it("shows no notice when their date equals the draft", () => {
    const view = render(<CardDimensionsSection {...props} card={card(plan())} />);
    fireEvent.change(screen.getByLabelText("Target date (optional)"), { target: { value: "2026-12-10" } });
    view.rerender(<CardDimensionsSection {...props} card={card(plan({ target_date: "2026-12-10", updated_at: T1 }))} />);
    expect(screen.queryByTestId("dimension-conflict-date-1")).toBeNull();
  });
});

describe("live change to a field not being edited", () => {
  it("updates in place with Updated by {person} just now for 10 seconds", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const view = render(<CardDimensionsSection {...props} card={card(plan())} />);
    getActivities.mockResolvedValue([edit("dimension_owner_changed", T1)]);
    view.rerender(<CardDimensionsSection {...props} card={card(plan({ owner: priya, updated_at: T1 }))} />);
    expect(screen.getByRole("combobox", { name: /, Owner$/ })).toHaveTextContent("Priya Raman");
    expect(await screen.findByText("Updated by Priya Raman just now")).toBeInTheDocument();
    expect(screen.getByTestId("dimension-remote-owner-1")).toBeInTheDocument();
    expect(screen.queryByTestId("dimension-remote-next-1")).toBeNull();
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(screen.queryByTestId("dimension-remote-owner-1")).toBeNull();
  });

  it("reads 'Updated just now' for a viewer before the editor is known", () => {
    const view = render(<CardDimensionsSection {...props} canEdit={false} card={card(plan())} />);
    view.rerender(<CardDimensionsSection {...props} canEdit={false} card={card(plan({ next_action: "New", target_date: "2026-12-04", updated_at: T1 }))} />);
    expect(screen.getByTestId("dimension-remote-next-1")).toHaveTextContent("Updated just now");
    expect(screen.getByTestId("dimension-remote-date-1")).toBeInTheDocument();
  });

  it("never marks the sheet's own save as someone else's", async () => {
    const saved = card(plan({ next_action: "Book the call", updated_at: T1 }));
    putPlan.mockResolvedValue(saved);
    const onCardUpdated = vi.fn();
    const view = render(<CardDimensionsSection {...props} onCardUpdated={onCardUpdated} card={card(plan())} />);
    const box = screen.getByLabelText("Next action");
    fireEvent.change(box, { target: { value: "Book the call" } });
    fireEvent.blur(box);
    await waitFor(() => expect(onCardUpdated).toHaveBeenCalledWith(saved));
    view.rerender(<CardDimensionsSection {...props} onCardUpdated={onCardUpdated} card={saved} />);
    expect(await screen.findByText("Saved")).toBeInTheDocument();
    expect(screen.queryByTestId("dimension-remote-next-1")).toBeNull();
  });
});

describe("Retry on reconnect", () => {
  it("re-sends a failed save when the browser comes back online", async () => {
    putPlan.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(card(plan({ next_action: "Later", updated_at: T1 })));
    render(<CardDimensionsSection {...props} card={card(plan())} />);
    const box = screen.getByLabelText("Next action");
    fireEvent.change(box, { target: { value: "Later" } });
    fireEvent.blur(box);
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Couldn't save. Your text is kept here."));
    act(() => { window.dispatchEvent(new Event("online")); });
    await waitFor(() => expect(putPlan).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });
});

describe("retry after a teammate's newer change", () => {
  // The sheet feeds a fetched or saved card back into the section, as CardDetail does.
  let push: (c: Card) => void;
  function Sheet() {
    const [current, setCurrent] = useState(() => card(plan({ target_date: "2026-12-01" })));
    useEffect(() => { push = setCurrent; }, []);
    return <CardDimensionsSection {...props} card={current} onCardUpdated={setCurrent} />;
  }
  const theirs = (extra: Record<string, unknown>) => card(plan({ target_date: "2026-12-01", updated_at: T1, ...extra }));
  const failedSave = async (label: string, value: string) => {
    putPlan.mockRejectedValueOnce(new Error("offline")).mockResolvedValue(card(plan({ updated_at: "2026-11-21T10:09:00Z" })));
    render(<Sheet />);
    const control = byLabel(label);
    setField(control, value);
    if (label !== "Owner") fireEvent.blur(control);
    await findFilledAlert();
    return control;
  };
  const retry = () => fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  const reconnect = () => act(() => { window.dispatchEvent(new Event("online")); });
  const sent = () => putPlan.mock.calls[putPlan.mock.calls.length - 1][3];

  it.each([
    ["Next action", "Mine", { owner: priya }, { owner_id: 2, next_action: "Mine", target_date: "2026-12-01" }],
    ["Target date (optional)", "2026-12-10", { next_action: "Theirs" }, { owner_id: 1, next_action: "Theirs", target_date: "2026-12-10" }],
    ["Owner", "2", { next_action: "Theirs", target_date: "2026-12-20" }, { owner_id: 2, next_action: "Theirs", target_date: "2026-12-20" }],
  ])("retrying %s keeps their newer values in the other fields", async (label, value, change, expected) => {
    await failedSave(label, value);
    fetchCard.mockResolvedValue(theirs(change));
    retry();
    await waitFor(() => expect(putPlan).toHaveBeenCalledTimes(2));
    expect(sent()).toEqual(expected);
  });

  it.each([
    ["Next action", "Mine", { next_action: "Theirs" }, "dimension-conflict-1"],
    ["Target date (optional)", "2026-12-10", { target_date: "2026-12-20" }, "dimension-conflict-date-1"],
    ["Owner", "", { owner: priya }, "dimension-conflict-owner-1"],
  ])("reconnect does not overwrite their newer %s, even before the live update arrives", async (label, value, change, testId) => {
    await failedSave(label, value);
    fetchCard.mockResolvedValue(theirs(change));
    reconnect();
    expect(await screen.findByTestId(testId)).toBeInTheDocument();
    expect(putPlan).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("Keep mine and Use theirs settle a failed owner change", async () => {
    const select = await failedSave("Owner", "");
    act(() => push(theirs({ owner: priya })));
    expect(screen.getByTestId("dimension-conflict-owner-1")).toHaveTextContent("Theirs: Priya Raman");
    expectValue(select, "2");
    fireEvent.click(screen.getByRole("button", { name: "Keep mine" }));
    await waitFor(() => expect(putPlan).toHaveBeenCalledTimes(2));
    expect(sent()).toEqual({ owner_id: null, next_action: "Draft MSA", target_date: "2026-12-01" });
  });

  it("Use theirs on an owner conflict saves nothing", async () => {
    const select = await failedSave("Owner", "");
    act(() => push(theirs({ owner: priya })));
    fireEvent.click(screen.getByRole("button", { name: "Use theirs" }));
    expect(screen.queryByTestId("dimension-conflict-owner-1")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.activeElement).toBe(select);
    reconnect();
    expect(putPlan).toHaveBeenCalledTimes(1);
  });

  it("Use theirs on a text conflict drops the failed save", async () => {
    await failedSave("Next action", "Mine");
    act(() => push(theirs({ next_action: "Theirs" })));
    fireEvent.click(screen.getByRole("button", { name: "Use theirs" }));
    expect(screen.queryByRole("alert")).toBeNull();
    reconnect();
    expect(fetchCard).not.toHaveBeenCalled();
    expect(putPlan).toHaveBeenCalledTimes(1);
  });

  it("hands a re-read to onPlansRead, not onCardUpdated, so the rest of the card is left alone", async () => {
    putPlan.mockRejectedValueOnce(new Error("offline"));
    const onPlansRead = vi.fn();
    const onCardUpdated = vi.fn();
    render(<CardDimensionsSection {...props} onPlansRead={onPlansRead} onCardUpdated={onCardUpdated} card={card(plan())} />);
    const box = screen.getByLabelText("Next action");
    fireEvent.change(box, { target: { value: "Mine" } });
    fireEvent.blur(box);
    await findFilledAlert();
    const fresh = theirs({ next_action: "Theirs" });
    fetchCard.mockResolvedValue(fresh);
    retry();
    await waitFor(() => expect(onPlansRead).toHaveBeenCalledWith(fresh));
    expect(onCardUpdated).not.toHaveBeenCalled();
    expect(putPlan).toHaveBeenCalledTimes(1);
  });

  it("moves focus to the field when a manual Retry raises the notice", async () => {
    const box = await failedSave("Next action", "Mine");
    fetchCard.mockResolvedValue(theirs({ next_action: "Theirs" }));
    screen.getByRole("button", { name: "Retry" }).focus();
    retry();
    await screen.findByTestId("dimension-conflict-1");
    expect(document.activeElement).toBe(box);
  });

  it.each([
    ["Next action", "Mine", { next_action: "Theirs" }],
    ["Target date (optional)", "2026-12-10", { target_date: "2026-12-20" }],
    ["Owner", "", { owner: priya }],
  ])("moves focus from Retry to %s when a live update replaces the Retry line", async (label, value, change) => {
    const control = await failedSave(label, value);
    screen.getByRole("button", { name: "Retry" }).focus();
    act(() => push(theirs(change)));
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(document.activeElement).toBe(control);
  });

  it.each([
    ["Next action", "Mine"],
    ["Target date (optional)", "2026-12-10"],
    ["Owner", "2"],
  ])("moves focus from Retry to %s when the retry succeeds", async (label, value) => {
    const control = await failedSave(label, value);
    // No newer values on the server, so the retry saves rather than raising the conflict notice.
    fetchCard.mockResolvedValue(theirs({}));
    screen.getByRole("button", { name: "Retry" }).focus();
    retry();
    await waitFor(() => expect(putPlan).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Retry" })).toBeNull());
    expect(document.activeElement).toBe(control);
  });

  it("moves focus to the heading when an owner retry is refused and the picker is disabled", async () => {
    const owner = await failedSave("Owner", "2");
    putPlan.mockReset().mockRejectedValue({ response: { status: 403, data: {} } });
    screen.getByRole("button", { name: "Retry" }).focus();
    retry();
    await waitFor(() => expect(owner).toBeDisabled());
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "To finish" }));
  });

  it("leaves focus where it is when Retry did not have it", async () => {
    await failedSave("Next action", "Mine");
    const owner = screen.getByLabelText(/, Owner$/);
    owner.focus();
    act(() => push(theirs({ next_action: "Theirs" })));
    expect(screen.getByTestId("dimension-conflict-1")).toBeInTheDocument();
    expect(document.activeElement).toBe(owner);
  });

  // Every save sends the plan's other two parts at their server values. A pending save of another part must
  // not read as the echo of this part's own save: that hid the notice, and leaving the field wrote over theirs.
  it.each([
    { field: "Next action", mine: "Mine", edited: "Mine, edited", change: { next_action: "Theirs" }, notice: "dimension-conflict-1", other: "Owner", otherValue: "2" },
    { field: "Next action", mine: "Mine", edited: "Mine, edited", change: { next_action: "Theirs" }, notice: "dimension-conflict-1", other: "Target date (optional)", otherValue: "2026-12-05" },
    { field: "Target date (optional)", mine: "2026-12-10", edited: "2026-12-11", change: { target_date: "2026-12-20" }, notice: "dimension-conflict-date-1", other: "Owner", otherValue: "2" },
    { field: "Target date (optional)", mine: "2026-12-10", edited: "2026-12-11", change: { target_date: "2026-12-20" }, notice: "dimension-conflict-date-1", other: "Next action", otherValue: "Other" },
  ])("keeps the $field notice and saves nothing on blur while a $other save is pending", ({ field, mine, edited, change, notice, other, otherValue }) => {
    putPlan.mockReturnValue(new Promise(() => {}));
    render(<Sheet />);
    const control = byLabel(field);
    setField(control, mine);
    act(() => push(theirs(change)));
    expect(screen.getByTestId(notice)).toBeInTheDocument();
    const otherControl = byLabel(other);
    setField(otherControl, otherValue);
    if (other !== "Owner") fireEvent.blur(otherControl);
    expect(putPlan).toHaveBeenCalledTimes(1);
    setField(control, edited);
    expect(screen.getByTestId(notice)).toBeInTheDocument();
    fireEvent.blur(control);
    expect(screen.getByTestId(notice)).toBeInTheDocument();
    expect(putPlan).toHaveBeenCalledTimes(1);
    expectValue(control, edited);
  });

  // A pending save of the same part only hides a value equal to one this sheet sent: a teammate's different
  // value still raises the notice, and leaving the field does not write over it.
  it("raises the notice for their different text while its own text save is pending", () => {
    putPlan.mockReturnValue(new Promise(() => {}));
    render(<Sheet />);
    const box = screen.getByLabelText("Next action");
    fireEvent.change(box, { target: { value: "Sent" } });
    fireEvent.blur(box);
    fireEvent.change(box, { target: { value: "Sent, and more" } });
    act(() => push(theirs({ next_action: "Theirs" })));
    expect(screen.getByTestId("dimension-conflict-1")).toBeInTheDocument();
    fireEvent.blur(box);
    expect(putPlan).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["Owner", "2", { owner: priya }],
    ["Next action", "Mine", { next_action: "Mine" }],
  ])("drops the %s failure line once someone saves that very value", async (label, value, change) => {
    await failedSave(label, value);
    act(() => push(theirs(change)));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not read the echo of its own save, ahead of the response, as someone else's", async () => {
    let respond: (c: Card) => void = () => {};
    putPlan.mockReturnValue(new Promise<Card>((resolve) => { respond = resolve; }));
    render(<Sheet />);
    const box = screen.getByLabelText("Next action");
    fireEvent.change(box, { target: { value: "Sent" } });
    fireEvent.blur(box);
    fireEvent.change(box, { target: { value: "Sent, and more" } });
    const echo = theirs({ next_action: "Sent" });
    act(() => push(echo));
    expect(screen.queryByTestId("dimension-conflict-1")).toBeNull();
    await act(async () => { respond(echo); });
    expect(screen.queryByTestId("dimension-conflict-1")).toBeNull();
    expect(box).toHaveValue("Sent, and more");
  });

  it("does not note its own owner change when the echo beats the response", () => {
    putPlan.mockReturnValue(new Promise(() => {}));
    render(<Sheet />);
    setField(screen.getByLabelText(/, Owner$/), "2");
    act(() => push(theirs({ owner: priya })));
    expect(screen.queryByTestId("dimension-remote-owner-1")).toBeNull();
  });

  it("does not raise a notice for typing on during a date save", async () => {
    let respond: (c: Card) => void = () => {};
    putPlan.mockReturnValue(new Promise<Card>((resolve) => { respond = resolve; }));
    render(<Sheet />);
    const input = screen.getByLabelText("Target date (optional)");
    fireEvent.change(input, { target: { value: "2026-12-10" } });
    fireEvent.blur(input);
    fireEvent.change(input, { target: { value: "2026-12-11" } });
    await act(async () => { respond(theirs({ target_date: "2026-12-10" })); });
    expect(screen.queryByTestId("dimension-conflict-date-1")).toBeNull();
    expect(input).toHaveValue("2026-12-11");
  });

  it("retries the latest draft, not the text captured at failure", async () => {
    const box = await failedSave("Next action", "Mine");
    fireEvent.change(box, { target: { value: "Mine, longer" } });
    fetchCard.mockResolvedValue(theirs({}));
    reconnect();
    await waitFor(() => expect(putPlan).toHaveBeenCalledTimes(2));
    expect(sent().next_action).toBe("Mine, longer");
  });

  it("keeps the error and sends nothing when the card can't be re-read", async () => {
    await failedSave("Next action", "Mine");
    fetchCard.mockRejectedValue(new Error("still offline"));
    retry();
    await waitFor(() => expect(screen.getByRole("button", { name: "Retry" })).not.toHaveAttribute("aria-disabled"));
    expect(fetchCard).toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't save. Your text is kept here.");
    expect(putPlan).toHaveBeenCalledTimes(1);
  });
});

describe("overlapping saves, superseded failures and stale re-reads", () => {
  let push: (c: Card) => void;
  function Sheet() {
    const [current, setCurrent] = useState(() => card(plan({ target_date: "2026-12-01" })));
    useEffect(() => { push = setCurrent; }, []);
    return <CardDimensionsSection {...props} card={current} onCardUpdated={setCurrent} />;
  }
  const at = (version: number, extra: Record<string, unknown>) =>
    ({ ...card(plan({ target_date: "2026-12-01", updated_at: `2026-11-21T10:0${version}:00Z`, ...extra })), version }) as Card;
  const deferred = () => {
    let resolve!: (c: Card) => void;
    let reject!: (e: Error) => void;
    const promise = new Promise<Card>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
  };
  const reconnect = () => act(async () => { window.dispatchEvent(new Event("online")); });

  it.each([
    ["Next action", "next_action", "X", "X more", false],
    ["Next action", "next_action", "X", "X more", true],
    ["Target date (optional)", "target_date", "2026-12-10", "2026-12-11", false],
    ["Target date (optional)", "target_date", "2026-12-10", "2026-12-11", true],
  ])("keeps the failure of the later of two %s saves (%s; second fails first: %#)", async (label, key, first, second, secondFailsFirst) => {
    const one = deferred();
    const two = deferred();
    putPlan.mockReturnValueOnce(one.promise).mockReturnValueOnce(two.promise);
    render(<Sheet />);
    const control = byLabel(label);
    for (const value of [first, second]) {
      setField(control, value);
      fireEvent.blur(control);
    }
    const succeed = () => act(async () => { one.resolve(at(2, { [key]: first })); });
    const fail = () => act(async () => { two.reject(new Error("offline")); });
    if (secondFailsFirst) { await fail(); await succeed(); } else { await succeed(); await fail(); }
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't save.");
    expectValue(control, second);
    fetchCard.mockResolvedValue(at(2, { [key]: first }));
    putPlan.mockResolvedValue(at(3, { [key]: second }));
    await reconnect();
    expect(putPlan).toHaveBeenLastCalledWith(3, 7, 1, expect.objectContaining({ [key]: second }));
  });

  it.each([
    ["Owner", "2", { owner: priya }, { owner: marcus }, "1"],
    ["Next action", "Mine", { next_action: "Mine" }, { next_action: "Draft MSA" }, "Draft MSA"],
    ["Target date (optional)", "2026-12-10", { target_date: "2026-12-10" }, { target_date: "2026-12-01" }, "2026-12-01"],
  ])("drops a failed %s save once someone saves that value, for good", async (label, value, same, back, shown) => {
    putPlan.mockRejectedValueOnce(new Error("offline"));
    render(<Sheet />);
    const control = byLabel(label);
    setField(control, value);
    if (label !== "Owner") fireEvent.blur(control);
    await findFilledAlert();
    act(() => push(at(2, same)));
    act(() => push(at(3, back)));
    expect(screen.queryByRole("alert")).toBeNull();
    expectValue(control, shown);
    await reconnect();
    fireEvent.blur(control);
    expect(fetchCard).not.toHaveBeenCalled();
    expect(putPlan).toHaveBeenCalledTimes(1);
  });

  const failedText = async () => {
    putPlan.mockRejectedValueOnce(new Error("offline")).mockResolvedValue(at(4, { next_action: "Mine" }));
    render(<Sheet />);
    const box = screen.getByLabelText("Next action");
    fireEvent.change(box, { target: { value: "Mine" } });
    fireEvent.blur(box);
    await findFilledAlert();
  };

  it("reads again when the retry's read is older than the card", async () => {
    await failedText();
    const slow = deferred();
    fetchCard.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(at(3, { target_date: "2026-12-24" }));
    await reconnect();
    act(() => push(at(3, { target_date: "2026-12-24" })));
    await act(async () => { slow.resolve(at(1, {})); });
    expect(fetchCard).toHaveBeenCalledTimes(2);
    expect(putPlan).toHaveBeenLastCalledWith(3, 7, 1, { owner_id: 1, next_action: "Mine", target_date: "2026-12-24" });
  });

  it("sends nothing and keeps Retry when the card still reads older", async () => {
    await failedText();
    act(() => push(at(3, { target_date: "2026-12-24" })));
    fetchCard.mockResolvedValue(at(1, {}));
    await reconnect();
    expect(fetchCard).toHaveBeenCalledTimes(2);
    expect(putPlan).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });
});

describe("history read states", () => {
  it("announces that the section is loading on the first read only", async () => {
    const view = render(<CardDimensionsSection {...props} card={card(plan())} />);
    expect(screen.getByText('Loading the "To finish" section')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Loading the "To finish" section')).toBeNull());
    getActivities.mockReturnValue(new Promise(() => {}));
    view.rerender(<CardDimensionsSection {...props} card={card(plan({ updated_at: T1 }))} />);
    expect(screen.getByText("Last value change: loading")).toBeInTheDocument();
    expect(screen.queryByText('Loading the "To finish" section')).toBeNull();
  });

  it("shows the error with its icon and re-reads when the browser comes back online", async () => {
    getActivities.mockRejectedValueOnce(new Error("offline"));
    render(<CardDimensionsSection {...props} card={card(plan())} />);
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent('The "To finish" section didn\'t load.'));
    expect(screen.getByTestId("dimension-history-error-icon").querySelector('[data-status-icon="warning"]')).not.toBeNull();
    act(() => { window.dispatchEvent(new Event("online")); });
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(getActivities).toHaveBeenCalledTimes(2);
  });
});

describe("Last value change", () => {
  it("keeps a value that itself contains ' to ' whole", async () => {
    getActivities.mockResolvedValue([{ ...edit("custom_field_changed", T0, marcus), from_value: "Draft sent to legal", to_value: "Redlines with customer" }]);
    render(<CardDimensionsSection {...props} card={card(plan())} />);
    expect(await screen.findByText("Last value change Draft sent to legal to Redlines with customer · Marcus Hale, 11/21/2026")).toBeInTheDocument();
  });
});

describe("History pointer", () => {
  it("says Plan edits are in History and links to it", () => {
    const onOpenHistory = vi.fn();
    render(<CardDimensionsSection {...props} onOpenHistory={onOpenHistory} card={card(plan())} />);
    expect(screen.getByText("Every card on this board has this same list. Values save when you pick one; owner, date and next action save when you leave the field.")).toBeInTheDocument();
    expect(screen.getByText(/Plan edits are in/)).toHaveTextContent("Plan edits are in History.");
    fireEvent.click(screen.getByRole("button", { name: "History" }));
    expect(onOpenHistory).toHaveBeenCalled();
  });

  it("does not mention picking a value when the swimlane sets every item (#2974)", () => {
    const exempt = { ...board, swimlanes: [{ ...board.swimlanes[0], not_applicable_field_ids: [1] }] } as unknown as BoardFull;
    render(<CardDimensionsSection {...props} board={exempt} card={card(plan())} />);
    expect(screen.getByText("Every card on this board has this same list. Owner, date and next action save when you leave the field.")).toBeInTheDocument();
  });

  it("does not explain saving to someone who cannot edit (#2974)", () => {
    render(<CardDimensionsSection {...props} canEdit={false} card={card(plan())} />);
    expect(screen.getByText("Every card on this board has this same list.")).toBeInTheDocument();
    expect(screen.queryByText(/Values save when/)).toBeNull();
  });

  it("is plain text without a History handler", () => {
    render(<CardDimensionsSection {...props} card={card(plan())} />);
    expect(screen.queryByRole("button", { name: "History" })).toBeNull();
    expect(screen.getByText(/Plan edits are in History\./)).toBeInTheDocument();
  });
});
