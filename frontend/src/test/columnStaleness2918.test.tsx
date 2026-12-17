import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { agingReference, agingTint, formatAgingTooltip } from "../utils/agingTint";
import { staleSourceLabel, staleSummary } from "../utils/staleness";
import AgingCue from "../components/Card/AgingCue";

const NOW = Date.parse("2026-06-30T12:00:00Z");
const base = { last_moved_at: "2026-06-29T12:00:00Z", created_at: "2026-01-01T00:00:00Z" };

describe("column stale clock (#2918)", () => {
  afterEach(() => vi.useRealTimers());

  it("ages from column entry, not the last move", () => {
    expect(agingReference({ ...base, column_entered_at: "2026-06-01T00:00:00Z" })).toBe("2026-06-01T00:00:00Z");
  });

  it("falls back to the last move, then creation", () => {
    expect(agingReference({ ...base, column_entered_at: null })).toBe(base.last_moved_at);
    expect(agingReference({ last_moved_at: null, created_at: base.created_at })).toBe(base.created_at);
  });

  it("uses the later of the entry and a planned release, and nothing while planned", () => {
    const entered = "2026-06-01T00:00:00Z";
    const released = "2026-06-10T00:00:00Z";
    expect(agingReference({ ...base, column_entered_at: entered, planned_released_at: released })).toBe(released);
    expect(agingReference({ ...base, column_entered_at: entered, planned: true })).toBeNull();
  });

  it("names the column and the source in the tooltip", () => {
    const aging = agingTint("2026-06-15T12:00:00Z", 14, 50, NOW);
    const text = formatAgingTooltip(aging, 14, 50, true, 0, false, { name: "Review", summary: staleSummary(14, "column", "stale") });
    expect(text).toContain("the 14d threshold · Review: Stale: no movement in 14 days (set on this column) · age counts from entering the column");
    expect(staleSourceLabel("board")).toBe("board default");
  });

  it("names the column's threshold in the cue", () => {
    render(<AgingCue stage="stale" idleDays={15} thresholdDays={14} columnName="Review" />);
    expect(screen.getByRole("img", { name: "Idle 15 days, past the 14-day stale threshold for Review" })).toBeInTheDocument();
  });
});
