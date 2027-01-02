import { describe, it, expect } from "vitest";
import type { BoardRelation } from "../types";
import {
  arrangeRelations, MAP_PADDING, NODE_HEIGHT, NODE_WIDTH, placeRelations, relationKeyTarget, relationNeighbors, relationPath, relationsInMatchingGroups,
  type RelationLayout,
} from "../utils/relationGraph";

const HEAD = { length: 8, width: 8 };
let nextId = 1;
const blocks = (from_card: number, to_card: number): BoardRelation => ({ id: nextId++, relation_type: "blocks", from_card, to_card });
const relates = (from_card: number, to_card: number): BoardRelation => ({ id: nextId++, relation_type: "relates_to", from_card, to_card });
const rankOf = (l: RelationLayout, id: number) => l.byId.get(id)!.rank;

/** 500 relations: one dense tangle, some chains, loose pairs. Deterministic. */
function bigBoard(): BoardRelation[] {
  const out: BoardRelation[] = [];
  let seed = 7;
  const rand = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const seen = new Set<string>();
  while (out.length < 300) {
    const [a, b] = [1 + rand(120), 1 + rand(120)];
    const type = rand(3) === 0 ? "relates_to" : "blocks";
    if (a === b || seen.has(`${a}${type}${b}`)) continue;
    seen.add(`${a}${type}${b}`);
    out.push(type === "blocks" ? blocks(a, b) : relates(a, b));
  }
  for (let i = 0; i < 100; i++) out.push(blocks(1000 + i, 1001 + i));
  for (let i = 0; i < 100; i++) out.push(relates(3000 + 2 * i, 3001 + 2 * i));
  return out;
}

/** Points along a path made of M, L, C and Q with absolute coordinates. */
function sample(d: string): [number, number][] {
  const out: [number, number][] = [];
  let at: [number, number] = [0, 0];
  for (const [, cmd, args] of d.matchAll(/([MLCQ])([^MLCQ]*)/g)) {
    const n = args.trim().split(/[\s,]+/).map(Number);
    const pts: [number, number][] = [at];
    for (let i = 0; i < n.length; i += 2) pts.push([n[i], n[i + 1]]);
    if (cmd !== "M") {
      for (let t = 0; t <= 1; t += 0.02) {
        let p = pts;
        while (p.length > 1) p = p.slice(1).map((q, i) => [p[i][0] + (q[0] - p[i][0]) * t, p[i][1] + (q[1] - p[i][1]) * t]);
        out.push(p[0]);
      }
    }
    at = pts[pts.length - 1];
  }
  return out;
}

