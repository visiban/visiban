import { LINE_DASH } from "../../../utils/chartScale";
import type { ChartColor } from "../../../utils/chartScale";
import { activeWipLimit } from "../../../utils/wipLimit";
import { effectiveLimit, wipCount } from "./flowRowData";
import type { ReferenceLine } from "../../Common/Chart";
import type {
  FlowAgeSample, FlowBlocked, FlowCumulativeColumn, FlowCumulativeFlow, FlowCycleTime, FlowDwell, FlowDwellColumn, FlowPercentiles, FlowThroughput, FlowWipAge,
} from "../../../types";

/**
 * Display text for the flow dashboard (#448). Durations are rounded here and
 * only here: the server sends full precision, because percentiles are taken
 * before rounding (ADR #1532).
 */
/** One decimal, and "<0.1d" rather than a misleading "0.0d" for a real but tiny value (#2297). */
export const formatDays = (days: number) => (isTinyDays(days) ? "<0.1d" : `${days.toFixed(1)}d`);

/**
 * Age with the card's blocked days beside it (#3019): "62.0d, 41.0d blocked". The age alone when
 * the card was never blocked, or the server sent no figure (an API older than #3019). Blocked days
 * are part of the age, never subtracted from it: the age stays the number every percentile reads.
 */
export const formatAgeWithBlocked = (days: number, blockedDays: number | null | undefined) =>
  blockedDays != null && blockedDays > 0 ? `${formatDays(days)}, ${formatDays(blockedDays)} blocked` : formatDays(days);

/** A real duration that one decimal would show as 0.0. */
export const isTinyDays = (days: number) => days > 0 && days < 0.05;

const SHORT_DATES = new Map<string, Intl.DateTimeFormat>();
const RESOLVED_ZONES = new Map<string, string>();

/**
 * The zone to format in: `zone` when this browser's ICU knows it, else UTC.
 * A board zone the server accepts may be missing from an older browser, and
 * `Intl.DateTimeFormat` throws a RangeError on it (#2051).
 */
export const resolveZone = (zone: string): string => {
  let resolved = RESOLVED_ZONES.get(zone);
  if (resolved === undefined) {
    // Constructing a formatter is the only probe, and it is costly: once per zone (#2786).
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: zone });
      resolved = zone;
    } catch {
      resolved = "UTC";
    }
    RESOLVED_ZONES.set(zone, resolved);
  }
  return resolved;
};

/**
 * A calendar day or instant, in UTC by default. A `YYYY-MM-DD` bucket day
 * parses as UTC midnight and is already the board's day, so it keeps UTC. An
 * instant (a completion, a start, a transition, an axis tick, "now") takes the
 * board's resolved zone (#2051), or it reads a day late or early off UTC.
 */
export const formatDate = (value: string | number, timeZone = "UTC") => {
  const zone = resolveZone(timeZone);
  let format = SHORT_DATES.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: zone });
    SHORT_DATES.set(zone, format);
  }
  return format.format(new Date(value));
};

const OFFSET_FORMATS = new Map<string, Intl.DateTimeFormat>();

/** How far `zone`'s wall clock is ahead of UTC at the instant `at`, in ms. */
const zoneOffset = (at: number, zone: string) => {
  let format = OFFSET_FORMATS.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
    });
    OFFSET_FORMATS.set(zone, format);
  }
  const parts = format.formatToParts(new Date(at));
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const wall = Date.UTC(part("year"), part("month") - 1, part("day"), part("hour") % 24, part("minute"), part("second"));
  return wall - (at - (at % 1000));
};

/**
 * #3105: the instant a `YYYY-MM-DD` day starts in the board's zone, as the server bounds an
 * explicit window (`flow_metrics.date_range`: board-zone midnights). The offset is read twice
 * so a DST change between the first guess and the answer settles.
 */
export const zonedMidnight = (day: string, timeZone = "UTC"): number => {
  const zone = resolveZone(timeZone);
  const utc = Date.parse(`${day}T00:00:00Z`);
  let at = utc - zoneOffset(utc, zone);
  at = utc - zoneOffset(at, zone);
  return at;
};

/** #3105: the `YYYY-MM-DD` day after `day`. */
export const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

const DAY_MS = 86_400_000;

