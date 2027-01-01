import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PeopleContext } from "../contexts/PeopleContext";
import { ToastProvider } from "../contexts/ToastContext";
import CardSummary from "../components/Card/CardSummary";
import { buildPeople } from "../utils/people";
import type { BoardFull, Card, EffectiveBoardMember } from "../types";

// #1392: a person field edited from the card summary. The picker's menu is portaled to document.body.

const updateCard = vi.fn();
vi.mock("../api/cards", () => ({ updateCard: (...a: unknown[]) => updateCard(...a) }));

const member = (id: number, name: string): EffectiveBoardMember => ({
  id, role: "member", joined_at: "2026-01-01T00:00:00Z",
  user: { id, username: `u${id}`, display_name: name, avatar_url: null } as unknown as EffectiveBoardMember["user"],
});
const PEOPLE = buildPeople([member(2, "Ana Li"), member(3, "Priya Shah")], 1);

const board = {
  id: 1, current_user_role: "admin",
  columns: [{ id: 2, name: "Qualified", position: 0 }],
  swimlanes: [{ id: 5, name: "North America" }],
  cards: [],
  custom_field_definitions: [{ id: 1, name: "AE", field_type: "person", choices: [], position: 0, show_on_card: true }],
} as unknown as BoardFull;

const card = {
  id: 9, column: 2, swimlane: 5, title: "Sakura", description: "", due_date: null, assignee: null, version: 3,
  last_moved_at: null, created_at: "2026-01-01T00:00:00Z", labels: [],
  custom_field_values: [{ field_definition: 1, value: "2" }],
} as unknown as Card;

const onClose = vi.fn();
const tree = (c: Card = card) => (
  <ToastProvider>
    <PeopleContext.Provider value={PEOPLE}>
      <button type="button">Elsewhere</button>
      <CardSummary card={c} board={board} canEdit onClose={onClose} onOpenCard={vi.fn()} onMoveCard={vi.fn()} />
    </PeopleContext.Provider>
  </ToastProvider>
);

async function openPicker(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByTestId("summary-edit-1"));
  await user.click(screen.getByRole("button", { name: "Ana Li, AE" }));
  return screen.getByRole("menu");
}

describe("CardSummary person field (#1392)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    updateCard.mockImplementation(async () => ({ ...card }));
  });

  it("names the person on the edit button, never the id", () => {
    render(tree());
    expect(screen.getByTestId("summary-edit-1")).toHaveAccessibleName("AE: Ana Li, edit");
  });

  it("names the other person in the conflict notice", async () => {
    const user = userEvent.setup();
    const { rerender } = render(tree());
    await user.click(screen.getByTestId("summary-edit-1"));
    rerender(tree({ ...card, version: 4, custom_field_values: [{ field_definition: 1, value: "3" }] } as Card));
    await user.click(screen.getByTestId("quick-edit-save"));
    expect(screen.getByTestId("quick-edit-notice")).toHaveTextContent('it is now "Priya Shah"');
    expect(updateCard).not.toHaveBeenCalled();
  });

  it("keeps the summary open while a person is picked, and saves them", async () => {
    const user = userEvent.setup();
    render(tree());
    await openPicker(user);
    await user.click(screen.getByRole("menuitemradio", { name: /Priya Shah/ }));
    expect(onClose).not.toHaveBeenCalled();
    await user.click(screen.getByTestId("quick-edit-save"));
    expect(updateCard).toHaveBeenCalledWith(1, 9, { custom_field_values: [{ field_definition: 1, value: "3" }] });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("keeps the editor open when the picker's own list scrolls", async () => {
    const user = userEvent.setup();
    render(tree());
    const menu = await openPicker(user);
    const list = screen.getByRole("menuitemradio", { name: /Priya Shah/ }).closest(".overflow-y-auto") as HTMLElement;
    expect(menu).toContainElement(list);
    act(() => { fireEvent.scroll(list); });
    expect(screen.getByTestId("custom-field-quick-edit-popover")).toBeInTheDocument();
  });

  it("still closes the summary on a real outside press", async () => {
    const user = userEvent.setup();
    render(tree());
    await openPicker(user);
    await user.click(screen.getByRole("button", { name: "Elsewhere" }));
    expect(onClose).toHaveBeenCalled();
    expect(screen.queryByTestId("custom-field-quick-edit-popover")).toBeNull();
  });
});
