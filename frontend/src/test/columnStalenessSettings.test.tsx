// #2913 MR-D: staleness settings helpers, the Column settings field, Column details
// and the Rules & limits table.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import BoardSettingsStalenessSection from "../components/Board/BoardSettingsStalenessSection";
import ColumnStalenessField from "../components/Board/ColumnStalenessField";
import ColumnSettingsDialog from "../components/Board/ColumnSettingsDialog";
import {
  countStaleNow, describeStalenessChange, EMPTY_STALENESS_DRAFT, fieldMessage, parseStaleDays,
  trimStaleDaysInput,
} from "../utils/stalenessSettings";
import type { BoardFull, BoardSettingChange, Card, Column } from "../types";

const api = vi.hoisted(() => ({
  getStalenessChanges: vi.fn(),
  updateColumn: vi.fn(),
  saveColumnConfiguration: vi.fn(),
}));
vi.mock("../api/boards", () => api);

const phone = vi.hoisted(() => ({ value: false }));
vi.mock("../hooks/useIsPhoneViewport", () => ({ useIsPhoneViewport: () => phone.value }));

// Literal copies of `backend/boards/services/staleness.py`, not the frontend's
// constants, so a reword on either side fails here.
const M = {
  required: "Enter a number of days.",
  zero: "Use 1 day or more. To turn staleness off here, choose Never goes stale.",
  zeroBoard: "Use 1 day or more.",
  negative: "Enter a whole number of days, like 14.",
  tooMany: "At most 36500 days (100 years).",
  notANumber: "Enter a whole number of days, like 14.",
  partOfDay: "Whole days only.",
};

const column = (id: number, name: string, extra: Partial<Column> = {}) => ({
  id, uid: `uid-${id}`, name, position: id, color: "#123456", wip_limit: null, weight_limit: null,
  allow_card_creation: true, is_done: false, policy: null,
  staleness_threshold_days: null, never_stale: false, ...extra,
}) as Column;

/** A column with the server's answer for it under a 14-day board default. */
const served = (id: number, name: string, extra: Partial<Column> = {}) => {
  const c = column(id, name, extra);
  const source = c.is_done ? "done" : c.never_stale ? "never" : c.staleness_threshold_days !== null ? "column" : "board";
  const effective = source === "column" ? c.staleness_threshold_days : source === "board" ? 14 : null;
  return { ...c, staleness_source: source, effective_staleness_threshold_days: effective } as Column;
};

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000 - 60_000).toISOString();
const card = (id: number, col: number, entered: number, extra: Partial<Card> = {}) => ({
  id, column: col, created_at: daysAgo(100), last_moved_at: daysAgo(1), column_entered_at: daysAgo(entered), ...extra,
}) as Card;

const board = {
  id: 1,
  staleness_threshold_days: 14,
  columns: [
    served(1, "Discovery", { staleness_threshold_days: 42 }),
    served(2, "Review"),
    served(3, "Parked", { never_stale: true, staleness_threshold_days: 5 }),
    served(4, "Done", { is_done: true }),
    served(5, "Empty"),
  ],
  cards: [card(1, 1, 20), card(2, 2, 20), card(3, 2, 10), card(4, 3, 50), card(5, 4, 50)],
} as unknown as BoardFull;

const onSaveBoardDays = vi.fn();
const onSaveColumn = vi.fn();

function Harness({ isAdmin = true, data = board, initialColumnId }: { isAdmin?: boolean; data?: BoardFull; initialColumnId?: number }) {
  const [draft, setDraft] = useState(EMPTY_STALENESS_DRAFT);
  return (
    <BoardSettingsStalenessSection board={data} isAdmin={isAdmin} draft={draft} onDraftChange={setDraft}
      onSaveBoardDays={onSaveBoardDays} onSaveColumn={onSaveColumn} initialColumnId={initialColumnId} />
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
  // #3116: Column settings saves through the configuration PUT; its `column` section holds the fields.
  api.saveColumnConfiguration.mockResolvedValue({ column: column(1, "Discovery"), remapped: [] });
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

  it("#3061: the board default's zero message gives no 'Never goes stale' advice", () => {
    expect(parseStaleDays("0", false, "board")).toEqual({ days: null, error: M.zeroBoard });
    expect(M.zeroBoard).not.toContain("Never goes stale");
    expect(parseStaleDays("0", false)).toEqual({ days: null, error: M.zero });
  });

  it("empty is the board default where the caller allows it", () => {
    expect(parseStaleDays("  ", true)).toEqual({ days: null, error: null });
  });
});

