import { movementWording, type MovementLike } from "./movementText";
import type { Card, Column, CustomFieldDefinition, SubColumn, Swimlane } from "../types";
import { activityActorName } from "../types";
import type { ToastInput } from "./toastQueue";
import { MOVE_BACK_OFFER_MS } from "./ownMoves";
import { ownResolution } from "./choiceResolution";

/**
 * Gated stages (#1102) and tracks (#1920/#1921): pure derivations shared by
 * the grid, the phone board, the card face, the peek sheet and the keyboard
 * move path. The server owns the rules; these only read what it sends.
 *
 * - A stage with K+1 sub-columns has K implicit gates. A card's
 *   `gates_passed` is the index of its sub-column.
 * - A sub-column renders its cell's cards in `position` order: `position`
 *   stays scoped to the (column, lane) cell, never to the sub-column.
 * - Track state is derived client-side from the card's dimension value, the
 *   field's `choice_resolutions` and the lane's not-applicable marks. An
 *   unset or unmapped value is `open`. A lane mark overrides the card's own
 *   value (which the server keeps).
 */

/** A column's sub-columns when it is a gated stage, else `[]` (0 or >= 2, never 1). */
export function stageSubColumns(column: Pick<Column, "sub_columns"> | null | undefined): SubColumn[] {
  const subs = column?.sub_columns ?? [];
  return subs.length >= 2 ? [...subs].sort((a, b) => a.position - b.position) : [];
}

export function isGatedStage(column: Pick<Column, "sub_columns"> | null | undefined): boolean {
  return stageSubColumns(column).length >= 2;
}

/**
 * The sub-column index a card renders in. Clamped so a stale card copy (a
 * remap frame not yet applied) never vanishes from the grid.
 */
export function cardSubColumnIndex(card: Pick<Card, "gates_passed">, column: Pick<Column, "sub_columns">): number {
  const n = stageSubColumns(column).length;
  if (n === 0) return 0;
  const g = card.gates_passed ?? 0;
  return Math.max(0, Math.min(n - 1, g));
}

/** True when a move left a card in its own stage but on a different step (#3201: using sub-columns retires their tip). */
export function movedBetweenSteps(
  before: ReadonlyArray<Pick<Card, "id" | "column" | "gates_passed">>,
  done: ReadonlyArray<Pick<Card, "id">>,
  column: Pick<Column, "id" | "sub_columns">,
  gatesPassed?: number,
): boolean {
  if (stageSubColumns(column).length === 0) return false;
  // No step given on a same-column move: the server keeps the card's step, so a reorder or lane change is not a step move.
  if (gatesPassed === undefined) return false;
  return before.some((b) => b.column === column.id && done.some((d) => d.id === b.id) && cardSubColumnIndex(b, column) !== gatesPassed);
}

/** A cell's cards split per sub-column, each in `position` order. */
export function splitCellBySubColumn<T extends Pick<Card, "gates_passed" | "position">>(
  cards: T[],
  column: Pick<Column, "sub_columns">,
): T[][] {
  const n = stageSubColumns(column).length;
  if (n === 0) return [[...cards].sort((a, b) => a.position - b.position)];
  const out: T[][] = Array.from({ length: n }, () => []);
  for (const c of cards) out[cardSubColumnIndex(c, column)].push(c);
  return out.map((list) => list.sort((a, b) => a.position - b.position));
}

/** Whether moving `card` to sub-column `gatesPassed` of `column` sends it back within its own column, which reopens steps (#1102). */
export function movesBackWithinColumn(
  card: Pick<Card, "column" | "gates_passed">,
  column: Pick<Column, "id" | "sub_columns"> | undefined,
  gatesPassed: number | undefined,
): boolean {
  if (!column || gatesPassed === undefined || column.id !== card.column) return false;
  return gatesPassed < cardSubColumnIndex(card, column);
}

/** Gates still open on a card in this stage: the sub-columns after its own. */
export function gatesOpen(card: Pick<Card, "gates_passed">, column: Pick<Column, "sub_columns">): number {
  const n = stageSubColumns(column).length;
  if (n === 0) return 0;
  return n - 1 - cardSubColumnIndex(card, column);
}

/**
 * Warn-and-record only (#1102 phase 1): leaving a gated stage for another
 * column with gates open is allowed, recorded by the server
 * (`from_gates_open`), and named here so the mover knows. Never blocks.
 * Returns null when there is nothing to warn about.
 */
