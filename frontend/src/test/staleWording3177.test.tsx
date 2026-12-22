import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import StalenessPill from "../components/Board/StalenessPill";
import CardStaleStatus from "../components/Card/CardStaleStatus";
import { agingTint, formatAgingTooltip } from "../utils/agingTint";
import CardItem from "../components/Card/CardItem";
import { staleFact, staleReaderFact, staleSourceLabel, staleSummary, staleCardFace, staleFaceIsShort, staleHeaderPill, staleWhyReader, staleWhyAdmin, staleCueLabel, staleAttentionReason, staleLimitShort, staleExactAge, STALE_FACE_MIN_PX } from "../utils/staleness";
import AgingCue from "../components/Card/AgingCue";
import StaleWhyDialog from "../components/Card/StaleWhyDialog";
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
    expect(row).toHaveTextContent(staleWhyAdmin({ ageDays: 15, columnName: "Review", limit: 14, source: "column" }));
    // No threshold jargon in any surface.
    for (const text of [tip ?? "", row.textContent ?? ""]) expect(text).not.toMatch(/custom threshold/i);
  });

  // #3194: the threshold and its source go to viewers who can configure columns; readers get the fact.
  describe("reader / admin split (#3194)", () => {
    it("builds the reader fact in whole days, with no threshold or source", () => {
      expect(staleReaderFact(14.9, "Review", 14, true)).toBe("Stale: 14 days in Review");
      expect(staleReaderFact(1.2, "Review", 14, false)).toBe("1 day in Review");
      expect(staleReaderFact(3.5, "Review", null, false)).toBe("3 days in Review");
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
      expect(tip(true)).toContain(staleWhyAdmin({ ageDays: 15, columnName: "Review", limit: 14, source: "column" }));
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
      expect(row).toHaveTextContent(staleWhyReader({ ageDays: 15, columnName: "Review", limit: 14, source: "column" }));
    });
  });

  // #3200 / #3195: the card face, the popover, the admin pill and the other cues use the builder too.
  describe("card face, popover, pill and cues (#3200, #3195)", () => {
    const why = { ageDays: 14.27, columnName: "Review", limit: 14, source: "column" as const };

    it("builds the card face in whole days, short only below 180px", () => {
      expect(staleCardFace(14.9, "Review")).toBe("Stale: 14 days in Review");
      expect(staleCardFace(1, "Review")).toBe("Stale: 1 day in Review");
      expect(staleCardFace(14.9, "Review", true)).toBe("Stale 14d");
      expect(staleCardFace(14, undefined)).toBe("Stale 14d");
      expect(staleFaceIsShort(STALE_FACE_MIN_PX - 1)).toBe(true);
      expect(staleFaceIsShort(STALE_FACE_MIN_PX)).toBe(false);
      expect(staleFaceIsShort(0)).toBe(false);
    });

    it("renders the long face on a card, with no 'Stale 39d' text", () => {
      const { container } = render(<CardItem card={card} density="comfortable" staleness_threshold_days={14} staleColumn={column} />);
      expect(container.querySelector('[data-testid="card-status-line"]')).toHaveTextContent(staleCardFace(15, "Review"));
    });

    it("reader and admin popover text differ, both exact and sourced without a person", () => {
      expect(staleWhyReader(why)).toBe("This card has been in Review for 14.2 days. Cards in Review are marked stale after 14 days. This limit is set on this column. Moving it to another swimlane or sub-column doesn't restart the clock.");
      expect(staleWhyAdmin(why)).toBe("14.2 days in Review, stale after 14 days (set on this column)");
      expect(staleWhyReader({ ...why, source: "board" })).toContain("board default");
      expect(staleExactAge(14)).toBe("14 days");
    });

    it("names the release date when the clock started at release from planned", () => {
      const released = { ...why, releasedOn: "12/03/2026" };
      expect(staleWhyReader(released)).toContain("since it was released from planned on 12/03/2026");
      expect(staleWhyAdmin(released)).toContain("since it was released from planned on 12/03/2026");
      const releasedCard = { ...card, column_entered_at: ago(40), planned_released_at: ago(5) } as Card;
      render(<CardStaleStatus card={releasedCard} column={column} boardStalenessDays={7} userDateFormat="MM/DD/YYYY" canConfigureColumns />);
      const row = screen.getByTestId("card-stale-status");
      expect(row).toHaveTextContent("released from planned on");
      expect(row).not.toHaveTextContent("entered the column");
    });

    it("a reader's Status row for a released-from-planned card names the release, not column entry (#3200)", () => {
      const releasedCard = { ...card, column_entered_at: ago(40), planned_released_at: ago(5) } as Card;
      render(<CardStaleStatus card={releasedCard} column={column} boardStalenessDays={7} userDateFormat="MM/DD/YYYY" canConfigureColumns={false} />);
      const row = screen.getByTestId("card-stale-status");
      expect(row).toHaveTextContent("since it was released from planned on");
      expect(row).not.toHaveTextContent("entered the column");
    });

    it("the dialog shows the reader text, or the admin text with a Change link", () => {
      const onChange = vi.fn();
      const { unmount } = render(<StaleWhyDialog card={card} column={column} boardStalenessDays={7} userDateFormat="MM/DD/YYYY" canConfigureColumns={false} onClose={() => {}} onChange={onChange} />);
      expect(screen.getByTestId("stale-why-dialog")).toHaveTextContent("This card has been in Review for 15 days.");
      expect(screen.queryByRole("button", { name: "Change" })).toBeNull();
      unmount();
      render(<StaleWhyDialog card={card} column={column} boardStalenessDays={7} userDateFormat="MM/DD/YYYY" canConfigureColumns onClose={() => {}} onChange={onChange} />);
      expect(screen.getByTestId("stale-why-dialog")).toHaveTextContent("15 days in Review, stale after 14 days (set on this column)");
      fireEvent.click(screen.getByRole("button", { name: "Change" }));
      expect(onChange).toHaveBeenCalled();
    });

    it("the admin header pill carries the threshold and the count, the reader pill does not", () => {
      expect(staleHeaderPill(14, 1)).toBe("Stale after 14 days · 1 stale card");
      expect(staleHeaderPill(14, 3)).toBe("Stale after 14 days · 3 stale cards");
      expect(staleHeaderPill(null)).toBe("Never goes stale");
      render(<StalenessPill columnName="Review" days={14} boardDays={7} isAdmin staleCount={1} />);
      expect(screen.getByTestId("column-stale-pill")).toHaveAttribute("aria-label", "Stale 14d, Stale after 14 days · 1 stale card, Review");
      // jsdom has no container queries: both texts are in the DOM, the CSS picks one (e2e measures that).
      expect(screen.getByTestId("column-stale-pill-text")).toHaveTextContent(staleHeaderPill(14, 1));
      expect(screen.getByTestId("column-stale-pill-short")).toHaveTextContent("Stale 14d");
      // #3303 breakpoints (header content box): short from 193px (a ~215px header), long from 300px (~322px).
      expect(screen.getByTestId("column-stale-pill-short").className).toContain("[@container(min-width:193px)]:inline");
      expect(screen.getByTestId("column-stale-pill-short").className).toContain("[@container(min-width:300px)]:hidden");
      expect(screen.getByTestId("column-stale-pill-text").className).toContain("[@container(min-width:300px)]:inline");
    });

    it("routes the aging cue, Needs attention and the dwell cell through the builder", () => {
      render(<AgingCue stage="stale" idleDays={15} columnName="Review" />);
      expect(screen.getByRole("img", { name: staleCueLabel(true, 15, "Review") })).toBeInTheDocument();
      expect(staleCueLabel(true, 15, "Review")).toBe("Stale: 15 days in Review");
      expect(staleAttentionReason("15 days", "Review", "14 days")).toBe("15 days in Review, stale after 14 days");
      expect(staleLimitShort(14)).toBe("Stale 14d");
      expect(staleLimitShort(null)).toBe("Never stale");
      // No-column tooltip fallback (agingTint) keeps its parts, built from the shared helpers.
      expect(formatAgingTooltip(agingTint(ago(15), 14, 50), 14, 50, false, 0)).toBe("Idle 15d · stale at 14d");
    });
  });
});
