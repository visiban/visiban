import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, renderHook, act, fireEvent, waitFor, within } from "@testing-library/react";
import type { BoardFull, Column, User } from "../types";

const mockDismiss = vi.fn();
const mockPrefs = vi.fn();
vi.mock("../api/auth", () => ({
  dismissNotice: (...a: unknown[]) => mockDismiss(...a),
  updateQuietDefaultsPrefs: (...a: unknown[]) => mockPrefs(...a),
}));

import { listNames, pickFirstMeetMessage, pickTip, useFirstMeetMessage, UPGRADE_LINES_LIVE, type FirstMeetInput } from "../hooks/useFirstMeetMessage";
import { FirstMeetTip, UpgradeLine, UPGRADE_LINE_ADMIN_LINKED_TEXT, UPGRADE_LINE_ADMIN_TEXT, UPGRADE_LINE_MEMBER_TEXT, UPGRADE_LINE_MEMBER_PHONE_TEXT } from "../components/Board/FirstMeetMessage";
import { changedTrackValue, movedIntoEntryColumn } from "../hooks/useFirstMeetMessage";
import { markOnboardingTourRunning } from "../utils/onboardingTourRunning";

const col = (id: number, extra: Partial<Column> = {}): Column => ({ id, uid: `c${id}`, name: `Col ${id}`, position: id, color: "#000", wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null, ...extra } as Column);
const review = col(2, { name: "Review", sub_columns: [{ id: 1, uid: "s1", position: 0, name: "Ready" }, { id: 2, uid: "s2", position: 1, name: "Doing" }] });
const tracked = col(3, { name: "Build", tracks: [{ id: 1, field_id: 9, field_uid: "f9", name: "Design", position: 0 }, { id: 2, field_id: 8, field_uid: "f8", name: "Legal", position: 1 }] });
const gated = col(4, { name: "Ship", entry_enforcement: "block" as Column["entry_enforcement"], entry_requirements: [{ uid: "r1", field_uid: "f1", field_set_uid: null, operator: "is_set" as never, operand: null, position: 0 }] });
const staleOwn = col(5, { staleness_source: "column" as Column["staleness_source"] });
const board = (columns: Column[], extra: Partial<BoardFull> = {}) =>
  ({ columns, custom_field_definitions: [{ uid: "f1", name: "Design link" }], custom_field_sets: [], always_show_column_rules: false, ...extra } as unknown as BoardFull);
const user = (extra: Partial<User> = {}) => ({ id: 7, show_column_rules: null, dismissed_notices: [], ...extra } as unknown as User);

const base = (extra: Partial<FirstMeetInput> = {}): FirstMeetInput => ({
  board: board([col(1), review, tracked, gated]),
  user: user(),
  role: "member",
  tourRunning: false,
  visit: {},
  localDismissed: new Set(),
  showSubColumns: true,
  hiddenColumnIds: new Set(),
  collapsedColumnIds: new Set(),
  upgradeLinesLive: true,
  ...extra,
});

