import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import StalenessPill from "../components/Board/StalenessPill";
import CardStaleStatus from "../components/Card/CardStaleStatus";
import { agingTint, formatAgingTooltip } from "../utils/agingTint";
import CardItem from "../components/Card/CardItem";
import { staleFact, staleReaderFact, staleSourceLabel, staleSummary, staleWhy } from "../utils/staleness";
import type { Card, Column } from "../types";

// #3177: the header pill, the card's aging tooltip and the opened card's Status row all build the
// stale wording through `utils/staleness`. These tests fail when one surface stops using it.
vi.mock("@dnd-kit/core", () => ({
  useDraggable: () => ({ attributes: {}, listeners: {}, setNodeRef: () => {}, isDragging: false }),
}));

const DAY = 86_400_000;
const ago = (d: number) => new Date(Date.now() - d * DAY).toISOString();
const card = { id: 1, uid: "carduid00001", title: "Stale card", description: "", priority: "low", assignee: null, labels: [], due_date: null, weight: 1, position: 0, swimlane: 20, attachment_count: 0, checklist_total: 0, checklist_done: 0, custom_field_values: [], blocker_count: 0, external_ref: null, is_blocked: false, archived_at: null, version: 1, updated_at: ago(1), created_by: { id: 1, username: "u", display_name: "U", avatar_url: "" }, column: 10, is_stale: true, column_entered_at: ago(15), last_moved_at: ago(1), created_at: ago(99), blocked_at: null, blocked_reason: "" } as Card;
const column = { id: 10, name: "Review", is_done: false, effective_staleness_threshold_days: 14, staleness_source: "column" } as Column;

describe("stale wording helper (#3177)", () => {
  afterEach(() => vi.useRealTimers());

  it.each([
    [14, "rule", "Cards go stale after 14 days without movement"],
    [1, "rule", "Cards go stale after 1 day without movement"],
    [14, "stale", "Stale after 14 days without movement"],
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
    render(<CardStaleStatus card={card} column={column} boardStalenessDays={7} userDateFormat="MM/DD/YYYY" canConfigureColumns />);
    const row = screen.getByTestId("card-stale-status");
    expect(row).toHaveTextContent(staleFact(14, "stale"));
    expect(row).toHaveTextContent(staleSourceLabel("column"));
    // No threshold jargon in any surface.
    for (const text of [tip ?? "", row.textContent ?? ""]) expect(text).not.toMatch(/custom threshold/i);
  });

  // #3194: the threshold and its source go to viewers who can configure columns; readers get the fact.
  describe("reader / admin split (#3194)", () => {
    it("builds the reader fact in whole days, with no threshold or source", () => {
      expect(staleReaderFact(14.9, "Review", 14, true)).toBe("Stale: 14 days in Review");
      expect(staleReaderFact(1.2, "Review", 14, false)).toBe("1 day in Review");
      expect(staleReaderFact(3.5, "Review", null, false)).toBe("3 days in Review");
      expect(staleWhy(14, "board")).toBe(staleSummary(14, "board", "rule"));
    });

    it("hides the threshold and source on the card tooltip for a reader, shows them for an admin", () => {
      const tip = (canConfigureColumns: boolean) => {
        const { container, unmount } = render(<CardItem card={card} density="dense" compact staleness_threshold_days={7} staleColumn={column} canConfigureColumns={canConfigureColumns} />);
        fireEvent.mouseEnter(container.querySelector("[data-card-id]") as HTMLElement);
        const text = document.querySelector('[role="tooltip"]')?.textContent ?? "";
        unmount();
        return text;
      };
      const reader = tip(false);
      expect(reader).toContain(staleReaderFact(15, "Review", 14, true));
      expect(reader).not.toMatch(/14|set on this column|board default|threshold/);
      expect(tip(true)).toContain(staleSummary(14, "column", "stale"));
    });

    it("opened card Status row: reader sees the fact, the threshold and source open behind 'Why is this stale?'", () => {
      render(<CardStaleStatus card={card} column={column} boardStalenessDays={7} userDateFormat="MM/DD/YYYY" />);
      const row = screen.getByTestId("card-stale-status");
      expect(row).toHaveTextContent(staleReaderFact(15, "Review", 14, true));
      expect(row).not.toHaveTextContent(/set on this column|14 days without/);
      const why = screen.getByRole("button", { name: "Why is this stale?" });
      expect(why).toHaveAttribute("aria-expanded", "false");
      fireEvent.click(why);
      expect(why).toHaveAttribute("aria-expanded", "true");
      expect(row).toHaveTextContent(staleWhy(14, "column"));
    });

    it("opens the explanation when the menu entry's focus request arrives", () => {
      render(<CardStaleStatus card={card} column={column} boardStalenessDays={7} userDateFormat="MM/DD/YYYY" focusRequest={1} />);
      expect(screen.getByTestId("card-stale-status")).toHaveTextContent(staleWhy(14, "column"));
    });
  });
});
