import type { BoardFull } from "../types";

/**
 * One-shot handoff of an already-fetched `/boards/:id/full/` read (#2749): the Children tab's preview well
 * stashes the board it holds when "Open board" is chosen, and `useBoard` paints from it first.
 *
 * Module memory on purpose, not router state or storage: a reload or a pasted link starts with an empty module,
 * so a seed can never outlive the in-app navigation that made it. It also expires on its own, and `useBoard`
 * always revalidates with a real read, so a stale preview cannot keep stale columns on screen.
 */
const SEED_TTL_MS = 30_000;

let seed: { board: BoardFull; at: number } | null = null;

export function stashBoardSeed(board: BoardFull): void {
  seed = { board, at: Date.now() };
}

/** The stashed board for `boardId`, if fresh. Read without consuming so a repeated effect run sees it too. */
export function peekBoardSeed(boardId: number): BoardFull | null {
  if (!seed || seed.board.id !== boardId || Date.now() - seed.at > SEED_TTL_MS) return null;
  return seed.board;
}

export function clearBoardSeed(): void {
  seed = null;
}