describe("pickFirstMeetMessage (#3201)", () => {
  it("orders the upgrade line before tips, and tips sub-columns → tracks → entry requirements", () => {
    expect(pickFirstMeetMessage(base())).toEqual({ kind: "upgrade", key: "upgrade_line" });
    const noUpgrade = user({ dismissed_notices: ["upgrade_line", "upgrade_line_admin"] });
    expect(pickFirstMeetMessage(base({ user: noUpgrade }))).toMatchObject({ kind: "tip", key: "tip_sub_columns", columnId: 2 });
    expect(pickFirstMeetMessage(base({ user: user({ dismissed_notices: ["upgrade_line", "tip_sub_columns"] }) }))).toMatchObject({ key: "tip_tracks", columnId: 3 });
    expect(pickFirstMeetMessage(base({ user: user({ dismissed_notices: ["upgrade_line", "tip_sub_columns", "tip_tracks"] }), columnRulesShown: true }))).toMatchObject({ key: "tip_entry_requirements", columnId: 4 });
  });

  it("shows nothing while the tour runs, and no upgrade line in a visit that had the tour", () => {
    expect(pickFirstMeetMessage(base({ tourRunning: true }))).toBeNull();
    expect(pickFirstMeetMessage(base({ visit: { tourSeen: true } }))).toMatchObject({ kind: "tip", key: "tip_sub_columns" });
  });

  it("one message per visit: the visit's message stays, and once dismissed nothing else shows", () => {
    expect(pickFirstMeetMessage(base({ visit: { shown: "tip_sub_columns" } }))).toMatchObject({ key: "tip_sub_columns" });
    expect(pickFirstMeetMessage(base({ visit: { shown: "tip_sub_columns" }, localDismissed: new Set(["tip_sub_columns"]) }))).toBeNull();
    // A board where the visit's message does not apply shows nothing either.
    expect(pickFirstMeetMessage(base({ board: board([tracked]), visit: { shown: "tip_sub_columns" } }))).toBeNull();
  });

  it("fails closed: no dismissed_notices (older server) or no user shows nothing", () => {
    expect(pickFirstMeetMessage(base({ user: user({ dismissed_notices: undefined }) }))).toBeNull();
    expect(pickFirstMeetMessage(base({ user: null }))).toBeNull();
  });

  it("admins get only the admin line and never a tip; viewers get no tip", () => {
    expect(pickFirstMeetMessage(base({ role: "admin" }))).toEqual({ kind: "upgrade", key: "upgrade_line_admin" });
    expect(pickFirstMeetMessage(base({ role: "admin", user: user({ dismissed_notices: ["upgrade_line_admin"] }) }))).toBeNull();
    expect(pickFirstMeetMessage(base({ role: "viewer", user: user({ dismissed_notices: ["upgrade_line"] }) }))).toBeNull();
    expect(pickFirstMeetMessage(base({ role: "collaborator", user: user({ dismissed_notices: ["upgrade_line"] }) }))).toMatchObject({ kind: "tip" });
  });

  it("the member line: never for the switch already on, a locked board, a board without column rules, or a new account", () => {
    expect(pickFirstMeetMessage(base({ user: user({ show_column_rules: true }) }))?.kind).toBe("tip");
    expect(pickFirstMeetMessage(base({ board: board([col(1), review, gated], { always_show_column_rules: true }) }))?.kind).toBe("tip");
    expect(pickFirstMeetMessage(base({ board: board([col(1), review]) }))?.kind).toBe("tip");
    expect(pickFirstMeetMessage(base({ board: board([col(1), staleOwn]) }))).toEqual({ kind: "upgrade", key: "upgrade_line" });
    // The server lists both upgrade keys as dismissed for an account that joined after the upgrade.
    expect(pickFirstMeetMessage(base({ user: user({ dismissed_notices: ["upgrade_line", "upgrade_line_admin"] }), board: board([staleOwn]) }))).toBeNull();
  });

  it("the upgrade lines are live now that #3174's visibility pass has shipped", () => {
    expect(UPGRADE_LINES_LIVE).toBe(true);
    // The default (no override) shows the line to a member from before the upgrade on a board with column rules.
    expect(pickFirstMeetMessage(base({ upgradeLinesLive: undefined }))).toEqual({ kind: "upgrade", key: "upgrade_line" });
    expect(pickFirstMeetMessage(base({ upgradeLinesLive: undefined, role: "admin" }))).toEqual({ kind: "upgrade", key: "upgrade_line_admin" });
  });

  // #3174: ColumnHeader hides the bare entry marker from a member (nothing unmet, Show column rules off), so the
  // entry tip must not point at it.
  it("the entry tip only where the member sees the entry marker: column rules shown, or cards failing it", () => {
    const opts = { showSubColumns: true, hiddenColumnIds: new Set<number>(), collapsedColumnIds: new Set<number>() };
    expect(pickTip(board([gated]), new Set(), opts)).toBeNull();
    expect(pickTip(board([gated]), new Set(), { ...opts, columnRulesShown: false, entryUnmetByColumn: new Map([[4, 0]]) })).toBeNull();
    // Unmet cards in another column do not count for this one.
    expect(pickTip(board([gated]), new Set(), { ...opts, entryUnmetByColumn: new Map([[9, 2]]) })).toBeNull();
    expect(pickTip(board([gated]), new Set(), { ...opts, columnRulesShown: true })).toMatchObject({ key: "tip_entry_requirements", columnId: 4 });
    expect(pickTip(board([gated]), new Set(), { ...opts, entryUnmetByColumn: new Map([[4, 2]]) })).toMatchObject({ key: "tip_entry_requirements", columnId: 4 });
    const done = user({ dismissed_notices: ["upgrade_line", "tip_sub_columns", "tip_tracks"] });
    expect(pickFirstMeetMessage(base({ user: done }))).toBeNull();
    expect(pickFirstMeetMessage(base({ user: done, entryUnmetByColumn: new Map([[4, 1]]) }))).toMatchObject({ key: "tip_entry_requirements" });
  });

  it("names the real things on the board", () => {
    const opts = { showSubColumns: true, hiddenColumnIds: new Set<number>(), collapsedColumnIds: new Set<number>() };
    expect(pickTip(board([review]), new Set(), opts)?.text).toBe("Review has steps inside it: Ready and Doing. Move a card between them the same way you move it between columns.");
    expect(pickTip(board([tracked]), new Set(), opts)?.text).toBe("Build has checks: Design and Legal. Each one shows on the card as open or done.");
    expect(pickTip(board([gated]), new Set(), { ...opts, columnRulesShown: true })?.text).toBe("Ship asks for Design link before a card can enter. If one is missing, you'll see it when you pick the card up.");
    // Hidden, collapsed, or sub-columns switched off: the next header where the concept appears, or none.
    expect(pickTip(board([review]), new Set(), { ...opts, showSubColumns: false })).toBeNull();
    expect(pickTip(board([review, tracked]), new Set(), { ...opts, collapsedColumnIds: new Set([2]) })?.key).toBe("tip_tracks");
    expect(pickTip(board([review, tracked]), new Set(), { ...opts, hiddenColumnIds: new Set([2, 3]) })).toBeNull();
    expect(listNames(["A", "B", "C"])).toBe("A, B and C");
  });
});

