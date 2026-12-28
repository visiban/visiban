// #3452 (WCAG 1.4.13): the pointer can cross onto the card face's aging tooltip and the column header's name
// tooltip; both still close once the pointer has left trigger and box, and on Escape.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, renderHook, fireEvent, act } from "@testing-library/react";
import CardItem from "../components/Card/CardItem";
import { HOVER_GRACE_MS, useHoverGrace } from "../hooks/useHoverGrace";
import type { Card } from "../types";

function makeCard(): Card {
  return {
    id: 7, uid: "carduid00007", column: 10, swimlane: 20, title: "Fix payout rounding",
    description: "", priority: "low", assignee: null, labels: [], due_date: null, weight: 1, position: 0,
    created_by: { id: 1, username: "alice", display_name: "Alice", avatar_url: "" },
    created_at: "2026-10-03T00:00:00Z", updated_at: "2026-10-03T00:00:00Z", last_moved_at: null,
    attachment_count: 0, checklist_total: 0, checklist_done: 0, is_stale: false, archived_at: null, version: 1,
    custom_field_values: [], blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: "",
  };
}

const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const tip = () => document.querySelector<HTMLElement>('[role="tooltip"]');

function renderStale(onClick = vi.fn()) {
  const moved = new Date(Date.now() - 40 * 86_400_000).toISOString();
  const { container } = render(<CardItem card={{ ...makeCard(), is_stale: true, last_moved_at: moved }} onClick={onClick} />);
  const face = container.querySelector<HTMLElement>("[data-card-id]")!;
  fireEvent.mouseEnter(face);
  return { face, onClick };
}

describe("hoverable tooltips (#3452)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("the card tooltip survives the pointer crossing onto it, then closes when it leaves", () => {
    const { face } = renderStale();
    expect(tip()!.className).not.toContain("pointer-events-none");
    fireEvent.mouseLeave(face);
    // The gap: a move that is over neither the card nor the box must not end the hover at once.
    fireEvent.pointerMove(document.body);
    fireEvent.pointerMove(document.body);
    tick(HOVER_GRACE_MS - 1);
    expect(tip()).not.toBeNull();
    fireEvent.mouseEnter(tip()!);
    fireEvent.pointerMove(tip()!);
    tick(HOVER_GRACE_MS * 3);
    expect(tip()).not.toBeNull();
    fireEvent.mouseLeave(tip()!);
    tick(HOVER_GRACE_MS);
    expect(tip()).toBeNull();
  });

  it("a click or press in the card tooltip does not open the card", () => {
    const { onClick } = renderStale();
    fireEvent.pointerDown(tip()!);
    fireEvent.click(tip()!);
    expect(onClick).not.toHaveBeenCalled();
    expect(tip()).not.toBeNull();
  });

  it("a right-click in the card tooltip does not reach the cell, which would open Add card", () => {
    const onContextMenu = vi.fn();
    const moved = new Date(Date.now() - 40 * 86_400_000).toISOString();
    const { container } = render(
      <div onContextMenu={onContextMenu}><CardItem card={{ ...makeCard(), is_stale: true, last_moved_at: moved }} onClick={vi.fn()} /></div>,
    );
    fireEvent.mouseEnter(container.querySelector("[data-card-id]")!);
    fireEvent.contextMenu(tip()!);
    expect(onContextMenu).not.toHaveBeenCalled();
  });

  it("a press outside ends the hover at once, and leaving does not open the summary", () => {
    const { face } = renderStale();
    fireEvent.mouseLeave(face);
    tick(1000);
    expect(tip()).toBeNull();
    expect(document.querySelector("[data-card-peek]")).toBeNull();
    fireEvent.mouseEnter(face);
    fireEvent.pointerDown(document.body);
    expect(tip()).toBeNull();
  });

  it("useHoverGrace keeps the first pending end, and cancel drops it", () => {
    const end = vi.fn();
    const { result, unmount } = renderHook(() => useHoverGrace());
    result.current.later(end);
    tick(HOVER_GRACE_MS / 2);
    result.current.later(end);
    tick(HOVER_GRACE_MS / 2);
    expect(end).toHaveBeenCalledTimes(1);
    result.current.later(end);
    result.current.cancel();
    result.current.later(end);
    unmount();
    tick(HOVER_GRACE_MS * 2);
    expect(end).toHaveBeenCalledTimes(1);
  });
});
