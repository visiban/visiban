import { describe, it, expect, vi, afterEach } from "vitest";
import { render, fireEvent, cleanup } from "@testing-library/react";
import BoardCell from "../components/Board/BoardCell";
import type { Card, Column, Swimlane } from "../types";

// #3194: BoardCell must hand `canConfigureColumns` to the real CardItem. CardItem's own tests pass
// the prop directly; these fail when the cell stops forwarding it.
vi.mock("@dnd-kit/core", () => ({
  useDroppable: () => ({ setNodeRef: () => {}, isOver: false }),
  useDraggable: () => ({ attributes: {}, listeners: {}, setNodeRef: () => {}, isDragging: false }),
}));
vi.mock("@dnd-kit/sortable", () => ({
  SortableContext: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  verticalListSortingStrategy: {},
  rectSortingStrategy: {},
}));
vi.mock("../api/cards", () => ({ createCard: vi.fn() }));

const DAY = 86_400_000;
const ago = (d: number) => new Date(Date.now() - d * DAY).toISOString();
const column = { id: 10, uid: "coluid000001", name: "Review", position: 0, color: "#3B82F6", wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null, effective_staleness_threshold_days: 14, staleness_source: "column" } as Column;
const swimlane = { id: 20, uid: "laneuid00001", name: "Customer A", contact_email: "", notes: "", position: 0, color: "#6B7280", is_collapsed: false, created_at: "2026-01-01", wip_limit: null, weight_limit: null, limit_enforcement: null, limit_column_ids: null, health_status: null, effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null } as Swimlane;
const card = { id: 1, uid: "carduid00001", column: 10, swimlane: 20, title: "Stale card", description: "", priority: "low", assignee: null, labels: [], due_date: null, weight: 1, position: 0, created_by: { id: 1, username: "u", display_name: "U", avatar_url: "" }, created_at: ago(99), updated_at: ago(1), last_moved_at: ago(1), column_entered_at: ago(15), attachment_count: 0, checklist_total: 0, checklist_done: 0, is_stale: true, archived_at: null, version: 1, custom_field_values: [], blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: "" } as Card;

function tooltip(canConfigureColumns: boolean): string {
  const { container, unmount } = render(
    <BoardCell
      drag={null} column={column} swimlane={swimlane} cards={[card]} boardId={1} canEdit={false} closeEditorOnEnter={false}
      filteredCardIds={null} selectedCardIds={new Set()} onToggleCardSelection={vi.fn()} onCardClick={vi.fn()} onCardAdded={vi.fn()}
      staleness_threshold_days={7} stale_warning_pct={50} canConfigureColumns={canConfigureColumns}
    />,
  );
  fireEvent.mouseEnter(container.querySelector("[data-card-id]") as HTMLElement);
  const text = document.querySelector('[role="tooltip"]')?.textContent ?? "";
  unmount();
  return text;
}

describe("canConfigureColumns wiring (#3194)", () => {
  afterEach(cleanup);

  it("BoardCell: the card tooltip names the threshold and source for an admin only", () => {
    const admin = tooltip(true);
    expect(admin).toMatch(/14 days/);
    expect(admin).toMatch(/set on this column/);
    const reader = tooltip(false);
    expect(reader).toContain("Stale: 15 days in Review");
    expect(reader).not.toMatch(/14|set on this column/);
  });
});