describe("countStaleNow", () => {
  it("ages from column entry, not the last move, and skips planned cards", () => {
    const cards = [
      card(1, 1, 20), card(2, 1, 2, { last_moved_at: daysAgo(30) }), card(3, 1, 20, { planned: true }),
      card(4, 1, 20),
    ];
    expect(countStaleNow(cards, 1, 14, Date.now())).toBe(2);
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
    // AC-15: an empty column reads a plain 0, with no "was".
    expect(screen.getByTestId("stale-now-5").textContent).toBe("0");
    const done = screen.getByTestId("stale-row-4");
    expect(done).toHaveTextContent("Locked: done columns are never flagged stale.");
    expect(within(done).queryByRole("textbox")).toBeNull();
    expect(screen.queryByTestId("stale-now-4")).toBeNull();
    expect(days("Parked")).toBeDisabled();
    expect(days("Parked")).toHaveValue("5");
  });

  it("focuses the days field of the column the stale dialog's Change link names (#3200)", () => {
    render(<Harness initialColumnId={2} />);
    expect(days("Review")).toHaveFocus();
  });

  it("leaves focus alone when no column is named, or the column has no days field (#3200)", () => {
    const { unmount } = render(<Harness />);
    expect(days("Review")).not.toHaveFocus();
    unmount();
    render(<Harness initialColumnId={3} />);
    expect(days("Parked")).not.toHaveFocus();
  });

  it("previews a draft with 'was N' and Discard drops it", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(days("Review"), "7");
    expect(screen.getByTestId("stale-now-2")).toHaveTextContent("2 was 1 at 14 days");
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
    expect(days("Empty")).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(days("Empty")).toHaveFocus();
    await user.click(days("Review"));
    await user.tab();
    expect(screen.getByRole("checkbox", { name: "Never goes stale: Review" })).toHaveFocus();
    expect(days("Discovery")).toHaveAttribute("enterkeyhint", "next");
    expect(days("Review")).toHaveAttribute("enterkeyhint", "next");
    expect(days("Empty")).toHaveAttribute("enterkeyhint", "done");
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
    expect(screen.getByRole("status")).toHaveTextContent("Review and Empty now use 10 days.");
  });

  it("counts the custom columns that kept their own days", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.clear(boardField());
    await user.type(boardField(), "10");
    await user.click(save());
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Review and Empty now use 10 days. 1 custom column kept its own."));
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

  it("sends days typed before Never was checked, along with never_stale", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(days("Review"), "7");
    await user.click(screen.getByRole("checkbox", { name: "Never goes stale: Review" }));
    expect(days("Review")).toBeDisabled();
    await user.click(save());
    await waitFor(() => expect(onSaveColumn).toHaveBeenCalledWith(2, { never_stale: true, staleness_threshold_days: 7 }));
  });

  it("sends days retyped on an already never-stale column that was unchecked and rechecked", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const box = screen.getByRole("checkbox", { name: "Never goes stale: Parked" });
    await user.click(box);
    await user.clear(days("Parked"));
    await user.type(days("Parked"), "9");
    await user.click(box);
    await user.click(save());
    await waitFor(() => expect(onSaveColumn).toHaveBeenCalledWith(3, { staleness_threshold_days: 9 }));
  });

  it.each([false, true])("rejects an invalid value typed before Never was checked (phone: %s)", async (isPhone) => {
    phone.value = isPhone;
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(days("Review"), "1.5");
    const box = screen.getByRole("checkbox", { name: "Never goes stale: Review" });
    await user.click(box);
    await user.click(save());
    expect(onSaveColumn).not.toHaveBeenCalled();
    expect(box).toHaveFocus();
    expect(box).toHaveAccessibleDescription(M.partOfDay);
    expect(days("Review")).toHaveAccessibleDescription(M.partOfDay);
    // Unchecking unlocks the field so the value can be fixed.
    await user.click(box);
    await user.clear(days("Review"));
    await user.type(days("Review"), "7");
    await user.click(save());
    await waitFor(() => expect(onSaveColumn).toHaveBeenCalledWith(2, { staleness_threshold_days: 7 }));
  });

  it("keeps a failed column's draft and shows the server's message", async () => {
    onSaveColumn.mockRejectedValue({ response: { status: 400, data: { staleness_threshold_days: [M.tooMany] } } });
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(days("Review"), "7");
    await user.click(save());
    expect(await screen.findByText(M.tooMany)).toBeInTheDocument();
    // #3060 (artboard 6): the Rules & limits message carries the same icon as the column field, never color alone.
    expect(screen.getByText(M.tooMany).closest('[role="alert"]')?.querySelector("svg[aria-hidden='true']")).not.toBeNull();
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
    expect(screen.getByTestId("stale-now-2")).toHaveTextContent("2 stale now · was 1 at 14 days");
    expect(screen.getByTestId("stale-row-4")).toHaveTextContent("Locked");
    expect(screen.getByTestId("stale-tag-4")).toHaveTextContent("Done column");
    expect(screen.getByTestId("stale-row-2")).toHaveTextContent("Stale after 7 days · 2 stale now");
    expect(screen.getByTestId("stale-row-2")).toHaveTextContent("days");
    expect(screen.getByRole("checkbox", { name: "Never goes stale: Review" }).closest("label")).toHaveTextContent("Never");
    expect(screen.getByTestId("stale-row-3")).toHaveTextContent("Never goes stale · 0 stale now");
    expect(screen.queryByTestId("stale-key-hint")).toBeNull();
    // An invalid value has no sentence and no count.
    await user.clear(days("Review"));
    await user.type(days("Review"), "x");
    expect(screen.getByTestId("stale-row-2")).not.toHaveTextContent("Stale after");
    expect(screen.getByTestId("stale-now-2")).toHaveTextContent("— stale now");
  });

  it("tags each row and says what its values mean (#3303)", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    expect(screen.getByTestId("stale-tag-2")).toHaveTextContent("Board default");
    expect(screen.getByTestId("stale-tag-3")).toHaveTextContent("Never");
    expect(screen.getByTestId("stale-tag-4")).toHaveTextContent("Done column");
    expect(screen.getByTestId("stale-row-2")).toHaveTextContent("Stale after 14 days");
    expect(screen.getByTestId("stale-key-hint")).toHaveTextContent("Enter or Down jumps to the next column's days field");
    expect(screen.getByText("Columns on Board default follow this number.")).toBeInTheDocument();
    await user.type(days("Review"), "7");
    expect(screen.getByTestId("stale-tag-2")).toHaveTextContent("Custom");
    expect(screen.getByTestId("stale-row-2")).toHaveTextContent("Stale after 7 days");
    await user.clear(days("Review"));
    await user.type(days("Review"), "x");
    expect(screen.getByTestId("stale-now-2")).toHaveTextContent("—");
  });

  it("says what a changed column was counted at, including a board default change and a never-stale one (#3303)", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.clear(boardField());
    await user.type(boardField(), "3");
    expect(screen.getByTestId("stale-now-2")).toHaveTextContent("was 1 at 14 days");
    // A custom column does not follow the board default.
    expect(screen.getByTestId("stale-now-1")).not.toHaveTextContent("was");
    await user.click(screen.getByRole("button", { name: "Discard" }));
    await user.click(screen.getByRole("checkbox", { name: "Never goes stale: Parked" }));
    expect(screen.getByTestId("stale-now-3")).toHaveTextContent("1 was 0 while never stale");
  });

  it.each([[50, "Yellow from 50% of each column's threshold"], [0, "No yellow step."], [100, "No yellow step."]])(
    "describes card aging for a warning point of %d (#3303)", (pct, text) => {
      render(<Harness data={{ ...board, stale_warning_pct: pct } as BoardFull} />);
      expect(screen.getByText(text, { exact: false })).toBeInTheDocument();
    });
});

