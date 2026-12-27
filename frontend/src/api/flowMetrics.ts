import client from "./client";
import { OVERVIEW_LIST_LIMIT } from "./analyticsLimits";
import type {
  FlowAttention,
  FlowBlocked,
  FlowCumulativeDayCards,
  FlowCumulativeFlow,
  FlowCycleTime,
  FlowDwell,
  FlowForecast,
  FlowGroupBy,
  FlowOverview,
  FlowParents,
  FlowSwimlaneComparison,
  FlowThroughput,
  FlowWipAge,
} from "../types";

/**
 * Cancels a request the page no longer wants (#2776): a newer filter, a retry or leaving
 * the tab supersedes it, so it stops holding a connection and its late answer never lands.
 */
export interface RequestOptions {
  signal?: AbortSignal;
}

/** The filters every `metrics/*` endpoint accepts (#448). */
export interface FlowFilters {
  days: number;
  swimlaneId: number | null;
  labelId: number | null;
  /**
   * #2754 — only one parent's children. Optional so a caller that never filters by parent
   * need not name it. `metrics/*` and the heatmap's `analytics` both take it.
   */
  parentId?: number | null;
  /**
   * #3020 — leave blocks categorized External out of the blocked figures and of
   * Needs attention's "blocked" reason. Optional and sent only when true, so an
   * existing request is unchanged.
   */
  excludeExternalBlocks?: boolean;
  /**
   * #3105 — an explicit window, `YYYY-MM-DD` in the board's zone, inclusive. Both or neither:
   * when set, `from_date`/`to_date` are sent instead of `days`, and `days` holds its length so
   * period-labeled copy still reads it.
   */
  fromDate?: string;
  toDate?: string;
}

/** #3105: `from_date`/`to_date` for an explicit window, else `days`; never both (the server refuses both). */
export function periodParams({ days, fromDate, toDate }: Pick<FlowFilters, 'days' | 'fromDate' | 'toDate'>) {
  return fromDate && toDate ? { from_date: fromDate, to_date: toDate } : { days };
}

function flowParams({ days, swimlaneId, labelId, parentId, excludeExternalBlocks, fromDate, toDate }: FlowFilters) {
  return {
    ...periodParams({ days, fromDate, toDate }),
    ...(swimlaneId !== null && { swimlane_id: swimlaneId }),
    ...(labelId !== null && { label_id: labelId }),
    ...(parentId != null && { parent_id: parentId }),
    ...(excludeExternalBlocks && { exclude_external_blocks: true }),
  };
}

/**
 * A breakdown (#2265). Only cycle-time, throughput, wip-age and dwell take it,
 * so it is a separate argument rather than part of the shared filters.
 * `fieldId` is required with `by: "custom_field"` and refused otherwise.
 */
export interface FlowGroupingParams {
  by: FlowGroupBy;
  fieldId?: number;
}

function groupedParams(filters: FlowFilters, grouping?: FlowGroupingParams) {
  if (!grouping) return flowParams(filters);
  return {
    ...flowParams(filters),
    group_by: grouping.by,
    ...(grouping.fieldId !== undefined && { group_by_field_id: grouping.fieldId }),
  };
}

/** The parents the viewer can open (#2754): what "Break down by" > Parent groups by. */
export const getFlowParents = (boardId: number, { signal }: RequestOptions = {}) =>
  client.get<FlowParents>(`/api/v1/boards/${boardId}/metrics/parents/`, { signal }).then((r) => r.data);

export const getFlowCycleTime = (boardId: number, filters: FlowFilters, grouping?: FlowGroupingParams) =>
  client
    .get<FlowCycleTime>(`/api/v1/boards/${boardId}/metrics/cycle-time/`, {
      params: groupedParams(filters, grouping),
    })
    .then((r) => r.data);

export const getFlowThroughput = (boardId: number, filters: FlowFilters, grouping?: FlowGroupingParams) =>
  client
    .get<FlowThroughput>(`/api/v1/boards/${boardId}/metrics/throughput/`, {
      params: groupedParams(filters, grouping),
    })
    .then((r) => r.data);

export const getFlowCumulativeFlow = (boardId: number, filters: FlowFilters) =>
  client
    .get<FlowCumulativeFlow>(`/api/v1/boards/${boardId}/metrics/cumulative-flow/`, { params: flowParams(filters) })
    .then((r) => r.data);