/**
 * The cycle-time x domain. A preset is the last `days` up to `end`. An explicit window (#3105)
 * runs from its first day's midnight to the midnight after its last day, in the board's zone, as
 * the server bounds it; a window that reaches today stops at `end`, like a preset.
 */
export function cycleDomain(end: number, days: number, timeZone: string, fromDate?: string, toDate?: string): [number, number] {
  if (!fromDate || !toDate) return [end - days * DAY_MS, end];
  const start = zonedMidnight(fromDate, timeZone);
  const stop = zonedMidnight(nextDay(toDate), timeZone);
  return [start, end > start ? Math.min(end, stop) : stop];
}

/** A `YYYY-MM-DD` board day as `Jun 1`: the day is already the board's, so it is read in UTC. */
export const formatDay = (day: string) => formatDate(`${day}T00:00:00Z`);

const DATED_DAYS = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

/** A `YYYY-MM-DD` board day as `Jan 1, 2027`. */
export const formatDayWithYear = (day: string) => DATED_DAYS.format(new Date(`${day}T00:00:00Z`));

/** #1100: a day near `asOf` as `Jan 29`, with the year once it is not `asOf`'s: a forecast can cross into the next. */
export const formatForecastDay = (day: string, asOf: string) => (day.slice(0, 4) === asOf.slice(0, 4) ? formatDay(day) : formatDayWithYear(day));

/** `day` moved by `offset` days, both `YYYY-MM-DD`. */
export const shiftDay = (day: string, offset: number) => new Date(Date.parse(`${day}T00:00:00Z`) + offset * DAY_MS).toISOString().slice(0, 10);

/** Whole days from `from` to `to`, both `YYYY-MM-DD`. */
export const daysApart = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

/**
 * #3105: the period a sentence covers: "in the last 30 days" for a preset (`preposition` swaps
 * "in"), "between Jun 1 and Jun 14" for an explicit window, never a preset it is not.
 */
export function periodPhrase(days: number, fromDate?: string | null, toDate?: string | null, preposition = "in"): string {
  return fromDate && toDate ? `between ${formatDay(fromDate)} and ${formatDay(toDate)}` : `${preposition} the last ${days} days`;
}

const SHORT_TIMES = new Map<string, Intl.DateTimeFormat>();

/** `1:42 PM`, in the board's resolved zone like every instant on the page (#3104). */
export const formatTime = (value: number, timeZone = "UTC") => {
  const zone = resolveZone(timeZone);
  let format = SHORT_TIMES.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: zone });
    SHORT_TIMES.set(zone, format);
  }
  return format.format(new Date(value));
};

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** `85th · 8.1d`: a percentile line's direct label. */
export const percentileLabel = (ordinal: string, value: number) => `${ordinal} · ${formatDays(value)}`;

/** Whether any line is missing, and a note that names no number (#2028). */
export function sparseNote(percentiles: FlowPercentiles): string | null {
  const present = [percentiles.p50, percentiles.p85, percentiles.p95].filter((p) => p !== null).length;
  if (present === 3) return null;
  return present === 0
    ? "Too few cards to draw percentile lines."
    : "Too few cards to draw the higher percentile lines.";
}

export function excludedNote(excluded: number): string | null {
  if (excluded === 0) return null;
  return `${plural(excluded, "card")} left out for missing or broken history.`;
}

export function cycleTimeSummary(
  { sample_size: n, percentiles }: Pick<FlowCycleTime, "sample_size" | "percentiles">,
  measure: "cycle time" | "lead time" = "cycle time",
): string {
  if (n === 0) return `No card with a measurable ${measure} finished in this range. Try a longer date range.`;
  if (percentiles.p85 !== null) return `85% of ${n} cards finished within ${formatDays(percentiles.p85)}.`;
  if (percentiles.p50 !== null) return `Half of ${n} cards finished within ${formatDays(percentiles.p50)}.`;
  return `${plural(n, "card")} finished in this range.`;
}

export function throughputSummary({ total, median, samples, period }: FlowThroughput): string {
  const unit = period === "week" ? "week" : "day";
  if (samples.length === 0) return `No whole ${unit} in this range yet. Try a longer date range.`;
  if (total === 0) return `No cards finished in the whole ${unit}s of this range. Try a longer date range.`;
  const latest = samples[samples.length - 1].count;
  const last = `${plural(latest, "card")} finished in the last whole ${unit}`;
  return median !== null ? `${last}, against a median of ${median}.` : `${last}.`;
}

