import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import DwellTable from "../components/Board/flowMetrics/DwellTable";
import FlowSection from "../components/Board/flowMetrics/FlowSection";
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

  it("footnotes up to three changes, newest first, and counts the rest (#3304)", () => {
    expect(thresholdChangesNote(data())).toBeNull();
    const at = (c: ReturnType<typeof change>, changed_at: string) => ({ ...c, changed_at });
    const note = thresholdChangesNote(data({
      threshold_changes: [
        at(change("Parked", "never:14", ""), "2026-05-01T12:00:00Z"),
        at(change("Commit", "", "14"), "2026-06-03T12:00:00Z"),
        at(change(null, "10", "1"), "2026-05-20T12:00:00Z"),
      ],
      threshold_changes_total: 5,
    }))!;
    expect(note.sentences).toEqual([
      "Commit's threshold changed from the board default to 14 days on Jun 3, inside this date range.",
      "The board default changed from 10 days to 1 day on May 20, inside this date range.",
      "Parked's threshold changed from never stale to the board default on May 1, inside this date range.",
    ]);
    expect(note.more).toBe(2);
    expect(note.closing).toContain("The days themselves are unchanged.");
  });

  it("renders the footnote as a dashed info card", () => {
    render(<DwellTable data={data({
      threshold_changes: [change("Commit", "7", "14")], threshold_changes_total: 4,
    })} mode="age" days={30} />);
    const card = screen.getByTestId("dwell-threshold-changes");
    expect(card.className).toContain("border-dashed");
    expect(card.querySelector("[data-status-icon='info']")).not.toBeNull();
    expect(card).toHaveTextContent("Commit's threshold changed from 7 days to 14 days on Jun 1, inside this date range.");
    expect(card).toHaveTextContent("and 3 more");
    expect(card).toHaveTextContent("The days themselves are unchanged.");
    expect(screen.queryByText(/Thresholds changed in this range/)).not.toBeInTheDocument();
  });

  it("dates a change in the board zone, not the browser's, either side of midnight", () => {
    const at = (changed_at: string) => data({ threshold_changes: [{ ...change("Commit", "", "14"), changed_at }] });
    // 03:00 UTC is still the evening before in Los Angeles; 20:00 UTC is already the next day in Auckland.
    expect(thresholdChangesNote(at("2026-06-02T03:00:00Z"), "America/Los_Angeles")!.sentences[0]).toContain("on Jun 1,");
    expect(thresholdChangesNote(at("2026-06-01T20:00:00Z"), "Pacific/Auckland")!.sentences[0]).toContain("on Jun 2,");
    expect(thresholdChangesNote(at("2026-06-02T03:00:00Z"))!.sentences[0]).toContain("on Jun 2,");
    render(<DwellTable data={at("2026-06-02T03:00:00Z")} mode="age" days={30} timeZone="America/Los_Angeles" />);
    expect(screen.getByTestId("dwell-threshold-changes")).toHaveTextContent("on Jun 1,");
  });

  it("words tiers as Near and Stale and leaves a cell under the warning band uncolored (#3304)", () => {
    render(<DwellTable data={data({
      swimlanes: [lane({ Discovery: 10, Commit: 8, Parked: 400, Empty: 7 })],
    } as never)} mode="age" days={30} />);
    const [discovery, commit, parked, empty] = screen.getAllByRole("cell").slice(1);
    expect(discovery.textContent).toBe("10d"); // 11% of 90
    expect(discovery.className).not.toMatch(/bg-(success|warning|danger)/);
    expect(commit.textContent).toContain("8d Near"); // 57% of 14
    expect(parked.textContent).toBe("400d"); // never stale
    expect(empty.textContent).toContain("7d Stale"); // at 7
    const legend = screen.getByRole("list", { name: "Heatmap legend" });
    expect(legend).toHaveTextContent("Never stale");
  });

  it("drops the Near legend entry when the warning band is off", () => {
    render(<DwellTable data={data({ stale_warning_pct: 0 })} mode="age" days={30} />);
    expect(screen.getByRole("list", { name: "Heatmap legend" })).not.toHaveTextContent("Near:");
  });

  it("puts the clock before each limited heading and none on a never-stale one", () => {
    render(<DwellTable data={data()} mode="age" days={30} />);
    const limits = screen.getAllByTestId("dwell-column-threshold");
    expect(limits.map((e) => e.querySelector("[data-status-icon='clock']") !== null)).toEqual([true, true, false, true]);
  });

  it("offers admins the column thresholds at the right of the panel header, in the Table view only (#3304)", () => {
    const edit = vi.fn();
    const panel = (view: "chart" | "table", onEditThresholds?: () => void) => (
      <FlowSection
        analytics={{ data: data() }} cumulative={undefined} dwell={undefined} wipAge={undefined} throughput={undefined}
        columns={[]} mode="age" onModeChange={() => {}} view={view} onViewChange={() => {}}
        filters={{ days: 30, swimlaneId: null, labelId: null }} settled onOpenColumn={() => {}} onEditThresholds={onEditThresholds}
      />
    );
    const { rerender } = render(panel("table", edit));
    const button = screen.getByRole("button", { name: "Edit column thresholds" });
    const header = screen.getByRole("heading", { name: "How work flows" }).closest("div.flex.items-center.justify-between")!;
    expect(header).toContainElement(button);
    // After the title, before the Chart | Table switch, and ahead of the table itself.
    const heading = screen.getByRole("heading", { name: "How work flows" });
    expect(heading.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(button.compareDocumentPosition(screen.getByRole("table"))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    fireEvent.click(button);
    expect(edit).toHaveBeenCalled();
    rerender(panel("chart", edit));
    expect(screen.queryByRole("button", { name: "Edit column thresholds" })).not.toBeInTheDocument();
    rerender(panel("table"));
    expect(screen.queryByRole("button", { name: "Edit column thresholds" })).not.toBeInTheDocument();
  });

  it("has no Near legend entry when the warning band starts at the threshold (#3304)", () => {
    render(<DwellTable data={data({ stale_warning_pct: 100 })} mode="age" days={30} />);
    const legend = screen.getByRole("list", { name: "Heatmap legend" });
    expect(legend).not.toHaveTextContent("Near:");
    expect(legend).toHaveTextContent("Stale:");
  });
});
