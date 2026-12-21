import { countActiveFilters, type FilterState } from "../components/Board/FilterBar";
import { activeLaneRuleCount } from "./laneFilter";
import { LANE_SORT_PARAMS, laneSortPhrase, type LaneSort, type LaneSortOption } from "./laneSort";
import { SHOW_CHIP_LABEL, parseShowChips, type ShowChipFilter } from "./showChips";

/**
 * #2711 — how this viewer's board differs from the shared board, for reasons the viewer controls: a
 * personal lane sort, card filters, lane rules, the quick filters and the stale-column chip. Lane collapse,
 * hidden lanes and columns, density, the overlay and permission differences are not listed: Clear leaves
 * them alone, or the viewer cannot change them.
 */

/** The navigation state App passes when it sends a person on to the address they opened before signing in. */
export interface LinkArrivalState { openedFromLink?: boolean }

/** Which parts of the view the address carried when the board first rendered. */
export interface LinkedView { sort: boolean; filters: boolean; quick: boolean }

const NOT_LINKED: LinkedView = { sort: false, filters: false, quick: false };

/** The URL params that are a filter on their own. `f_join` and `f_label_join` only say how filters combine. */
const FILTER_PARAMS = [
  "f_assignees", "f_labels", "f_priorities", "f_due", "f_search", "f_blocked", "f_lanes", "f_hide_unmatched",
  "f_parent", "f_parent_lane", "f_due_from", "f_due_to", "f_sub", "f_tracks",
] as const;

/** True when the address carries a filter; such an address replaces the filters stored in this browser. */
export function hasFilterParams(params: URLSearchParams): boolean {
  return FILTER_PARAMS.some((p) => params.has(p));
}

/**
 * What an opened link brought with it. Only the first entry of a visit counts (`key === "default"`: a
 * pasted or clicked link, not a move inside the app), or the entry App made after a sign-in, which has a key
 * of its own. A reload after the viewer changed something keeps that change's key, so it is not a link.
 */
export function linkedView(params: URLSearchParams, location: { key?: string; state?: unknown }): LinkedView {
  const arrived = location.key === "default" || (location.state as LinkArrivalState | null)?.openedFromLink === true;
  if (!arrived) return NOT_LINKED;
  return { sort: params.has(LANE_SORT_PARAMS.key), filters: hasFilterParams(params), quick: parseShowChips(params.get("show")).length > 0 };
}

export type BoardViewReasonKind = "sort" | "filters" | "saved" | "lanes" | "quick" | "stale" | "count";

export interface BoardViewReason {
  kind: BoardViewReasonKind;
  /** The whole reason as text. */
  text: string;
  /** The user-made name inside `text` that is truncated on screen: a saved filter or a column. */
  name?: string;
  changed?: boolean;
}

export interface BoardViewDiff {
  /** In reading order: a truncated line drops the least important reason last. */
  reasons: BoardViewReason[];
  fromLink: boolean;
  /** Announced once when a link opened this view. */
  srText: string;
  clearLabel: string;
  undoMessage: string;
  /** Where focus goes when Clear unmounts its own button. */
  focusTarget: "lanes" | "filters";
}

interface Args {
  /** The sort in effect, resolved against this board; a sort it cannot use is null. */
  sort: LaneSort | null;
  sortOptions: readonly LaneSortOption[];
  /** The time a frozen order dates from, or null while it stays sorted. */
  frozenTime?: string | null;
  /** The pruned filters the board applies, never the raw ones (a deleted label filters nothing). */
  filters: FilterState;
  savedFilter?: { name: string; changed: boolean } | null;
  quickFilters: readonly ShowChipFilter[];
  staleColumnName?: string | null;
  /** Phones only: the desktop shows this count beside Filters. */
  phoneCount?: { shown: number; total: number } | null;
  linked?: LinkedView;
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** Null when this viewer sees the board as everyone does. */
export function describeBoardView({ sort, sortOptions, frozenTime = null, filters, savedFilter = null, quickFilters, staleColumnName = null, phoneCount = null, linked = NOT_LINKED }: Args): BoardViewDiff | null {
  const reasons: BoardViewReason[] = [];
  const phrase = sort ? laneSortPhrase(sort, sortOptions) : "";
  if (phrase) reasons.push({ kind: "sort", text: `sorted by ${phrase}${frozenTime ? `, order from ${frozenTime}` : ""}` });

  const cardFilters = countActiveFilters({ ...filters, laneFilter: undefined });
  const laneRules = activeLaneRuleCount(filters.laneFilter);
  if (savedFilter && (cardFilters > 0 || laneRules > 0)) {
    reasons.push({ kind: "saved", text: `${savedFilter.name}${savedFilter.changed ? " (changed)" : ""}`, name: savedFilter.name, changed: savedFilter.changed });
  } else if (cardFilters > 0) {
    reasons.push({ kind: "filters", text: plural(cardFilters, "filter") });
  }
  if (laneRules > 0) reasons.push({ kind: "lanes", text: plural(laneRules, "lane rule") });
  if (quickFilters.length > 0) {
    reasons.push({ kind: "quick", text: quickFilters.length <= 2 ? quickFilters.map((k) => SHOW_CHIP_LABEL[k]).join(", ") : `${quickFilters.length} quick filters` });
  }
  if (staleColumnName) reasons.push({ kind: "stale", text: `Stale in ${staleColumnName}`, name: staleColumnName });
  if (reasons.length === 0) return null;

  const spoken = reasons.map((r) => r.text).join(", ");
  const has = (...kinds: BoardViewReasonKind[]) => reasons.some((r) => kinds.includes(r.kind));
  // A link that carried only a sort this board cannot use says nothing about the viewer's own stored filters.
  const fromLink = (linked.sort && has("sort")) || (linked.filters && has("filters", "saved", "lanes")) || (linked.quick && has("quick"));
  if (phoneCount && cardFilters > 0) reasons.push({ kind: "count", text: `${phoneCount.shown} of ${plural(phoneCount.total, "card")}` });

  const sorted = has("sort");
  const cleared = cardFilters + laneRules + quickFilters.length + (staleColumnName ? 1 : 0);
  return {
    reasons,
    fromLink,
    srText: `Opened from a link. Your view differs from the shared board: ${spoken}.`,
    clearLabel: sorted && cleared > 0 ? "Clear sort and filters" : sorted ? "Clear sort" : "Clear filters",
    undoMessage: sorted && cleared > 0 ? "Sort and filters cleared" : sorted ? "Sort cleared" : `${plural(cleared, "filter")} cleared`,
    focusTarget: cleared > 0 ? "filters" : "lanes",
  };
}
