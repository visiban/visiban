import type { BoardRelation } from "../types";

/**
 * Relations view (#1387): where each card goes and how each line runs. Pure and dependency-free, and
 * iterative throughout, so a long chain cannot overflow the stack.
 *
 * Two steps, because they change for different reasons. `arrangeRelations` depends on the relations alone:
 * a rename or a move must not shift the map. `placeRelations` adds the pixels, and only it reads the width.
 */

export const NODE_WIDTH = 208;
export const NODE_HEIGHT = 80;
const RANK_GAP = 72;
const ROW_GAP = 32;
const COMPONENT_GAP = 48;
export const MAP_PADDING = 32;
/** Where a line meets a card's side, down from the card's top: Blocks above, Relates to below. */
const BLOCKS_Y = 32;
const RELATES_Y = 48;
/** How far a curve's control points sit from the cards it joins: half the rank gap. */
const BEND = RANK_GAP / 2;
/** Where a line runs inside a row gap: Blocks above the row, Relates to below it, loop returns between
 *  that and the next row's "Loop" chip, which stands 10px above its card. */
const ABOVE_ROW = -12;
const BELOW_ROW = NODE_HEIGHT + 12;
const RETURN_BELOW = NODE_HEIGHT + 16;
/** The arrowhead stops short of the card. */
const ARROW_CLEARANCE = 2;
const SWEEPS = 4;

export interface RelationLink { edgeId: number; cardId: number }

export interface RelationNode {
  id: number;
  component: number;
  /** Left to right: a blocker is always left of what it blocks, except along a loop's return line. */
  rank: number;
  /** Top to bottom inside the rank. */
  row: number;
  /** Part of a loop: cards that block each other in a circle. */
  loop: boolean;
  blockedBy: RelationLink[];
  blocks: RelationLink[];
  relatesTo: RelationLink[];
}

export interface RelationEdge {
  id: number;
  type: BoardRelation["relation_type"];
  from: number;
  to: number;
  loop: boolean;
}

export interface RelationLayout {
  /** Map order: by component, then left to right, then top to bottom. */
  nodes: RelationNode[];
  byId: ReadonlyMap<number, RelationNode>;
  edges: RelationEdge[];
  /** Per component, the card ids of each rank, top to bottom. */
  components: number[][][];
}

const byNumber = (a: number, b: number) => a - b;

const push = <K, V>(map: Map<K, V[]>, key: K, value: V) => {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
};

/** Every id's connected component, over both relation types. */
function findComponents(ids: number[], near: Map<number, number[]>): number[][] {
  const seen = new Set<number>();
  const out: number[][] = [];
  for (const start of ids) {
    if (seen.has(start)) continue;
    seen.add(start);
    const members = [start];
    for (let i = 0; i < members.length; i++) {
      for (const next of near.get(members[i]) ?? []) {
        if (!seen.has(next)) { seen.add(next); members.push(next); }
      }
    }
    out.push(members.sort(byNumber));
  }
  return out;
}

/**
 * One depth-first walk of the `blocks` relations, in id order, for the two things it can tell: which cards are in a
 * loop (Tarjan's strongly connected components) and which relations close one (to ignore while ranking).
 */
function findLoops(ids: number[], next: Map<number, number[]>): { loopOf: Map<number, number>; returns: Set<string> } {
  const index = new Map<number, number>();
  const low = new Map<number, number>();
  const onStack = new Set<number>();
  const onPath = new Set<number>();
  const stack: number[] = [];
  const loopOf = new Map<number, number>();
  const returns = new Set<string>();
  const enter = (id: number) => {
    index.set(id, index.size);
    low.set(id, index.get(id)!);
    stack.push(id);
    onStack.add(id);
    onPath.add(id);
    return { id, at: 0 };
  };
  for (const root of ids) {
    if (index.has(root)) continue;
    const path = [enter(root)];
    while (path.length > 0) {
      const frame = path[path.length - 1];
      const targets = next.get(frame.id) ?? [];
      if (frame.at < targets.length) {
        const to = targets[frame.at++];
        if (!index.has(to)) path.push(enter(to));
        else {
          if (onPath.has(to)) returns.add(`${frame.id}>${to}`);
          if (onStack.has(to)) low.set(frame.id, Math.min(low.get(frame.id)!, index.get(to)!));
        }
        continue;
      }
      path.pop();
      onPath.delete(frame.id);
      const parent = path[path.length - 1];
      if (parent) low.set(parent.id, Math.min(low.get(parent.id)!, low.get(frame.id)!));
      if (low.get(frame.id) !== index.get(frame.id)) continue;
      const members = stack.splice(stack.lastIndexOf(frame.id));
      for (const m of members) {
        onStack.delete(m);
        if (members.length > 1) loopOf.set(m, frame.id);
      }
    }
  }
  return { loopOf, returns };
}

