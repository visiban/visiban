// #2894: the copy and board merge for the inline weight-limits choice under the
// Weight card-section switch (CardSectionsSettings). Kept apart from the
// component so the strings are unit-testable and Fast Refresh stays intact.
import type { BoardFull, WeightLimitItem, WeightLimitsAction, WeightLimitsResult } from "../../types";

/** "a", "a and b", "a, b and c". */
export function joinNames(names: string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export function limitName(item: WeightLimitItem, { article = false } = {}): string {
  if (item.kind === "column") return item.name;
  return `${article ? "the " : ""}${item.name} lane`;
}

function averageText(item: WeightLimitItem): string {
  if (item.average_source === "own") return `current average weight ${item.average_weight}`;
  if (item.average_source === "board") return `no weighted cards here; board average weight ${item.average_weight}`;
  return "no weighted cards; one card per weight point";
}

/** Paragraph A: what "Switch these limits to card counts" sets, row by row. */
export function switchSummary(limits: WeightLimitItem[]): string {
  const rows = limits.map((l) => (l.keeps_wip_limit
    ? `${limitName(l)} ${l.weight_limit} → keeps its ${l.wip_limit} cards`
    : `${limitName(l)} ${l.weight_limit} → ${l.proposed_wip_limit} cards (${averageText(l)})`));
  return `Switch to card counts: ${rows.join(", ")}. The weight limits are kept, unused, and come back if weight is turned on again.`;
}

/** The status line after an outcome. */
export function outcomeMessage(action: WeightLimitsAction | "keep_weight" | "keep_counts", limits: WeightLimitItem[]): string {
  const n = limits.length;
  const plural = n === 1 ? "limit" : "limits";
  if (action === "card_counts") {
    const names = joinNames(limits.map((l, i) => {
      const name = limitName(l, { article: true });
      return i === 0 ? name.charAt(0).toUpperCase() + name.slice(1) : name;
    }));
    const counts = joinNames(limits.map((l) => String(l.keeps_wip_limit ? l.wip_limit : l.proposed_wip_limit)));
    return `Weight is off. ${names} now limit${n === 1 ? "s" : ""} by card count (${counts}).`;
  }
  if (action === "remove") return `Weight is off. ${n === 1 ? "That limit was" : `Those ${n} limits were`} removed; other limits are unchanged.`;
  if (action === "restore") return `Weight is on. The ${n} weight ${plural} ${n === 1 ? "is" : "are"} back.`;
  if (action === "keep_counts") return "Weight is on. The limits stay as card counts.";
  return "Weight stays on. The weight limits are unchanged.";
}

/** The board's columns and lanes after an outcome, for the board state (the socket echo carries the same). */
export function mergedRows(board: BoardFull, result: WeightLimitsResult) {
  const byUid = new Map(result.limits.map((l) => [l.uid, l]));
  const apply = <T extends { uid: string; wip_limit: number | null; weight_limit: number | null }>(row: T): T => {
    const l = byUid.get(row.uid);
    if (!l) return row;
    if (result.action === "remove") return { ...row, weight_limit: null };
    if (result.action === "card_counts" && !l.keeps_wip_limit) return { ...row, wip_limit: l.proposed_wip_limit };
    return row;
  };
  return { columns: (board.columns ?? []).map((c) => apply(c)), swimlanes: (board.swimlanes ?? []).map((l) => apply(l)) };
}
