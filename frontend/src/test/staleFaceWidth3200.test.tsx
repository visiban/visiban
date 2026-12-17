import { describe, it, expect, vi } from "vitest";
import { render } from "@testing-library/react";
import CardItem from "../components/Card/CardItem";
import type { Card, Column } from "../types";

// #3200: the card face reads "Stale: 14 days in Review" and drops to "Stale 14d" only when the
// measured width leaves less than 180px after the due date. jsdom has no layout, so the measured
// width is mocked.
let width = 0;
vi.mock("../hooks/useContentWidth", () => ({ useContentWidth: () => width }));
vi.mock("@dnd-kit/core", () => ({
  useDraggable: () => ({ attributes: {}, listeners: {}, setNodeRef: () => {}, isDragging: false }),
}));

const DAY = 86_400_000;
const ago = (d: number) => new Date(Date.now() - d * DAY).toISOString();
const card = { id: 1, uid: "carduid00001", title: "Stale card", description: "", priority: "low", assignee: null, labels: [], due_date: null, weight: 1, position: 0, swimlane: 20, attachment_count: 0, checklist_total: 0, checklist_done: 0, custom_field_values: [], blocker_count: 0, external_ref: null, is_blocked: false, archived_at: null, version: 1, updated_at: ago(1), created_by: { id: 1, username: "u", display_name: "U", avatar_url: "" }, column: 10, is_stale: true, column_entered_at: ago(14.9), last_moved_at: ago(1), created_at: ago(99), blocked_at: null, blocked_reason: "" } as Card;
const column = { id: 10, name: "Review", is_done: false, effective_staleness_threshold_days: 14, staleness_source: "column" } as Column;

const face = (c: Card = card) => {
  const { container, unmount } = render(<CardItem card={c} density="comfortable" staleness_threshold_days={14} staleColumn={column} />);
  const text = container.querySelector('[data-testid="card-status-line"]')?.textContent ?? "";
  unmount();
  return text;
};

describe("card face width switch (#3200)", () => {
  it.each([
    [0, "Stale: 14 days in Review"], // unknown width: the long form
    [180, "Stale: 14 days in Review"],
    [179, "Stale 14d"],
    [300, "Stale: 14 days in Review"],
  ])("width %s reads %s", (w, text) => {
    width = w;
    expect(face()).toBe(text);
  });

  it("lets a long column name wrap inside the card instead of pushing it wider", () => {
    width = 300;
    const long = { ...column, name: "Waiting on third-party security review and legal sign-off" } as Column;
    const { container } = render(<CardItem card={card} density="comfortable" staleness_threshold_days={14} staleColumn={long} />);
    const line = container.querySelector('[data-testid="card-status-line"]') as HTMLElement;
    expect(line.textContent).toContain("in Waiting on third-party security review and legal sign-off");
    // jsdom has no layout: assert the classes that let the line shrink and wrap (not shrink-0 / truncate).
    expect(line.className).toContain("min-w-0");
    expect(line.className).toContain("max-w-full");
    expect(line.className).toContain("break-words");
    expect(line.className).not.toContain("shrink-0");
    expect(line.className).not.toContain("truncate");
  });

  it("reserves room for the due date before comparing", () => {
    width = 250;
    expect(face({ ...card, due_date: "2099-01-01" })).toBe("Stale 14d");
  });
});
