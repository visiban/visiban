import { formatDate } from "./flowFormat";

/**
 * The dwell heatmap's data (`GET /boards/{id}/analytics/`), its remembered
 * Current / In period mode and its CSV export (#2261: moved out of AnalyticsView).
 */

export interface StalledCard {
  id: number;
  uid: string;
  title: string;
  /** Whole days, floored. */
  days_since_move: number;
  /** The same span to 0.1 day, unfloored (#2297). */
  days_since_move_exact: number;
}

export interface SwimlaneStat {
  id: number;
  name: string;
  /** @deprecated Use throughput_avg_days_per_column for period-filtered dwell. */
  avg_days_per_column: Record<string, number | null>;
  /** @deprecated Use throughput_is_outlier. */
  is_outlier: Record<string, boolean>;
  // Current mode — current dwell for cards presently in each column (snapshot of "now").
  age_avg_days_per_column?: Record<string, number | null>;
  age_is_outlier?: Record<string, boolean>;
  // In period mode — dwell for cards that exited each column within the period.
  throughput_avg_days_per_column?: Record<string, number | null>;
  throughput_card_count_per_column?: Record<string, number>;
  throughput_is_outlier?: Record<string, boolean>;
  /**
   * In the warning band by the unrounded mean (#2306): at or past
   * `stale_warning_pct` of the threshold and below it (1-day floor). Absent from a
   * server older than this field.
   */
  age_is_warning?: Record<string, boolean>;
  throughput_is_warning?: Record<string, boolean>;
  /**
   * The whole heatmap tier from the unrounded mean, 1-day floor on every tier
   * (#2331); null for a cell with no mean. Absent from a server older than this
   * field, where the flags above decide.
   */
  age_heat_level?: Record<string, HeatLevel | null>;
  throughput_heat_level?: Record<string, HeatLevel | null>;
  /**
   * Gated stages only (#2360): the mean wait time, keyed by column name, over visits with a gate
   * record only (#2752), so not a part of the dwell means on a board with pre-split history.
   */
  throughput_wait_avg_days_per_column?: Record<string, number | null>;
  age_wait_avg_days_per_column?: Record<string, number | null>;
  /** Gated stages only (#2750): the mean work time of the same visits as the wait means, so work + wait pair up. */
  throughput_work_avg_days_per_column?: Record<string, number | null>;
  age_work_avg_days_per_column?: Record<string, number | null>;
  /**
   * Gated stages (#2764): column name, then `sub_column_uid`, to the median time in that
   * sub-column. Only entries with a sample. Absent from a server older than this field.
   */
  throughput_sub_column_medians?: Record<string, Record<string, SubColumnMedian>>;
  age_sub_column_medians?: Record<string, Record<string, SubColumnMedian>>;
  deal_velocity_days: number | null;
  stalled_cards: StalledCard[];
  /** Only with `limit` (#2429): stalled cards before the cut, which keeps the longest-unmoved. */
  stalled_cards_total?: number;
}

/** One swimlane's median time in one sub-column (#2764). */
export interface SubColumnMedian {
  /** Null under 5 samples. */
  median_days: number | null;
  sample_size: number;
}

/** One current sub-column of a split column (#2764). */
export interface HeatmapSubColumn {
  sub_column_uid: string;
  name: string;
  /** The column's last sub-column, counted as wait time. */
  is_wait: boolean;
}

/** Manual blocked time in the analytics window (#1149). */
export interface BlockedSummary {
  /** Blocked days per column (where each block started), every column included. */
  days_per_column: Record<string, number>;
  /** Same time in seconds; absent from a server older than this field. */
  seconds_per_column?: Record<string, number>;
  blocks_per_column: Record<string, number>;
  /** Every block in the window, deleted columns included; absent from a server older than this field. */
  total?: { days: number; seconds: number; blocks: number };
  top_reasons: { reason: string; count: number; total_days: number; total_seconds?: number }[];
  /** Distinct reasons before `top_reasons` was cut to 10 (#2788); absent from a server older than this field. */
  reason_count?: number;
}

