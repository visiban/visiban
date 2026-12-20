import { StrictMode } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import type { BoardFull, User } from "../types";

const mockDismiss = vi.fn();
vi.mock("../api/auth", () => ({
  dismissNotice: (...a: unknown[]) => mockDismiss(...a),
  updateQuietDefaultsPrefs: vi.fn(),
}));

import { useFirstMeetMessage } from "../hooks/useFirstMeetMessage";

const board = { columns: [], custom_field_definitions: [], custom_field_sets: [], always_show_column_rules: false } as unknown as BoardFull;
const user = (dismissed: string[] = []) => ({ id: 7, show_column_rules: null, dismissed_notices: dismissed } as unknown as User);
const args = (extra: Partial<Parameters<typeof useFirstMeetMessage>[0]> = {}) => ({
  board, currentUser: user(), role: "admin" as const, demoMode: false, showSubColumns: true,
  hiddenColumnIds: new Set<number>(), collapsedColumnIds: new Set<number>(), boardActionsOnScreen: true, viewMenuOnScreen: true, ...extra,
});
const nextVisit = () => sessionStorage.clear();

describe("Moved here notes show on two visits (#3284)", () => {
  beforeEach(() => { sessionStorage.clear(); localStorage.clear(); mockDismiss.mockReset().mockResolvedValue(undefined); });

  it("first visit shows and does not retire; refresh in the same visit does not count", () => {
    const first = renderHook(() => useFirstMeetMessage(args()));
    expect(first.result.current.message).toMatchObject({ key: "moved_board_actions" });
    first.unmount();
    const refresh = renderHook(() => useFirstMeetMessage(args())); // same sessionStorage visit
    expect(refresh.result.current.message).toMatchObject({ key: "moved_board_actions" });
    refresh.unmount();
    expect(mockDismiss).not.toHaveBeenCalled();
    expect(localStorage.getItem("visiban:moved-showings:7:moved_board_actions")).toBe("1");
  });

  it("second visit shows, stays on screen, and retires on the account; third visit shows the next note or nothing", async () => {
    renderHook(() => useFirstMeetMessage(args())).unmount();
    nextVisit();
    const onUserUpdated = vi.fn();
    const second = renderHook(() => useFirstMeetMessage(args({ onUserUpdated })));
    expect(second.result.current.message).toMatchObject({ key: "moved_board_actions" });
    await waitFor(() => expect(mockDismiss).toHaveBeenCalledWith("moved_board_actions"));
    expect(mockDismiss).toHaveBeenCalledTimes(1);
    expect(onUserUpdated).not.toHaveBeenCalled();
    expect(second.result.current.message).toMatchObject({ key: "moved_board_actions" });
    second.unmount();
    nextVisit();
    // Third visit: the account now lists it, so Board actions is gone and View follows (its own count starts).
    const third = renderHook(() => useFirstMeetMessage(args({ currentUser: user(["moved_board_actions"]) })));
    expect(third.result.current.message).toMatchObject({ key: "moved_view" });
    third.unmount();
    nextVisit();
    const gone = renderHook(() => useFirstMeetMessage(args({ currentUser: user(["moved_board_actions", "moved_view"]) })));
    expect(gone.result.current.message).toBeNull();
  });

  it("View follows the same two-visit rule", async () => {
    const dismissed = user(["moved_board_actions"]);
    renderHook(() => useFirstMeetMessage(args({ currentUser: dismissed }))).unmount();
    nextVisit();
    const second = renderHook(() => useFirstMeetMessage(args({ currentUser: dismissed })));
    expect(second.result.current.message).toMatchObject({ key: "moved_view" });
    await waitFor(() => expect(mockDismiss).toHaveBeenCalledWith("moved_view"));
  });

  it("Got it on the first visit retires at once", async () => {
    const { result } = renderHook(() => useFirstMeetMessage(args()));
    act(() => result.current.retire("moved_board_actions"));
    expect(result.current.message).toBeNull();
    expect(mockDismiss).toHaveBeenCalledWith("moved_board_actions");
  });

  it("demo mode counts locally but never writes the account", () => {
    renderHook(() => useFirstMeetMessage(args({ demoMode: true }))).unmount();
    nextVisit();
    const second = renderHook(() => useFirstMeetMessage(args({ demoMode: true })));
    expect(second.result.current.message).toMatchObject({ key: "moved_board_actions" });
    expect(mockDismiss).not.toHaveBeenCalled();
  });

  it("a blocked localStorage never auto-retires, over two visits", () => {
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, k: string) {
      if (this === localStorage) throw new Error("blocked");
      return Storage.prototype.getItem.call(this, k);
    });
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k: string, v: string) {
      if (this === localStorage) throw new Error("blocked");
      return Object.getPrototypeOf(Storage.prototype).setItem?.call(this, k, v);
    });
    try {
      for (let i = 0; i < 2; i++) {
        const h = renderHook(() => useFirstMeetMessage(args()));
        expect(h.result.current.message).toMatchObject({ key: "moved_board_actions" });
        h.unmount();
        nextVisit();
      }
    } finally { get.mockRestore(); set.mockRestore(); }
    expect(mockDismiss).not.toHaveBeenCalled();
  });

  it("a StrictMode double effect counts one showing", () => {
    renderHook(() => useFirstMeetMessage(args()), { wrapper: StrictMode }).unmount();
    expect(localStorage.getItem("visiban:moved-showings:7:moved_board_actions")).toBe("1");
  });

  it("Got it on the reminder visit retires it", async () => {
    renderHook(() => useFirstMeetMessage(args())).unmount();
    nextVisit();
    const { result } = renderHook(() => useFirstMeetMessage(args()));
    await waitFor(() => expect(mockDismiss).toHaveBeenCalledTimes(1));
    act(() => result.current.retire("moved_board_actions"));
    expect(result.current.message).toBeNull();
    expect(mockDismiss).toHaveBeenCalledWith("moved_board_actions");
  });

  it("a failed retire on the reminder visit: the visit keeps the note, the third visit hides it and retries", async () => {
    renderHook(() => useFirstMeetMessage(args())).unmount();
    nextVisit();
    mockDismiss.mockRejectedValueOnce(new Error("offline"));
    const second = renderHook(() => useFirstMeetMessage(args()));
    await waitFor(() => expect(mockDismiss).toHaveBeenCalledTimes(1));
    expect(second.result.current.message).toMatchObject({ key: "moved_board_actions" });
    second.unmount();
    nextVisit();
    const third = renderHook(() => useFirstMeetMessage(args()));
    expect(third.result.current.message).toMatchObject({ key: "moved_view" });
    await waitFor(() => expect(mockDismiss).toHaveBeenCalledTimes(2));
    expect(mockDismiss).toHaveBeenLastCalledWith("moved_board_actions");
  });
});