export function leftWithGatesOpenWarning(
  card: Pick<Card, "gates_passed" | "column">,
  fromColumn: Pick<Column, "id" | "name" | "sub_columns"> | undefined,
  toColumnId: number,
): string | null {
  if (!fromColumn || fromColumn.id !== card.column || toColumnId === fromColumn.id) return null;
  const open = gatesOpen(card, fromColumn);
  if (open <= 0) return null;
  // User-facing words are sub-columns; "gate" is internal (frontend/CLAUDE.md § Gated stages and tracks).
  const subs = stageSubColumns(fromColumn);
  const here = subs[cardSubColumnIndex(card, fromColumn)]?.name ?? "";
  return `Left ${fromColumn.name} in ${here}, before ${subs[subs.length - 1].name}`;
}

/**
 * The leave warning for a move of one or more cards to `toColumnId`, from
 * their pre-move copies. One card names its stage and sub-columns; several
 * are counted. Null when no card left a split stage early.
 */
export function leaveWarningForMove(
  cards: Pick<Card, "gates_passed" | "column">[],
  columns: Pick<Column, "id" | "name" | "sub_columns">[],
  toColumnId: number,
): string | null {
  const warnings = cards
    .map((c) => leftWithGatesOpenWarning(c, columns.find((col) => col.id === c.column), toColumnId))
    .filter((w): w is string => w !== null);
  if (warnings.length === 0) return null;
  if (warnings.length === 1) return warnings[0];
  return `${warnings.length} cards left a column before its last sub-column`;
}

/**
 * The one place every Move surface raises the leave warning (drag, card menu,
 * bulk toolbar, peek, card detail, the forced move): a `warning` toast after
 * the move succeeded, announced by the toast region's polite live region.
 * Warn and record only (#1102 phase 1): it never blocks or confirms a move.
 * When one card was moved and it left early, `moveBack` adds a Move back action
 * (#3084), given that card's pre-move copy. It replaces or dismisses the
 * toast itself (`LEAVE_WARNING_KEY`).
 */
export function notifyLeaveWarning<T extends Pick<Card, "gates_passed" | "column">>(
  notify: (input: ToastInput) => number,
  cards: T[],
  columns: Pick<Column, "id" | "name" | "sub_columns">[],
  toColumnId: number,
  moveBack?: (card: T, toColumnId: number) => Promise<unknown>,
): void {
  const title = leaveWarningForMove(cards, columns, toColumnId);
  if (!title) return;
  const left = cards.filter((c) => leftWithGatesOpenWarning(c, columns.find((col) => col.id === c.column), toColumnId) !== null);
  const base = { key: LEAVE_WARNING_KEY, variant: "warning" as const, title, testId: "gates-open-warning" };
  // Only for a one-card move: the title names no card, so in a bulk move it could not say which goes back.
  if (moveBack && cards.length === 1 && left.length === 1) {
    // `undo` gives the 12 s life and the 5 s guard: the toast holds the only one-click way back.
    // `maxAgeMs` (#3651): the server takes a move back only for a few minutes, and hover or a hidden tab pauses the 12 s.
    notify({ ...base, maxAgeMs: MOVE_BACK_OFFER_MS, action: { label: "Move back", pendingLabel: "Moving back…", undo: true, onAction: () => moveBack(left[0], toColumnId) } });
  } else {
    notify({ ...base, durationMs: 6000 });
  }
}

export const LEAVE_WARNING_KEY = "gates-open-warning";

/** One stop on the keyboard move path (#2327): a column, or a sub-column of a gated stage. */
export interface MoveStop {
  columnId: number;
  /** Sub-column index; undefined on a plain column. */
  gatesPassed?: number;
  label: string;
}

/** Every stop in board order: plain columns once, gated stages once per sub-column. */
export function moveStops(columns: Column[]): MoveStop[] {
  const out: MoveStop[] = [];
  for (const col of [...columns].sort((a, b) => a.position - b.position)) {
    const subs = stageSubColumns(col);
    if (subs.length === 0) {
      out.push({ columnId: col.id, label: col.name });
    } else {
      subs.forEach((s, i) => out.push({ columnId: col.id, gatesPassed: i, label: `${col.name}: ${s.name}` }));
    }
  }
  return out;
}

/**
 * Identifies a stop across board updates (#3471). A sub-column is keyed by its id, not its index, so removing an
 * earlier one never turns the pick into its neighbor.
 */
export function moveStopKey(columns: Column[], stop: Pick<MoveStop, "columnId" | "gatesPassed">): string {
  if (stop.gatesPassed === undefined) return String(stop.columnId);
  const col = columns.find((c) => c.id === stop.columnId);
  return `${stop.columnId}:${stageSubColumns(col)[stop.gatesPassed]?.id}`;
}