/** Longest path from the left for every card in a `blocks` relation, with the loop returns left out. */
function rankBlocks(members: number[], next: Map<number, number[]>, returns: Set<string>): Map<number, number> {
  const forward = (id: number) => (next.get(id) ?? []).filter((to) => !returns.has(`${id}>${to}`));
  const waiting = new Map<number, number>();
  for (const id of members) {
    for (const to of forward(id)) {
      waiting.set(to, (waiting.get(to) ?? 0) + 1);
      if (!waiting.has(id)) waiting.set(id, 0);
    }
  }
  const rank = new Map<number, number>();
  const ready = [...waiting.keys()].filter((id) => waiting.get(id) === 0).sort(byNumber);
  for (const id of ready) rank.set(id, 0);
  for (let i = 0; i < ready.length; i++) {
    const id = ready[i];
    for (const to of forward(id)) {
      rank.set(to, Math.max(rank.get(to) ?? 0, rank.get(id)! + 1));
      waiting.set(to, waiting.get(to)! - 1);
      if (waiting.get(to) === 0) ready.push(to);
    }
  }
  return rank;
}

/** A card with only "relates to" goes one step right of its nearest ranked neighbor, one layer at a time. */
function rankTheRest(members: number[], near: Map<number, number[]>, rank: Map<number, number>) {
  if (rank.size === 0) {
    // Nothing blocks anything here: spread out from the best-connected card.
    const degree = (id: number) => near.get(id)?.length ?? 0;
    rank.set(members.reduce((best, id) => (degree(id) > degree(best) ? id : best), members[0]), 0);
  }
  let layer = [...rank.keys()];
  while (layer.length > 0) {
    const found = new Map<number, number>();
    for (const id of layer) {
      for (const to of near.get(id) ?? []) {
        if (!rank.has(to)) found.set(to, Math.min(found.get(to) ?? Infinity, rank.get(id)! + 1));
      }
    }
    found.forEach((r, id) => rank.set(id, r));
    layer = [...found.keys()];
  }
}

/** Order each rank by the average row of its neighbors on one side, a few sweeps each way, to cross fewer lines. */
function orderRanks(ranks: number[][], near: Map<number, number[]>, rank: Map<number, number>) {
  const row = new Map<number, number>();
  const settle = (ids: number[]) => ids.forEach((id, i) => row.set(id, i));
  ranks.forEach((ids) => settle(ids));
  for (let sweep = 0; sweep < SWEEPS; sweep++) {
    const rightward = sweep % 2 === 0;
    for (let i = 1; i < ranks.length; i++) {
      const r = rightward ? i : ranks.length - 1 - i;
      const center = new Map(ranks[r].map((id) => {
        const rows = (near.get(id) ?? []).filter((n) => (rightward ? rank.get(n)! < r : rank.get(n)! > r)).map((n) => row.get(n)!);
        return [id, rows.length > 0 ? rows.reduce((a, b) => a + b, 0) / rows.length : row.get(id)!];
      }));
      ranks[r].sort((a, b) => center.get(a)! - center.get(b)! || a - b);
      settle(ranks[r]);
    }
  }
}

/**
 * The relations to draw with filters on (#3550): every connected group with at least one matching card, whole. Dropping
 * single cards instead would cut a chain of blocked cards in the middle, or show its two ends as unrelated. `keep` is a
 * card whose group stays even when none of it matches.
 */
export function relationsInMatchingGroups(relations: readonly BoardRelation[], matchIds: ReadonlySet<number>, keep: number | null = null): BoardRelation[] {
  const near = new Map<number, number[]>();
  for (const r of relations) {
    push(near, r.from_card, r.to_card);
    push(near, r.to_card, r.from_card);
  }
  const kept = new Set(findComponents([...near.keys()], near).filter((ids) => ids.some((id) => id === keep || matchIds.has(id))).flat());
  return relations.filter((r) => kept.has(r.from_card));
}

