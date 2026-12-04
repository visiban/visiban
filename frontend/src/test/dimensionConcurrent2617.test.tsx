import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import CardDimensionsSection from "../components/Card/CardDimensionsSection";
import { changedAgo, planEditFor, shortDate } from "../utils/dimensionPanel";
import type { BoardFull, Card, CardActivity, CustomFieldDefinition } from "../types";

/**
 * #2617 remainder: the concurrent-edit notice (Keep mine / Use theirs; a draft is never overwritten),
 * "Updated by {person} just now" on fields not being edited, Retry on reconnect, and the History pointer.
 */

const getActivities = vi.fn();
const putPlan = vi.fn();
vi.mock("../api/cards", () => ({
  getCardActivities: (...a: unknown[]) => getActivities(...a),
  putDimensionPlan: (...a: unknown[]) => putPlan(...a),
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

const props = { board, canEdit: true, onCardUpdated: vi.fn(), onChangeValue: vi.fn() };

beforeEach(() => {
  getActivities.mockReset().mockResolvedValue([]);
  putPlan.mockReset();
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
    expect(screen.getByRole("combobox", { name: "Owner" })).toHaveValue("2");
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
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't save. Your text is kept here.");
    act(() => { window.dispatchEvent(new Event("online")); });
    await waitFor(() => expect(putPlan).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });
});

describe("history read states", () => {
  it("announces Loading dimensions on the first read only", async () => {
    const view = render(<CardDimensionsSection {...props} card={card(plan())} />);
    expect(screen.getByText("Loading dimensions")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText("Loading dimensions")).toBeNull());
    getActivities.mockReturnValue(new Promise(() => {}));
    view.rerender(<CardDimensionsSection {...props} card={card(plan({ updated_at: T1 }))} />);
    expect(screen.getByText("Last value change: loading")).toBeInTheDocument();
    expect(screen.queryByText("Loading dimensions")).toBeNull();
  });

  it("shows the error with its icon and re-reads when the browser comes back online", async () => {
    getActivities.mockRejectedValueOnce(new Error("offline"));
    render(<CardDimensionsSection {...props} card={card(plan())} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Dimension history didn't load.");
    expect(screen.getByTestId("dimension-history-error-icon")).toBeInTheDocument();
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
    expect(screen.getByText("Plans save when you leave a field. Last value change and Value history list value changes only.")).toBeInTheDocument();
    expect(screen.getByText(/Plan edits are in/)).toHaveTextContent("Plan edits are in History.");
    fireEvent.click(screen.getByRole("button", { name: "History" }));
    expect(onOpenHistory).toHaveBeenCalled();
  });

  it("is plain text without a History handler", () => {
    render(<CardDimensionsSection {...props} card={card(plan())} />);
    expect(screen.queryByRole("button", { name: "History" })).toBeNull();
    expect(screen.getByText(/Plan edits are in History\./)).toBeInTheDocument();
  });
});