export function cumulativeFlowSummary({ columns, bottleneck_column_uid: bottleneck, days }: FlowCumulativeFlow): string {
  if (days.length === 0) return "No whole day in this range yet.";
  const column = columns.find((c) => c.column_uid === bottleneck);
  return column?.column_name
    ? `${column.column_name} grew the most in this range.`
    : "No column that is not done grew in this range.";
}

export function wipAgeSummary({ sample_size: n, samples, columns, cycle_time_percentiles: zones, past_p85_count }: FlowWipAge): string {
  if (n === 0) {
    // Live WIP (#2287) counts unstarted cards too, so no ages does not mean no work in progress.
    const live = columns.reduce((sum, c) => sum + (c.wip_count ?? 0), 0);
    return live > 0 ? "No card in progress has an age yet." : "No cards are in progress. Move a card into an in-progress column to see its age.";
  }
  if (zones.p85 === null) return `${plural(n, "card")} in progress.`;
  const past = cardsPastP85({ samples, cycle_time_percentiles: zones, past_p85_count });
  return `${past} of ${plural(n, "card")} in progress ${past === 1 ? "is" : "are"} past the 85th percentile.`;
}

/** The key of a column's count in a day: the deleted-columns band is "null". */
export const bandKey = (column: FlowCumulativeColumn) => column.column_uid ?? "null";

export const bandName = (column: FlowCumulativeColumn) => column.column_name ?? "Deleted columns";

/**
 * Percentile lines, in the encoding every flow chart shares: P50 dashed, P85
 * solid and heavier, P95 dotted. A null percentile has no line (ADR #1532).
 */
export function percentileLines(percentiles: FlowPercentiles, y: (days: number) => number): ReferenceLine[] {
  const lines: ReferenceLine[] = [];
  if (percentiles.p50 !== null) {
    lines.push({ y: y(percentiles.p50), label: percentileLabel("50th", percentiles.p50), dash: LINE_DASH.dashed });
  }
  if (percentiles.p85 !== null) {
    lines.push({ y: y(percentiles.p85), label: percentileLabel("85th", percentiles.p85), strokeWidth: 2.5 });
  }
  if (percentiles.p95 !== null) {
    lines.push({ y: y(percentiles.p95), label: percentileLabel("95th", percentiles.p95), dash: LINE_DASH.dotted });
  }
  return lines;
}

/**
 * The named color of an aging mark (#2264): neutral up to the 50th percentile,
 * `warning` past it, `danger` past the 85th. A withheld percentile (null) adds
 * no tier. Color repeats what the ring and the zone lines already say.
 */
export function ageMarkColor(sample: FlowAgeSample, zones: FlowPercentiles): ChartColor {
  if (zones.p85 !== null && sample.value_days > zones.p85) return "danger";
  if (zones.p50 !== null && sample.value_days > zones.p50) return "warning";
  return "neutral";
}

/** The accessible name of an aging dot, and of its table row's button. */
export function ageMarkLabel(sample: FlowAgeSample, title: string, zones: FlowPercentiles) {
  const parts = [title, `${sample.value_days.toFixed(1)} ${dayUnit(sample.value_days)} in progress`];
  // Blocked days beside the age (#3019), only when there are any. The pair is deliberate: "N days
  // blocked" is the time accumulated, "blocked now" (below) the card's state, as in the column drawer.
  if (isTinyDays(sample.blocked_days)) parts.push("under 0.1 days blocked");
  else if (sample.blocked_days > 0) parts.push(`${sample.blocked_days.toFixed(1)} ${dayUnit(sample.blocked_days)} blocked`);
  if (zones.p95 !== null && sample.value_days > zones.p95) parts.push("beyond 95th percentile");
  else if (zones.p85 !== null && sample.value_days > zones.p85) parts.push("beyond 85th percentile");
  if (sample.is_blocked) parts.push("blocked now");
  return parts.join(", ");
}

/**
 * The finished-card count at which the server starts returning each
 * percentile: `MIN_PERCENTILE_SAMPLE_SIZE` (5) and the nearest-rank rule that
 * withholds a percentile whose rank would be the largest value
 * (`backend/boards/services/flow_metrics.py`, `percentile`). Text only, for a
 * tile that says when a value will appear ("appears at 7"). Whether a value is
 * shown is decided by the server's null, never by comparing to this.
 */