export interface AnalyticsData {
  days: number;
  columns: string[];
  done_columns?: string[];
  swimlanes: SwimlaneStat[];
  /** Split columns (#2764): column name to its sub-columns in board order. Absent from an older server. */
  sub_columns?: Record<string, HeatmapSubColumn[]>;
  stalled_threshold_days: number;
  staleness_threshold_days: number;
  stale_warning_pct: number;
  /** Column name to its effective stale threshold in days, `null` for a done or never-stale column (#2913). */
  column_stale_threshold_days?: Record<string, number | null>;
  /** Threshold changes inside the range for the board default and visible columns, newest first, at most 3 (#2913). */
  threshold_changes?: ThresholdChange[];
  threshold_changes_total?: number;
  /** Additive (#1149); absent from a server that predates it. */
  blocked?: BlockedSummary;
  /**
   * Additive (#2834): cards whose current stay Age mode cannot measure (missing or broken
   * history, or restored from the archive with no record). Absent from an older server.
   */
  age_excluded_incomplete_history?: number;
  /** Only with `limit` (#2429): true when a swimlane's `stalled_cards` was cut, or `swimlanes` was (#2548). */
  sampled?: boolean;
  /**
   * Only with `limit` (#2548): the swimlane rows before the cut. `limit` keeps the
   * lanes with the most stalled cards, then the most high and warning cells, in board order.
   */
  swimlanes_total?: number;
  /** Only with `limit` (#2833): true when the sub-column median maps were emptied on rows past `sub_column_medians_row_limit`. */
  sub_column_medians_truncated?: boolean;
  /** Only with `limit` (#2833): how many rows keep their sub-column medians. */
  sub_column_medians_row_limit?: number;
}

export interface ThresholdChange {
  /** Null for the board default. */
  column_name: string | null;
  changed_at: string;
  /** `""` board default, `"14"`, `"never"` or `"never:14"`. */
  old_value: string;
  new_value: string;
}

/** The threshold a column's cells are colored against; `null` means no color. Without the per-column map (older server) it is the board's. */
export function columnThreshold(data: AnalyticsData, column: string): number | null {
  const map = data.column_stale_threshold_days;
  return map && column in map ? map[column] : data.staleness_threshold_days;
}

const plural = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;

/** One side of a change in words (#3304). `""` is the board default, `never*` is "never stale". */
function thresholdValueWords(value: string, boardDefaultDays: number): string {
  if (value === "") return `${plural(boardDefaultDays)} (board default)`;
  return value.startsWith("never") ? "never stale" : plural(Number(value));
}

export interface ThresholdChangeNote {
  /** One sentence per change, newest first, at most three. */
  sentences: string[];
  /** Changes past the three shown; 0 when none. */
  more: number;
  /** What holds for every change, said once (#3304 artboard 5). */
  closing: string;
}

/**
 * The footnote naming threshold changes inside the range (#2913 AC-11, restyled to artboard 5 in #3304),
 * dated in the board's zone (#2051); null when there are none. Newest first is enforced here, not trusted
 * to the server. A change from the board default names no old number: the default's value then is not in
 * the payload, and today's would be a guess.
 */
export function thresholdChangesNote(data: AnalyticsData, timeZone = "UTC"): ThresholdChangeNote | null {
  const all = [...(data.threshold_changes ?? [])].sort((a, b) => Date.parse(b.changed_at) - Date.parse(a.changed_at));
  const changes = all.slice(0, 3);
  if (changes.length === 0) return null;
  const sentences = changes.map((c) => {
    const subject = c.column_name === null ? "The board default" : `${c.column_name}'s threshold`;
    const from = c.old_value === "" ? "the board default" : thresholdValueWords(c.old_value, data.staleness_threshold_days);
    const to = thresholdValueWords(c.new_value, data.staleness_threshold_days);
    return `${subject} changed from ${from} to ${to} on ${formatDate(c.changed_at, timeZone)}, inside this date range.`;
  });
  const more = Math.max(0, (data.threshold_changes_total ?? changes.length) - changes.length);
  return {
    sentences,
    more,
    closing: "Every cell is colored with today's thresholds, including weeks before the change. The days themselves are unchanged.",
  };
}