/**
 * The cards behind one day. `limit` caps each band's list (#2779): one day names every card
 * resting in each band, finished work from any year included, and each band keeps its full
 * size in `card_uids_total`. Left out, every card is listed, as before.
 */
export const getFlowCumulativeDay = (
  boardId: number,
  filters: FlowFilters,
  date: string,
  limit?: number,
  { signal }: RequestOptions = {},
) =>
  client
    .get<FlowCumulativeDayCards>(`/api/v1/boards/${boardId}/metrics/cumulative-flow/`, {
      params: { ...flowParams(filters), date, ...(limit !== undefined && { limit }) },
      signal,
    })
    .then((r) => r.data);

export const getFlowWipAge = (boardId: number, filters: FlowFilters, grouping?: FlowGroupingParams) =>
  client
    .get<FlowWipAge>(`/api/v1/boards/${boardId}/metrics/wip-age/`, { params: groupedParams(filters, grouping) })
    .then((r) => r.data);

export const getFlowDwell = (boardId: number, filters: FlowFilters, grouping?: FlowGroupingParams) =>
  client
    .get<FlowDwell>(`/api/v1/boards/${boardId}/metrics/dwell/`, { params: groupedParams(filters, grouping) })
    .then((r) => r.data);

export const getFlowBlocked = (boardId: number, filters: FlowFilters) =>
  client
    .get<FlowBlocked>(`/api/v1/boards/${boardId}/metrics/blocked/`, { params: flowParams(filters) })
    .then((r) => r.data);

/** `limit` caps `items` in the server's order (#1358); `items_total` then says how many there are in all. */
export const getFlowAttention = (
  boardId: number,
  filters: FlowFilters,
  limit?: number,
  { signal }: RequestOptions = {},
) =>
  client
    .get<FlowAttention>(`/api/v1/boards/${boardId}/metrics/attention/`, {
      params: { ...flowParams(filters), ...(limit !== undefined && { limit }) },
      ...(signal && { signal }),
    })
    .then((r) => r.data);

/**
 * Every Overview chart from one request (#2426). The server loads the board's
 * history once for all seven sections; asking for them separately loads it
 * once per chart. `grouping` breaks down cycle time, throughput, WIP age and dwell.
 */
export const getFlowOverview = (
  boardId: number,
  filters: FlowFilters,
  grouping?: FlowGroupingParams,
  limit: number = OVERVIEW_LIST_LIMIT,
  { signal }: RequestOptions = {},
) =>
  client
    .get<FlowOverview>(`/api/v1/boards/${boardId}/metrics/overview/`, {
      params: { ...groupedParams(filters, grouping), limit },
      signal,
    })
    .then((r) => r.data);

/** The forecast's one question (#1100): when are `cards` cards finished, or how many by `byDate` (`YYYY-MM-DD`). */
export type ForecastTarget = { cards: number } | { byDate: string };

/** #1100: asked on submit only. Blocks do not change what finished, so that option is not sent. */
export const getFlowForecast = (
  boardId: number,
  { days, fromDate, toDate, swimlaneId, labelId, parentId }: FlowFilters,
  target: ForecastTarget,
  { signal }: RequestOptions = {},
) =>
  client
    .get<FlowForecast>(`/api/v1/boards/${boardId}/metrics/forecast/`, {
      params: {
        ...flowParams({ days, fromDate, toDate, swimlaneId, labelId, parentId }),
        ...("cards" in target ? { cards: target.cards } : { by_date: target.byDate }),
      },
      signal,
    })
    .then((r) => r.data);

/**
 * Swimlanes tab (#2266). Takes no swimlane filter; `groupByFieldId` is a swimlane
 * custom field ("Group lanes by").
 */
export const getFlowSwimlanes = (
  boardId: number,
  filters: Omit<FlowFilters, 'swimlaneId'>,
  groupByFieldId?: number,
  { signal }: RequestOptions = {},
) =>
  client
    .get<FlowSwimlaneComparison>(`/api/v1/boards/${boardId}/metrics/swimlanes/`, {
      params: {
        ...periodParams(filters),
        ...(filters.labelId !== null && { label_id: filters.labelId }),
        ...(filters.parentId != null && { parent_id: filters.parentId }),
        ...(filters.excludeExternalBlocks && { exclude_external_blocks: true }),
        ...(groupByFieldId !== undefined && { group_by_field_id: groupByFieldId }),
      },
      signal,
    })
    .then((r) => r.data)
