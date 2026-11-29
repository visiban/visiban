/**
 * #2742 — the Due date filter's Custom range: show cards whose due date falls between two calendar dates,
 * both inclusive. Either bound may be left out ("from Mar 1", "until Mar 31"). It is its own optional
 * FilterState key, `dueRange`, rather than a new `dueDate` value, so a client that predates it reads a saved
 * or shared range as "no due-date filter" instead of misreading an unknown preset. The panel keeps the two
 * mutually exclusive: picking a preset drops the range and picking Custom range clears the preset.
 *
 * The shape is pinned against SavedFilterSerializer (backend) by `dueRangeKeys` in
 * backend/boards/tests/fixtures/filter_state_keys.json.
 */
export interface DueRange {
  /** YYYY-MM-DD, inclusive. */
  from?: string;
  /** YYYY-MM-DD, inclusive. */
  to?: string;
}

export const DUE_RANGE_KEYS: readonly (keyof DueRange)[] = ["from", "to"];

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar date in YYYY-MM-DD form (rejects 2026-02-30, like the server's date.fromisoformat). */
export function isIsoDate(v: unknown): v is string {
  if (typeof v !== "string" || !ISO_DATE.test(v)) return false;
  const [y, m, d] = v.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/**
 * A stored, saved or URL value, or `undefined` (no range) for anything else. Invalid bounds are dropped
 * one by one; a range with no valid bound is no range, so it never counts as an active filter.
 */
export function sanitizeDueRange(v: unknown): DueRange | undefined {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return undefined;
  const raw = v as Record<string, unknown>;
  const out: DueRange = {};
  if (isIsoDate(raw.from)) out.from = raw.from;
  if (isIsoDate(raw.to)) out.to = raw.to;
  return out.from !== undefined || out.to !== undefined ? out : undefined;
}

/** Whether `range` filters anything. */
export function isDueRangeActive(range: DueRange | undefined): range is DueRange {
  return range !== undefined && (range.from !== undefined || range.to !== undefined);
}

/**
 * A card with no due date never matches a range, like every other specific-value filter. ISO dates compare
 * correctly as strings. A range whose From is after its To matches nothing; the editor says so.
 */
export function matchesDueRange(dueDate: string | null | undefined, range: DueRange | undefined): boolean {
  if (!isDueRangeActive(range)) return true;
  if (!dueDate) return false;
  if (range.from !== undefined && dueDate < range.from) return false;
  if (range.to !== undefined && dueDate > range.to) return false;
  return true;
}

/** Whether both bounds are set and From is after To, so the range can match nothing. */
export function isDueRangeInverted(range: DueRange | undefined): boolean {
  return range?.from !== undefined && range.to !== undefined && range.from > range.to;
}

function shortDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  // Format in UTC so the calendar date never shifts with the browser's time zone.
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/** The panel row value and chip text: "Mar 1, 2026 – Mar 31, 2026", "From Mar 1, 2026", "Until Mar 31, 2026". */
export function dueRangeLabel(range: DueRange | undefined): string | null {
  if (!isDueRangeActive(range)) return null;
  if (range.from !== undefined && range.to !== undefined) return `${shortDate(range.from)} – ${shortDate(range.to)}`;
  if (range.from !== undefined) return `From ${shortDate(range.from)}`;
  return `Until ${shortDate(range.to as string)}`;
}

/** URL params: `f_due_from` / `f_due_to`, each YYYY-MM-DD. */
export function parseDueRangeParams(from: string | null, to: string | null): DueRange | undefined {
  return sanitizeDueRange({ from: from ?? undefined, to: to ?? undefined });
}