export const PERCENTILE_APPEARS_AT = { p50: 5, p85: 7, p95: 20 } as const;

/** `n card` / `n cards`. */
export const pluralize = plural;

/** A number for a tile: whole numbers as is, others to one decimal. */
export const formatNumber = (value: number) => (Number.isInteger(value) ? String(value) : value.toFixed(1));

/** "day" or "days" for the number as `formatNumber` shows it: 0.96 shows "1.0", so "1.0 day" (#2297). */
export const dayUnit = (value: number) => (Number(formatNumber(value)) === 1 ? "day" : "days");

/**
 * The bottleneck column's share of the cycle (#2261): the column's median
 * completed dwell (`metrics/dwell` p50) divided by the median cycle time
 * (`metrics/cycle-time` p50), both as the server returned them. A browser-side
 * ratio of two server medians, not a percentile: it says roughly how much of a
 * typical card's cycle is spent waiting in that one column. Null, so the
 * sentence leaves the clause out, when either median is withheld or the cycle
 * median is 0.
 */
export function shareOfCycle(dwellP50: number | null, cycleP50: number | null): number | null {
  if (dwellP50 === null || cycleP50 === null || cycleP50 === 0) return null;
  return dwellP50 / cycleP50;
}

/** The share in words, never as a precise percentage: two medians do not add up exactly. */
export function shareOfCyclePhrase(share: number): string {
  if (share >= 0.9) return "nearly all of the whole cycle";
  if (share >= 0.65) return "most of the whole cycle";
  if (share >= 0.4) return "about half of the whole cycle";
  if (share >= 0.28) return "about a third of the whole cycle";
  if (share >= 0.18) return "about a quarter of the whole cycle";
  return "a small part of the whole cycle";
}

/**
 * How many board columns hold more cards than their WIP limit. Counts every
 * card not archived in the column (`wipCount`), as the column header does, so
 * cards that have not started count too (#2287).
 */
export function columnsOverLimit(
  wipAge: Pick<FlowWipAge, "columns" | "samples">,
  columns: { uid: string; wip_limit: number | null }[],
): number {
  return columns.filter((column) => {
    const limit = activeWipLimit(column.wip_limit);
    return limit !== null && wipCount(wipAge, column.uid) > limit;
  }).length;
}

/** Cards in progress past the 85th percentile of cycle time; 0 without a P85. */
export function cardsPastP85({ samples, cycle_time_percentiles: zones, past_p85_count }: Pick<FlowWipAge, "samples" | "cycle_time_percentiles" | "past_p85_count">): number {
  if (zones.p85 === null) return 0;
  // A capped response (#2429) states the count from the whole set; its samples are only a sample.
  if (past_p85_count !== undefined) return past_p85_count;
  return samples.filter((s) => s.value_days > (zones.p85 as number)).length;
}

const daysText = (days: number) => `${formatNumber(days)} ${dayUnit(days)}`;

/** "Cards spend 6.2 days here, about half of the whole cycle. The queue grew …" from returned numbers only. */
export function bottleneckSentence(
  uid: string,
  { cumulative, dwell, cycle, columns, filtered = false }: {
    cumulative: FlowCumulativeFlow | undefined; dwell: FlowDwell | undefined; cycle: FlowCycleTime | undefined;
    columns: { uid: string; wip_limit: number | null }[];
    /** A swimlane or label filter is on: a filtered queue against the board-wide limit is meaningless, so the limit is left out. */
    filtered?: boolean;
  },
): string {
  const parts: string[] = [];
  const time = dwell?.columns.find((c) => c.column_uid === uid)?.percentiles.p50 ?? null;
  if (time === null) {
    parts.push("The median time here is not available yet.");
  } else {
    const share = shareOfCycle(time, cycle?.percentiles.p50 ?? null);
    parts.push(`Cards spend ${daysText(time)} here${share === null ? "" : `, ${shareOfCyclePhrase(share)}`}.`);
  }
  const band = cumulative?.columns.find((c) => c.column_uid === uid);
  if (band && band.start_count !== null && band.end_count !== null) {
    const limit = effectiveLimit(columns.find((c) => c.uid === uid)?.wip_limit, filtered);
    let queue = `The queue grew from ${band.start_count} to ${pluralize(band.end_count, "card")}`;
    if (limit !== null) queue += ` against a limit of ${limit}`;
    if (band.entered_per_week !== null && band.left_per_week !== null) {
      const arriving = formatNumber(band.entered_per_week);
      const leaving = formatNumber(band.left_per_week);
      queue += `, because ${arriving} ${arriving === "1" ? "card arrives" : "cards arrive"} each week and ${leaving} ${leaving === "1" ? "card leaves" : "cards leave"}`;
    }
    parts.push(`${queue}.`);
  }
  const handoff = handoffSentence(dwell?.columns.find((c) => c.column_uid === uid), band?.left_per_week ?? null);
  if (handoff) parts.push(handoff);
  return parts.join(" ");
}

