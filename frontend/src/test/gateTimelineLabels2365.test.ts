import { describe, it, expect } from "vitest";
import { gateTransitionLabel, lastActivitySummary } from "../utils/cardTimelineLabels";
import type { CardTimelineEntry } from "../types";

const gate = { kind: "pass" as const, column_name: "Build", sub_column_name: "Review", to_index: 1, cause: "move" as const };

describe("gateTransitionLabel (#2365)", () => {
  it("names the sub-column reached and its stage", () => {
    expect(gateTransitionLabel(gate)).toBe("Moved to Review in Build");
    expect(gateTransitionLabel({ ...gate, kind: "reopen", sub_column_name: "Doing", to_index: 0 })).toBe("Moved back to Doing in Build");
  });

  it("adds the reason given for going back, and never one on a pass or a remap (#1102)", () => {
    const back = { ...gate, kind: "reopen" as const, sub_column_name: "Doing", to_index: 0, reason: "Legal asked for changes" };
    expect(gateTransitionLabel(back)).toBe("Moved back to Doing in Build. Reason: Legal asked for changes");
    expect(gateTransitionLabel({ ...back, kind: "pass" })).toBe("Moved to Doing in Build");
    expect(gateTransitionLabel({ ...back, cause: "stage_edited" })).toBe("Now in Doing in Build (column edited)");
  });

  it("falls back to the 1-based position and drops a missing stage name", () => {
    expect(gateTransitionLabel({ ...gate, sub_column_name: "", column_name: "" })).toBe("Moved to sub-column 2");
  });

  it("marks a stage-settings remap", () => {
    expect(gateTransitionLabel({ ...gate, kind: "reopen", cause: "stage_edited" })).toBe("Now in Review in Build (column edited)");
  });
});

describe("lastActivitySummary for a gate entry (#2365)", () => {
  it("reads as who moved where", () => {
    const entry = {
      id: 1, kind: "gate", ts: new Date().toISOString(), event_type: "gate_passed", imported_from_username: null,
      actor: { id: 1, username: "jdoe", display_name: "Jane Doe", avatar_url: "" },
      data: gate as unknown as Record<string, unknown>,
    } as unknown as CardTimelineEntry;
    expect(lastActivitySummary(entry)).toBe("Jane Doe moved to Review in Build");
    expect(lastActivitySummary({ ...entry, actor: null })).toBe("Someone moved to Review in Build");
    const reopen = { ...(entry.data as object), kind: "reopen" };
    expect(lastActivitySummary({ ...entry, data: reopen } as unknown as CardTimelineEntry)).toBe("Jane Doe moved back to Review in Build");
    const remap = { ...(entry.data as object), cause: "stage_edited" };
    expect(lastActivitySummary({ ...entry, data: remap } as unknown as CardTimelineEntry)).toBe("Now in Review in Build (column edited)");
  });
});
