import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import DwellTable from "../components/Board/flowMetrics/DwellTable";
import { columnThreshold, thresholdChangesNote, type AnalyticsData } from "../components/Board/flowMetrics/heatmap";

const lane = (ages: Record<string, number | null>) => ({
  id: 1, name: "Acme", age_avg_days_per_column: ages, stalled_cards: [], deal_velocity_days: null,
});
const data = (over: Partial<AnalyticsData> = {}) => ({
  days: 30, columns: ["Discovery", "Commit", "Parked", "Empty"], swimlanes: [lane({ Discovery: 42, Commit: 42, Parked: 400, Empty: null })],
  stalled_threshold_days: 7, staleness_threshold_days: 7, stale_warning_pct: 50,
  column_stale_threshold_days: { Discovery: 90, Commit: 14, Parked: null, Empty: 7 },
  ...over,
}) as unknown as AnalyticsData;

const change = (name: string | null, old_value: string, new_value: string) =>
  ({ column_name: name, changed_at: "2026-06-01T12:00:00Z", old_value, new_value });

describe("heatmap column thresholds (#2918)", () => {
  it("colors each column against its own number and not at all when never stale", () => {
    render(<DwellTable data={data()} mode="age" days={30} />);
    const [discovery, commit, parked, empty] = screen.getAllByRole("cell").slice(1);
    expect(discovery.textContent).not.toContain("◆");
    expect(commit.textContent).not.toBe(discovery.textContent);
    expect(parked.textContent).toBe("400d");
    expect(empty.textContent).toBe("No cards");
    expect(screen.getAllByTestId("dwell-column-threshold").map((e) => e.textContent)).toEqual(["Stale 90d", "Stale 14d", "Never stale", "Stale 7d"]);
  });

  it("falls back to the board number without the per-column map", () => {
    expect(columnThreshold(data({ column_stale_threshold_days: undefined }), "Commit")).toBe(7);
    expect(columnThreshold(data(), "Parked")).toBeNull();
  });

  it("footnotes up to three changes and counts the rest", () => {
    expect(thresholdChangesNote(data())).toBeNull();
    const note = thresholdChangesNote(data({
      threshold_changes: [change("Commit", "", "14"), change(null, "10", "7"), change("Parked", "never:14", "")],
      threshold_changes_total: 5,
    }))!;
    expect(note).toContain("Commit board default → 14d on Jun 1");
    expect(note).toContain("Board default 10d → 7d");
    expect(note).toContain("Parked never → board default");
    expect(note).toContain("and 2 more");
  });

  it("dates a change in the board zone, not the browser's, either side of midnight", () => {
    const at = (changed_at: string) => data({ threshold_changes: [{ ...change("Commit", "", "14"), changed_at }] });
    // 03:00 UTC is still the evening before in Los Angeles; 20:00 UTC is already the next day in Auckland.
    expect(thresholdChangesNote(at("2026-06-02T03:00:00Z"), "America/Los_Angeles")).toContain("on Jun 1.");
    expect(thresholdChangesNote(at("2026-06-01T20:00:00Z"), "Pacific/Auckland")).toContain("on Jun 2.");
    expect(thresholdChangesNote(at("2026-06-02T03:00:00Z"))).toContain("on Jun 2.");
    render(<DwellTable data={at("2026-06-02T03:00:00Z")} mode="age" days={30} timeZone="America/Los_Angeles" />);
    expect(screen.getByText(/Thresholds changed in this range/).textContent).toContain("on Jun 1.");
  });

  it("offers admins the column thresholds", () => {
    const edit = vi.fn();
    render(<DwellTable data={data()} mode="age" days={30} onEditThresholds={edit} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit column thresholds" }));
    expect(edit).toHaveBeenCalled();
  });
});