describe("useFirstMeetMessage (#3201)", () => {
  beforeEach(() => { sessionStorage.clear(); mockDismiss.mockReset().mockResolvedValue(undefined); mockPrefs.mockReset(); });
  const args = (extra: Partial<Parameters<typeof useFirstMeetMessage>[0]> = {}) => ({
    board: board([col(1), review, tracked]), currentUser: user({ dismissed_notices: ["upgrade_line"] }), role: "member" as const, demoMode: false,
    showSubColumns: true, hiddenColumnIds: new Set<number>(), collapsedColumnIds: new Set<number>(), ...extra,
  });

  it("claims the visit in sessionStorage, retires on the account, and shows nothing else this visit", async () => {
    const onUserUpdated = vi.fn();
    const { result, unmount } = renderHook(() => useFirstMeetMessage(args({ onUserUpdated })));
    expect(result.current.message).toMatchObject({ key: "tip_sub_columns" });
    expect(JSON.parse(sessionStorage.getItem("visiban:first-meet-visit:7")!)).toEqual({ shown: "tip_sub_columns" });
    act(() => result.current.retire("tip_sub_columns"));
    expect(result.current.message).toBeNull();
    expect(mockDismiss).toHaveBeenCalledWith("tip_sub_columns");
    await waitFor(() => expect(onUserUpdated).toHaveBeenCalledWith(expect.objectContaining({ dismissed_notices: ["upgrade_line", "tip_sub_columns"] })));
    unmount();
    // Same visit, another board mount: the tracks tip waits for the next visit.
    const again = renderHook(() => useFirstMeetMessage(args({ currentUser: user({ dismissed_notices: ["upgrade_line", "tip_sub_columns"] }) })));
    expect(again.result.current.message).toBeNull();
    sessionStorage.clear(); // next visit
    const next = renderHook(() => useFirstMeetMessage(args({ currentUser: user({ dismissed_notices: ["upgrade_line", "tip_sub_columns"] }) })));
    expect(next.result.current.message).toMatchObject({ key: "tip_tracks" });
  });

  it("keeps a demo dismissal local and never calls the endpoint", () => {
    const { result } = renderHook(() => useFirstMeetMessage(args({ demoMode: true })));
    act(() => result.current.retire("tip_sub_columns"));
    expect(result.current.message).toBeNull();
    expect(mockDismiss).not.toHaveBeenCalled();
  });

  it("holds every message while the tour runs and records the tour for the visit", () => {
    const clear = markOnboardingTourRunning();
    const { result, rerender } = renderHook(() => useFirstMeetMessage(args({ currentUser: user(), upgradeLinesLive: true, board: board([gated]), columnRulesShown: true })));
    expect(result.current.message).toBeNull();
    act(() => clear());
    rerender();
    // The upgrade line never follows the tour in the same visit; the tip may.
    expect(result.current.message).toMatchObject({ kind: "tip", key: "tip_entry_requirements" });
    expect(JSON.parse(sessionStorage.getItem("visiban:first-meet-visit:7")!)).toMatchObject({ tourSeen: true });
  });

  it("showEverything stores both switches on the account, or locally in the demo", async () => {
    const onUserUpdated = vi.fn();
    mockPrefs.mockResolvedValue({ show_column_rules: true, advanced_filters_open: true });
    const { result } = renderHook(() => useFirstMeetMessage(args({ onUserUpdated })));
    act(() => result.current.showEverything());
    expect(mockPrefs).toHaveBeenCalledWith({ show_column_rules: true, advanced_filters_open: true });
    await waitFor(() => expect(onUserUpdated).toHaveBeenCalledWith(expect.objectContaining({ show_column_rules: true, advanced_filters_open: true })));
    mockPrefs.mockClear();
    const demo = renderHook(() => useFirstMeetMessage(args({ onUserUpdated, demoMode: true })));
    act(() => demo.result.current.showEverything());
    expect(mockPrefs).not.toHaveBeenCalled();
  });
});

