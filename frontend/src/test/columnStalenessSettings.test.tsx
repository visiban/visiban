// #2913 MR-D: staleness settings helpers, the Edit column field, Column details
// and the Rules & limits table.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import BoardSettingsStalenessSection from "../components/Board/BoardSettingsStalenessSection";
import EditColumnModal from "../components/Board/EditColumnModal";
import ColumnDetailsModal from "../components/Board/ColumnDetailsModal";
import {
  countStaleNow, describeStalenessChange, EMPTY_STALENESS_DRAFT, fieldMessage, parseStaleDays, STALE_DAYS_MESSAGES as M,
} from "../utils/stalenessSettings";
import type { BoardFull, BoardSettingChange, Card, Column } from "../types";

const api = vi.hoisted(() => ({
  getStalenessChanges: vi.fn(),
  updateColumn: vi.fn(),
}));
vi.mock("../api/boards", () => api);

const phone = vi.hoisted(() => ({ value: false }));
vi.mock("../hooks/useIsPhoneViewport", () => ({ useIsPhoneViewport: () => phone.value }));

const column = (id: number, name: string, extra: Partial<Column> = {}) => ({
  id, uid: `uid-${id}`, name, position: id, color: "#123456", wip_limit: null, weight_limit: null,
  allow_card_creation: true, is_done: false, policy: null,
  staleness_threshold_days: null, never_stale: false, ...extra,
}) as Column;

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000 - 60_000).toISOString();
const card = (id: number, col: number, entered: number, extra: Partial<Card> = {}) => ({
  id, column: col, created_at: daysAgo(100), last_moved_at: daysAgo(1), column_entered_at: daysAgo(entered), ...extra,
}) as Card;

const board = {
  id: 1,
  staleness_threshold_days: 14,
  columns: [
    column(1, "Discovery", { staleness_threshold_days: 42 }),
    column(2, "Review"),
    column(3, "Parked", { never_stale: true, staleness_threshold_days: 5 }),
    column(4, "Done", { is_done: true }),
  ],
  cards: [card(1, 1, 20), card(2, 2, 20), card(3, 2, 10), card(4, 3, 50), card(5, 4, 50)],
} as unknown as BoardFull;

const onSaveBoardDays = vi.fn();
const onSaveColumn = vi.fn();

function Harness({ isAdmin = true }: { isAdmin?: boolean }) {
  const [draft, setDraft] = useState(EMPTY_STALENESS_DRAFT);
  return (
    <BoardSettingsStalenessSection board={board} isAdmin={isAdmin} draft={draft} onDraftChange={setDraft}
      onSaveBoardDays={onSaveBoardDays} onSaveColumn={onSaveColumn} />
  );
}

const days = (name: string) => screen.getByRole("textbox", { name: `Stale after, ${name}, days` });
const boardField = () => screen.getByRole("textbox", { name: "Stale card threshold: Board default" });
const save = () => screen.getByRole("button", { name: "Save thresholds" });

beforeEach(() => {
  vi.clearAllMocks();
  phone.value = false;
  api.getStalenessChanges.mockResolvedValue([]);
  api.updateColumn.mockResolvedValue(column(1, "Discovery"));
  onSaveBoardDays.mockResolvedValue(undefined);
  onSaveColumn.mockResolvedValue(undefined);
});

describe("parseStaleDays: the AC-13 messages, as the server words them", () => {
  it.each([
    ["", M.required], ["   ", M.required], ["0", M.zero], ["-3", M.negative], ["36501", M.tooMany],
    ["999999999999", M.tooMany], ["ten", M.notANumber], ["1e3", M.notANumber], ["1.5", M.partOfDay], ["-1.5", M.partOfDay],
  ])("%j is rejected", (raw, message) => {
    expect(parseStaleDays(raw, false)).toEqual({ days: null, error: message });
  });

  it.each([["1", 1], ["36500", 36500], [" 14 ", 14], ["14.0", 14]])("%j is %d days", (raw, n) => {
    expect(parseStaleDays(raw, false)).toEqual({ days: n, error: null });
  });

  it("empty is the board default where the caller allows it", () => {
    expect(parseStaleDays("  ", true)).toEqual({ days: null, error: null });
  });
});

