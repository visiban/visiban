import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GroupHistoryEntry } from "../types";

const api = vi.hoisted(() => ({ getGroupHistory: vi.fn(), undoGroupMove: vi.fn() }));
vi.mock("../api/groups", () => api);
const notify = vi.fn();
vi.mock("../contexts/useToast", () => ({ useToast: () => ({ notify, dismiss: vi.fn() }) }));

import GroupHistoryTab from "../components/Group/History/GroupHistoryTab";
import { MemoryRouter } from "react-router-dom";
import GroupPageTabs from "../components/Group/GroupPageTabs";
import { UNDO_MOVE_TOAST_KEY, UNDO_WINDOW_MS, useUndoMoveToast } from "../components/Group/useUndoMoveToast";
import { secondsLeft, useCountdownSeconds } from "../hooks/useCountdownSeconds";

const NOW = Date.parse("2026-12-12T12:00:00Z");
const user = (username: string, display_name = "") => ({ id: username.length, username, display_name, avatar_url: null }) as unknown as GroupHistoryEntry["actor"];
const ref = (id: number | null, name: string | null, visible = true) => ({ id, name, visible });

function entry(over: Partial<GroupHistoryEntry> = {}): GroupHistoryEntry {
  return {
    id: 1, event: "group.moved", created_at: new Date(NOW).toISOString(), source: "api",
    actor: user("kelly", "Kelly Hair"), group: ref(7, "Infrastructure"),
    from_parent: ref(2, "Platform"), to_parent: ref(3, "Backend"),
    subject_user: null, from_role: null, to_role: null, groups_moved: 7, boards_moved: 5,
    access_lost: 6, access_gained: 11, access_changed: 3, cards_affected: 12, card_assignment: "keep_flag",
    undoes: null, undone_at: null, undo_deadline: new Date(NOW + 8_000).toISOString(),
    ...over,
  };
}

const ROLE = entry({
  id: 2, event: "group.role_changed", created_at: new Date(NOW - 2 * 86_400_000).toISOString(),
  actor: user("maya", "Maya Rivera"), subject_user: user("jordan", "Jordan Tran"),
  from_parent: null, to_parent: null, from_role: "member", to_role: "admin", groups_moved: null,
  boards_moved: null, access_lost: null, access_gained: null, access_changed: null, cards_affected: null,
  card_assignment: null, undo_deadline: null,
});

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW });
  api.getGroupHistory.mockReset();
  api.undoGroupMove.mockReset();
  notify.mockReset();
});
afterEach(() => vi.useRealTimers());

describe("secondsLeft / useCountdownSeconds", () => {
  it("rounds up, floors at 0 and treats null or garbage as 0", () => {
    expect(secondsLeft(new Date(NOW + 7_200).toISOString(), NOW)).toBe(8);
    expect(secondsLeft(new Date(NOW - 1).toISOString(), NOW)).toBe(0);
    expect(secondsLeft(null, NOW)).toBe(0);
    expect(secondsLeft("not a date", NOW)).toBe(0);
  });

  it("counts down from the deadline and stops at 0", () => {
    const { result } = renderHook(() => useCountdownSeconds(new Date(NOW + 3_000).toISOString()));
    expect(result.current).toBe(3);
    act(() => { vi.advanceTimersByTime(3_500); });
    expect(result.current).toBe(0);
  });

  it("arms the countdown in the commit that paints it, and re-renders a deadline that passed before the effect", () => {
    const d = new Date(NOW + 1_000).toISOString();
    let jump = false;
    const { result, rerender } = renderHook(({ deadline }) => {
      const v = useCountdownSeconds(deadline);
      // The clock passes the deadline between this render and its effect.
      if (jump) { jump = false; vi.setSystemTime(NOW + 2_000); }
      return v;
    }, { initialProps: { deadline: null as string | null } });
    expect(result.current).toBe(0);
    jump = true;
    rerender({ deadline: d });
    expect(result.current).toBe(0);
    vi.setSystemTime(NOW);
    rerender({ deadline: new Date(NOW + 3_000).toISOString() });
    expect(result.current).toBe(3);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
  });
});

