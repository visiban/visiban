import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, renderHook, fireEvent } from "@testing-library/react";
import type { BoardFull, Column, User } from "../types";

const mockDismiss = vi.fn();
vi.mock("../api/auth", () => ({
  dismissNotice: (...a: unknown[]) => mockDismiss(...a),
  updateQuietDefaultsPrefs: vi.fn(),
}));

import { COMPACT_MARKS_TEXT, pickFirstMeetMessage, useFirstMeetMessage, type FirstMeetInput } from "../hooks/useFirstMeetMessage";
import MovedHereNote from "../components/Board/MovedHereNote";

// #3317: the one-time "Marks on compact cards" note on the View trigger.
const col = (id: number, extra: Partial<Column> = {}): Column => ({ id, uid: `c${id}`, name: `Col ${id}`, position: id, color: "#000", wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null, ...extra } as Column);
const tracked = col(3, { name: "Build", tracks: [{ id: 1, field_id: 9, field_uid: "f9", name: "Design", position: 0 }] });
const board = (columns: Column[]) =>
  ({ columns, custom_field_definitions: [], custom_field_sets: [], always_show_column_rules: false } as unknown as BoardFull);
const user = (dismissed: string[] = []) => ({ id: 7, show_column_rules: null, dismissed_notices: dismissed } as unknown as User);
const base = (extra: Partial<FirstMeetInput> = {}): FirstMeetInput => ({
  board: board([col(1), tracked]),
  user: user(["upgrade_line", "upgrade_line_admin", "moved_board_actions", "moved_view"]),
  role: "member",
  tourRunning: false,
  visit: {},
  localDismissed: new Set(),
  showSubColumns: true,
  hiddenColumnIds: new Set(),
  collapsedColumnIds: new Set(),
  upgradeLinesLive: true,
  boardActionsOnScreen: true,
  viewMenuOnScreen: true,
  compactMarksOnScreen: true,
  ...extra,
});
const MARKS = { kind: "marks", key: "tip_compact_marks" };

describe("pickFirstMeetMessage: the compact marks note (#3317)", () => {
  it("ranks after the Moved here notes and before the column tips", () => {
    expect(pickFirstMeetMessage(base({ user: user(["upgrade_line", "upgrade_line_admin"]) }))).toMatchObject({ key: "moved_board_actions" });
    expect(pickFirstMeetMessage(base({ user: user(["upgrade_line", "upgrade_line_admin", "moved_board_actions"]) }))).toMatchObject({ key: "moved_view" });
    expect(pickFirstMeetMessage(base())).toEqual(MARKS);
    expect(pickFirstMeetMessage(base({ user: user(["upgrade_line", "moved_board_actions", "moved_view", "tip_compact_marks"]) }))).toMatchObject({ key: "tip_tracks" });
  });

  it("is for every role, a new account (nothing implied dismissed) included", () => {
    for (const role of ["admin", "member", "collaborator", "viewer"] as const) {
      expect(pickFirstMeetMessage(base({ role, user: user(["upgrade_line", "upgrade_line_admin", "moved_board_actions", "moved_view"]) }))).toEqual(MARKS);
    }
  });

  it("shows only while Compact cards with marks are on screen (absent input: no note)", () => {
    expect(pickFirstMeetMessage(base({ compactMarksOnScreen: false }))).toMatchObject({ key: "tip_tracks" });
    expect(pickFirstMeetMessage(base({ compactMarksOnScreen: undefined }))).toMatchObject({ key: "tip_tracks" });
    expect(pickFirstMeetMessage(base({ compactMarksOnScreen: false, role: "viewer" }))).toBeNull();
  });

  it("a visit that claimed it keeps it, and nothing else, until it is dismissed", () => {
    expect(pickFirstMeetMessage(base({ visit: { shown: "tip_compact_marks" } }))).toEqual(MARKS);
    expect(pickFirstMeetMessage(base({ visit: { shown: "tip_compact_marks" }, localDismissed: new Set(["tip_compact_marks"]) }))).toBeNull();
  });
});

describe("useFirstMeetMessage: the compact marks note shows once per viewer (#3317)", () => {
  beforeEach(() => { sessionStorage.clear(); localStorage.clear(); mockDismiss.mockReset().mockResolvedValue(undefined); });
  const args = (extra: Partial<Parameters<typeof useFirstMeetMessage>[0]> = {}) => ({
    board: board([col(1)]), currentUser: user(["upgrade_line", "moved_board_actions", "moved_view"]), role: "viewer" as const, demoMode: false,
    showSubColumns: true, hiddenColumnIds: new Set<number>(), collapsedColumnIds: new Set<number>(), boardActionsOnScreen: true, viewMenuOnScreen: true,
    compactMarksOnScreen: true, ...extra,
  });

  it("the claiming visit retires it on the account once, and it stays up for that visit", () => {
    const { result, rerender } = renderHook(() => useFirstMeetMessage(args()));
    expect(result.current.message).toEqual(MARKS);
    expect(mockDismiss).toHaveBeenCalledTimes(1);
    expect(mockDismiss).toHaveBeenCalledWith("tip_compact_marks");
    rerender();
    expect(result.current.message).toEqual(MARKS);
    expect(mockDismiss).toHaveBeenCalledTimes(1);
  });

  it("the demo keeps it local and never calls the endpoint", () => {
    const { result } = renderHook(() => useFirstMeetMessage(args({ demoMode: true })));
    expect(result.current.message).toEqual(MARKS);
    expect(mockDismiss).not.toHaveBeenCalled();
  });
});

describe("the note on the View trigger (#3317)", () => {
  it("says the owner's words in a status region, never takes focus, and Got it dismisses", () => {
    const onDismiss = vi.fn();
    const before = document.activeElement;
    render(<MovedHereNote id="tip_compact_marks" heading="Card marks" text={COMPACT_MARKS_TEXT} phone={false} onDismiss={onDismiss} />);
    const note = screen.getByRole("status");
    expect(note).toHaveAttribute("data-testid", "moved-here-tip_compact_marks");
    expect(note).toHaveTextContent("Card marks");
    expect(note).toHaveTextContent(
      "Marks on compact cards: a filled flag is overdue, an outlined flag is due soon, bars are stale, and ⇄ means the card needs a new owner. Press and hold, or hover, a card for details.",
    );
    expect(document.activeElement).toBe(before);
    fireEvent.click(screen.getByRole("button", { name: "Got it" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