/** True when `limit` left some swimlane rows out of `swimlanes` (#2548). */
export function rowsCapped(data: AnalyticsData): boolean {
  return data.swimlanes_total !== undefined && data.swimlanes_total > data.swimlanes.length;
}

/**
 * The heatmap says when it shows only some swimlanes (#2548), in the capped-list
 * wording ("Showing N of M <noun>, by <order>.", ui-conventions/status-and-feedback.md),
 * plus how to reach the others. Export CSV is named only for a viewer who can export (#2548).
 * Null when every row came back.
 */
export function swimlanesNote(data: AnalyticsData, canExport = false): string | null {
  const n = (value: number) => value.toLocaleString("en-US");
  const parts: string[] = [];
  if (rowsCapped(data)) {
    parts.push(`Showing ${n(data.swimlanes.length)} of ${n(data.swimlanes_total ?? 0)} swimlanes, by most stalled cards and hot cells. Filter by swimlane to see another${canExport ? "; Export CSV includes them all." : "."}`);
  }
  // A cut sub-column median renders as "—", the same as "no sample" (#2833), so say it was cut.
  if (data.sub_column_medians_truncated) {
    parts.push(`Sub-column medians are shown for the ${n(data.sub_column_medians_row_limit ?? 0)} swimlanes with the most stalled cards and hot cells.${canExport && !rowsCapped(data) ? " Export CSV includes them all." : ""}`);
  }
  return parts.length ? parts.join(" ") : null;
}

/** True when the `limit` response lacks rows or sub-column medians that Export CSV needs (#2833). */
export const exportNeedsRefetch = (d: AnalyticsData): boolean => rowsCapped(d) || d.sub_column_medians_truncated === true;

export type ViewMode = "age" | "throughput";

export function loadViewMode(boardId: number): ViewMode {
  try {
    const v = localStorage.getItem(`board:${boardId}:analytics-view-mode`);
    if (v === "age" || v === "throughput") return v;
  } catch { /* localStorage unavailable — fall back to default */ }
  return "age";
}

export function saveViewMode(boardId: number, mode: ViewMode) {
  try {
    localStorage.setItem(`board:${boardId}:analytics-view-mode`, mode);
  } catch { /* localStorage unavailable — silently skip */ }
}

/**
 * One CSV field. Strings (swimlane and column names are member-controlled) have
 * leading spreadsheet formula characters stripped, then are quoted per RFC 4180
 * when they contain a comma, quote, CR or LF. The strip rule is kept consistent
 * with the backend's `_sanitize_csv_field` in boards/views/import_export.py:
 * `lstrip("=+-@\t\r")`. Numbers are written as-is (the backend also leaves
 * canonical numbers alone), so a negative value is not altered.
 */
