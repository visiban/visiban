import { useCallback, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import type { FlowFilters } from "../../../api/flowMetrics";
import { SORT_OPTIONS } from "./swimlanesFormat";
import type { SwimlaneSort } from "./swimlanesFormat";

/**
 * The Analytics tab's shareable state lives in the URL beside `?view=analytics`
 * (#2318): Period, Swimlane, Label, Parent (#2754), Break down by and the Overview/Swimlanes
 * choice; the Swimlanes view adds Group lanes by and Sort (#2546). Every parameter is optional and a default is never written, so an
 * existing `?view=analytics` link is unchanged and means exactly what it did.
 */
/** #3103: the slice of the board an Analytics reader was looking at, for Open on board. */
export interface BoardSlice {
  swimlaneId?: number | null;
  labelId?: number | null;
  parentId?: number | null;
}

export const ANALYTICS_PARAM = {
  days: "a_days",
  swimlane: "a_swimlane",
  label: "a_label",
  parent: "a_parent",
  /** #3105: an explicit window's first and last day, `YYYY-MM-DD`; both or neither. */
  from: "a_from",
  to: "a_to",
  /** #3020: "1" leaves External blocks out of the blocked figures. */
  excludeExternal: "a_ext",
  by: "a_by",
  tab: "a_tab",
  group: "a_group",
  sort: "a_sort",
  /** The column drill open on the Overview (#2765): a column uid. */
  drill: "a_drill",
  /** The card expanded in that drill (#2765): a card uid, resolved only against the loaded samples. */
  drillCard: "a_card",
} as const;

export const ANALYTICS_PARAM_NAMES: readonly string[] = Object.values(ANALYTICS_PARAM);

/** The periods the filter bar offers; anything else in `a_days` is ignored. */
export const ANALYTICS_DAY_OPTIONS = [30, 90, 180, 365] as const;
export const ANALYTICS_DEFAULT_DAYS = 90;
/** #3105: the longest explicit window the server accepts (`from_date`/`to_date`). */
export const ANALYTICS_MAX_RANGE_DAYS = 366;

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

/** A real calendar day as `YYYY-MM-DD`, or null ("2026-02-30", "abc"). */
function parseDay(raw: string | null): number | null {
  if (raw === null || !ISO_DAY.test(raw)) return null;
  const at = Date.parse(`${raw}T00:00:00Z`);
  return Number.isNaN(at) || new Date(at).toISOString().slice(0, 10) !== raw ? null : at;
}

/**
 * #3105: the inclusive length of a window, or null when it is not one the server accepts
 * (a malformed day, an end before the start, longer than ANALYTICS_MAX_RANGE_DAYS).
 */
export function rangeDays(from: string | null | undefined, to: string | null | undefined): number | null {
  const start = parseDay(from ?? null);
  const end = parseDay(to ?? null);
  if (start === null || end === null || end < start) return null;
  const days = Math.round((end - start) / DAY_MS) + 1;
  return days > ANALYTICS_MAX_RANGE_DAYS ? null : days;
}

/** #3105: the period's identity, for comparing two selections: a range or a preset. */
export const periodKey = (f: Pick<FlowFilters, "days" | "fromDate" | "toDate">) =>
  f.fromDate && f.toDate ? `${f.fromDate}~${f.toDate}` : String(f.days);

export type AnalyticsTab = "overview" | "swimlanes";

type SetSearchParams = (
  next: URLSearchParams | ((prev: URLSearchParams) => URLSearchParams),
  options?: { replace?: boolean },
) => void;

/** Where the params live: the router's search params, passed down by the board. */
export interface AnalyticsUrlSource {
  searchParams: URLSearchParams;
  setSearchParams: SetSearchParams;
}

export interface AnalyticsUrlParams {
  params: URLSearchParams;
  /** Edits a copy of the current params. Replaces the history entry: a filter change is not a page. */
  update: (edit: (next: URLSearchParams) => void) => void;
}

/** A positive integer id, or null for anything else (negative, fractional, "abc", "1e3"). */
function parseId(raw: string | null): number | null {
  if (raw === null || !/^[1-9]\d{0,9}$/.test(raw)) return null;
  return Number(raw);
}

/**
 * The filters in `params`. An unknown value falls back to its default, never an error:
 * a stale or hand-edited link still opens the page.
 */
export function parseAnalyticsFilters(params: URLSearchParams): FlowFilters {
  const days = Number(params.get(ANALYTICS_PARAM.days));
  // #3105: a valid explicit window wins over a preset; an invalid one is ignored like any bad value.
  const fromDate = params.get(ANALYTICS_PARAM.from);
  const toDate = params.get(ANALYTICS_PARAM.to);
  const custom = rangeDays(fromDate, toDate);
  // #2754: named only when set, so a selection without a parent keeps its three-key shape.
  const parentId = parseId(params.get(ANALYTICS_PARAM.parent));
  return {
    days: custom ?? ((ANALYTICS_DAY_OPTIONS as readonly number[]).includes(days) ? days : ANALYTICS_DEFAULT_DAYS),
    swimlaneId: parseId(params.get(ANALYTICS_PARAM.swimlane)),
    labelId: parseId(params.get(ANALYTICS_PARAM.label)),
    ...(parentId !== null && { parentId }),
    // #3020: named only when on, like the parent, so the default shape is unchanged.
    ...(params.get(ANALYTICS_PARAM.excludeExternal) === "1" && { excludeExternalBlocks: true }),
    // #3105: named only when set, like the parent, so a preset keeps its shape.
    ...(custom !== null && { fromDate: fromDate as string, toDate: toDate as string }),
  };
}

/** Writes `filters` into `next`, leaving a parameter out when it holds its default. */
export function writeAnalyticsFilters(next: URLSearchParams, filters: FlowFilters): void {
  // #3105: an explicit window replaces the preset in the URL; a preset clears the window.
  const custom = filters.fromDate && filters.toDate && rangeDays(filters.fromDate, filters.toDate) !== null;
  if (custom) {
    next.set(ANALYTICS_PARAM.from, filters.fromDate as string);
    next.set(ANALYTICS_PARAM.to, filters.toDate as string);
  } else {
    next.delete(ANALYTICS_PARAM.from);
    next.delete(ANALYTICS_PARAM.to);
  }
  if (custom || filters.days === ANALYTICS_DEFAULT_DAYS) next.delete(ANALYTICS_PARAM.days);
  else next.set(ANALYTICS_PARAM.days, String(filters.days));
  if (filters.swimlaneId === null) next.delete(ANALYTICS_PARAM.swimlane);
  else next.set(ANALYTICS_PARAM.swimlane, String(filters.swimlaneId));
  if (filters.labelId === null) next.delete(ANALYTICS_PARAM.label);
  else next.set(ANALYTICS_PARAM.label, String(filters.labelId));
  // #2754: absent (a caller that never names it) clears it like null.
  if (filters.parentId == null) next.delete(ANALYTICS_PARAM.parent);
  else next.set(ANALYTICS_PARAM.parent, String(filters.parentId));
  if (filters.excludeExternalBlocks) next.set(ANALYTICS_PARAM.excludeExternal, "1");
  else next.delete(ANALYTICS_PARAM.excludeExternal);
}

export function parseAnalyticsTab(params: URLSearchParams): AnalyticsTab {
  return params.get(ANALYTICS_PARAM.tab) === "swimlanes" ? "swimlanes" : "overview";
}

export function writeAnalyticsTab(next: URLSearchParams, tab: AnalyticsTab): void {
  if (tab === "overview") next.delete(ANALYTICS_PARAM.tab);
  else next.set(ANALYTICS_PARAM.tab, tab);
}

export const SWIMLANE_SORT_DEFAULT: SwimlaneSort = "slowest";

/** The sort in `a_sort`; an unknown value is the default, never an error. */
export function parseSwimlaneSort(params: URLSearchParams): SwimlaneSort {
  const raw = params.get(ANALYTICS_PARAM.sort);
  return SORT_OPTIONS.find((o) => o.value === raw)?.value ?? SWIMLANE_SORT_DEFAULT;
}

export function writeSwimlaneSort(next: URLSearchParams, sort: SwimlaneSort): void {
  if (sort === SWIMLANE_SORT_DEFAULT) next.delete(ANALYTICS_PARAM.sort);
  else next.set(ANALYTICS_PARAM.sort, sort);
}

/** The swimlane custom field id in `a_group`, or null (none, malformed, or a field the board lacks). */
export function parseSwimlaneGroup(params: URLSearchParams, fields: readonly { id: number }[]): number | null {
  const id = parseId(params.get(ANALYTICS_PARAM.group));
  return id !== null && fields.some((f) => f.id === id) ? id : null;
}

export function writeSwimlaneGroup(next: URLSearchParams, groupId: number | null): void {
  if (groupId === null) next.delete(ANALYTICS_PARAM.group);
  else next.set(ANALYTICS_PARAM.group, String(groupId));
}

/** Drops every Analytics parameter, for when the user leaves the tab. */
export function clearAnalyticsParams(next: URLSearchParams): void {
  for (const name of ANALYTICS_PARAM_NAMES) next.delete(name);
}

/**
 * Reads and edits the Analytics params. With a `source` (the board inside the router) they
 * are the URL's; without one (a unit test, a mount outside a route) the same API runs on
 * local state, so the tab never needs a router to render.
 */
export function useAnalyticsUrlParams(source?: AnalyticsUrlSource): AnalyticsUrlParams {
  const [local, setLocal]: [URLSearchParams, Dispatch<SetStateAction<URLSearchParams>>] = useState(() => new URLSearchParams());
  const setSource = source?.setSearchParams;
  const update = useCallback((edit: (next: URLSearchParams) => void) => {
    const apply = (prev: URLSearchParams) => { const next = new URLSearchParams(prev); edit(next); return next; };
    if (setSource) setSource(apply, { replace: true });
    else setLocal(apply);
  }, [setSource]);
  return { params: source ? source.searchParams : local, update };
}

/** A linked column drill (#2765): the column uid and, optionally, the card expanded in it. */
export interface DrillLink {
  column: string;
  card: string | null;
}

/** A uid-shaped value, or null: a link value is matched against loaded data, never sent anywhere. */
const UID = /^[A-Za-z0-9_-]{1,64}$/;

/** The drill in `params`, or null. A card without a column is ignored: only a column drill is linkable. */
export function parseDrillLink(params: URLSearchParams): DrillLink | null {
  const column = params.get(ANALYTICS_PARAM.drill);
  if (column === null || !UID.test(column)) return null;
  const card = params.get(ANALYTICS_PARAM.drillCard);
  return { column, card: card !== null && UID.test(card) ? card : null };
}

export function writeDrillLink(next: URLSearchParams, link: DrillLink | null): void {
  if (link === null) next.delete(ANALYTICS_PARAM.drill); else next.set(ANALYTICS_PARAM.drill, link.column);
  if (link?.card) next.set(ANALYTICS_PARAM.drillCard, link.card); else next.delete(ANALYTICS_PARAM.drillCard);
}

/**
 * The link Copy link puts on the clipboard (#2765): this page with `view=analytics` and only the
 * Analytics params, from an allowlist, so nothing else the URL carries (a card modal, a stray
 * param) is shared.
 */
export function analyticsShareUrl(params: URLSearchParams, location: { origin: string; pathname: string }): string {
  const next = new URLSearchParams({ view: "analytics" });
  for (const name of ANALYTICS_PARAM_NAMES) {
    const value = params.get(name);
    if (value !== null) next.set(name, value);
  }
  return `${location.origin}${location.pathname}?${next.toString()}`;
}
