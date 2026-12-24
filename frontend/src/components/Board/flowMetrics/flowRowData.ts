import { activeWipLimit } from "../../../utils/wipLimit";
import type { Column, FlowCumulativeColumn, FlowCumulativeFlow, FlowDwell, FlowDwellColumn, FlowWipAge } from "../../../types";

/** One in-progress column of the flow row (#2262), from numbers the server already returned. */
export interface FlowRowColumn {
  uid: string;
  name: string;
  /** Cards in the column now, the count its WIP limit applies to (`wipCount`). */
  count: number;
  limit: number | null;
  /** Median completed wait; null when withheld. */
  medianTime: number | null;
  /** Cards per week entering the column; null under two whole days. */
  enteredPerWeek: number | null;
  /** Change in queue over the period; null when either end is missing. */
  queueDelta: number | null;
  /** The connector's one- or two-word note. */
  note: string;
  bottleneck: boolean;
  /** A gated stage's sub-columns (#2752), in board order; absent for a plain column. */
  subColumns?: FlowRowSubColumn[];
  /**
   * A split column's median time cut by its wait share (#2750): `work + wait = medianTime`.
   * Absent for a plain column, while the median is withheld, and from a server older than 1.3.
   */
  split?: { work: number; wait: number };
}

/** The share split of a dwell column's median, or undefined when the server sent none (#2750). */
export function shareSplitOf(column: Pick<FlowDwellColumn, "work_part_days" | "wait_part_days"> | undefined): { split?: { work: number; wait: number } } {
  const work = column?.work_part_days;
  const wait = column?.wait_part_days;
  return work != null && wait != null ? { split: { work, wait } } : {};
}

/** One sub-column of a gated stage, as the flow row and the column drawer show it (#2752). */
export interface FlowRowSubColumn {
  name: string;
  count: number;
  /** Its time counts as wait: the last sub-column, unless the column counts it as work (#3493). */
  isWait: boolean;
  /** Its own median time; null when withheld. Medians of sub-columns need not add up to the column's. */
  median: number | null;
  /** Change in its queue over the period; null when either end is missing. */
  queueDelta: number | null;
}

/**
 * Where each sub-column's squares begin in a gated stage (#2752): the drawn squares run in board
 * order, so a small gap before index i marks a new sub-column. The box keeps one size.
 */
export function subColumnBreaks(column: Pick<FlowRowColumn, "subColumns">): Set<number> {
  const breaks = new Set<number>();
  let start = 0;
  for (const sub of column.subColumns ?? []) {
    if (start > 0 && sub.count > 0) breaks.add(start);
    start += sub.count;
  }
  return breaks;
}

/** "Doing 3 · Review 3 · Ready 5" for a gated stage, or null for a plain column (#2752). */
export function subColumnLine(column: Pick<FlowRowColumn, "subColumns">): string | null {
  if (!column.subColumns) return null;
  return column.subColumns.map((s) => `${s.name} ${s.count}`).join(" · ");
}

/** The wait sub-column's queue change for the queue line, "Ready +4", or null when it did not change (#2752). */
export function waitQueueNote(column: Pick<FlowRowColumn, "subColumns">): string | null {
  const wait = column.subColumns?.find((s) => s.isWait);
  if (!wait || wait.queueDelta === null || wait.queueDelta === 0) return null;
  return `${wait.name} ${wait.queueDelta > 0 ? "+" : ""}${wait.queueDelta}`;
}

/** The sub-columns of a dwell column, or undefined for a plain column or an older server (#2752). */
export function subColumnsOf(column: Pick<FlowDwellColumn, "sub_columns"> | undefined): FlowRowSubColumn[] | undefined {
  if (!column?.sub_columns || column.sub_columns.length === 0) return undefined;
  return column.sub_columns.map((s) => ({
    name: s.name,
    count: s.current_count,
    isWait: s.is_wait,
    median: s.percentiles.p50,
    queueDelta: s.start_count !== null && s.end_count !== null ? s.end_count - s.start_count : null,
  }));
}