export function csvField(value: string | number): string {
  if (typeof value === "number") return String(value);
  const clean = value.replace(/^[=+\-@\t\r]+/, "");
  return /[",\r\n]/.test(clean) ? `"${clean.replace(/"/g, '""')}"` : clean;
}

/** #3105: an explicit window the rows were fetched for; the CSV names it instead of the last `days`. */
export type CsvRange = { fromDate?: string; toDate?: string } | null | undefined;

const explicit = (range: CsvRange): range is { fromDate: string; toDate: string } => Boolean(range?.fromDate && range?.toDate);

export function buildCsv(data: AnalyticsData, mode: ViewMode, range?: CsvRange): string {
  const doneCols = new Set(data.done_columns ?? []);
  const cols = data.columns.filter(c => !doneCols.has(c));
  const modeLabel = mode === "age" ? "Current"
    : explicit(range) ? `In period (${range.fromDate} to ${range.toDate})` : `In period (last ${data.days}d)`;
  // Split columns (#2750): work and wait come after every existing column, so a script that reads
  // the file by position keeps working. A column is split when any swimlane carries its wait mean.
  const split = splitColumns(data, mode).filter(c => cols.includes(c));
  // One column per sub-column (#2764), after the work and wait columns, for the same reason.
  const subs = cols.flatMap(c => subColumnsOf(data, c).map(s => ({ col: c, ...s })));
  const header = [
    "Swimlane", ...cols.map(c => `${modeLabel} (${c}, days)`), "Velocity (days)", "Stalled cards",
    ...split.flatMap(c => [`${modeLabel} (${c}, work days)`, `${modeLabel} (${c}, wait days)`]),
    ...subs.map(s => `${modeLabel} (${s.col}, ${s.name}, median days)`),
  ];
  const rows = data.swimlanes.map(sw => {
    const avgMap = mode === "age"
      ? (sw.age_avg_days_per_column ?? sw.avg_days_per_column)
      : (sw.throughput_avg_days_per_column ?? sw.avg_days_per_column);
    return [
      sw.name,
      ...cols.map(c => avgMap[c] ?? ""),
      sw.deal_velocity_days ?? "",
      sw.stalled_cards_total ?? sw.stalled_cards.length,
      ...split.flatMap(c => {
        const { work, wait } = splitMaps(sw, mode);
        return [work?.[c] ?? "", wait?.[c] ?? ""];
      }),
      ...subs.map(s => subMedianOfCell(sw, s.col, s.sub_column_uid, mode)?.median_days ?? ""),
    ];
  });
  return [header, ...rows].map(r => r.map((element) => csvField(element)).join(",")).join("\n");
}

/** A column's sub-columns (#2764), `[]` for a plain column. Column names are member text, so own keys only. */
export function subColumnsOf(data: AnalyticsData, col: string): HeatmapSubColumn[] {
  return data.sub_columns && Object.hasOwn(data.sub_columns, col) ? data.sub_columns[col] : [];
}

/** One swimlane's median in one sub-column (#2764), or null when it has no sample there. */
export function subMedianOfCell(sw: SwimlaneStat, col: string, subUid: string, mode: ViewMode): SubColumnMedian | null {
  const medians = mode === "age" ? sw.age_sub_column_medians : sw.throughput_sub_column_medians;
  return medians && Object.hasOwn(medians, col) ? medians[col][subUid] ?? null : null;
}

/** The work and wait mean maps of one mode (#2750); absent from a server older than 1.3. */
function splitMaps(sw: SwimlaneStat, mode: ViewMode) {
  return mode === "age"
    ? { work: sw.age_work_avg_days_per_column, wait: sw.age_wait_avg_days_per_column }
    : { work: sw.throughput_work_avg_days_per_column, wait: sw.throughput_wait_avg_days_per_column };
}

/** Names of the split columns: the keys of any swimlane's wait map, in the board's column order (#2750). */
export function splitColumns(data: AnalyticsData, mode: ViewMode): string[] {
  const keyed = new Set(data.swimlanes.flatMap(sw => Object.keys(splitMaps(sw, mode).wait ?? {})));
  return data.columns.filter(c => keyed.has(c));
}

/** One heatmap cell's work and wait means (#2750), or null for a plain column or when either is missing. */
export function splitOfCell(sw: SwimlaneStat, col: string, mode: ViewMode): { work: number; wait: number } | null {
  const { work, wait } = splitMaps(sw, mode);
  const w = work?.[col];
  const q = wait?.[col];
  return w != null && q != null ? { work: w, wait: q } : null;
}

export function exportCsv(data: AnalyticsData, mode: ViewMode, range?: CsvRange) {
  const csv = buildCsv(data, mode, range);
  const blob = new Blob([csv], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = explicit(range) ? `analytics-${mode}-${range.fromDate}-to-${range.toDate}.csv` : `analytics-${mode}-${data.days}d.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

/** A heatmap cell tier: red, yellow or green (#2331). */
export type HeatLevel = "high" | "warning" | "ok";
