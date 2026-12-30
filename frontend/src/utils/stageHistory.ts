import type { CardStageHistory, CardStageSegment, Column } from "../types";

/** Pure derivations for the opened card's Time per stage (#1388): rows from the `stage-history/` read. */

const DAY_MS = 86_400_000;

/** Whole days, rounded down like every other card age; under a day says so instead of "0 d". */
export const daysLabel = (ms: number) => (ms < DAY_MS ? "<1 d" : `${Math.floor(ms / DAY_MS)} d`);

export interface BlockedPart {
  /** ISO start, clipped to the visit. */
  from: string;
  /** ISO end, clipped to the visit; null while the card is blocked now. */
  to: string | null;
  ms: number;
  /** Position inside the visit, 0 to 1, for the strip under the bar. */
  offset: number;
  share: number;
}

export interface StageVisit {
  key: string;
  name: string;
  lane: string;
  from: string | null;
  to: string | null;
  /** null when the history does not say how long the visit was. */
  ms: number | null;
  current: boolean;
  /** Same column, no gap, another lane: what changed is the lane only. */
  laneChangeFrom: string | null;
  /** The card came back to this column after moves no row records (#3340). */
  returned: boolean;
  /** The card came back from the archive into this visit. */
  restored: boolean;
  /** Set on the first row of a run when the card has been in this column more than once. */
  repeat: { n: number; of: number; totalMs: number | null } | null;
  blocked: BlockedPart[];
}

const columnKey = (s: CardStageSegment) => s.column_uid ?? `name:${s.column_name}`;
const time = (iso: string) => new Date(iso).getTime();
const laneDiffers = (a: CardStageSegment, b: CardStageSegment) =>
  a.swimlane_id !== b.swimlane_id || a.swimlane_name !== b.swimlane_name;

/**
 * One row per segment, oldest first.
 *
 * "Visit n of m" counts runs of segments in one column: a lane change or a
 * restore does not send the card anywhere, so neither starts a new visit. Two
 * stays that touch with neither of those are a return: the card left the column
 * without a record and was moved back. A return can also land in another lane;
 * it is told from a lane change by the rows not connecting: the earlier stay is
 * unmeasured (the next row left from another column) and this one is measured.
 * The lane parts of one stay always share `measured` (#3340). If the returned
 * stay is itself unmeasured (the card left again without a record), a return
 * into another lane cannot be told from a lane change and reads as one.
 * Names come from the live columns first, so a rename shows without a refetch.
 */
export function buildStageVisits(history: CardStageHistory, columns: Column[], now: number): StageVisit[] {
  const { segments } = history;
  // totalMs is null once any stay in the column is unmeasured: a partial sum would read as the total.
  const runs = new Map<string, { of: number; totalMs: number | null }>();
  const lengths = segments.map((s) =>
    s.measured && s.entered_at !== null ? Math.max(0, (s.left_at !== null ? time(s.left_at) : now) - time(s.entered_at)) : null);
  const returns = segments.map((s, i) => {
    const previous = segments[i - 1];
    if (previous === undefined || columnKey(previous) !== columnKey(s)) return false;
    if (s.restored || previous.left_at !== s.entered_at) return false;
    return !laneDiffers(previous, s) || (!previous.measured && s.measured);
  });
  const startsRun = segments.map((s, i) => {
    const previous = segments[i - 1];
    return previous === undefined || columnKey(previous) !== columnKey(s) || returns[i];
  });
  segments.forEach((s, i) => {
    const run = runs.get(columnKey(s)) ?? { of: 0, totalMs: 0 };
    runs.set(columnKey(s), { of: run.of + (startsRun[i] ? 1 : 0), totalMs: run.totalMs === null || lengths[i] === null ? null : run.totalMs + lengths[i] });
  });

  const seen = new Map<string, number>();
  return segments.map((s, i) => {
    const key = columnKey(s);
    const previous = segments[i - 1];
    const last = i === segments.length - 1;
    const sameColumn = previous !== undefined && columnKey(previous) === key;
    const touching = previous !== undefined && previous.left_at !== null && previous.left_at === s.entered_at;
    const otherLane = previous !== undefined && laneDiffers(previous, s);
    const laneOnly = sameColumn && touching && otherLane && !returns[i];
    const gap = previous !== undefined && previous.left_at !== null && s.entered_at !== null && time(s.entered_at) > time(previous.left_at);
    if (startsRun[i]) seen.set(key, (seen.get(key) ?? 0) + 1);
    const run = runs.get(key)!;
    const current = last && s.left_at === null;
    return {
      key: `${i}:${key}`,
      name: columns.find((c) => c.uid === s.column_uid)?.name || s.column_name || "Deleted column",
      lane: s.swimlane_name,
      from: s.entered_at,
      to: s.left_at,
      ms: lengths[i],
      current,
      laneChangeFrom: laneOnly ? previous.swimlane_name || "a deleted lane" : null,
      returned: returns[i],
      // A gap is an archive on record; the flag also covers a restore with none.
      restored: s.restored || gap,
      repeat: startsRun[i] && run.of > 1 ? { n: seen.get(key)!, of: run.of, totalMs: run.totalMs } : null,
      blocked: s.left_at === null && !last ? [] : blockedParts(history, s, segments.slice(0, i), now),
    };
  });
}

/** The card's blocked time inside one visit. A visit with no entry time starts no earlier than the last time known before it. */
function blockedParts(history: CardStageHistory, s: CardStageSegment, earlier: CardStageSegment[], now: number): BlockedPart[] {
  const since = s.entered_at ?? earlier.flatMap((e) => [e.entered_at, e.left_at]).filter((t) => t !== null).at(-1) ?? null;
  const start = since !== null ? time(since) : -Infinity;
  const end = s.left_at !== null ? time(s.left_at) : now;
  const length = end - start;
  return history.blocked_spans.flatMap((b) => {
    const from = Math.max(start, time(b.started_at));
    const to = Math.min(end, b.ended_at !== null ? time(b.ended_at) : now);
    if (to <= from) return [];
    const measurable = Number.isFinite(length) && length > 0;
    return [{
      from: new Date(from).toISOString(),
      to: b.ended_at === null && s.left_at === null ? null : new Date(to).toISOString(),
      ms: to - from,
      offset: measurable ? (from - start) / length : 0,
      share: measurable ? (to - from) / length : 0,
    }];
  });
}