/**
 * "5 of the 11 are waiting in Ready for QA, which takes 7.8 cards a week, so the queue is at the
 * handoff." for a split bottleneck (#2750), or null for a plain column or an empty wait
 * sub-column. "Takes" is the column's leaving rate: a card leaves a split column from its last
 * sub-column. "The queue is at the handoff" only when the wait sub-column holds the most cards.
 */
export function handoffSentence(column: Pick<FlowDwellColumn, "sub_columns"> | undefined, leftPerWeek: number | null): string | null {
  const subs = column?.sub_columns;
  const wait = subs?.find((s) => s.is_wait);
  if (!subs || !wait || wait.current_count === 0) return null;
  const total = subs.reduce((sum, s) => sum + s.current_count, 0);
  const taken = leftPerWeek !== null ? formatNumber(leftPerWeek) : null;
  const rate = taken !== null ? `, which takes ${taken} ${taken === "1" ? "card" : "cards"} a week` : "";
  const atHandoff = subs.every((s) => s.current_count <= wait.current_count) ? ", so the queue is at the handoff" : "";
  return `${wait.current_count} of the ${total} ${wait.current_count === 1 ? "is" : "are"} waiting in ${wait.name}${rate}${atHandoff}.`;
}

/**
 * Subtitle for "Why cards get blocked" (#2282). Owner rule: each share is the
 * unrounded `days / total.days`, compared before any rounding, so 49.99% never
 * reads as "half". A zero total (nothing to take a share of) and a modest top
 * reason keep the fixed sentence.
 */
export function blockedSubtitle(
  { reasons, reason_count: reasonCount, total }: Pick<FlowBlocked, "reasons" | "reason_count" | "total">,
  days: number,
  range?: { fromDate?: string; toDate?: string },
): string {
  const fixed = `Block reasons ${periodPhrase(days, range?.fromDate, range?.toDate, "over")}, longest first.`;
  if (total.days <= 0 || reasons.length === 0) return fixed;
  // `reasons` is capped, so the uncapped distinct count decides "exactly one".
  if ((reasonCount ?? reasons.length) === 1) return "Every blocked day had the same reason.";
  const topShare = Math.max(...reasons.map((r) => r.days)) / total.days;
  if (topShare >= 0.5) return "One reason accounts for more than half of all blocked time.";
  if (topShare >= 0.4) return "One reason accounts for nearly half of all blocked time.";
  return fixed;
}


/**
 * A downsampled scatter says so (#2429): the counts and percentiles stated are
 * the whole set's, the dots and the table rows a sample of it.
 */
export function sampledNote(
  data: { sampled?: boolean; samples: unknown[]; samples_total?: number },
  kept: "longest" | "oldest",
): string | null {
  if (!data.sampled || data.samples_total === undefined) return null;
  return `Showing ${data.samples.length} of ${data.samples_total} cards, the ${kept} always included.`;
}

/**
 * The Overview thinned the cumulative-flow days to keep its response under 1 MiB (#2873): the
 * chart and table show an even spread of them, the first and last always included, while every
 * figure (start, end, entered, left, bottleneck) counts all of them.
 */
export function cumulativeFlowSampledNote(data: { sampled?: boolean; days: unknown[]; days_total?: number }): string | null {
  if (!data.sampled || data.days_total === undefined) return null;
  return `Showing ${data.days.length} of ${data.days_total} days, the first and last always included.`;
}