describe("countStaleNow", () => {
  it("ages from column entry, not the last move, and skips planned cards", () => {
    const cards = [card(1, 1, 20), card(2, 1, 2, { last_moved_at: daysAgo(30) }), card(3, 1, 20, { planned: true })];
    expect(countStaleNow(cards, 1, 14, Date.now())).toBe(1);
  });

  it("counts nothing for a never-stale column", () => {
    expect(countStaleNow([card(1, 1, 99)], 1, null, Date.now())).toBe(0);
  });
});

describe("describeStalenessChange and fieldMessage", () => {
  const row = { setting: "column:x:staleness", column_name: "Review", old_value: "", new_value: "never:14", changed_at: "d", changed_by: { username: "ana", display_name: "" } } as unknown as BoardSettingChange;

  it("words a column change", () => {
    expect(describeStalenessChange(row, () => "Dec 3")).toBe("Last change: Review from the board default to never stale by ana, Dec 3.");
  });

  it("words a board change with no author", () => {
    const boardRow = { ...row, setting: "staleness_threshold_days", old_value: "1", new_value: "9", changed_by: null };
    expect(describeStalenessChange(boardRow, () => "Dec 3")).toBe("Last change: Board default from 1 day to 9 days, Dec 3.");
  });

  it("reads only a 400's field message", () => {
    expect(fieldMessage({ response: { status: 400, data: { f: ["no"] } } }, "f")).toBe("no");
    expect(fieldMessage({ response: { status: 500, data: { f: ["no"] } } }, "f")).toBeNull();
    expect(fieldMessage(new Error("x"), "f")).toBeNull();
  });
});

