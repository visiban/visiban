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

/**
 * The switch never changes WIP enforcement (#2894 ruling), so a row's card count
 * can be informational (WIP limits off) or hard (no admin override). Said per row
 * so the admin is never told a limit applies when nothing enforces it.
 */
function enforcementNote(item: WeightLimitItem): string | null {
  if (!item.card_count_enforced) return "not enforced while WIP limits are off";
  if (item.card_count_hard) return "hard: an admin cannot override it";
  return null;
}

/** Paragraph A: what "Switch these limits to card counts" sets, row by row. */
export function switchSummary(limits: WeightLimitItem[]): string {
  const rows = limits.map((l) => {
    const note = enforcementNote(l);
    if (l.keeps_wip_limit) return `${limitName(l)} ${l.weight_limit} → keeps its ${l.wip_limit} cards${note ? ` (${note})` : ""}`;
    return `${limitName(l)} ${l.weight_limit} → ${l.proposed_wip_limit} cards (${averageText(l)}${note ? `; ${note}` : ""})`;
  });
  let text = `Switch to card counts: ${rows.join(", ")}. The weight limits are kept, unused, and come back if weight is turned on again.`;
  if (limits.some((l) => !l.card_count_enforced)) {
    text += " WIP limits are off on this board, so a card count marked not enforced is informational: it refuses no move.";
  }
  if (limits.some((l) => l.card_count_enforced && l.card_count_hard)) {
    text += " A hard card count refuses a move even for an admin, where a weight limit can be overridden.";
  }
  return text;
}

function capitalized(names: string[]): string {
  return joinNames(names.map((name, i) => (i === 0 ? name.charAt(0).toUpperCase() + name.slice(1) : name)));
}

function countOf(l: WeightLimitItem): string {
  return String(l.keeps_wip_limit ? l.wip_limit : l.proposed_wip_limit);
}

/**
 * The status line after a switch to card counts: one sentence for the enforced
 * card counts, one for the informational ones, and the hard ones named.
 */
function cardCountsMessage(limits: WeightLimitItem[]): string {
  const enforced = limits.filter((l) => l.card_count_enforced);
  const informational = limits.filter((l) => !l.card_count_enforced);
  const hard = enforced.filter((l) => l.card_count_hard);
  const names = (ls: WeightLimitItem[]) => capitalized(ls.map((l) => limitName(l, { article: true })));
  const counts = (ls: WeightLimitItem[]) => joinNames(ls.map((l) => countOf(l)));
  const parts = ["Weight is off."];
  if (enforced.length > 0) {
    parts.push(`${names(enforced)} now limit${enforced.length === 1 ? "s" : ""} by card count (${counts(enforced)}).`);
  }
  if (informational.length > 0) {
    const one = informational.length === 1;
    parts.push(`${names(informational)} now ${one ? "has a card count" : "have card counts"} (${counts(informational)}), but WIP limits are off on this board, so nothing enforces ${one ? "it" : "them"}.`);
  }
  if (hard.length > 0) {
    const one = hard.length === 1;
    const of = joinNames(hard.map((l) => limitName(l, { article: true })));
    parts.push(`The card ${one ? "count" : "counts"} of ${of} ${one ? "is" : "are"} hard: an admin cannot override ${one ? "it" : "them"}.`);
  }
  return parts.join(" ");
}

/** The status line after an outcome. */
export function outcomeMessage(action: WeightLimitsAction | "keep_weight" | "keep_counts", limits: WeightLimitItem[]): string {
  const n = limits.length;
  const plural = n === 1 ? "limit" : "limits";
  if (action === "card_counts") return cardCountsMessage(limits);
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
