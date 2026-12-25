import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, fireEvent } from "@testing-library/react";
import CardDimensionsSection from "../components/Card/CardDimensionsSection";
import ChecklistItemControls from "../components/Card/ChecklistItemControls";
import { useEscapeStack } from "../hooks/useEscapeStack";
import type { BoardFull, BoardUser, Card, CardChecklistItem, CustomFieldDefinition } from "../types";

const putPlan = vi.fn();
vi.mock("../api/cards", () => ({
  getCardActivities: () => Promise.resolve([]),
  patchDimensionPlan: (...a: unknown[]) => putPlan(...a),
  getCard: vi.fn(),
}));

/** #3466: a picked date survives the card closing and the page being hidden. */
const hidePage = () => act(() => { window.dispatchEvent(new Event("pagehide")); });

const board = {
  id: 3, columns: [{ id: 1, name: "Todo", position: 0 }], swimlanes: [{ id: 1, name: "EMEA", not_applicable_field_ids: [] }], members: [],
  custom_field_definitions: [{
    id: 1, name: "Legal review", field_type: "dropdown", choices: ["Pending"], position: 1, is_dimension: true, choice_resolutions: {},
  }] as unknown as CustomFieldDefinition[],
} as unknown as BoardFull;
const card = (target_date: string | null) => ({
  id: 7, column: 1, swimlane: 1, version: 1, dimension_states: [], custom_field_values: [],
  dimension_plans: [{ field_id: 1, owner: null, next_action: "Draft", target_date, updated_at: target_date ?? "t0" }],
}) as unknown as Card;

function Section({ date, onClose }: { date: string | null; onClose?: () => void }) {
  useEscapeStack(() => { onClose?.(); }, 30);
  return <CardDimensionsSection board={board} card={card(date)} canEdit onCardUpdated={vi.fn()} onChangeValue={vi.fn()} />;
}
const target = () => screen.getByLabelText("Target date (optional)") as HTMLInputElement;
const pick = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const partial = (el: HTMLElement) => Object.defineProperty(el, "validity", { configurable: true, value: { badInput: true } });
const sentDate = (d: string) => expect.objectContaining({ target_date: d });

// Braces: a mock returned from beforeEach is run as a cleanup.
beforeEach(() => { putPlan.mockReset().mockReturnValue(new Promise(() => {})); });
afterEach(() => vi.restoreAllMocks());

describe("dimension target date (#3466)", () => {
  it("saves a picked date when the card closes", () => {
    const view = render(<Section date="2026-12-01" />);
    pick(target(), "2026-12-10");
    view.unmount();
    expect(putPlan).toHaveBeenCalledTimes(1);
    expect(putPlan).toHaveBeenCalledWith(3, 7, 1, sentDate("2026-12-10"));
  });

  it("saves once on page hide, and not again on close", () => {
    const view = render(<Section date="2026-12-01" />);
    pick(target(), "2026-12-10");
    hidePage();
    hidePage();
    view.unmount();
    expect(putPlan).toHaveBeenCalledTimes(1);
  });

  it("does not resend a date that blur already sent", () => {
    const view = render(<Section date="2026-12-01" />);
    pick(target(), "2026-12-10");
    fireEvent.blur(target());
    view.unmount();
    expect(putPlan).toHaveBeenCalledTimes(1);
  });

  it("drops a partly typed year", () => {
    const view = render(<Section date="2026-12-01" />);
    pick(target(), "0002-12-10");
    hidePage();
    view.unmount();
    expect(putPlan).not.toHaveBeenCalled();
  });

  it("does not overwrite a change made elsewhere", () => {
    const view = render(<Section date="2026-12-01" />);
    pick(target(), "2026-12-10");
    view.rerender(<Section date="2026-12-20" />);
    hidePage();
    view.unmount();
    expect(putPlan).not.toHaveBeenCalled();
  });

  it("Escape puts the saved date back and leaves the card open", () => {
    const onClose = vi.fn();
    const view = render(<Section date="2026-12-01" onClose={onClose} />);
    target().focus();
    pick(target(), "2026-12-10");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(target()).toHaveValue("2026-12-01");
    expect(onClose).not.toHaveBeenCalled();
    view.unmount();
    expect(putPlan).not.toHaveBeenCalled();
  });

  it("does not clear the date when a half-typed one loses focus", () => {
    render(<Section date="2026-12-01" />);
    pick(target(), "");
    partial(target());
    fireEvent.blur(target());
    expect(putPlan).not.toHaveBeenCalled();
    expect(target()).toHaveValue("2026-12-01");
  });
});