/** The index of the card's own stop in `moveStops(columns)`, or -1. */
export function currentStopIndex(card: Pick<Card, "column" | "gates_passed">, columns: Column[], stops = moveStops(columns)): number {
  const col = columns.find((c) => c.id === card.column);
  if (!col) return -1;
  const g = isGatedStage(col) ? cardSubColumnIndex(card, col) : undefined;
  return stops.findIndex((s) => s.columnId === col.id && s.gatesPassed === g);
}

/** UI state of one track on a card. UI copy says "done"; the API enum says `satisfied`. */
export type TrackState = "done" | "open" | "not_applicable";

export interface CardTrackState {
  /** The dimension field id. */
  id: number;
  name: string;
  state: TrackState;
  /** True when the state comes from the lane's not-applicable mark, not the card. */
  fromLane: boolean;
  /** An open check with no value and no swimlane rule (#2974). Drawn differently; `state` stays "open" so
   *  filters, counts and attention treat it as open. Present only when true. */
  notSet?: boolean;
}

/** Per-card track states for the card's stage, in the stage's track order. */
export function getTrackStates(
  card: Pick<Card, "custom_field_values">,
  column: Pick<Column, "tracks"> | null | undefined,
  swimlane: Pick<Swimlane, "not_applicable_field_ids"> | null | undefined,
  definitions: CustomFieldDefinition[] | undefined,
): CardTrackState[] {
  const tracks = [...(column?.tracks ?? [])].sort((a, b) => a.position - b.position);
  if (tracks.length === 0) return [];
  const laneNa = new Set(swimlane?.not_applicable_field_ids ?? []);
  return tracks.map((t) => {
    // A field can be a track on several stages, but a rename reaches only the
    // definitions (custom_field.updated), so the live definition's name wins
    // over the column's copy.
    const def = definitions?.find((d) => d.id === t.field_id);
    const name = def?.name ?? t.name;
    if (laneNa.has(t.field_id)) return { id: t.field_id, name, state: "not_applicable" as const, fromLane: true };
    const value = card.custom_field_values.find((v) => v.field_definition === t.field_id)?.value ?? "";
    const resolution = value ? ownResolution(def?.choice_resolutions, value) ?? "open" : "open";
    const state: TrackState = resolution === "satisfied" ? "done" : resolution === "not_applicable" ? "not_applicable" : "open";
    return { id: t.field_id, name, state, fromLane: false, ...(value ? {} : { notSet: true }) };
  });
}

/** "done", "open", "not applicable": the words for a track state (phone chips, screen readers). */
export function trackStateLabel(state: TrackState): string {
  return state === "done" ? "done" : state === "open" ? "open" : "not applicable";
}

/** The words for one check's state on a card: "not set" for an open check with no value, else {@link trackStateLabel}. */
export function checkStateLabel(check: { state: TrackState; notSet?: boolean }): string {
  return check.notSet ? "not set" : trackStateLabel(check.state);
}

/** Dimension fields never appear in generic custom-field lists or card pins (#1921). */
export function isDimensionField(def: Pick<CustomFieldDefinition, "is_dimension">): boolean {
  return def.is_dimension === true;
}

/**
 * True when a field present in both lists was turned into a dimension or back (#2830). The server then
 * changes data on the cards (turn-off hides plans, turn-on brings them back and starts sending
 * `dimension_states`) with no frame per card, so the board must be re-read. A new or deleted field is not a flip.
 */
export function dimensionFlagChanged(
  prev: Pick<CustomFieldDefinition, "id" | "is_dimension">[],
  next: Pick<CustomFieldDefinition, "id" | "is_dimension">[],
): boolean {
  const was = new Map(prev.map((d) => [d.id, isDimensionField(d)]));
  return next.some((d) => was.has(d.id) && was.get(d.id) !== isDimensionField(d));
}

/**
 * A field pinned as a value chip: `show_on_card` and not a dimension. A pinned
 * dimension is a state chip from its own pool (#1922), so every consumer of
 * "the board's pinned fields" (key facts, the view menu's "On the card" list,
 * the default filter set) reads this, never bare `show_on_card`.
 */
export function isPinnedValueField(def: Pick<CustomFieldDefinition, "is_dimension" | "show_on_card">): boolean {
  return def.show_on_card && !isDimensionField(def);
}

/**
 * Index of the sub-column whose cards are waiting, or null when none is (#3493): the last one, unless the column
 * counts it as work. Browser twin of `wait_sub_column_index` in backend/boards/sub_column_split.py. An absent flag
 * (an older server) reads as waiting. Analytics never calls it: those components use the server's `is_wait`.
 */
