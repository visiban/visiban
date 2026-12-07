import { describe, it, expect } from "vitest";
import { arrayMove } from "@dnd-kit/sortable";
import { laneDropTarget, laneDropLabel, laneDropSentence, laneIdOf } from "./laneDropTarget";

const lanes = (...ids: number[]) => ids.map((id) => ({ id }));

describe("laneDropTarget (#2885)", () => {
  const five = lanes(1, 2, 3, 4, 5);

  it("a lane dragged down lands after the lane under it", () => {
    const t = laneDropTarget("swim:1", "swim:3", five)!;
    expect(t).toMatchObject({ overId: "swim:3", side: "after", ordinal: 3, total: 5, beforeLaneId: 4 });
  });

  it("a lane dragged up lands before the lane under it", () => {
    const t = laneDropTarget("swim:4", "swim:2", five)!;
    expect(t).toMatchObject({ side: "before", ordinal: 2, total: 5, beforeLaneId: 2 });
  });

  it("the last slot has no lane after it", () => {
    expect(laneDropTarget("swim:1", "swim:5", five)).toMatchObject({ side: "after", ordinal: 5, beforeLaneId: null });
  });

  it("maps a cell under the pointer to its lane", () => {
    expect(laneDropTarget("swim:1", "cell:9:2", five)?.overId).toBe("swim:2");
    expect(laneIdOf("cell:9")).toBeNull();
  });

  it("absent or unusable input gives no target", () => {
    expect(laneDropTarget("swim:1", null, five)).toBeNull();
    expect(laneDropTarget("swim:1", undefined, five)).toBeNull();
    expect(laneDropTarget("swim:1", "swim:1", five)).toBeNull();
    expect(laneDropTarget("swim:1", "col:2", five)).toBeNull();
    expect(laneDropTarget("swim:1", "swim:99", five)).toBeNull();
    expect(laneDropTarget("swim:99", "swim:2", five)).toBeNull();
    expect(laneDropTarget("swim:1", "swim:2", [])).toBeNull();
  });

  it("counts only the visible lanes, and matches what the commit writes with hidden lanes between", () => {
    // Board order A=1, H=2 (hidden), B=3, C=4, H2=5 (hidden), D=6.
    const board = lanes(1, 2, 3, 4, 5, 6);
    const hidden = new Set([2, 5]);
    const visible = board.filter((l) => !hidden.has(l.id));
    for (const a of visible) {
      for (const o of visible) {
        if (a.id === o.id) continue;
        const t = laneDropTarget(`swim:${a.id}`, `swim:${o.id}`, visible)!;
        expect(t.total).toBe(4);
        // The commit: arrayMove on the full list to the over lane's board index.
        const committed = arrayMove(board, board.findIndex((l) => l.id === a.id), board.findIndex((l) => `swim:${l.id}` === t.overId));
        const committedVisible = committed.filter((l) => !hidden.has(l.id));
        expect(committedVisible.findIndex((l) => l.id === a.id) + 1).toBe(t.ordinal);
      }
    }
  });

  it("words the label and the sentence", () => {
    const t = laneDropTarget("swim:4", "swim:2", five)!;
    expect(laneDropLabel(t)).toBe("Drop here: 2nd of 5");
    expect(laneDropSentence(t)).toBe("Drop here: 2nd of 5 lanes.");
  });
});