const item = (due_date: string | null): CardChecklistItem =>
  ({ id: 1, text: "Write spec", is_checked: false, position: 0, created_by: { id: 1 } as BoardUser, assignee: null, due_date });
const onSave = vi.fn();
const controls = (date: string | null) => <ChecklistItemControls item={item(date)} members={[]} canEdit today="2026-11-13" onSave={onSave} />;
const openDate = (date: string | null = "2026-12-01") => {
  const view = render(controls(date));
  fireEvent.click(screen.getByRole("button", { name: /due date for Write spec/i }));
  return { view, input: screen.getByLabelText(/due date for Write spec/i, { selector: "input" }) as HTMLInputElement };
};

describe("checklist item date (#3466)", () => {
  beforeEach(() => { onSave.mockReset(); });

  it("saves a picked date when the card closes", () => {
    const { view, input } = openDate();
    pick(input, "2026-12-10");
    view.unmount();
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith({ due_date: "2026-12-10" });
  });

  it("saves once on page hide, closing the input", () => {
    const { view, input } = openDate(null);
    pick(input, "2026-12-10");
    hidePage();
    hidePage();
    view.unmount();
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("drops a partly typed year", () => {
    const { view, input } = openDate();
    pick(input, "0020-12-10");
    hidePage();
    view.unmount();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("does not clear the date when a half-typed one loses focus", () => {
    const { input } = openDate();
    pick(input, "");
    partial(input);
    fireEvent.blur(input);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("follows a change elsewhere when nothing was picked, and leaving does not overwrite it", () => {
    const { view, input } = openDate();
    view.rerender(controls("2026-12-20"));
    expect(input).toHaveValue("2026-12-20");
    fireEvent.blur(input);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("holds a picked date against a change elsewhere: announced, not flushed", () => {
    const { view, input } = openDate();
    pick(input, "2026-12-10");
    view.rerender(controls("2026-12-20"));
    expect(screen.getByRole("status")).toHaveTextContent('Changed elsewhere to "December 20". Saving replaces it.');
    hidePage();
    view.unmount();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("says when it was cleared elsewhere, and leaving the field saves", () => {
    const { view, input } = openDate();
    pick(input, "2026-12-10");
    view.rerender(controls(null));
    expect(screen.getByRole("status")).toHaveTextContent("Cleared elsewhere.");
    fireEvent.blur(input);
    expect(onSave).toHaveBeenCalledWith({ due_date: "2026-12-10" });
  });

  it("Use theirs drops the draft; moving to the button is not leaving", () => {
    const { view, input } = openDate();
    pick(input, "2026-12-10");
    view.rerender(controls("2026-12-20"));
    const theirs = screen.getByRole("button", { name: "Use theirs" });
    fireEvent.blur(input, { relatedTarget: theirs });
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.click(theirs);
    expect(input).toHaveValue("2026-12-20");
    expect(screen.queryByRole("button", { name: "Use theirs" })).toBeNull();
    fireEvent.blur(input);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("leaving the Use theirs button saves the held draft", () => {
    const { view, input } = openDate();
    pick(input, "2026-12-10");
    view.rerender(controls("2026-12-20"));
    fireEvent.blur(screen.getByRole("button", { name: "Use theirs" }));
    expect(onSave).toHaveBeenCalledWith({ due_date: "2026-12-10" });
  });

  it("Escape discards the picked date and returns focus to the date button", () => {
    const { view, input } = openDate();
    pick(input, "2026-12-10");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /due date for Write spec/i }));
    view.unmount();
    expect(onSave).not.toHaveBeenCalled();
  });
});
