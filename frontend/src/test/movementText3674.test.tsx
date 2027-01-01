import { render, screen } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import BoardActivityDrawer from "../components/Board/BoardActivityDrawer";
import ActivityTabPanel from "../components/Card/ActivityTabPanel";
import { movementActivityEntry } from "../components/Board/boardActivityHistory";
import { getCardTimeline } from "../api/cards";
import { describeMovement } from "../utils/cardPeek";
import { activityLabel, lastActivitySummary } from "../utils/cardTimelineLabels";
import { movementKind, movementWording } from "../utils/movementText";
import type { CardMovement, CardTimelineEntry } from "../types";

vi.mock("../api/cards", () => ({ getCardTimeline: vi.fn() }));

const base: CardMovement = {
  id: 1, card_uid: "c1", card_title: "Card", movement_type: "move",
  from_column: 1, from_column_name: "Legal hold", from_column_uid: "u1",
  to_column: 2, to_column_name: "Done", to_column_uid: "u2",
  from_swimlane: 4, from_swimlane_name: "EMEA", from_swimlane_uid: "l4",
  to_swimlane: 4, to_swimlane_name: "EMEA", to_swimlane_uid: "l4",
  moved_by: null, moved_at: "2026-12-01T10:00:00Z", notes: "", imported_from_username: null,
};
const mv = (over: Partial<CardMovement>): CardMovement => ({ ...base, ...over });

const creation = mv({ from_column: null, from_column_name: "", from_column_uid: "", from_swimlane: null, from_swimlane_name: "", from_swimlane_uid: "", notes: "Card created" });
const sameEnds = { from_column: 2, from_column_name: "Done", from_column_uid: "u2" };
const laneMove = mv({ ...sameEnds, to_swimlane: 5, to_swimlane_name: "APAC", to_swimlane_uid: "l5" });
/** What SET_NULL leaves once the source column is deleted: id gone, snapshots kept. */
const deletedSource = (m: CardMovement): CardMovement => ({ ...m, from_column: null });

const cases: [string, CardMovement, string][] = [
  ["a move", mv({}), "Legal hold → Done"],
  ["an archive", mv({ ...sameEnds, movement_type: "archived" }), "Archived"],
  ["a restore", mv({ ...sameEnds, movement_type: "unarchived" }), "Restored"],
  ["a swimlane move", laneMove, "Moved to APAC"],
];

async function renderRow(movement: CardMovement) {
  vi.mocked(getCardTimeline).mockResolvedValue({
    count: 1, next_offset: null,
    results: [{ kind: "move", id: movement.id, ts: movement.moved_at, actor: null, event_type: "move", data: movement }],
  } as never);
  render(<ActivityTabPanel boardId={1} cardId={1} />);
  return screen.findByRole("listitem");
}

beforeEach(() => vi.mocked(getCardTimeline).mockReset());

describe("Activity tab movement rows (#3674)", () => {
  it.each(cases)("words %s with the source column present", async (_, movement, text) => {
    const row = await renderRow(movement);
    expect(row.textContent).toContain(text);
    expect(row.textContent).not.toContain("Created in");
    expect(row.textContent).not.toContain("Done → Done");
  });

  it.each(cases)("words %s with the source column deleted", async (_, movement, text) => {
    const row = await renderRow(deletedSource(movement));
    expect(row.textContent).toContain(text);
    expect(row.textContent).not.toContain("Created in");
  });

  it("words a creation", async () => {
    expect((await renderRow(creation)).textContent).toContain("Created in Done");
  });

  it("words a creation whose column was since deleted", async () => {
    expect((await renderRow({ ...creation, to_column: null })).textContent).toContain("Created in Done");
  });

  it("names the sub-column the move recorded, and the number when it recorded none (#3709)", async () => {
    await renderRow(mv({ to_gates_passed: 1, to_sub_column_name: "Review" }));
    expect(screen.getByTestId("history-gate-note")).toHaveTextContent("entered at Review");
    expect(describeMovement(mv({ to_gates_passed: 1, to_sub_column_name: "Review" }))).toBe("Legal hold to Done, entered at Review");
    expect(describeMovement(mv({ to_gates_passed: 1 }))).toBe("Legal hold to Done, entered at sub-column 2");
  });
});

describe("movement wording (#3674)", () => {
  it("reads kinds from the movement type and stored origin, not a null id", () => {
    expect(movementKind(creation)).toBe("created");
    expect(movementKind(deletedSource(mv({})))).toBe("move");
    expect(movementKind({ from_column: null, to_column_name: "Done" })).toBe("created");
    expect(movementKind({ from_column: 1, to_column_name: "Done" })).toBe("move");
  });

  it("does not read two deleted columns as one swimlane move", () => {
    const m = mv({ from_column: null, to_column: null, to_swimlane: 5, to_swimlane_name: "APAC", to_swimlane_uid: "l5" });
    expect(movementKind(m)).toBe("move");
    expect(movementKind({ ...m, from_column_uid: "", to_column_uid: "" })).toBe("move");
  });

  it("keeps a deleted destination's stored name and covers a nameless one", () => {
    expect(movementWording(mv({ to_column: null })).text).toBe("Legal hold → Done");
    expect(movementWording(mv({ to_column: null, to_column_name: "" })).text).toBe("Legal hold → a deleted column");
    expect(movementWording({ ...laneMove, to_swimlane_name: "" }).text).toBe("Moved to another lane");
  });

  it("is what the card preview and the board activity drawer say", () => {
    for (const [, movement, text] of cases) {
      expect(describeMovement(deletedSource(movement))).toBe(text.replace(" → ", " to "));
    }
    expect(movementActivityEntry(mv({ ...sameEnds, movement_type: "archived" }))).toMatchObject({ headline: "archived Card", detail: "Archived" });
    expect(movementActivityEntry(mv({ ...sameEnds, movement_type: "unarchived" }))).toMatchObject({ headline: "restored Card", detail: "Restored" });
    expect(movementActivityEntry(laneMove)).toMatchObject({ headline: "moved Card", detail: "Moved to APAC" });
    expect(movementActivityEntry(deletedSource(mv({})))).toMatchObject({ kind: "move", detail: "Legal hold → Done" });
  });

  it("calls a reactivated card event restored", () => {
    expect(activityLabel("reactivated", {} as never)).toBe("Card restored");
  });

  it("drives the Last activity line", () => {
    const say = (data: CardMovement) =>
      lastActivitySummary({ kind: "move", id: 1, ts: data.moved_at, actor: null, event_type: "move", data } as unknown as CardTimelineEntry);
    expect(say(creation)).toBe("Someone created it in Done");
    expect(say(deletedSource(mv({})))).toBe("Someone moved to Done");
    expect(say(mv({ ...sameEnds, movement_type: "archived" }))).toBe("Someone archived it");
    expect(say(mv({ ...sameEnds, movement_type: "unarchived" }))).toBe("Someone restored it");
    expect(say(laneMove)).toBe("Someone moved to APAC");
  });
});

describe("board activity drawer archive and restore rows (#3674)", () => {
  it.each([["archived", "Archived"], ["unarchived", "Restored"]] as const)("shows %s as %s on screen", (type, word) => {
    const moved_at = new Date().toISOString();
    render(
      <BoardActivityDrawer
        feed={[movementActivityEntry(mv({ ...sameEnds, movement_type: type, moved_at }))]}
        onClose={vi.fn()}
        onOpenHistory={vi.fn()}
      />,
    );
    expect(screen.getByRole("listitem").textContent).toContain(word);
  });
});