describe("arrangeRelations", () => {
  it("puts blockers left of what they block, by the longest chain", () => {
    const l = arrangeRelations([blocks(1, 2), blocks(2, 3), blocks(1, 3)]);
    expect([1, 2, 3].map((id) => rankOf(l, id))).toEqual([0, 1, 2]);
  });

  it("gives the same result for shuffled input", () => {
    const rows = bigBoard();
    const shuffled = rows.map((r, i) => ({ r, k: (i * 7919) % 503 })).sort((a, b) => a.k - b.k).map((x) => x.r);
    expect(shuffled).not.toEqual(rows);
    const [a, b] = [arrangeRelations(rows), arrangeRelations(shuffled)];
    expect(b.nodes).toEqual(a.nodes);
    expect(b.components).toEqual(a.components);
  });

  it("marks a loop's cards and relations, and nothing else", () => {
    const into = blocks(9, 1), ab = blocks(1, 2), bc = blocks(2, 3), ca = blocks(3, 1), out = blocks(3, 4), side = relates(1, 3);
    const l = arrangeRelations([into, ab, bc, ca, out, side]);
    expect(l.nodes.filter((n) => n.loop).map((n) => n.id).sort()).toEqual([1, 2, 3]);
    expect(l.edges.filter((e) => e.loop).map((e) => e.id)).toEqual([ab.id, bc.id, ca.id]);
    expect([9, 1, 2, 3, 4].map((id) => rankOf(l, id))).toEqual([0, 1, 2, 3, 4]);
  });

  it("does not call a relation between two separate loops part of a loop", () => {
    const bridge = blocks(2, 3);
    const l = arrangeRelations([blocks(1, 2), blocks(2, 1), bridge, blocks(3, 4), blocks(4, 3)]);
    expect(l.nodes.every((n) => n.loop)).toBe(true);
    expect(l.edges.find((e) => e.id === bridge.id)!.loop).toBe(false);
  });

  it("survives a chain and a loop as long as the limit allows", () => {
    const chain = Array.from({ length: 500 }, (_, i) => blocks(i + 1, i + 2));
    expect(rankOf(arrangeRelations(chain), 501)).toBe(500);
    const loop = arrangeRelations([...chain.slice(0, 499), blocks(500, 1)]);
    expect(loop.nodes).toHaveLength(500);
    expect(loop.nodes.every((n) => n.loop)).toBe(true);
  });

  it("ranks a card with only Relates to one step right of its neighbor", () => {
    const l = arrangeRelations([blocks(1, 2), relates(2, 3), relates(3, 4), relates(1, 5)]);
    expect([3, 4, 5].map((id) => rankOf(l, id))).toEqual([2, 3, 1]);
  });

  it("spreads a component without Blocks from its best-connected card, lowest id on a tie", () => {
    const star = arrangeRelations([relates(1, 5), relates(5, 6), relates(5, 7)]);
    expect([5, 1, 6, 7].map((id) => rankOf(star, id))).toEqual([0, 1, 1, 1]);
    const pair = arrangeRelations([relates(20, 30)]);
    expect([20, 30].map((id) => rankOf(pair, id))).toEqual([0, 1]);
  });

  it("orders components by how many Blocks they hold, then by lowest id", () => {
    const l = arrangeRelations([relates(1, 2), blocks(30, 31), blocks(20, 21), blocks(40, 41), blocks(41, 42)]);
    expect(l.components.map((c) => c[0][0])).toEqual([40, 20, 30, 1]);
  });

  it("uncrosses two parallel pairs that share a component", () => {
    // 1→11, 2→10 and a card joining them: 11 must end up beside 1.
    const l = arrangeRelations([blocks(1, 11), blocks(2, 10), blocks(1, 12), blocks(2, 12)]);
    expect(Math.sign(l.byId.get(11)!.row - l.byId.get(10)!.row)).toBe(Math.sign(l.byId.get(1)!.row - l.byId.get(2)!.row));
  });

  it("lists each relation under both of its cards, and neighbors once", () => {
    const [b, r] = [blocks(1, 2), relates(1, 2)];
    const l = arrangeRelations([b, r]);
    expect(l.byId.get(1)).toMatchObject({ blocks: [{ edgeId: b.id, cardId: 2 }], relatesTo: [{ edgeId: r.id, cardId: 2 }], blockedBy: [] });
    expect(l.byId.get(2)).toMatchObject({ blockedBy: [{ edgeId: b.id, cardId: 1 }], relatesTo: [{ edgeId: r.id, cardId: 1 }], blocks: [] });
    expect(relationNeighbors(l, 1)).toEqual([2]);
    expect(relationNeighbors(l, 99)).toEqual([]);
  });

  it("is empty for no relations", () => {
    const l = arrangeRelations([]);
    expect(l.nodes).toEqual([]);
    expect(placeRelations(l, 1200).at.size).toBe(0);
  });
});