export function waitSubColumnIndex(column: Pick<Column, "sub_columns" | "last_sub_column_is_work">): number | null {
  const n = stageSubColumns(column).length;
  return n < 2 || column.last_sub_column_is_work ? null : n - 1;
}

/**
 * Per-sub-column counts for a split stage's header summary (#2386): "Doing" working, "Ready" waiting.
 * Which one waits, if any, is `waitSubColumnIndex`'s answer.
 */
export function subColumnCounts(column: Column, cards: Pick<Card, "column" | "gates_passed">[]): { name: string; count: number; state: "working" | "waiting" }[] {
  const subs = stageSubColumns(column);
  if (subs.length === 0) return [];
  const counts = subs.map(() => 0);
  for (const c of cards) if (c.column === column.id) counts[cardSubColumnIndex(c, column)] += 1;
  const waits = waitSubColumnIndex(column);
  return subs.map((s, i) => ({ name: s.name, count: counts[i], state: i === waits ? "waiting" : "working" }));
}

/** Names of the sub-columns either side of the card's own, for the Move to… steps (#2327). */
export function subColumnNeighbors(card: Pick<Card, "column" | "gates_passed">, columns: Column[]): { previous: string | null; next: string | null } | null {
  const col = columns.find((c) => c.id === card.column);
  const subs = stageSubColumns(col);
  if (!col || subs.length === 0) return null;
  const i = cardSubColumnIndex(card, col);
  return { previous: subs[i - 1]?.name ?? null, next: subs[i + 1]?.name ?? null };
}

/**
 * The sub-column note on a column-move history row (#1102): "left 2
 * sub-columns early" when the card left a split stage before its last
 * sub-column, "entered at sub-column 2" when it arrived past the first.
 * Recorded, never enforced. Null for none. The row carries only counts, not
 * the sub-column names (those may since have been renamed).
 */
export function movementGateNote(
  m: { from_gates_open?: number | null; to_gates_passed?: number | null; to_column?: number | null },
  columns: ReadonlyArray<{ id?: number; sub_columns?: ReadonlyArray<{ name: string }> }> = [],
): string | null {
  const parts: string[] = [];
  const open = m.from_gates_open ?? 0;
  if (open > 0) parts.push(`left ${open} ${open === 1 ? "sub-column" : "sub-columns"} early`);
  const passed = m.to_gates_passed ?? 0;
  if (passed > 0) {
    // The row stores a position, not a name (#3674): the name is read from the
    // column as it is now, and the number stands in when that is not known.
    const name = columns.find((c) => c.id !== undefined && c.id === m.to_column)?.sub_columns?.[passed]?.name;
    parts.push(`entered at ${name || `sub-column ${passed + 1}`}`);
  }
  return parts.length > 0 ? parts.join(", ") : null;
}

/**
 * The activity drawer row for a `card.moved` frame. A move inside a split
 * stage and a reorder carry no `movement` (docs/api/websocket-events-cards.md), so the
 * sub-column comes from `gate_transitions` (the last one is where the card
 * landed; `actor` is a username). Never a blank detail.
 */
export function cardMovedActivity(d: Record<string, unknown>): { actor: string; headline: string; subject?: string; detail: string } {
  const card = d.card as { title?: string; gate_transitions?: unknown } | undefined;
  // The payload's movement is a CardMovementSerializer row, whose actor is
  // `moved_by`; this read `movement.user`, which it never has, so every live
  // column move was credited to "Someone" (#2596).
  const movement = d.movement as (MovementLike & { moved_by?: { display_name?: string; username?: string } | null }) | undefined;
  type Transition = { actor?: string | null; sub_column_name?: string | null; kind?: string };
  const transitions = (d.gate_transitions ?? card?.gate_transitions) as Transition[] | undefined;
  const last = Array.isArray(transitions) && transitions.length > 0 ? transitions[transitions.length - 1] : undefined;
  const sub = movement ? undefined : last?.sub_column_name ?? undefined;
  const back = last?.kind === "reopen";
  const title = card?.title ?? "a card";
  return {
    actor: movement?.moved_by ? activityActorName(movement.moved_by) : last?.actor || "Someone",
    headline: sub ? `moved ${title} ${back ? "back " : ""}to ${sub}` : `moved ${title}`,
    subject: card?.title,
    detail: movement
      ? movementWording(movement).text
      : sub ? `${back ? "Back to" : "On to"} ${sub}` : "Reordered within its cell",
  };
}