describe("showEverything with a retire (#3201)", () => {
  beforeEach(() => { sessionStorage.clear(); mockDismiss.mockReset().mockResolvedValue(undefined); mockPrefs.mockReset().mockResolvedValue({ show_column_rules: true, advanced_filters_open: true }); });
  it("lands both fields in ONE user update, so neither overwrites the other", async () => {
    const onUserUpdated = vi.fn();
    const { result } = renderHook(() => useFirstMeetMessage({
      board: board([col(1), review]), currentUser: user(), role: "member", demoMode: false, showSubColumns: true,
      hiddenColumnIds: new Set<number>(), collapsedColumnIds: new Set<number>(), onUserUpdated, upgradeLinesLive: true,
    }));
    act(() => result.current.showEverything("upgrade_line"));
    await waitFor(() => expect(onUserUpdated).toHaveBeenCalled());
    expect(mockDismiss).toHaveBeenCalledWith("upgrade_line");
    expect(onUserUpdated).toHaveBeenCalledTimes(1);
    expect(onUserUpdated).toHaveBeenCalledWith(expect.objectContaining({ show_column_rules: true, advanced_filters_open: true, dismissed_notices: ["upgrade_line"] }));
  });
});

describe("pickTip on a phone (#3201)", () => {
  it("only the shown column's concepts can claim the slot", () => {
    const b = board([col(1), review, tracked]);
    const opts = { showSubColumns: true, hiddenColumnIds: new Set<number>(), collapsedColumnIds: new Set<number>() };
    expect(pickTip(b, new Set(), { ...opts, onlyColumnId: 1 })).toBeNull();
    expect(pickTip(b, new Set(), { ...opts, onlyColumnId: 3 })).toMatchObject({ key: "tip_tracks", columnId: 3 });
    expect(pickTip(b, new Set(), opts)).toMatchObject({ key: "tip_sub_columns" });
  });
});

describe("FirstMeetTip and UpgradeLine (#3201)", () => {
  it("the tip is focusable, Escape or Dismiss retires it", () => {
    const onDismiss = vi.fn();
    render(<FirstMeetTip text="Review has steps inside it." onDismiss={onDismiss} />);
    const note = screen.getByRole("note", { name: "Review has steps inside it." });
    expect(note).toHaveAttribute("tabindex", "0");
    fireEvent.keyDown(note, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Dismiss tip" }));
    expect(onDismiss).toHaveBeenCalledTimes(2);
  });

  it("the member line names View on a desktop and Board actions on a phone", () => {
    expect(UPGRADE_LINE_MEMBER_TEXT).toBe("Column rules now show when they apply. Show them all the time in Cards view: View › Show column rules.");
    const orig = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: /max-width: (599|639)px/.test(q), media: q, addEventListener: () => {}, removeEventListener: () => {} })) as never;
    try {
      render(<UpgradeLine admin={false} onDismiss={vi.fn()} onShowEverything={vi.fn()} />);
      expect(screen.getByText(UPGRADE_LINE_MEMBER_PHONE_TEXT)).toHaveTextContent("Show them all the time in Cards view: Board actions › Show column rules.");
      expect(UPGRADE_LINE_MEMBER_PHONE_TEXT).not.toContain("on the Board tab");
    } finally {
      window.matchMedia = orig;
    }
  });

  it("the member line still names View at 600-639px, where the board toolbar is the desktop one (#3253)", () => {
    const orig = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: q === "(max-width: 639px)", media: q, addEventListener: () => {}, removeEventListener: () => {} })) as never;
    try {
      render(<UpgradeLine admin={false} onDismiss={vi.fn()} onShowEverything={vi.fn()} />);
      expect(screen.getByText(UPGRADE_LINE_MEMBER_TEXT)).toHaveTextContent("View › Show column rules");
    } finally {
      window.matchMedia = orig;
    }
  });

  it("the member line offers Show everything; the admin line does not", () => {
    const onShow = vi.fn();
    const { unmount } = render(<UpgradeLine admin={false} onDismiss={vi.fn()} onShowEverything={onShow} />);
    expect(screen.getByText(UPGRADE_LINE_MEMBER_TEXT)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show everything I used to see" }));
    expect(onShow).toHaveBeenCalled();
    unmount();
    render(<UpgradeLine admin onDismiss={vi.fn()} onShowEverything={onShow} />);
    expect(screen.getByText(UPGRADE_LINE_ADMIN_TEXT)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Show everything/ })).toBeNull();
  });
});

