/**
 * Drop forecast (#2930): which drawn cells would refuse the dragged card,
 * computed once when a card drag starts, so the board can mark every refusing
 * cell before any hover instead of only the cell under the pointer.
 *
 * This is a prediction, not a guard. The server decides every move
 * (`boards.services.cards.enforce_column_limits`) and a refusal still raises
 * `MoveBlockedToast`. So a missing input fails open to nothing: no card, an
 * unknown card id or no cells give an empty forecast and the board shows no
 * ambient state. Failing closed would paint every cell as refusing a move the
 * server may well accept.
 *
 * `allow_card_creation` is not a drop constraint (it only gates creating a
 * card in the cell), so it never enters this map: only `placementVerdict`
 * decides, exactly as the hover verdict always has.
 */
import { placementVerdict, trippedLimitLabel, type LimitFlags, type TrippedLimit } from "./placementLimits";
import { isOwnMoveBack } from "./ownMoves";
import type { Card, Column, CustomFieldDefinition, CustomFieldSet, Swimlane } from "../types";

/** Strictest refusal per drawn cell, keyed by `forecastKey(columnId, laneId)`. Cells that accept are absent. */
export type DropForecast = ReadonlyMap<string, TrippedLimit>;

/**
 * The one idle value: every cell gets `undefined` from it, and its identity
 * never changes, so memoized rows and cells do not re-render between drags.
 */
export const EMPTY_DROP_FORECAST: DropForecast = new Map();

export function forecastKey(columnId: number, laneId: number): string {
  return `${columnId}:${laneId}`;
}

export interface ForecastBoard extends LimitFlags {
  columns: Column[];
  cards: Card[];
  custom_field_definitions: CustomFieldDefinition[];
  custom_field_sets?: CustomFieldSet[];
}

/**
 * The verdict for every drawn cell (`columns` x `lanes`: the caller passes only
 * the columns that are neither hidden nor collapsed and the lanes that are
 * rendered and not collapsed, so the marks and the announced count match what
 * is on screen). The card's own cell is never in the map. A gated stage is one
 * cell across its sub-columns. Only the strictest limit is kept: the cell shows
 * one chip, and `placementVerdict` sorts hard first, so `[0]` decides whether
 * anyone can override.
 */
export function computeDropForecast(board: ForecastBoard, cardId: number | null | undefined, columns: readonly Column[], lanes: readonly Swimlane[]): DropForecast {
  if (cardId == null) return EMPTY_DROP_FORECAST;
  const card = board.cards.find((c) => c.id === cardId);
  if (!card) return EMPTY_DROP_FORECAST;
  const entry = { customFieldDefinitions: board.custom_field_definitions, customFieldSets: board.custom_field_sets };
  const out = new Map<string, TrippedLimit>();
  for (const column of columns) {
    for (const lane of lanes) {
      if (column.id === card.column && lane.id === card.swimlane) continue;
      // #3651: the server refuses no limit to a person taking back their own last move.
      if (isOwnMoveBack(card, column.id, lane.id, board.class_of_service_field)) continue;
      const strictest = placementVerdict({ flags: board, columns: board.columns, cards: board.cards, card, column, lane, entry })[0];
      if (strictest) out.set(forecastKey(column.id, lane.id), strictest);
    }
  }
  return out.size === 0 ? EMPTY_DROP_FORECAST : out;
}

export interface ForecastSummary {
  /** Columns whose every drawn cell (the origin aside) refuses. */
  columns: number;
  /** Lanes whose every drawn cell (the origin aside) refuses, with at least one not already in a counted column. */
  lanes: number;
  /** Refusing cells in neither a counted column nor a counted lane. */
  cells: number;
  /** Every refusing cell. */
  refusedCellCount: number;
}

/**
 * Counts for the pickup announcement. A lane's WIP limit refuses a whole row,
 * so "2 columns" alone would be wrong there: a column counts when every drawn
 * cell in it refuses, a lane likewise, and what is left over is counted as
 * cells. The origin cell is never a drop target, so it neither counts nor
 * keeps its column or lane from counting.
 */
