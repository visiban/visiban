import { describe, expect, it } from "vitest";
import type { CardTimelineEntry, PlannedReleaseParentMove } from "../types";
import { activityLabel, lastActivitySummary } from "../utils/cardTimelineLabels";

// #1104: link history rows name nothing about the other card, not even its id
// (the server leaves from_value and to_value blank), because it may be on a
// board the reader cannot open. The label must ignore any value it is handed.
describe("activityLabel for cross-board link rows", () => {
  it.each([
    ["parent_linked", "Parent linked"],
    ["parent_unlinked", "Parent unlinked"],
    ["child_linked", "Child linked"],
    ["child_unlinked", "Child unlinked"],
  ])("%s reads as %s and shows no value it is handed", (eventType, label) => {
    const text = activityLabel(eventType, { from_value: "4242", to_value: "4242" });
    expect(text).toBe(label);
    expect(text).not.toContain("4242");
  });
});

// #2208: a whole-board delete on the other end. The parent's row carries only
// a count; the label names no board, so every reader sees the same sentence.
describe("activityLabel for board-deleted link rows", () => {
  it.each([
    ["5", "5 children removed: their board was deleted"],
    ["1", "1 child removed: their board was deleted"],
    ["", "1 child removed: their board was deleted"],
    ["junk", "1 child removed: their board was deleted"],
  ])("children_removed_board_deleted with to_value %j", (toValue, label) => {
    expect(activityLabel("children_removed_board_deleted", { from_value: "", to_value: toValue })).toBe(label);
  });

  it("parent_removed_board_deleted ignores any value it is handed", () => {
    const text = activityLabel("parent_removed_board_deleted", { from_value: "Delivery", to_value: "Delivery" });
    expect(text).toBe("Parent removed: its board was deleted");
    expect(text).not.toContain("Delivery");
  });
});

// #2371: planned-child rows carry cause codes only; the labels name no parent,
// board, column or person, whatever value they are handed.
describe("activityLabel for planned-child rows", () => {
  it.each([
    ["planned_released", "parent_reached", "2026-12-04", "Needed now: the parent moved on · due date 12/04/2026 now counts"],
    ["planned_released", "parent_reached", "", "Needed now: the parent moved on"],
    ["planned_released", "pulled", "", "Needed now: started before the parent got there"],
    ["needed_changed", "created", "planned", "Created planned for a later column"],
    ["needed_changed", "manual", "planned", "Needed column changed"],
    ["needed_changed", "manual", "now", "Needed: Now"],
    ["needed_changed", "column_deleted", "now", "Needed: Now (its column was deleted)"],
  ])("%s %s → %s reads as %j", (eventType, from, to, label) => {
    expect(activityLabel(eventType, { from_value: from, to_value: to })).toBe(label);
  });

  it("formats the released due date in the reader's date format", () => {
    expect(activityLabel("planned_released", { from_value: "parent_reached", to_value: "2026-12-04" }, "DD/MM/YYYY"))
      .toBe("Needed now: the parent moved on · due date 04/12/2026 now counts");
  });

  it("never echoes a value it is handed", () => {
    for (const eventType of ["planned_released", "needed_changed"]) {
      const text = activityLabel(eventType, { from_value: "Proposal", to_value: "Proposal" });
      expect(text).not.toContain("Proposal");
    }
  });
});

// #2551: the server sends `parent_move` only to a reader who can open the parent.
describe("planned_released with parent_move", () => {
  const maya = { id: 7, username: "maya", display_name: "Maya R.", avatar_url: "" };
  const move: PlannedReleaseParentMove = {
    card_id: 12, title: "Hooli pilot", board_id: 3, column_name: "Proposal", moved_by: maya,
  };
  const data = (parent_move: PlannedReleaseParentMove | null | undefined, to_value = "") => ({
    event_type: "planned_released", from_value: "parent_reached", to_value, parent_move,
  });
  const entry = (d: Record<string, unknown>, actor: CardTimelineEntry["actor"] = null): CardTimelineEntry => ({
    id: 1, kind: "activity", ts: "2026-12-26T00:00:00Z", actor, event_type: "planned_released",
    data: d, imported_from_username: null,
  });

  it.each([
    [move, "", 'Needed now: parent "Hooli pilot" moved to Proposal by Maya R.'],
    [move, "2026-12-04", 'Needed now: parent "Hooli pilot" moved to Proposal by Maya R. · due date 12/04/2026 now counts'],
    [{ ...move, moved_by: null }, "", 'Needed now: parent "Hooli pilot" moved to Proposal'],
    [null, "2026-12-04", "Needed now: the parent moved on · due date 12/04/2026 now counts"],
    [undefined, "", "Needed now: the parent moved on"],
  ])("%j, due %j reads as %j", (parentMove, due, label) => {
    expect(activityLabel("planned_released", data(parentMove, due))).toBe(label);
  });

  it("caps a long parent title", () => {
    const text = activityLabel("planned_released", data({ ...move, title: "x".repeat(200) }));
    expect(text).toContain(`"${"x".repeat(39)}\u2026" moved to Proposal`);
  });

  it("a pulled child never names a parent", () => {
    expect(activityLabel("planned_released", { ...data(move), from_value: "pulled" }))
      .toBe("Needed now: started before the parent got there");
  });

  it("last activity drops Someone only when the parent's move is named", () => {
    expect(lastActivitySummary(entry(data(move)))).toBe('Needed now: parent "Hooli pilot" moved to Proposal by Maya R.');
    expect(lastActivitySummary(entry(data(null)))).toBe("Someone: Needed now: the parent moved on");
    expect(lastActivitySummary(entry({ ...data(null), from_value: "pulled" }, maya)))
      .toBe("Maya R.: Needed now: started before the parent got there");
  });
});

// #2452: the row says only who and when.
it("extension_edited names no extension, field or value", () => {
  expect(activityLabel("extension_edited", { from_value: "Contract", to_value: "Signed", item_text: "Stage" }))
    .toBe("Extension details edited");
});