describe("relationsInMatchingGroups (#3550)", () => {
  const rel = (id: number, relation_type: BoardRelation["relation_type"], from_card: number, to_card: number): BoardRelation => ({ id, relation_type, from_card, to_card });
  // 1 blocks 2 blocks 3, and a separate pair 8 relates to 9.
  const chain = [rel(1, "blocks", 1, 2), rel(2, "blocks", 2, 3), rel(3, "relates_to", 8, 9)];
  const drawn = (match: number[], keep?: number) => relationsInMatchingGroups(chain, new Set(match), keep).map((r) => r.id);

  it("keeps a chain whole when only its ends match, or only its middle", () => {
    expect(drawn([1, 3])).toEqual([1, 2]);
    expect(drawn([2])).toEqual([1, 2]);
  });

  it("drops a group with no match, and everything when nothing matches", () => {
    expect(drawn([9])).toEqual([3]);
    expect(drawn([])).toEqual([]);
    expect(drawn([404])).toEqual([]);
  });

  it("keeps the group of the card asked for, matching or not", () => {
    expect(drawn([9], 2)).toEqual([1, 2, 3]);
    expect(drawn([], 404)).toEqual([]);
  });

  it("leaves ranks and loop marks as they are without filters", () => {
    const loop = [rel(1, "blocks", 1, 2), rel(2, "blocks", 2, 3), rel(3, "blocks", 3, 1), rel(4, "blocks", 3, 4)];
    expect(arrangeRelations(relationsInMatchingGroups([...loop, rel(5, "relates_to", 8, 9)], new Set([4])))).toEqual(arrangeRelations(loop));
  });
});

describe("placeRelations", () => {
  it.each([536, 1200])("overlaps no two cards and keeps all inside the map, at shelf width %i", (shelf) => {
    const l = arrangeRelations(bigBoard());
    const p = placeRelations(l, shelf);
    const boxes = l.nodes.map((n) => p.at.get(n.id)!);
    for (const { x, y } of boxes) {
      expect(x).toBeGreaterThanOrEqual(MAP_PADDING);
      expect(y).toBeGreaterThanOrEqual(MAP_PADDING);
      expect(x + NODE_WIDTH).toBeLessThanOrEqual(p.width - MAP_PADDING);
      expect(y + NODE_HEIGHT).toBeLessThanOrEqual(p.height - MAP_PADDING);
    }
    const overlaps = boxes.some((a, i) => boxes.slice(i + 1).some((b) => Math.abs(a.x - b.x) < NODE_WIDTH && Math.abs(a.y - b.y) < NODE_HEIGHT));
    expect(overlaps).toBe(false);
  });

  it("wraps simple pairs to the width instead of widening the map", () => {
    const pairs = arrangeRelations([blocks(1, 2), blocks(3, 4), blocks(5, 6)]);
    expect(placeRelations(pairs, 536).width).toBe(488 + 2 * MAP_PADDING);
    expect(placeRelations(pairs, 1200).width).toBe(2 * 488 + 48 + 2 * MAP_PADDING);
  });

  it("only moves components when the width changes", () => {
    const l = arrangeRelations([blocks(1, 2), blocks(3, 4)]);
    const gap = (w: number) => placeRelations(l, w).at.get(4)!.x - placeRelations(l, w).at.get(3)!.x;
    expect(gap(536)).toBe(gap(1200));
  });
});