/**
 * Cards not archived in the column now, as the board's column header counts
 * them (#2287). The aging samples leave out cards that have not started and
 * cards with incomplete history, so they are not this count; they are only
 * the fallback for a server older than #2287, which sends no `wip_count`.
 */
export function wipCount(wipAge: Pick<FlowWipAge, "columns" | "samples"> | undefined, uid: string): number {
  if (!wipAge) return 0;
  return wipAge.columns.find((c) => c.column_uid === uid)?.wip_count
    ?? wipAge.samples.filter((s) => s.column_uid === uid).length;
}

export function connectorNote(index: number, col: Pick<FlowCumulativeColumn, "entered_per_week" | "left_per_week">): string {
  if (index === 0) return "started";
  const { entered_per_week: inRate, left_per_week: outRate } = col;
  if (inRate !== null && outRate !== null && outRate < inRate) return "fewer leave";
  return "move on";
}

/**
 * The WIP limit to compare a column's count with, or null for "no limit". A
 * limit of 0 or below means unlimited (`activeWipLimit`), and a swimlane or label
 * filter leaves a count that no longer matches the board-wide limit.
 */
export function effectiveLimit(wipLimit: number | null | undefined, filtered: boolean): number | null {
  return filtered ? null : activeWipLimit(wipLimit);
}

export function buildFlowRow(
  cumulative: FlowCumulativeFlow,
  dwell: FlowDwell | undefined,
  wipAge: FlowWipAge | undefined,
  columns: Pick<Column, "uid" | "wip_limit">[],
  filtered = false,
): FlowRowColumn[] {
  return cumulative.columns
    .filter((c): c is FlowCumulativeColumn & { column_uid: string } => !c.is_done && c.column_uid !== null)
    .map((c, index) => ({
      uid: c.column_uid,
      name: c.column_name ?? "Column",
      count: wipCount(wipAge, c.column_uid),
      limit: effectiveLimit(columns.find((col) => col.uid === c.column_uid)?.wip_limit, filtered),
      medianTime: dwell?.columns.find((d) => d.column_uid === c.column_uid)?.percentiles.p50 ?? null,
      enteredPerWeek: c.entered_per_week,
      queueDelta: c.start_count !== null && c.end_count !== null ? c.end_count - c.start_count : null,
      note: connectorNote(index, c),
      bottleneck: c.column_uid === cumulative.bottleneck_column_uid,
      subColumns: subColumnsOf(dwell?.columns.find((d) => d.column_uid === c.column_uid)),
      ...shareSplitOf(dwell?.columns.find((d) => d.column_uid === c.column_uid)),
    }));
}

/**
 * Done-band rate: first completions per week (#2307), the server's `completed_per_week`. Summing
 * the done columns' `entered_per_week` counts a card that moves Done A to Done B twice, and the
 * payload cannot tell those entries apart, so the sum is only the fallback for a server older
 * than #2307, which sends no `completed_per_week`. Null when no rate is available.
 */
export function doneRate(cumulative: FlowCumulativeFlow): number | null {
  if (cumulative.completed_per_week !== undefined) return cumulative.completed_per_week;
  const rates = cumulative.columns.filter((c) => c.is_done).map((c) => c.entered_per_week);
  if (rates.length === 0 || rates.every((r) => r === null)) return null;
  return rates.reduce<number>((sum, r) => sum + (r ?? 0), 0);
}

/** In-progress columns run from a light to a dark step of the chart hue, in board order (shared by the row and the bar). */
export const columnAlpha = (index: number, total: number) => (total <= 1 ? 0.7 : 0.55 + (0.45 * index) / (total - 1));

/** The wait dots (#2750), from `hatch.ts` like the hatch. */
export { DOTS_SIZE, dotsCss } from "./hatch";

/** The bottleneck's hatch: the shared definition in `hatch.ts` (#2285), kept under this name for the HTML renderers. */
export { HATCH_CSS as HATCH } from "./hatch";
