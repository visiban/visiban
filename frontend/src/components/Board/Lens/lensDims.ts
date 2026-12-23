// Pivot dimension options for the lens, shared between the Row-2 LensToolbar
// (which renders the dropdowns + writes the URL) and LensView (which reads the
// URL to drive the fetch). Mirror the backend serializer's accepted values
// (git_lens/serializers.py) — keep in lockstep.
export const COLUMN_DIM_OPTIONS = [
  { value: "pipeline", label: "Pipeline (workflow)" },
  { value: "status", label: "Status" },
  { value: "state", label: "State (open/closed)" },
];
export const SWIMLANE_DIM_OPTIONS = [
  { value: "milestone", label: "Milestone" },
  { value: "assignee", label: "Assignee" },
  { value: "label", label: "Label" },
];

export const COLUMN_DIM_KEYS = new Set(COLUMN_DIM_OPTIONS.map((o) => o.value));
export const SWIMLANE_DIM_KEYS = new Set(SWIMLANE_DIM_OPTIONS.map((o) => o.value));

/** Max labels the server accepts in one `?labels=` filter. Mirrors
 *  `MAX_LENS_LABELS` in `backend/git_lens/views.py` — keep in lockstep. */
export const MAX_LENS_LABELS = 5;

/** The synthetic "no value on this dimension" sentinel. Mirrors `_NONE` in
 *  `backend/git_lens/providers.py`; as a `?milestone=` value it means "only issues
 *  with no milestone". */
export const LENS_NONE = "__none__";

/**
 * Labels from the `?labels=` param: split, trimmed, deduped, sorted, capped.
 *
 * This deliberately mirrors `_parse_filters` in `backend/git_lens/views.py` in
 * its dedupe/sort/cap shape. The sort itself only needs to be deterministic
 * here, not byte-identical to the server's: `_board_cache_key` re-derives
 * `filters.labels` from `_parse_filters`'s own `sorted(...)` call, independent
 * of whatever order the `?labels=` query string arrived in, so the cache key
 * never depends on this function's comparator. What this sort buys is a stable
 * canonical form on the frontend side, so `?labels=b,a` and `?labels=a,b`
 * collapse to one URL and one `useMemo`/fetch key instead of two. Uses an
 * explicit locale (not a bare `.sort()`'s UTF-16 code-unit order) so the
 * canonical form doesn't flip between browsers.
 */
export function parseLensLabels(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  for (const chunk of raw.split(",")) {
    const value = chunk.trim();
    if (value) seen.add(value);
  }
  return Array.from(seen).sort((a, b) => a.localeCompare(b, "en")).slice(0, MAX_LENS_LABELS);
}

/** Canonical `?labels=` value for a selection — the inverse of parseLensLabels. */
export function serializeLensLabels(labels: string[]): string {
  return parseLensLabels(labels.join(",")).join(",");
}

/**
 * Default and clamp bounds for the lens grid's resizable sidebar (swimlane
 * label column) and pivot columns (#1065). Mirrors the native board's
 * `useViewPrefs` resize pattern, but with its own range and defaults — the
 * lens grid started narrower (200/280 vs the board's 220/DEFAULT_COL_WIDTH)
 * and keeps that starting point unresized so existing screenshots/docs don't
 * shift on upgrade.
 */
export const DEFAULT_LENS_SIDEBAR_WIDTH = 200;
export const DEFAULT_LENS_COL_WIDTH = 280;
export const MIN_LENS_SIDEBAR_WIDTH = 120;
export const MAX_LENS_SIDEBAR_WIDTH = 480;
export const MIN_LENS_COL_WIDTH = 160;
export const MAX_LENS_COL_WIDTH = 640;

/** Clamp a lens sidebar width to its resize bounds; the drag preview and the saved value both use it (#3378). */
export function clampLensSidebarWidth(width: number): number {
  return Math.max(MIN_LENS_SIDEBAR_WIDTH, Math.min(MAX_LENS_SIDEBAR_WIDTH, width));
}

/** Clamp a lens column width to its resize bounds; the drag preview and the saved value both use it (#3378). */
export function clampLensColWidth(width: number): number {
  return Math.max(MIN_LENS_COL_WIDTH, Math.min(MAX_LENS_COL_WIDTH, width));
}

/**
 * Closed-issue limit choices (#1581), as sent in `?closed_limit=`. With no state
 * filter the server reads open issues with the whole fetch budget and then at
 * most this many of the most recently updated closed issues, so closed work can
 * no longer crowd open work out of the cap. Mirrors the backend's
 * `CLOSED_LIMIT_CHOICES` plus `all` (the old single all-states read).
 */
export const LENS_CLOSED_LIMITS = ["0", "20", "50", "100", "all"] as const;
export type LensClosedLimit = (typeof LENS_CLOSED_LIMITS)[number];
/** The web app's default. The URL omits it, but LensView always sends it (the API default is `all`). */
export const DEFAULT_LENS_CLOSED_LIMIT: LensClosedLimit = "50";

/**
 * `?closed_limit=` read back from the page URL. Absent or invalid means the UI
 * default (50), which LensView always sends to the API — the API's own default
 * for an absent param is `all`, the pre-#1581 read, kept for the 1.x contract.
 */
export function parseLensClosedLimit(raw: string | null): LensClosedLimit {
  return (LENS_CLOSED_LIMITS as readonly string[]).includes(raw ?? "")
    ? (raw as LensClosedLimit)
    : DEFAULT_LENS_CLOSED_LIMIT;
}

/** Number of active filters from the URL params — the Row-2 Filters badge and
 *  the provenance banner both read this, so it lives in one place. Counts one per
 *  active *dimension*, not one per selected label. */
export function lensFilterActiveCount(params: URLSearchParams): number {
  const state = params.get("state");
  const milestone = params.get("milestone") ?? "";
  const assignee = (params.get("assignee") ?? "").trim();
  const labels = parseLensLabels(params.get("labels"));
  const q = (params.get("q") ?? "").trim();
  const stateSet = state === "open" || state === "closed";
  // The closed limit only applies with no state filter, so it counts only then,
  // and only when it differs from the default every board starts with.
  const closedLimitSet =
    !stateSet && parseLensClosedLimit(params.get("closed_limit")) !== DEFAULT_LENS_CLOSED_LIMIT;
  return (
    (stateSet ? 1 : 0) +
    (closedLimitSet ? 1 : 0) +
    (milestone ? 1 : 0) +
    (labels.length > 0 ? 1 : 0) +
    (assignee ? 1 : 0) +
    (q ? 1 : 0)
  );
}