describe("GroupHistoryTab", () => {
  it("renders the artboard's rows, filters and footer", async () => {
    api.getGroupHistory.mockResolvedValue({ results: [entry(), ROLE], has_more: false });
    render(<GroupHistoryTab groupId={7} />);
    expect(await screen.findByText(/moved this group and its 6 subgroups/)).toBeInTheDocument();
    expect(screen.getByText("Access: 6 lost, 11 gained, 3 changed role · Cards: 12 assigned to people who lose access")).toBeInTheDocument();
    expect(screen.getByText("Just now")).toBeInTheDocument();
    expect(screen.getByText("2 days ago")).toBeInTheDocument();
    expect(screen.getByText(/a direct Admin role/)).toBeInTheDocument();
    expect(screen.getByText("Raised from Member")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Undo · 8s" })).toBeInTheDocument();
    expect(screen.getByText("Entries can't be edited or deleted. Undoing a move adds its own entry.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Access changes/ }));
    expect(screen.queryByText(/moved this group/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Moves/ }));
    expect(screen.queryByText(/direct Admin role/)).not.toBeInTheDocument();
  });

  it("never names a parent the viewer cannot see, and names the other group on a perspective row", async () => {
    api.getGroupHistory.mockResolvedValue({
      results: [entry({ group: ref(9, "Data"), from_parent: ref(null, null, false), to_parent: ref(7, "Infra"), undo_deadline: null, access_lost: null, access_gained: null, access_changed: null, cards_affected: null })],
      has_more: false,
    });
    render(<GroupHistoryTab groupId={7} />);
    expect(await screen.findByText(/into this group/)).toBeInTheDocument();
    expect(screen.getByText("a group you can't see", { exact: false })).toBeInTheDocument();
    expect(screen.getByText("Boards: 5 moved")).toBeInTheDocument();
  });

  it("words an undo row's count as restored, and omits it at zero", async () => {
    const undoRow = (n: number) => entry({ undoes: 4, undo_deadline: null, card_assignment: null, access_lost: null, access_gained: null, access_changed: null, cards_affected: n });
    api.getGroupHistory.mockResolvedValue({ results: [undoRow(2)], has_more: false });
    const { unmount } = render(<GroupHistoryTab groupId={7} />);
    expect(await screen.findByText("Cards: 2 restored")).toBeInTheDocument();
    expect(screen.queryByText(/assigned to people who lose access/)).not.toBeInTheDocument();
    unmount();
    api.getGroupHistory.mockResolvedValue({ results: [undoRow(0)], has_more: false });
    render(<GroupHistoryTab groupId={7} />);
    await screen.findByText(/Undid|undid|moved/i);
    expect(screen.queryByText(/Cards:/)).not.toBeInTheDocument();
  });

  it("turns Undo into Move back… on the clock, without a reload", async () => {
    const onMoveBack = vi.fn();
    api.getGroupHistory.mockResolvedValue({ results: [entry({ undo_deadline: new Date(NOW + 1_000).toISOString() })], has_more: false });
    render(<GroupHistoryTab groupId={7} onMoveBack={onMoveBack} />);
    expect(await screen.findByRole("button", { name: "Undo · 1s" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Move back…" })).not.toBeInTheDocument();
    expect(screen.getByText("After the 10 seconds")).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(1_500); });
    expect(screen.queryByRole("button", { name: /Undo/ })).not.toBeInTheDocument();
    expect(screen.getByTestId("group-history-entry-1").className).not.toContain("bg-primary-emphasis/20");
    fireEvent.click(screen.getByRole("button", { name: "Move back…" }));
    expect(onMoveBack).toHaveBeenCalled();
    expect(api.getGroupHistory).toHaveBeenCalledTimes(1);
  });

  it("offers no Move back… to a from-parent the viewer can't see (#3031)", async () => {
    api.getGroupHistory.mockResolvedValue({ results: [entry({ from_parent: ref(null, null, false), undo_deadline: null })], has_more: false });
    render(<GroupHistoryTab groupId={7} onMoveBack={vi.fn()} />);
    await screen.findByTestId("group-history-entry-1");
    expect(screen.queryByRole("button", { name: "Move back…" })).not.toBeInTheDocument();
  });

  it("offers no Move back… when the page provides none", async () => {
    api.getGroupHistory.mockResolvedValue({ results: [entry({ undo_deadline: null })], has_more: false });
    render(<GroupHistoryTab groupId={7} />);
    expect(await screen.findByText(/moved this group/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Move back|Undo/ })).not.toBeInTheDocument();
    // The aside promises Move back… only where the page offers it.
    expect(screen.queryByText("After the 10 seconds")).not.toBeInTheDocument();
  });

  it("undoes from the row, reloads, and reports a refusal in the status slot", async () => {
    api.getGroupHistory.mockResolvedValue({ results: [entry()], has_more: false });
    api.undoGroupMove.mockResolvedValueOnce(entry({ id: 5 }));
    render(<GroupHistoryTab groupId={7} />);
    fireEvent.click(await screen.findByRole("button", { name: "Undo · 8s" }));
    await waitFor(() => expect(api.undoGroupMove).toHaveBeenCalledWith(7, 1));
    expect(await screen.findByText("Move undone.")).toBeInTheDocument();
    expect(api.getGroupHistory).toHaveBeenCalledTimes(2);
    api.undoGroupMove.mockRejectedValueOnce({ response: { data: { detail: "This move has already been undone.", code: "undo_used" } } });
    fireEvent.click(screen.getByRole("button", { name: /Undo · / }));
    expect(await screen.findByText("This move has already been undone.")).toBeInTheDocument();
  });

  it("shows load failure, empty state and older entries", async () => {
    api.getGroupHistory.mockRejectedValueOnce(new Error("x"));
    const { unmount } = render(<GroupHistoryTab groupId={7} />);
    expect(await screen.findByText("Couldn't load the history. Reload to try again.")).toBeInTheDocument();
    unmount();
    api.getGroupHistory.mockResolvedValueOnce({ results: [ROLE], has_more: true }).mockResolvedValueOnce({ results: [entry({ id: 3, undo_deadline: null })], has_more: false });
    render(<GroupHistoryTab groupId={7} />);
    fireEvent.click(await screen.findByRole("button", { name: "Show older entries" }));
    await waitFor(() => expect(api.getGroupHistory).toHaveBeenLastCalledWith(7, 1));
    expect(await screen.findByText(/moved this group/)).toBeInTheDocument();
  });
});

describe("GroupPageTabs", () => {
  it("links History to ?tab=history and marks it current", () => {
    render(<MemoryRouter><GroupPageTabs active="history" /></MemoryRouter>);
    const history = screen.getByRole("link", { name: "History" });
    expect(history).toHaveAttribute("aria-current", "page");
    expect(history).toHaveAttribute("href", expect.stringContaining("tab=history"));
    expect(screen.getByRole("link", { name: "Overview" })).not.toHaveAttribute("aria-current");
  });
});

describe("useUndoMoveToast", () => {
  const MOVE = { groupId: 7, groupName: "Infrastructure", parentName: "Backend", entryId: 1 };

  it("raises the shared toast with a 10-second window and the Undo (⌘Z) action", () => {
    const { result } = renderHook(() => useUndoMoveToast());
    act(() => result.current.announceMove(MOVE));
    const input = notify.mock.calls[0][0];
    expect(input).toMatchObject({ key: UNDO_MOVE_TOAST_KEY, variant: "success", title: "Moved Infrastructure to Backend", durationMs: UNDO_WINDOW_MS });
    expect(input.action.label).toMatch(/^Undo \((⌘Z|Ctrl\+Z)\)$/);
    expect(input.action.undo).toBe(true);
    expect(result.current.undoLive).toBe(true);
  });

  it("names the top level when there is no parent", () => {
    const { result } = renderHook(() => useUndoMoveToast());
    act(() => result.current.announceMove({ ...MOVE, parentName: null }));
    expect(notify.mock.calls[0][0].title).toBe("Moved Infrastructure to the top level");
  });

  it("offers no Undo when the viewer could not move it back (#3605)", () => {
    const { result } = renderHook(() => useUndoMoveToast());
    act(() => result.current.announceMove({ ...MOVE, canUndo: false }));
    expect(notify.mock.calls[0][0]).toEqual({ key: UNDO_MOVE_TOAST_KEY, variant: "success", title: "Moved Infrastructure to Backend" });
    expect(result.current.undoLive).toBe(false);
  });

  it("undoes on ⌘Z while live, and reports success", async () => {
    const onUndone = vi.fn();
    api.undoGroupMove.mockResolvedValue(entry({ id: 9 }));
    const { result } = renderHook(() => useUndoMoveToast(onUndone));
    act(() => result.current.announceMove(MOVE));
    await act(async () => { fireEvent.keyDown(window, { key: "z", metaKey: true }); });
    expect(api.undoGroupMove).toHaveBeenCalledWith(7, 1);
    await waitFor(() => expect(onUndone).toHaveBeenCalled());
    expect(notify).toHaveBeenLastCalledWith(expect.objectContaining({ title: "Moved Infrastructure back" }));
    expect(result.current.undoLive).toBe(false);
  });

  it("leaves ⌘Z to a text field, and ignores it once the window closes", () => {
    const { result } = renderHook(() => useUndoMoveToast());
    act(() => result.current.announceMove(MOVE));
    const input = document.createElement("input");
    document.body.appendChild(input);
    fireEvent.keyDown(input, { key: "z", metaKey: true });
    expect(api.undoGroupMove).not.toHaveBeenCalled();
    input.remove();
    act(() => { vi.advanceTimersByTime(UNDO_WINDOW_MS + 1); });
    expect(result.current.undoLive).toBe(false);
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(api.undoGroupMove).not.toHaveBeenCalled();
  });

  it("undoes from the toast action and reports a refusal", async () => {
    api.undoGroupMove.mockRejectedValue({ response: { data: { detail: "The time to undo this move has passed. Use Move back instead." } } });
    const { result } = renderHook(() => useUndoMoveToast());
    act(() => result.current.announceMove(MOVE));
    await act(async () => { await notify.mock.calls[0][0].action.onAction(); });
    expect(notify).toHaveBeenLastCalledWith(expect.objectContaining({
      title: "Couldn't undo the move", message: "The time to undo this move has passed. Use Move back instead.",
    }));
  });

  it("clears the live undo when its toast leaves", () => {
    const { result } = renderHook(() => useUndoMoveToast());
    act(() => result.current.announceMove(MOVE));
    act(() => { notify.mock.calls[0][0].onDismiss("user"); });
    expect(result.current.undoLive).toBe(false);
  });
});

describe("GroupHistoryTab reloadSignal (#3081)", () => {
  it("refetches the first page when the page bumps the signal, and not otherwise", async () => {
    api.getGroupHistory.mockResolvedValue({ results: [ROLE], has_more: false });
    const { rerender } = render(<GroupHistoryTab groupId={7} reloadSignal={0} />);
    await waitFor(() => expect(api.getGroupHistory).toHaveBeenCalledTimes(1));
    api.getGroupHistory.mockResolvedValue({ results: [entry(), ROLE], has_more: false });
    rerender(<GroupHistoryTab groupId={7} reloadSignal={0} />);
    expect(api.getGroupHistory).toHaveBeenCalledTimes(1);
    rerender(<GroupHistoryTab groupId={7} reloadSignal={1} />);
    await waitFor(() => expect(api.getGroupHistory).toHaveBeenCalledTimes(2));
    expect(api.getGroupHistory).toHaveBeenLastCalledWith(7);
    expect(await screen.findByTestId("group-history-entry-1")).toBeInTheDocument();
  });
});
