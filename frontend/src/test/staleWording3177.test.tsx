import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import StalenessPill from "../components/Board/StalenessPill";
import CardStaleStatus from "../components/Card/CardStaleStatus";
import { agingTint, formatAgingTooltip } from "../utils/agingTint";
import { staleFact, staleSourceLabel, staleSummary } from "../utils/staleness";
import type { Card, Column } from "../types";

// #3177: the header pill, the card's aging tooltip and the opened card's Status row all build the
// stale wording through `utils/staleness`. These tests fail when one surface stops using it.
const DAY = 86_400_000;
const ago = (d: number) => new Date(Date.now() - d * DAY).toISOString();
const card = { id: 1, column: 10, is_stale: true, column_entered_at: ago(15), last_moved_at: ago(1), created_at: ago(99), blocked_at: null } as Card;
const column = { id: 10, name: "Review", is_done: false, effective_staleness_threshold_days: 14, staleness_source: "column" } as Column;

describe("stale wording helper (#3177)", () => {
  afterEach(() => vi.useRealTimers());

  it.each([
    [14, "rule", "Cards go stale after 14 days without movement"],
    [1, "rule", "Cards go stale after 1 day without movement"],
    [14, "stale", "Stale: over 14 days without movement"],
    [14, "fresh", "Goes stale after 14 days without movement"],
    [null, "rule", "Never goes stale"],
    [null, "stale", "Never goes stale"],
  ] as const)("staleFact(%s, %s)", (limit, state, text) => {
    expect(staleFact(limit, state)).toBe(text);
  });

  it("leads with the fact and keeps the jargon-free source after it", () => {
    expect(staleSummary(7, "board", "fresh")).toBe("Goes stale after 7 days without movement (board default)");
    expect(staleSourceLabel("never")).toBe("set on this column");
    expect(staleSourceLabel("done")).toBe("board default");
  });

  it("uses the same sentence on the header, the card tooltip and the opened card", () => {
    // Header pill: popover title.
    const { unmount } = render(<StalenessPill columnName="Review" days={14} boardDays={7} isAdmin={false} />);
    fireEvent.click(screen.getByTestId("column-stale-pill"));
    expect(screen.getByRole("dialog", { name: staleFact(14) })).toBeInTheDocument();
    unmount();

    // Card tooltip.
    const tip = formatAgingTooltip(agingTint(ago(15), 14, 50), 14, 50, true, 0, false, {
      name: "Review", summary: staleSummary(14, "column", "stale"),
    });
    expect(tip).toContain(staleFact(14, "stale"));
    expect(tip).toContain(staleSourceLabel("column"));

    // Opened card.
    render(<CardStaleStatus card={card} column={column} boardStalenessDays={7} userDateFormat="MM/DD/YYYY" />);
    const row = screen.getByTestId("card-stale-status");
    expect(row).toHaveTextContent(staleFact(14, "stale"));
    expect(row).toHaveTextContent(staleSourceLabel("column"));
    // No threshold jargon in any surface.
    for (const text of [tip ?? "", row.textContent ?? ""]) expect(text).not.toMatch(/custom threshold/i);
  });
});
