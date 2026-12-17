import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, act } from "@testing-library/react";
import CardStaleStatus from "../components/Card/CardStaleStatus";
import { cardActionEntries, type CardActionContext } from "../utils/cardActions";
import type { Card, Column } from "../types";

const DAY = 86_400_000;
const ago = (d: number) => new Date(Date.now() - d * DAY).toISOString();
const card = (over: Partial<Card> = {}) =>
  ({ id: 1, column: 10, is_stale: true, column_entered_at: ago(15), last_moved_at: ago(1), created_at: ago(99), blocked_at: null, ...over }) as Card;
const column = (over: Partial<Column> = {}) =>
  ({ id: 10, name: "Review", is_done: false, effective_staleness_threshold_days: 14, staleness_source: "column", ...over }) as Column;

describe("CardStaleStatus (#2918)", () => {
  afterEach(() => vi.useRealTimers());
  const draw = (c: Card, col: Column | undefined, focusRequest?: number) =>
    render(<CardStaleStatus card={c} column={col} boardStalenessDays={7} userDateFormat="MM/DD/YYYY" canConfigureColumns focusRequest={focusRequest} />);

  it("says how long, since when and against which number, and takes focus on request", () => {
    vi.useFakeTimers();
    draw(card(), column(), 1);
    const row = screen.getByTestId("card-stale-status");
    expect(row).toHaveTextContent(/In Review for 15 days, since \d\d\/\d\d\/\d{4}\. Stale after 14 days without movement \(set on this column\)\. Age counts from when the card entered the column\./);
    act(() => { vi.runAllTimers(); });
    expect(row).toHaveFocus();
  });

  it("covers not-yet-stale and never-stale columns", () => {
    const { unmount } = draw(card({ is_stale: false }), column({ staleness_source: "board" }));
    expect(screen.getByTestId("card-stale-status")).toHaveTextContent("Goes stale after 14 days without movement (board default).");
    unmount();
    draw(card({ is_stale: false }), column({ effective_staleness_threshold_days: null, staleness_source: "never" }));
    expect(screen.getByTestId("card-stale-status")).toHaveTextContent("Never goes stale (set on this column). Age counts from when the card entered the column.");
  });

  it.each([
    ["a done column", card(), column({ is_done: true })],
    ["a planned card", card({ planned: true }), column()],
    ["an unknown column", card(), undefined],
  ])("draws nothing for %s", (_n, c, col) => {
    draw(c, col);
    expect(screen.queryByTestId("card-stale-status")).not.toBeInTheDocument();
  });
});

describe("Why is this stale? menu entry (#2918)", () => {
  const ctx = (over: Partial<CardActionContext> = {}): CardActionContext =>
    ({ role: "member", currentUserId: 1, isModerator: false, demoMode: false, maintenanceBlocked: false, columns: [column()], stalenessDays: 7, ...over });
  const has = (c: Card, context = ctx()) => cardActionEntries([c], context).some((e) => e.id === "why-stale");

  it("is offered on stale and near-stale cards", () => {
    expect(has(card())).toBe(true);
    expect(has(card({ is_stale: false, column_entered_at: ago(8) }))).toBe(true);
  });

  it("is not offered otherwise, nor without columns", () => {
    expect(has(card({ is_stale: false, column_entered_at: ago(1) }))).toBe(false);
    expect(has(card(), ctx({ columns: undefined }))).toBe(false);
    expect(has(card(), ctx({ columns: [column({ is_done: true })] }))).toBe(false);
    expect(has(card(), ctx({ columns: [column({ effective_staleness_threshold_days: null })] }))).toBe(false);
  });
});
