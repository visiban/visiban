/**
 * Pure view-model helpers for the Home status page (#2474): the greeting, the summary line, the
 * per-board stale/blocked signals, the All boards filters and the Needs attention ranking. Kept
 * out of the page so each copy rule and ordering rule is unit-tested on its own.
 */
import { activeWipLimit } from "../../utils/wipLimit";
import type { Board, BoardAttentionCounts, BoardStageCount, Group, User } from "../../types";
import { HEALTH_STATUS_LABELS } from "../../constants/healthStatus";
import { healthReviewCue } from "../../utils/healthStatus";
import { formatDate, formatDateTimeUser, type UserDatePrefs } from "../../utils/date";
import type { RecentBoardEntry } from "../../hooks/useRecentBoardsPref";

export type BoardFilter = "all" | "starred" | "personal" | "at_risk";

export const EMPTY_COPY: Record<BoardFilter, string> = {
  all: "No boards yet. Use New board, or Import one.",
  starred: "No starred boards yet. Star a board to pin it here and in the drawer.",
  personal: "No personal boards. Boards you create outside a group appear here.",
  at_risk: "No boards are at risk.",
};

export function greeting(user: Pick<User, "first_name" | "display_name" | "username">, now: Date = new Date()): string {
  const h = now.getHours();
  const part = h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
  const name = user.first_name?.trim() || user.display_name?.trim() || user.username;
  return `${part}, ${name}`;
}

export function firstName(user: Pick<User, "first_name" | "display_name" | "username">): string {
  return user.first_name?.trim() || user.display_name?.trim() || user.username;
}

/** One board's live stale and blocked counts (#3186). */
export interface Signals {
  stale: number;
  blocked: number;
}

/**
 * Home's live counts (#3186), from `GET /boards/attention-counts/`. Every board gets counts,
 * with auto health on or off; they arrive after the board list, so the page shows a loading
 * state, then the counts with the time they were computed, or a failure. Never the stored
 * auto-health snapshot: one view never mixes two "as of" times.
 */
export type HomeCounts =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; computedAt: string; byBoard: ReadonlyMap<number, Signals> };

export const COUNTS_LOADING: HomeCounts = { status: "loading" };

/** The most board ids one attention-counts request may name (`ATTENTION_COUNTS_MAX_BOARDS` on the server). */
export const ATTENTION_COUNTS_MAX_IDS = 200;

/** Index an attention-counts response by board id. */
export function homeCounts(response: BoardAttentionCounts): HomeCounts {
  return {
    status: "ready",
    computedAt: response.computed_at,
    byBoard: new Map(response.results.map((r) => [r.board, { stale: r.stale, blocked: r.blocked }])),
  };
}

/**
 * "Stale and blocked counts as of 10:42 AM." in the user's time zone and time format, with the
 * date first when the counts were not computed today. An absolute time, so it never needs a
 * timer and never goes wrong in a tab left open.
 */
export function countsAsOf(computedAt: string, user: UserDatePrefs | null | undefined, now: Date = new Date()): string {
  const full = formatDateTimeUser(computedAt, user);
  const day = formatDate(computedAt, user);
  const when = day === formatDate(now, user) && full.startsWith(`${day} `) ? full.slice(day.length + 1) : full;
  return `Stale and blocked counts as of ${when}.`;
}

/** A board's counts once they have loaded, else null (loading, failed, or a board added since). */
export function boardSignals(boardId: number, counts: HomeCounts): Signals | null {
  return counts.status === "ready" ? counts.byBoard.get(boardId) ?? null : null;
}