describe("BoardSettingsStalenessSection (admin)", () => {
  it("shows a row per column, a locked done row and the live counts", async () => {
    render(<Harness />);
    expect(screen.getByTestId("stale-now-1")).toHaveTextContent("0");
    expect(screen.getByTestId("stale-now-2")).toHaveTextContent("1");
    expect(screen.getByTestId("stale-now-3")).toHaveTextContent("0");
    const done = screen.getByTestId("stale-row-4");
    expect(done).toHaveTextContent("Locked: done columns are never flagged stale.");
    expect(within(done).queryByRole("textbox")).toBeNull();
    expect(screen.queryByTestId("stale-now-4")).toBeNull();
    expect(days("Parked")).toBeDisabled();
    expect(days("Parked")).toHaveValue("5");
  });

  it("previews a draft with 'was N' and Discard drops it", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(days("Review"), "7");
    expect(screen.getByTestId("stale-now-2")).toHaveTextContent("2 was 1");
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(days("Review")).toHaveValue("");
    expect(screen.getByTestId("stale-now-2")).toHaveTextContent("1");
  });

  it("Enter and ArrowDown jump to the next unlocked days field; Tab moves along the row", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(boardField());
    await user.keyboard("{Enter}");
    expect(days("Discovery")).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(days("Review")).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(days("Review")).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("checkbox", { name: "Never goes stale: Review" })).toHaveFocus();
    expect(days("Discovery")).toHaveAttribute("enterkeyhint", "next");
    expect(days("Review")).toHaveAttribute("enterkeyhint", "done");
  });

  it("flags an invalid value on blur and, on Save, focuses it without writing", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(days("Review"), "1.5");
    await user.tab();
    expect(days("Review")).toHaveAttribute("aria-invalid", "true");
    expect(days("Review")).toHaveAccessibleDescription(M.partOfDay);
    await user.clear(boardField());
    expect(save()).toBeEnabled();
    await user.click(save());
    expect(boardField()).toHaveFocus();
    expect(boardField()).toHaveAccessibleDescription(M.required);
    expect(onSaveBoardDays).not.toHaveBeenCalled();
    expect(onSaveColumn).not.toHaveBeenCalled();
  });

  it("saves only what changed and names who follows a new board default", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.clear(boardField());
    await user.type(boardField(), "10");
    await user.click(screen.getByRole("checkbox", { name: "Never goes stale: Discovery" }));
    await user.click(save());
    await waitFor(() => expect(onSaveColumn).toHaveBeenCalledWith(1, { never_stale: true }));
    expect(onSaveBoardDays).toHaveBeenCalledWith(10);
    expect(onSaveColumn).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status")).toHaveTextContent("Board default is now 10 days. Review follows it.");
  });

  it("counts the custom columns that kept their own days", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.clear(boardField());
    await user.type(boardField(), "10");
    await user.click(save());
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Review follows it. 1 custom column kept its own."));
  });

  it("Set all to board default clears every column's days and never switch", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Set all to board default" }));
    await user.click(save());
    await waitFor(() => expect(onSaveColumn).toHaveBeenCalledTimes(2));
    expect(onSaveColumn).toHaveBeenCalledWith(1, { staleness_threshold_days: null });
    expect(onSaveColumn).toHaveBeenCalledWith(3, { never_stale: false, staleness_threshold_days: null });
    expect(screen.getByRole("status")).toHaveTextContent("Thresholds saved.");
  });

  it("keeps a failed column's draft and shows the server's message", async () => {
    onSaveColumn.mockRejectedValue({ response: { status: 400, data: { staleness_threshold_days: [M.tooMany] } } });
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(days("Review"), "7");
    await user.click(save());
    expect(await screen.findByText(M.tooMany)).toBeInTheDocument();
    expect(screen.getByText("Could not save Review. Please try again.")).toBeInTheDocument();
    expect(days("Review")).toHaveValue("7");
  });

  it("reports a failed board default save", async () => {
    onSaveBoardDays.mockRejectedValue(new Error("down"));
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(boardField(), "1");
    await user.click(save());
    expect(await screen.findByText("Could not save the board default. Please try again.")).toBeInTheDocument();
    expect(boardField()).toHaveValue("141");
  });

  it("shows the Last change line", async () => {
    api.getStalenessChanges.mockResolvedValue([{ setting: "staleness_threshold_days", old_value: "7", new_value: "14", changed_at: "2026-12-03T12:00:00Z", changed_by: null }]);
    render(<Harness />);
    expect(await screen.findByTestId("stale-last-change")).toHaveTextContent("Last change: Board default from 7 days to 14 days, Dec 3, 2026.");
  });

  it("stacks the columns on a phone, with the same fields", async () => {
    phone.value = true;
    const user = userEvent.setup();
    render(<Harness />);
    expect(screen.queryByRole("table")).toBeNull();
    await user.type(days("Review"), "7");
    expect(screen.getByTestId("stale-now-2")).toHaveTextContent("2 was 1");
    expect(screen.getByTestId("stale-row-4")).toHaveTextContent("Locked");
  });
});

describe("BoardSettingsStalenessSection (member)", () => {
  it.each([false, true])("is text with a View only tag and no Save bar (phone: %s)", (isPhone) => {
    phone.value = isPhone;
    render(<Harness isAdmin={false} />);
    expect(screen.getByText("View only")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /Save|Discard|Set all/ })).toBeNull();
    expect(screen.getByTestId("stale-row-1")).toHaveTextContent("42 days");
    expect(screen.getByTestId("stale-row-3")).toHaveTextContent("Never");
    expect(api.getStalenessChanges).not.toHaveBeenCalled();
  });
});

describe("concurrent changes by another admin", () => {
  it("a rename does not send back the staleness values the modal opened with", async () => {
    const user = userEvent.setup();
    const props = { boardId: 1, cardCount: 0, onUpdated: vi.fn(), onRequestDelete: vi.fn(), onClose: vi.fn() };
    const { rerender } = render(<EditColumnModal {...props} column={column(1, "A")} />);
    rerender(<EditColumnModal {...props} column={column(1, "A", { staleness_threshold_days: 9, never_stale: true })} />);
    await user.type(screen.getByRole("textbox", { name: "Name *" }), "B");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(api.updateColumn.mock.calls[0][2]).not.toHaveProperty("staleness_threshold_days");
    expect(api.updateColumn.mock.calls[0][2]).not.toHaveProperty("never_stale");
  });

  it("typing a value and restoring it leaves nothing to save", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(days("Review"), "7");
    await user.clear(days("Review"));
    expect(screen.getByRole("button", { name: "Discard" })).toBeDisabled();
  });
});