export function summarizeForecast(
  forecast: DropForecast,
  columns: readonly Pick<Column, "id">[],
  lanes: readonly Pick<Swimlane, "id">[],
  origin: { column: number; swimlane: number } | null,
): ForecastSummary {
  const isOrigin = (c: number, l: number) => origin !== null && origin.column === c && origin.swimlane === l;
  const refused = (c: number, l: number) => forecast.has(forecastKey(c, l));
  // A lane is "full" when it has a refused cell and every drawn cell in it
  // (the origin aside) refuses. Computed first so a column with a single
  // non-origin cell (the card's own column on a two-lane board) is not
  // double counted as a column when that cell is just a refusing lane.
  const rawFullLane = (lane: number) => {
    let any = false;
    for (const col of columns) {
      if (isOrigin(col.id, lane)) continue;
      if (!refused(col.id, lane)) return false;
      any = true;
    }
    return any;
  };
  const rawFullLanes = new Set(lanes.filter((l) => rawFullLane(l.id)).map((l) => l.id));
  const fullColumns = new Set<number>();
  for (const col of columns) {
    let any = false;
    let all = true;
    let drawn = 0;
    let outsideFullLane = false;
    for (const lane of lanes) {
      if (isOrigin(col.id, lane.id)) continue;
      drawn += 1;
      if (refused(col.id, lane.id)) {
        any = true;
        if (!rawFullLanes.has(lane.id)) outsideFullLane = true;
      } else all = false;
    }
    if (!(any && all)) continue;
    // Only a multi-lane board has a lane to blame. On one lane a refusing
    // column is a column: a lane that is full there is just every column
    // refusing, and the sentence must name columns, never the lone lane.
    if (lanes.length > 1 && drawn <= 1 && !outsideFullLane) continue;
    fullColumns.add(col.id);
  }
  const fullLanes = new Set<number>();
  for (const lane of lanes) {
    let anyUncovered = false;
    let all = true;
    for (const col of columns) {
      if (isOrigin(col.id, lane.id)) continue;
      if (!refused(col.id, lane.id)) all = false;
      else if (!fullColumns.has(col.id)) anyUncovered = true;
    }
    if (anyUncovered && all) fullLanes.add(lane.id);
  }
  let cells = 0;
  let refusedCellCount = 0;
  for (const col of columns) {
    for (const lane of lanes) {
      if (!refused(col.id, lane.id)) continue;
      refusedCellCount += 1;
      if (!fullColumns.has(col.id) && !fullLanes.has(lane.id)) cells += 1;
    }
  }
  return { columns: fullColumns.size, lanes: fullLanes.size, cells, refusedCellCount };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * The clause the keyboard pickup announcement appends, or "" when nothing
 * refuses (never "0 columns"). Any leftover cell switches the whole count to
 * cells, so the sentence never mixes units. " You can override." only when
 * the viewer can override and every refusal is a block (a hard limit has no
 * override; `placementVerdict` puts hard first, so the stored `[0]` says it).
 */
export function forecastPickupClause(summary: ForecastSummary, forecast: DropForecast, viewerCanOverride: boolean): string {
  if (summary.refusedCellCount === 0) return "";
  let subject: string;
  if (summary.cells > 0) {
    subject = plural(summary.refusedCellCount, "cell", "cells");
  } else {
    const parts = [
      summary.columns > 0 ? plural(summary.columns, "column", "columns") : "",
      summary.lanes > 0 ? plural(summary.lanes, "swimlane", "swimlanes") : "",
    ].filter(Boolean);
    subject = parts.join(" and ");
  }
  const allBlock = [...forecast.values()].every((t) => t.mode === "block");
  // #3174: the announcement names every unmet field. One refusing column names itself ("Review will refuse
  // it: needs Design link."); otherwise the count stays the subject and the fields follow.
  const fields = forecastUnmetFields(forecast);
  const refusing = [...new Set([...forecast.values()].map((t) => t.name))];
  const onlyColumn = summary.columns === 1 && summary.lanes === 0 && summary.cells === 0 && refusing.length === 1;
  const reason = fields.length === 0
    ? ` ${subject} will refuse it.`
    : onlyColumn
    ? ` ${refusing[0]} will refuse it: needs ${fields.join(", ")}.`
    : ` ${subject} will refuse it. Unmet: ${fields.join(", ")}.`;
  return `${reason}${viewerCanOverride && allBlock ? " You can override." : ""}`;
}

/** `Card 'T' picked up.` plus the forecast clause. */
export function cardPickupSentence(title: string, clause: string): string {
  return `Card '${title}' picked up.${clause}`;
}

/** Longest field name the chip names; a longer one reads as the count, which always fits (#3174). */
const CHIP_FIELD_MAX = 24;

/**
 * The ambient chip (#2930, wording #3174): short, so it fits a narrow cell. WIP and weight stay numbers only
 * (`WIP 5/5`, `Weight 9/8`); the hover label names the column or lane. An entry refusal names the field when
 * exactly one requirement is unmet and the name fits: "Will refuse: needs Design link", or "Will refuse unless
 * overridden: needs Design link" for a block rule this person may override. Otherwise the count: "Will refuse:
 * 2 unmet" / "2 unmet, can override". The accessible name and tooltip (`forecastFullLabel`) always list every field.
 * The mode mark (blocked for hard, warning otherwise) is drawn by the caller as a `LimitMark` SVG (#2932).
 * `canOverride` is required (#3174): it is the viewer's own right for the card in hand
 * (`canOverride(overrideEligibility(...))`), so a surface cannot forget it and tell a Member who may not
 * override that they can.
 */
export function forecastChipLabel(t: TrippedLimit, canOverride: boolean): string {
  if (t.kind === "entry") {
    const fields = t.fields ?? [];
    if (t.current === 1 && fields.length === 1 && fields[0].length <= CHIP_FIELD_MAX) return `${moveRefusalVerdict(t, canOverride)}: needs ${fields[0]}`;
    return t.mode !== "hard" && canOverride ? `${t.current} unmet, can override` : `Will refuse: ${t.current} unmet`;
  }
  // #1103: the class names the limit; a long one gives way to the numbers, which always fit.
  if (t.scope === "class") return `${(t.className ?? "").length <= CHIP_FIELD_MAX ? t.className : "Class"} ${t.current}/${t.limit}`;
  if (t.kind === "wip") return `WIP ${t.current}/${t.limit}`;
  return `Weight ${t.current + t.cardWeight}/${t.limit}`;
}

/**
 * The verdict a refused Move target carries (#2946, #2956, wording #3174): the one wording the drag chip, the
 * context menu, the summary Move form and the card detail Move popover share. Hard limits refuse outright; a
 * block rule reads "unless overridden" only when this person may override it.
 */
export function moveRefusalVerdict(t: TrippedLimit, canOverride: boolean): string {
  return t.mode === "hard" || !canOverride ? "Will refuse" : "Will refuse unless overridden";
}

/**
 * The full sentence for a refusal (#3174), the accessible name and tooltip of every chip and Move target:
 * the verdict, then every unmet field ("Will refuse: needs Design link, Estimate · Review"), or the limit.
 */
export function forecastFullLabel(t: TrippedLimit, canOverride: boolean): string {
  const verdict = moveRefusalVerdict(t, canOverride);
  if (t.kind === "entry" && (t.fields?.length ?? 0) > 0) return `${verdict}: needs ${t.fields!.join(", ")} · ${t.name}`;
  return `${verdict}: ${trippedLimitLabel(t)}`;
}

/** Every unmet field named across the forecast's entry refusals, once each, in first-seen order (#3174). */
export function forecastUnmetFields(forecast: DropForecast): string[] {
  const out: string[] = [];
  for (const t of forecast.values()) {
    if (t.kind !== "entry") continue;
    for (const f of t.fields ?? []) if (!out.includes(f)) out.push(f);
  }
  return out;
}

/** The columns and lanes the grid draws with cells (#2905's drawn rule): not hidden, not collapsed. */
export function drawnForecastAxes(
  columns: readonly Column[],
  lanes: readonly Swimlane[],
  drawn: { hiddenColumnIds: ReadonlySet<number>; collapsedColumnIds: ReadonlySet<number>; collapsedLaneIds: ReadonlySet<number> },
): { columns: Column[]; lanes: Swimlane[] } {
  return {
    columns: columns.filter((c) => !drawn.hiddenColumnIds.has(c.id) && !drawn.collapsedColumnIds.has(c.id)),
    lanes: lanes.filter((l) => !drawn.collapsedLaneIds.has(l.id)),
  };
}

/**
 * The columns the phone Move submenu should mark as refusing (#2946): the drop forecast for this one card
 * within its own swimlane (a Move keeps the lane), by column id. The same `computeDropForecast` the drag
 * uses, so there is one copy of the rule. An unknown card or lane gives an empty map and nothing is marked;
 * the server still decides.
 */
export function moveRefusalsFor(board: ForecastBoard & { swimlanes: Swimlane[] }, card: Pick<Card, "id" | "swimlane">): ReadonlyMap<number, TrippedLimit> {
  const lane = board.swimlanes.find((l) => l.id === card.swimlane);
  if (!lane) return EMPTY_MOVE_REFUSALS;
  const forecast = computeDropForecast(board, card.id, board.columns, [lane]);
  if (forecast.size === 0) return EMPTY_MOVE_REFUSALS;
  const out = new Map<number, TrippedLimit>();
  for (const column of board.columns) {
    const t = forecast.get(forecastKey(column.id, lane.id));
    if (t) out.set(column.id, t);
  }
  return out;
}

const EMPTY_MOVE_REFUSALS: ReadonlyMap<number, TrippedLimit> = new Map();

/** The over id when it is this cell or one of its sub-columns, else null: a stable primitive per cell (#2945). */
export function cellOverId(overId: string | null, columnId: number, laneId: number): string | null {
  if (overId == null) return null;
  const id = `cell:${columnId}:${laneId}`;
  return overId === id || overId.startsWith(`${id}:`) ? overId : null;
}