/** "At risk" covers both worse-than-on-track states, so an off-track board is never hidden from it. */
export function isAtRisk(b: Pick<Board, "effective_health_status">): boolean {
  return b.effective_health_status === "at_risk" || b.effective_health_status === "off_track";
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export interface SummaryParts {
  boards: number;
  groups: number;
  atRisk: number;
  /** null until the counts have loaded, and when they failed: the summary then says nothing about them. */
  stale: number | null;
  blocked: number | null;
}

export function summarize(boards: Board[], groups: Group[], counts: HomeCounts): SummaryParts {
  let stale: number | null = null;
  let blocked: number | null = null;
  if (counts.status === "ready") {
    stale = 0;
    blocked = 0;
    for (const b of boards) {
      const s = boardSignals(b.id, counts);
      if (!s) continue;
      stale += s.stale;
      blocked += s.blocked;
    }
  }
  return {
    boards: boards.length,
    groups: groups.filter((g) => !g.navigation_only).length,
    atRisk: boards.filter((board) => isAtRisk(board)).length,
    stale,
    blocked,
  };
}

/** "3 stale and 1 blocked" / "3 stale, 1 blocked" with zero parts dropped, or null when both are 0. */
function countedPhrase(s: SummaryParts, joiner: string): string | null {
  const stale = s.stale ?? 0;
  const blocked = s.blocked ?? 0;
  const counted: string[] = [];
  if (stale > 0) counted.push(`${stale} stale`);
  if (blocked > 0) counted.push(`${blocked} blocked`);
  if (counted.length === 0) return null;
  return `${counted.join(joiner)} ${stale + blocked === 1 ? "card" : "cards"}`;
}

/** Desktop clauses. The at-risk clause is left out at 0; the counts clause only while they are unknown. */
export function summaryClauses(s: SummaryParts): { lead: string; atRisk: string | null; signals: string | null } {
  const lead = s.groups > 0 ? `${plural(s.boards, "board", "boards")} across ${plural(s.groups, "group", "groups")}.` : `${plural(s.boards, "board", "boards")}.`;
  const atRisk = s.atRisk > 0 ? `${plural(s.atRisk, "board", "boards")} ${s.atRisk === 1 ? "is" : "are"} at risk.` : null;
  let signals: string | null = null;
  if (s.stale !== null && s.blocked !== null) {
    const counted = countedPhrase(s, " and ");
    signals = counted ? `${counted}.` : "No stale or blocked cards.";
  }
  return { lead, atRisk, signals };
}

/** Phone summary: "N boards at risk · N stale, N blocked cards"; a part whose count is 0 or unknown is left out. */
export function phoneSummary(s: SummaryParts): string | null {
  const parts: string[] = [];
  if (s.atRisk > 0) parts.push(`${s.atRisk} ${s.atRisk === 1 ? "board" : "boards"} at risk`);
  const counted = countedPhrase(s, ", ");
  if (counted) parts.push(counted);
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function filterBoards(boards: Board[], filter: BoardFilter): Board[] {
  switch (filter) {
    case "starred": return boards.filter((b) => b.is_starred);
    case "personal": return boards.filter((b) => !b.group);
    case "at_risk": return boards.filter((board) => isAtRisk(board));
    default: return boards;
  }
}

export function filterCounts(boards: Board[]): Record<BoardFilter, number> {
  return {
    all: boards.length,
    starred: filterBoards(boards, "starred").length,
    personal: filterBoards(boards, "personal").length,
    at_risk: filterBoards(boards, "at_risk").length,
  };
}

/** When the board last changed, cards included (#471); an older server only knows the board's own edits. */
export function lastActivityAt(board: Pick<Board, "last_activity_at" | "updated_at">): string {
  return board.last_activity_at ?? board.updated_at;
}

/** Stages holding more cards than their WIP limit (#471). At the limit is not over it, as on the board's column headers. */
export function stagesOverWipLimit(board: Pick<Board, "stage_counts">): number {
  return (board.stage_counts ?? []).filter((s) => {
    const limit = activeWipLimit(s.wip_limit);
    return limit !== null && s.card_count > limit;
  }).length;
}

/** All boards order: starred first, then most recently active. */
export function sortBoards(boards: Board[]): Board[] {
  return boards.slice().sort((a, b) => {
    if (a.is_starred !== b.is_starred) return a.is_starred ? -1 : 1;
    return (lastActivityAt(b) ?? "").localeCompare(lastActivityAt(a) ?? "") || a.name.localeCompare(b.name);
  });
}

export interface AttentionItem {
  kind: "board" | "group";
  id: number;
  name: string;
  meta: string;
  severity: "danger" | "warning";
  blocked: number;
  stale: number;
  overdueDays: number;
}

/** Where a status that was not computed came from, in bare words, or "" (#3024, #3028). */
export function statusProvenance(board: Board): string {
  if (board.health_status_origin === "manual") return "set by hand";
  if (board.health_status_origin !== "inherited") return "";
  const source = board.health_status_source?.name;
  return source ? `inherited from ${source}` : "inherited";
}

/**
 * The provenance caption for an All boards row or Jump back in tile (#3028): wherever the board
 * shows a status that was not calculated. Since #3186 every board has counts, so the caption no
 * longer waits on them.
 */
export function boardProvenanceCaption(board: Board): string {
  if (!board.effective_health_status) return "";
  return statusProvenance(board);
}

/**
 * Boards and groups with stale or blocked cards, or overdue for a health review, worst
 * first: blocked count, then stale count, then days overdue, each highest first. Board- and
 * group-level only; card-level rows wait for #1358. Top-level groups are listed too: since
 * #3029 the Your groups card shows only starred and recent groups, so it no longer covers them.
 */
export function needsAttention(boards: Board[], groups: Group[], liveCounts: HomeCounts, now: number = Date.now()): AttentionItem[] {
  const items: AttentionItem[] = [];
  for (const b of boards) {
    const s = boardSignals(b.id, liveCounts);
    const cue = healthReviewCue(b, now);
    const stale = s?.stale ?? 0;
    const blocked = s?.blocked ?? 0;
    if (stale === 0 && blocked === 0 && !cue) continue;
    const counts = [stale > 0 ? `${stale} stale` : null, blocked > 0 ? `${blocked} blocked` : null].filter(Boolean).join(", ");
    const provenance = statusProvenance(b);
    const status = b.effective_health_status ? `${HEALTH_STATUS_LABELS[b.effective_health_status]}${provenance ? ` (${provenance})` : ""}` : null;
    let meta: string;
    if (counts) {
      meta = [counts, status].filter(Boolean).join(" · ");
      if (cue) meta += ` · ${cue.text.replace(/^Not/, "not")}`;
    } else {
      meta = `Health status ${cue!.text.replace(/^Not/, "not")}`;
    }
    items.push({ kind: "board", id: b.id, name: b.name, meta, severity: blocked > 0 ? "danger" : "warning", blocked, stale, overdueDays: cue?.days ?? 0 });
  }
  for (const g of groups) {
    if (g.navigation_only) continue;
    const cue = healthReviewCue(g, now);
    if (!cue) continue;
    items.push({ kind: "group", id: g.id, name: g.name, meta: `Health status ${cue.text.replace(/^Not/, "not")}`, severity: "warning", blocked: 0, stale: 0, overdueDays: cue.days });
  }
  return items.sort((a, b) => b.blocked - a.blocked || b.stale - a.stale || b.overdueDays - a.overdueDays || a.name.localeCompare(b.name));
}

/** "<N> ago" for a Jump back in tile; "" when the entry predates `openedAt`. */
export function openedAgo(openedAt: number | undefined, now: number = Date.now()): string {
  if (typeof openedAt !== "number") return "";
  const mins = Math.max(0, Math.floor((now - openedAt) / 60000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

export interface RecentTile {
  board: Board;
  entry: RecentBoardEntry;
}

/** Up to 3 recents that still resolve to a board in the loaded list (deleted ones drop out). */
export function recentTiles(recents: RecentBoardEntry[], boards: Board[]): RecentTile[] {
  const byId = new Map(boards.map((b) => [b.id, b]));
  const out: RecentTile[] = [];
  for (const entry of recents) {
    const board = byId.get(entry.id);
    if (board) out.push({ board, entry });
    if (out.length === 3) break;
  }
  return out;
}

/** Side lists (Needs attention, Groups) show this many rows until "Show all" (#2487). */
export const SIDE_LIST_CAP = 5;

/** Needs attention's cap below lg, where it sits above All boards and must not push it far down (#3040). */
export const STACKED_ATTENTION_CAP = 3;

/** The rows a capped side list shows: the first `SIDE_LIST_CAP`, or every row once expanded. */
export function capSideList<T>(items: readonly T[], expanded: boolean, cap: number = SIDE_LIST_CAP): T[] {
  return expanded ? items.slice() : items.slice(0, cap);
}

/** The "Show all" toggle's text: "Show all N" while capped, "Show fewer" once expanded (#2487). */
export function sideListToggleLabel(total: number, expanded: boolean): string {
  return expanded ? "Show fewer" : `Show all ${total}`;
}

/** A board's stage bar (#2483): the stages that hold cards, and the first and last stage names. */
export interface StageBarModel {
  /** Stages with at least one live card, in board order; each one's share of the bar is `card_count / total`. */
  segments: BoardStageCount[];
  total: number;
  first: string;
  /** null when the board has a single stage, so its name is shown once. */
  last: string | null;
  /** The bar's accessible name: every stage with its count, zeros included. */
  label: string;
}

/** null when there is nothing to draw: an older server that sends no `stage_counts`, or a board with no columns. */
export function stageBar(board: Pick<Board, "stage_counts">): StageBarModel | null {
  const stages = board.stage_counts;
  if (!stages || stages.length === 0) return null;
  const total = stages.reduce((sum, s) => sum + s.card_count, 0);
  return {
    segments: stages.filter((s) => s.card_count > 0),
    total,
    first: stages[0].name,
    last: stages.length > 1 ? stages[stages.length - 1].name : null,
    label: `Cards by column: ${stages.map((s) => `${s.name} ${s.card_count}`).join(", ")}`,
  };
}