describe("the admin line's links (#3201)", () => {
  it("names Preview as a member and Board settings in the sentence, each a button that does its thing", () => {
    const onPreview = vi.fn();
    const onOpenSettings = vi.fn();
    render(<UpgradeLine admin onDismiss={vi.fn()} onPreview={onPreview} onOpenSettings={onOpenSettings} />);
    expect(screen.getByTestId("upgrade-line")).toHaveTextContent(UPGRADE_LINE_ADMIN_LINKED_TEXT);
    fireEvent.click(screen.getByRole("button", { name: "Preview as a member" }));
    fireEvent.click(screen.getByRole("button", { name: "Board settings" }));
    expect(onPreview).toHaveBeenCalledTimes(1);
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });
  it("on a phone the sentence is plain text and the two actions are a row of 44px buttons", () => {
    const orig = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: /max-width: (599|639)px/.test(q), media: q, addEventListener: () => {}, removeEventListener: () => {} })) as never;
    try {
      const onPreview = vi.fn();
      render(<UpgradeLine admin onDismiss={vi.fn()} onPreview={onPreview} onOpenSettings={vi.fn()} />);
      const row = screen.getByTestId("upgrade-line-actions");
      const btn = within(row).getByRole("button", { name: "Preview as a member" });
      expect(btn.className).toContain("min-h-11");
      expect(screen.getAllByRole("button", { name: "Preview as a member" })).toHaveLength(1);
      expect(screen.getByTestId("upgrade-line")).toHaveTextContent(UPGRADE_LINE_ADMIN_LINKED_TEXT);
      fireEvent.click(btn);
      expect(onPreview).toHaveBeenCalledTimes(1);
    } finally {
      window.matchMedia = orig;
    }
  });
  it("without both links it is the plain sentence", () => {
    render(<UpgradeLine admin onDismiss={vi.fn()} onOpenSettings={vi.fn()} />);
    expect(screen.getByText(UPGRADE_LINE_ADMIN_TEXT)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Preview as a member" })).toBeNull();
  });
});

describe("what counts as using tracks and entry requirements (#3201)", () => {
  const rule = { uid: "r", field_uid: "f", field_set_uid: null, operator: "is_set", operand: "", position: 0 };
  const entryCol = { id: 5, entry_enforcement: "block", entry_requirements: [rule] } as never;
  const plainCol = { id: 6 } as never;
  it("a move into a column with entry requirements, from another column", () => {
    expect(movedIntoEntryColumn([{ id: 1, column: 4 }], [{ id: 1 }], entryCol)).toBe(true);
    // Not moved (refused), already there, or a column without requirements: no.
    expect(movedIntoEntryColumn([{ id: 1, column: 4 }], [], entryCol)).toBe(false);
    expect(movedIntoEntryColumn([{ id: 1, column: 5 }], [{ id: 1 }], entryCol)).toBe(false);
    expect(movedIntoEntryColumn([{ id: 1, column: 4 }], [{ id: 1 }], plainCol)).toBe(false);
    // Rules kept but evaluation turned off is not a column with entry requirements.
    expect(movedIntoEntryColumn([{ id: 1, column: 4 }], [{ id: 1 }], { ...(entryCol as object), entry_enforcement: null } as never)).toBe(false);
  });
  it("a change to a track's value on a card in a stage with tracks", () => {
    const columns = [{ id: 7, tracks: [{ id: 1, field_id: 9, field_uid: "f9", name: "Design", position: 0 }] }, { id: 8 }] as never;
    const before = { custom_field_values: [{ field_definition: 9, value: 1 }, { field_definition: 3, value: "x" }] } as never;
    const at = (column: number, values: unknown[]) => ({ column, custom_field_values: values }) as never;
    expect(changedTrackValue(before, at(7, [{ field_definition: 9, value: 2 }, { field_definition: 3, value: "x" }]), columns)).toBe(true);
    expect(changedTrackValue(before, at(7, [{ field_definition: 9, value: 1 }, { field_definition: 3, value: "y" }]), columns)).toBe(false);
    expect(changedTrackValue(before, at(8, [{ field_definition: 9, value: 2 }]), columns)).toBe(false);
    expect(changedTrackValue(undefined, at(7, [{ field_definition: 9, value: 2 }]), columns)).toBe(false);
  });
});