describe("relationPath", () => {
  it("draws no line across a card, on a small board with every kind of line", () => {
    // A loop through two rows, skips over one and two ranks, both types, same-rank Relates to.
    const l = arrangeRelations([
      blocks(1, 2), blocks(2, 3), blocks(3, 4), blocks(1, 3), blocks(1, 4), blocks(4, 1), blocks(4, 2),
      blocks(5, 6), blocks(6, 3), relates(5, 6), relates(1, 5), relates(5, 4), relates(6, 4), blocks(2, 7), blocks(7, 1), blocks(5, 4),
    ]);
    expectClear(l);
  });

  it("draws no line across a card at 500 relations", () => expectClear(arrangeRelations(bigBoard())));

  function expectClear(l: RelationLayout) {
    const p = placeRelations(l, 1200);
    const boxes = l.nodes.map((n) => p.at.get(n.id)!);
    for (const e of l.edges) {
      const hit = sample(relationPath(e, l, p, HEAD).d).find(([x, y]) =>
        boxes.some((b) => x > b.x + 0.5 && x < b.x + NODE_WIDTH - 0.5 && y > b.y + 0.5 && y < b.y + NODE_HEIGHT - 0.5));
      expect(hit, `relation ${e.from} ${e.type} ${e.to}`).toBeUndefined();
    }
  }

  it("points Blocks at the blocked card and gives Relates to no arrowhead", () => {
    const l = arrangeRelations([blocks(1, 2), relates(1, 2), blocks(2, 3), blocks(3, 1)]);
    const p = placeRelations(l, 1200);
    const path = (i: number) => relationPath(l.edges[i], l, p, HEAD);
    const [one, two] = [p.at.get(1)!, p.at.get(2)!];
    expect(path(0).arrow?.startsWith(`M${two.x - 2} ${two.y + 32}`)).toBe(true);
    expect(path(1).arrow).toBeNull();
    // The loop's return line goes up into the card it blocks.
    expect(path(3).arrow?.startsWith(`M${one.x + NODE_WIDTH / 2} ${one.y + NODE_HEIGHT + 2}`)).toBe(true);
  });

  it("keeps a loop's return line clear of the Loop chip in the row below", () => {
    // Two loops joined by a relation, so one component has loop cards in two rows.
    const l = arrangeRelations([blocks(1, 2), blocks(2, 1), blocks(3, 4), blocks(4, 3), relates(1, 3)]);
    const p = placeRelations(l, 1200);
    const chipAboveCard = 10;
    const rows = [...new Set([...p.at.values()].map(({ y }) => y))].sort((a, b) => a - b);
    expect(rows).toHaveLength(2);
    const returns = l.edges.map((e) => Math.max(...sample(relationPath(e, l, p, HEAD).d).map(([, y]) => y)))
      .filter((y) => y > rows[0] + NODE_HEIGHT && y < rows[1]);
    expect(returns.length).toBeGreaterThan(0);
    for (const y of returns) expect(rows[1] - chipAboveCard - y).toBeGreaterThan(2);
  });

  it("draws Relates to the same whichever way it was stored", () => {
    const d = (r: BoardRelation) => {
      const l = arrangeRelations([blocks(1, 2), r]);
      return relationPath(l.edges[1], l, placeRelations(l, 1200), HEAD).d;
    };
    expect(d(relates(1, 2))).toBe(d(relates(2, 1)));
  });
});

describe("relationKeyTarget", () => {
  it("reaches every card with the arrows from the first one", () => {
    const l = arrangeRelations(bigBoard());
    const seen = new Set([l.nodes[0].id]);
    for (const id of seen) {
      for (const key of ["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"]) {
        const to = relationKeyTarget(l, id, key);
        if (to !== null) seen.add(to);
      }
    }
    expect(seen.size).toBe(l.nodes.length);
  });

  it("moves by rank and row, and on to the next component", () => {
    const l = arrangeRelations([blocks(1, 2), blocks(1, 3), blocks(8, 9)]);
    const go = (id: number, key: string) => relationKeyTarget(l, id, key);
    expect(go(1, "ArrowRight")).toBe(2);
    expect(go(2, "ArrowDown")).toBe(3);
    expect(go(3, "ArrowLeft")).toBe(1);
    expect(go(3, "ArrowDown")).toBe(8);
    expect(go(8, "ArrowUp")).toBe(1);
    expect(go(1, "End")).toBe(9);
    expect(go(9, "Home")).toBe(1);
    expect(go(1, "ArrowLeft")).toBeNull();
    expect(go(1, "ArrowUp")).toBeNull();
    expect(go(9, "ArrowRight")).toBeNull();
    expect(go(9, "ArrowDown")).toBeNull();
    expect(go(1, "x")).toBeNull();
    expect(go(77, "Home")).toBeNull();
  });
});