/** Ranks, rows, loops and neighbors for a board's relations. The result does not depend on the input's order. */
export function arrangeRelations(relations: readonly BoardRelation[]): RelationLayout {
  const sorted = [...relations].sort((a, b) => a.id - b.id);
  const near = new Map<number, number[]>();
  const next = new Map<number, number[]>();
  for (const r of sorted) {
    push(near, r.from_card, r.to_card);
    push(near, r.to_card, r.from_card);
    if (r.relation_type === "blocks") push(next, r.from_card, r.to_card);
  }
  const ids = [...near.keys()].sort(byNumber);
  next.forEach((list) => list.sort(byNumber));
  const { loopOf, returns } = findLoops(ids, next);

  const groups = findComponents(ids, near)
    .map((members) => ({ members, blocks: members.reduce((n, id) => n + (next.get(id)?.length ?? 0), 0) }))
    .sort((a, b) => b.blocks - a.blocks || a.members[0] - b.members[0]);

  const nodes: RelationNode[] = [];
  const byId = new Map<number, RelationNode>();
  const components = groups.map(({ members }, component) => {
    const rank = rankBlocks(members, next, returns);
    rankTheRest(members, near, rank);
    const ranks: number[][] = [];
    for (const id of members) (ranks[rank.get(id)!] ??= []).push(id);
    orderRanks(ranks, near, rank);
    ranks.forEach((column, r) => column.forEach((id, row) => {
      const node: RelationNode = { id, component, rank: r, row, loop: loopOf.has(id), blockedBy: [], blocks: [], relatesTo: [] };
      nodes.push(node);
      byId.set(id, node);
    }));
    return ranks;
  });

  const edges = sorted.map((r): RelationEdge => {
    const from = byId.get(r.from_card)!;
    const to = byId.get(r.to_card)!;
    const blocks = r.relation_type === "blocks";
    (blocks ? from.blocks : from.relatesTo).push({ edgeId: r.id, cardId: to.id });
    (blocks ? to.blockedBy : to.relatesTo).push({ edgeId: r.id, cardId: from.id });
    return { id: r.id, type: r.relation_type, from: from.id, to: to.id, loop: blocks && from.loop && loopOf.get(from.id) === loopOf.get(to.id) };
  });
  return { nodes, byId, edges, components };
}

export interface RelationPlacement {
  width: number;
  height: number;
  at: ReadonlyMap<number, { x: number; y: number }>;
}

const spanOf = (count: number, size: number, gap: number) => count * size + (count - 1) * gap;

/** Pixel positions: components fill shelves as wide as the view; one too wide for a shelf takes its own. */
export function placeRelations(layout: RelationLayout, shelfWidth: number): RelationPlacement {
  const at = new Map<number, { x: number; y: number }>();
  let x = 0, y = 0, shelfHeight = 0, right = 0;
  for (const ranks of layout.components) {
    const width = spanOf(ranks.length, NODE_WIDTH, RANK_GAP);
    const height = spanOf(Math.max(...ranks.map((r) => r.length)), NODE_HEIGHT, ROW_GAP);
    if (x > 0 && x + width > shelfWidth) {
      x = 0;
      y += shelfHeight + COMPONENT_GAP;
      shelfHeight = 0;
    }
    ranks.forEach((ids, r) => ids.forEach((id, row) => at.set(id, {
      x: MAP_PADDING + x + r * (NODE_WIDTH + RANK_GAP),
      y: MAP_PADDING + y + row * (NODE_HEIGHT + ROW_GAP),
    })));
    right = Math.max(right, x + width);
    shelfHeight = Math.max(shelfHeight, height);
    x += width + COMPONENT_GAP;
  }
  return { width: right + 2 * MAP_PADDING, height: y + shelfHeight + 2 * MAP_PADDING, at };
}

export interface RelationPath { d: string; /** The arrowhead's own path; null for "relates to", which has none. */ arrow: string | null }