describe("BoardSettingsStalenessSection (member)", () => {
  it.each([false, true])("is text with a View only tag and no Save bar (phone: %s)", (isPhone) => {
    phone.value = isPhone;
    render(<Harness isAdmin={false} />);
    expect(screen.getByText("View only")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /Save|Discard|Set all/ })).toBeNull();
    expect(screen.getByTestId("stale-row-1")).toHaveTextContent("Stale after 42 days");
    expect(screen.getByTestId("stale-tag-1")).toHaveTextContent("Custom");
    expect(screen.getByTestId("stale-row-3")).toHaveTextContent("Never goes stale");
    expect(screen.getByTestId("stale-row-4")).toHaveTextContent("Done column");
    expect(screen.getByTestId("stale-row-4")).toHaveTextContent("Locked");
    expect(screen.queryByText(/^(Yes|No)$/)).toBeNull();
    expect(screen.queryByTestId("stale-key-hint")).toBeNull();
    expect(api.getStalenessChanges).not.toHaveBeenCalled();
  });
});

describe("a board default of 0 stored before 1.3 counts as 1", () => {
  // The server's answer for an inheriting column is already 1.
  const zero = {
    ...board,
    staleness_threshold_days: 0,
    columns: [{ ...served(2, "Review"), effective_staleness_threshold_days: 1 }],
  } as BoardFull;

  it("shows 1 in the board field and counts the inheriting column", () => {
    render(<Harness data={zero} />);
    expect(boardField()).toHaveValue("1");
    expect(days("Review")).toHaveAttribute("placeholder", "1");
    expect(screen.getByTestId("stale-now-2")).toHaveTextContent("2");
  });

  it("says 1 day to a member and in Column details", () => {
    const { unmount } = render(<Harness data={zero} isAdmin={false} />);
    expect(screen.getByText("Board default: 1 day")).toBeInTheDocument();
    expect(screen.getByTestId("stale-row-2")).toHaveTextContent("1 day");
    unmount();
    render(<ColumnSettingsDialog readOnly initialSection="limits" boardId={1} onUpdated={vi.fn()} column={column(2, "Review")} boardStaleDays={0} onClose={vi.fn()} />);
    expect(screen.getByText("1 day · Board default")).toBeInTheDocument();
  });

  it("offers 1 day in Column settings", () => {
    render(<ColumnSettingsDialog initialSection="limits" boardId={1} column={column(1, "A", { staleness_threshold_days: 9 })} boardStaleDays={0} onUpdated={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Use board default (1 day)" })).toBeInTheDocument();
  });
});

describe("concurrent changes by another admin", () => {
  it("a rename does not send back the staleness values the modal opened with", async () => {
    const user = userEvent.setup();
    const props = { boardId: 1, cardCount: 0, onUpdated: vi.fn(), onRequestDelete: vi.fn(), onClose: vi.fn() };
    // #3115: Name is in General; the staleness values it opened with live in Limits & aging.
    const { rerender } = render(<ColumnSettingsDialog initialSection="general" {...props} column={column(1, "A")} />);
    rerender(<ColumnSettingsDialog initialSection="general" {...props} column={column(1, "A", { staleness_threshold_days: 9, never_stale: true })} />);
    await user.type(screen.getByRole("textbox", { name: "Name *" }), "B");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(api.saveColumnConfiguration.mock.calls[0][2].column).not.toHaveProperty("staleness_threshold_days");
    expect(api.saveColumnConfiguration.mock.calls[0][2].column).not.toHaveProperty("never_stale");
  });

  it("typing a value and restoring it leaves nothing to save", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(days("Review"), "7");
    await user.clear(days("Review"));
    expect(screen.getByRole("button", { name: "Discard" })).toBeDisabled();
  });
});

describe("Column settings › Limits & aging: Stale after", () => {
  const open = (col: Column) =>
    render(<ColumnSettingsDialog initialSection="limits" boardId={1} column={col} boardStaleDays={14} onUpdated={vi.fn()} onClose={vi.fn()} />);
  const field = () => screen.getByRole("textbox", { name: "Stale after" });
  const saveColumn = () => screen.getByRole("button", { name: "Save" });

  it("tags Custom, offers the board default and sends null for it", async () => {
    const user = userEvent.setup();
    open(column(1, "Discovery", { staleness_threshold_days: 42 }));
    expect(screen.getByTestId("column-staleness-tag")).toHaveTextContent("Custom");
    await user.click(screen.getByRole("button", { name: "Use board default (14 days)" }));
    expect(screen.getByTestId("column-staleness-tag")).toHaveTextContent("Board default");
    await user.click(saveColumn());
    expect(api.saveColumnConfiguration.mock.calls[0][2].column).toMatchObject({ staleness_threshold_days: null });
  });

  it("Never disables the field, keeps its value and sends only never_stale", async () => {
    const user = userEvent.setup();
    open(column(1, "Discovery", { staleness_threshold_days: 42 }));
    await user.click(screen.getByRole("checkbox", { name: "Never goes stale" }));
    expect(field()).toBeDisabled();
    expect(field()).toHaveValue("42");
    expect(screen.getByTestId("column-staleness-tag")).toHaveTextContent("Never");
    await user.click(saveColumn());
    const sent = api.saveColumnConfiguration.mock.calls[0][2].column;
    expect(sent.never_stale).toBe(true);
    expect(sent).not.toHaveProperty("staleness_threshold_days");
  });

  it("sends days typed before Never was checked, along with never_stale", async () => {
    const user = userEvent.setup();
    open(column(1, "Discovery", { staleness_threshold_days: 42 }));
    await user.clear(field());
    await user.type(field(), "9");
    await user.click(screen.getByRole("checkbox", { name: "Never goes stale" }));
    await user.click(saveColumn());
    expect(api.saveColumnConfiguration.mock.calls[0][2].column).toMatchObject({ never_stale: true, staleness_threshold_days: 9 });
  });

  it("rejects an invalid value typed before Never was checked and focuses the box", async () => {
    const user = userEvent.setup();
    open(column(1, "Discovery"));
    await user.type(field(), "0");
    const box = screen.getByRole("checkbox", { name: "Never goes stale" });
    await user.click(box);
    await user.click(saveColumn());
    expect(api.saveColumnConfiguration).not.toHaveBeenCalled();
    expect(box).toHaveFocus();
    expect(box).toHaveAccessibleDescription(M.zero);
    expect(screen.getByText(M.zero).closest('[role="alert"]')?.querySelector("svg[aria-hidden='true']")).not.toBeNull();
    expect(field()).toHaveAccessibleDescription(expect.stringContaining(M.zero));
    // Unchecking hands focus targeting back to the field.
    await user.click(box);
    await user.click(saveColumn());
    expect(field()).toHaveFocus();
  });

  it("sends no staleness field when nothing about it changed", async () => {
    const user = userEvent.setup();
    open(column(1, "Discovery"));
    // An unrelated edit, so Save sends a request (#3116: with no changes it sends nothing and closes).
    await user.click(screen.getByRole("tab", { name: /General/ }));
    await user.type(screen.getByLabelText("Name *"), " 2");
    await user.click(saveColumn());
    expect(api.saveColumnConfiguration.mock.calls[0][2].column).toEqual({ name: "Discovery 2" });
    expect(api.saveColumnConfiguration.mock.calls[0][2].column).not.toHaveProperty("staleness_threshold_days");
    expect(api.saveColumnConfiguration.mock.calls[0][2].column).not.toHaveProperty("never_stale");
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
    expect(api.saveColumnConfiguration).not.toHaveBeenCalled();
  });

  it("shows the server's message under the field", async () => {
    api.saveColumnConfiguration.mockRejectedValue({ response: { status: 400, data: { column: { staleness_threshold_days: [M.tooMany] } } } });
    const user = userEvent.setup();
    open(column(1, "Discovery"));
    await user.type(field(), "5");
    await user.keyboard("{Enter}");
    expect(await screen.findByText(M.tooMany)).toBeInTheDocument();
  });

  it("locks the field in a done column and says, per #1845, the board default applies but done cards are left out (#3115)", () => {
    open(column(4, "Done", { is_done: true, staleness_threshold_days: 3 }));
    expect(field()).toBeDisabled();
    expect(screen.queryByRole("checkbox", { name: "Never goes stale" })).toBeNull();
    expect(screen.getByText(/A done column keeps the board default, and its cards are left out of the stale digest, board health and Needs attention\./)).toBeInTheDocument();
    expect(screen.queryByText(/never flagged stale/)).toBeNull();
  });
});

describe("Column settings, read-only member form (was ColumnDetailsModal)", () => {
  it.each([
    [column(1, "A"), "14 days · Board default"],
    [served(1, "A", { staleness_threshold_days: 1 }), "1 day · Custom"],
    [column(1, "A", { never_stale: true }), "Never"],
    [column(1, "A", { is_done: true, staleness_threshold_days: 3 }), "Board default (done column)"],
  ])("reads the setting as text", (col, text) => {
    render(<ColumnSettingsDialog readOnly initialSection="limits" boardId={1} onUpdated={vi.fn()} column={col} boardStaleDays={14} onClose={vi.fn()} />);
    expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("says only 'Board default' when the board value is unknown", () => {
    render(<ColumnSettingsDialog readOnly initialSection="limits" boardId={1} onUpdated={vi.fn()} column={column(1, "A")} boardStaleDays={undefined} onClose={vi.fn()} />);
    expect(screen.getByText("Board default")).toBeInTheDocument();
  });
});

describe("ColumnStalenessField hints (#3056, canvas artboard 6)", () => {
  const renderField = (days: string, error: string | null = null) => {
    const onDaysChange = vi.fn();
    render(<ColumnStalenessField idPrefix="t" days={days} never={false} onDaysChange={onDaysChange} onNeverChange={vi.fn()} onBlur={vi.fn()} onEnter={vi.fn()} error={error} boardDays={7} isDone={false} inputRef={() => {}} />);
    return onDaysChange;
  };

  it.each([
    ["", "Uses board default (7 days)."],
    ["14", "Stale after 14 days. Board default is 7 days."],
    [" 14 ", "Stale after 14 days. Board default is 7 days."],
    ["1", "Stale after 1 day. Board default is 7 days."],
    ["36500", "Stale after 36500 days. If you mean never, use Never goes stale."],
  ])("%j reads %j", (value, hint) => {
    renderField(value);
    expect(screen.getByTestId("column-staleness-live-hint")).toHaveTextContent(hint);
  });

  it("shows no live hint while the value is invalid, and trims spaces on blur", () => {
    const onDaysChange = renderField(" 14 ");
    fireEvent.blur(screen.getByRole("textbox"));
    expect(onDaysChange).toHaveBeenCalledWith("14");
    cleanup();
    renderField("0");
    expect(screen.queryByTestId("column-staleness-live-hint")).not.toBeInTheDocument();
  });
});

describe("pasted units are trimmed on blur (#3056, canvas artboard 6)", () => {
  it.each([["14 days", "14"], ["14d", "14"], ["14 day", "14"], [" 14 Days ", "14"], ["14", "14"]])("trimStaleDaysInput(%j) is %j", (raw, out) => {
    expect(trimStaleDaysInput(raw)).toBe(out);
  });

  it("keeps a word number an error, and the parser itself is unchanged (the server parser is not widened)", () => {
    expect(trimStaleDaysInput("two weeks")).toBe("two weeks");
    expect(parseStaleDays("14 days", true).error).toBe(M.notANumber);
    expect(parseStaleDays("two weeks", true).error).toBe(M.notANumber);
  });

  it("the Edit column field trims a pasted unit and shows no error", () => {
    const onDaysChange = vi.fn();
    const onBlur = vi.fn();
    render(<ColumnStalenessField idPrefix="t" days="14 days" never={false} onDaysChange={onDaysChange} onNeverChange={vi.fn()} onBlur={onBlur} onEnter={vi.fn()} error={null} boardDays={7} isDone={false} inputRef={() => {}} />);
    fireEvent.blur(screen.getByRole("textbox"));
    expect(onDaysChange).toHaveBeenCalledWith("14");
    expect(onBlur).toHaveBeenCalledWith("14");
  });

  it("a Rules & limits row shows the live hint, trims '14 days' on blur and keeps 'two weeks' an error", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(days("Review"), "14 days");
    await user.tab();
    expect(days("Review")).toHaveValue("14");
    expect(days("Review")).not.toHaveAttribute("aria-invalid");
    expect(screen.getByTestId("stale-hint-2")).toHaveTextContent("Stale after 14 days. Board default is 14 days.");
    expect(days("Review")).toHaveAccessibleDescription("Stale after 14 days. Board default is 14 days.");
    await user.clear(days("Review"));
    await user.type(days("Review"), "two weeks");
    await user.tab();
    expect(days("Review")).toHaveValue("two weeks");
    expect(days("Review")).toHaveAccessibleDescription(M.notANumber);
    expect(screen.queryByTestId("stale-hint-2")).not.toBeInTheDocument();
  });

  it("#3061: a 0 in the Board default field reads 'Use 1 day or more.'", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.clear(boardField());
    await user.type(boardField(), "0");
    await user.tab();
    expect(boardField()).toHaveAccessibleDescription(expect.stringContaining(M.zeroBoard));
    expect(boardField()).not.toHaveAccessibleDescription(expect.stringContaining("Never goes stale"));
  });

  it("the Board default field shows the live hint and trims a pasted unit", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.clear(boardField());
    await user.type(boardField(), "21");
    expect(screen.getByTestId("stale-hint-board")).toHaveTextContent("Stale after 21 days.");
    await user.type(boardField(), "d");
    await user.tab();
    expect(boardField()).toHaveValue("21");
    expect(boardField()).not.toHaveAttribute("aria-invalid");
    await user.click(save());
    expect(onSaveBoardDays).toHaveBeenCalledWith(21);
  });
});