describe("Edit column › Settings: Stale after", () => {
  const open = (col: Column) =>
    render(<EditColumnModal boardId={1} column={col} cardCount={0} boardStaleDays={14} onUpdated={vi.fn()} onRequestDelete={vi.fn()} onClose={vi.fn()} />);
  const field = () => screen.getByRole("textbox", { name: "Stale after" });
  const saveColumn = () => screen.getByRole("button", { name: "Save" });

  it("tags Custom, offers the board default and sends null for it", async () => {
    const user = userEvent.setup();
    open(column(1, "Discovery", { staleness_threshold_days: 42 }));
    expect(screen.getByTestId("column-staleness-tag")).toHaveTextContent("Custom");
    await user.click(screen.getByRole("button", { name: "Use board default (14 days)" }));
    expect(screen.getByTestId("column-staleness-tag")).toHaveTextContent("Board default");
    await user.click(saveColumn());
    expect(api.updateColumn.mock.calls[0][2]).toMatchObject({ staleness_threshold_days: null });
  });

  it("Never disables the field, keeps its value and sends only never_stale", async () => {
    const user = userEvent.setup();
    open(column(1, "Discovery", { staleness_threshold_days: 42 }));
    await user.click(screen.getByRole("checkbox", { name: "Never goes stale" }));
    expect(field()).toBeDisabled();
    expect(field()).toHaveValue("42");
    expect(screen.getByTestId("column-staleness-tag")).toHaveTextContent("Never");
    await user.click(saveColumn());
    const sent = api.updateColumn.mock.calls[0][2];
    expect(sent.never_stale).toBe(true);
    expect(sent).not.toHaveProperty("staleness_threshold_days");
  });

  it("sends no staleness field when nothing about it changed", async () => {
    const user = userEvent.setup();
    open(column(1, "Discovery"));
    await user.click(saveColumn());
    expect(api.updateColumn.mock.calls[0][2]).not.toHaveProperty("staleness_threshold_days");
    expect(api.updateColumn.mock.calls[0][2]).not.toHaveProperty("never_stale");
  });

  it("shows the message on blur and Save focuses the field", async () => {
    const user = userEvent.setup();
    open(column(1, "Discovery"));
    await user.type(field(), "0");
    await user.tab();
    expect(field()).toHaveAccessibleDescription(expect.stringContaining(M.zero));
    await user.click(saveColumn());
    expect(field()).toHaveFocus();
    expect(field()).toHaveAttribute("aria-invalid", "true");
    expect(api.updateColumn).not.toHaveBeenCalled();
  });

  it("shows the server's message under the field", async () => {
    api.updateColumn.mockRejectedValue({ response: { status: 400, data: { staleness_threshold_days: [M.tooMany] } } });
    const user = userEvent.setup();
    open(column(1, "Discovery"));
    await user.type(field(), "5");
    await user.keyboard("{Enter}");
    expect(await screen.findByText(M.tooMany)).toBeInTheDocument();
  });

  it("locks the field in a done column without claiming its value applies", () => {
    open(column(4, "Done", { is_done: true, staleness_threshold_days: 3 }));
    expect(field()).toBeDisabled();
    expect(screen.queryByRole("checkbox", { name: "Never goes stale" })).toBeNull();
    expect(screen.getByText(/never flagged stale on the board/)).toBeInTheDocument();
  });
});

describe("ColumnDetailsModal", () => {
  it.each([
    [column(1, "A"), "14 days · Board default"],
    [column(1, "A", { staleness_threshold_days: 1 }), "1 day · Custom"],
    [column(1, "A", { never_stale: true }), "Never"],
    [column(1, "A", { is_done: true, staleness_threshold_days: 3 }), "Not flagged stale (done column)"],
  ])("reads the setting as text", (col, text) => {
    render(<ColumnDetailsModal column={col} boardDays={14} onClose={vi.fn()} />);
    expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("says only 'Board default' when the board value is unknown", () => {
    render(<ColumnDetailsModal column={column(1, "A")} boardDays={undefined} onClose={vi.fn()} />);
    expect(screen.getByText("Board default")).toBeInTheDocument();
  });
});