/** A line through `points` with rounded corners. */
function rounded(points: [number, number][]): string {
  let d = `M${points[0].join(" ")}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [px, py] = points[i];
    const toward = ([qx, qy]: [number, number]) => {
      const length = Math.hypot(qx - px, qy - py) || 1;
      const r = Math.min(8, length / 2) / length;
      return `${px + (qx - px) * r} ${py + (qy - py) * r}`;
    };
    d += `L${toward(points[i - 1])}Q${px} ${py} ${toward(points[i + 1])}`;
  }
  return `${d}L${points[points.length - 1].join(" ")}`;
}

/**
 * The line of one relation. Lines run only in the gaps between ranks and rows, so none passes behind a card and reads
 * as joining it. `arrowSize` is the arrowhead's length and width.
 */
export function relationPath(edge: RelationEdge, layout: RelationLayout, placement: RelationPlacement, arrow: { length: number; width: number }): RelationPath {
  const blocks = edge.type === "blocks";
  let [from, to] = [layout.byId.get(edge.from)!, layout.byId.get(edge.to)!];
  // "Relates to" has no direction: draw it left to right, whichever way it was stored.
  if (!blocks && from.rank > to.rank) [from, to] = [to, from];
  const a = placement.at.get(from.id)!;
  const b = placement.at.get(to.id)!;

  if (blocks && to.rank <= from.rank) {
    // A loop's return line: down, back to the left, and up into the card.
    const [ax, bx] = [a.x + NODE_WIDTH / 2, b.x + NODE_WIDTH / 2];
    const tip = b.y + NODE_HEIGHT + ARROW_CLEARANCE;
    const base = tip + arrow.length;
    const head = `M${bx} ${tip}l${arrow.width / 2} ${arrow.length}h${-arrow.width}z`;
    const start: [number, number] = [ax, a.y + NODE_HEIGHT];
    if (a.y === b.y) return { d: rounded([start, [ax, a.y + RETURN_BELOW], [bx, a.y + RETURN_BELOW], [bx, base]]), arrow: head };
    const gapX = b.x + NODE_WIDTH + RANK_GAP / 2;
    return {
      d: rounded([start, [ax, a.y + RETURN_BELOW], [gapX, a.y + RETURN_BELOW], [gapX, b.y + RETURN_BELOW], [bx, b.y + RETURN_BELOW], [bx, base]]),
      arrow: head,
    };
  }

  const side = blocks ? BLOCKS_Y : RELATES_Y;
  const [x1, y1, y2] = [a.x + NODE_WIDTH, a.y + side, b.y + side];
  if (from.rank === to.rank) {
    return { d: `M${x1} ${y1}C${x1 + BEND} ${y1} ${x1 + BEND} ${y2} ${x1} ${y2}`, arrow: null };
  }
  const tip = b.x - ARROW_CLEARANCE;
  const x2 = blocks ? tip - arrow.length : b.x;
  const head = blocks ? `M${tip} ${y2}l${-arrow.length} ${-arrow.width / 2}v${arrow.width}z` : null;
  if (to.rank - from.rank === 1) {
    return { d: `M${x1} ${y1}C${x1 + BEND} ${y1} ${b.x - BEND} ${y2} ${x2} ${y2}`, arrow: head };
  }
  // Skips a rank: along the gap beside its own row, then to the card's height in the last rank gap.
  const lane = a.y + (blocks ? ABOVE_ROW : BELOW_ROW);
  const [on, off] = [x1 + RANK_GAP, b.x - RANK_GAP];
  return {
    d: `M${x1} ${y1}C${x1 + BEND} ${y1} ${on - BEND} ${lane} ${on} ${lane}L${off} ${lane}C${off + BEND} ${lane} ${b.x - BEND} ${y2} ${x2} ${y2}`,
    arrow: head,
  };
}

/** The card an arrow key, Home or End moves to; null at an edge (the key is still the map's). */
export function relationKeyTarget(layout: RelationLayout, id: number, key: string): number | null {
  const node = layout.byId.get(id);
  if (!node) return null;
  const ranks = layout.components[node.component];
  switch (key) {
    case "Home": return layout.nodes[0].id;
    case "End": return layout.nodes[layout.nodes.length - 1].id;
    case "ArrowRight":
    case "ArrowLeft": {
      const column = ranks[node.rank + (key === "ArrowRight" ? 1 : -1)];
      // Rows share one grid, so the nearest center is the nearest row; the last card when the column is shorter.
      return column ? column[Math.min(node.row, column.length - 1)] : null;
    }
    case "ArrowDown": return ranks[node.rank][node.row + 1] ?? layout.components[node.component + 1]?.[0][0] ?? null;
    case "ArrowUp": return ranks[node.rank][node.row - 1] ?? layout.components[node.component - 1]?.[0][0] ?? null;
    default: return null;
  }
}

/** The distinct neighbors of a card, in map order. */
export function relationNeighbors(layout: RelationLayout, id: number): number[] {
  const node = layout.byId.get(id);
  if (!node) return [];
  const near = new Set([...node.blockedBy, ...node.blocks, ...node.relatesTo].map((l) => l.cardId));
  return layout.nodes.filter((n) => near.has(n.id)).map((n) => n.id);
}
