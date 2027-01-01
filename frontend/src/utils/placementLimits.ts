/**
 * Client-side mirror of the server's placement-limit rules (#1150), for the
 * surfaces that must say what a drop would do before the request is sent (the
 * drop ring, the keyboard-move live region) and for naming every tripped limit
 * after a refusal (the server's 409 body names only the strictest one).
 *
 * The server stays authoritative: `boards.services.cards.enforce_column_limits`
 * decides, and these helpers only predict. Keep the two in step:
 *
 * - a column limit applies only when the card enters a different column;
 * - a swimlane limit applies only when the move adds to the swimlane's counted
 *   total: the target column counts for the swimlane, and the card does not
 *   already count there (another swimlane, an uncounted column of this one,
 *   or a create/restore). A move between two counted columns never trips it;
 * - modes: a swimlane with `limit_enforcement` null inherits the board flags,
 *   exactly as a column does; weight has no hard mode;
 * - a class limit (#1103) applies only when the card enters a different column,
 *   follows the column WIP mode, and applies as well as the column's WIP limit;
 * - strictest first: hard before block, then column, swimlane, class, then WIP
 *   before weight.
 */
import { entryMode, isForwardMove, unmetRequirements, type EntryContext } from "./entryRequirements";
import type { Card, Column, Swimlane } from "../types";
import { activeWipLimit } from "./wipLimit";
import { countedWeight, sumWeight } from "./weight";
import { activeClassLimits, cardClass } from "./classLimits";

export interface LimitFlags {
  enforce_wip_limits: boolean;
  enforce_wip_hard: boolean;
  enforce_weight_limits: boolean;
  /** #1923: wording only; absent reads as off. Never widens a limit mode. */
  allow_assignee_override?: boolean;
  /**
   * #2894: weight limits switched to card counts. With `enforce_weight_limits`
   * off it also turns off the weight limit of a lane that chose its own mode;
   * absent reads as off (the pre-#2894 behavior).
   */
  weight_limits_suspended?: boolean;
  /** #1103: the board's class of service field; absent or null means no class limit applies. */
  class_of_service_field?: number | null;
}

export type LimitMode = "hard" | "block";

interface Modes {
  wip: LimitMode | null;
  weight: LimitMode | null;
}

export function columnLimitModes(flags: LimitFlags): Modes {
  return {
    wip: flags.enforce_wip_hard ? "hard" : flags.enforce_wip_limits ? "block" : null,
    weight: flags.enforce_weight_limits ? "block" : null,
  };
}

/**
 * #2894: mirrors `Board.save`: a write that turns `enforce_weight_limits` on
 * over a switch to card counts ends the switch and turns the Weight card
 * section back on in the same write, so the limits it enforces are visible.
 */
export function endsWeightLimitsSwitch(flags: LimitFlags, patch: { enforce_weight_limits?: unknown }): boolean {
  return patch.enforce_weight_limits === true && flags.weight_limits_suspended === true;
}

/** #2894: mirrors `services/cards.py::_weight_limits_suspended`. */
export function weightLimitsSuspended(flags: LimitFlags): boolean {
  return flags.weight_limits_suspended === true && !flags.enforce_weight_limits;
}

export function swimlaneLimitModes(flags: LimitFlags, lane: Swimlane): Modes {
  // A lane's own choice sets its WIP mode; its weight limit is off while the
  // board's weight limits are switched to card counts (#2894).
  const weight: LimitMode | null = weightLimitsSuspended(flags) ? null : "block";
  if (lane.limit_enforcement === "hard") return { wip: "hard", weight };
  if (lane.limit_enforcement === "block") return { wip: "block", weight };
  return columnLimitModes(flags);
}

/** Whether cards in `column` count toward `lane`'s limits. */
export function laneCountsColumn(lane: Swimlane, column: Pick<Column, "id" | "is_done">): boolean {
  const ids = lane.limit_column_ids ?? null;
  return ids === null ? !column.is_done : ids.includes(column.id);
}

/** Ids of the columns that count toward `lane`'s limits. */
export function laneCountedColumnIds(lane: Swimlane, columns: Column[]): Set<number> {
  return new Set(columns.filter((c) => laneCountsColumn(lane, c)).map((c) => c.id));
}

export interface LaneUsage {
  count: number;
  weight: number;
}

/** Active cards (and their weight) in `lane`'s counted columns, excluding `excludeCardId`. */
export function laneUsage(lane: Swimlane, columns: Column[], cards: Card[], excludeCardId?: number): LaneUsage {
  const counted = laneCountedColumnIds(lane, columns);
  let count = 0;
  let weight = 0;
  for (const c of cards) {
    if (c.swimlane !== lane.id || c.archived_at || c.id === excludeCardId || !counted.has(c.column)) continue;
    count += 1;
    weight += countedWeight(c.weight);
  }
  return { count, weight };
}

export type LaneLimitState = "under" | "at" | "overWip" | "overWeight";

/** The row header's state and the metric that decided it (ux-review on #1150). */
export interface LaneLimitReading {
  state: LaneLimitState;
  metric: "wip" | "weight";
}

/**
 * The row header's single state, worst offender first (Over WIP > Over weight
 * > At > Under), mirroring the column header (#973), and the metric that
 * produced it, so the line never names one metric while the other tripped.
 * WIP leads when both are equally placed. Null when the lane has no limit.
 */
export function laneLimitState(lane: Swimlane, usage: LaneUsage): LaneLimitReading | null {
  const wip = activeWipLimit(lane.wip_limit);
  const weight = lane.weight_limit ?? null;
  if (wip === null && weight === null) return null;
  if (wip !== null && usage.count > wip) return { state: "overWip", metric: "wip" };
  if (weight !== null && usage.weight > weight) return { state: "overWeight", metric: "weight" };
  if (wip !== null && usage.count === wip) return { state: "at", metric: "wip" };
  if (weight !== null && usage.weight === weight) return { state: "at", metric: "weight" };
  return { state: "under", metric: wip !== null ? "wip" : "weight" };
}

export interface TrippedLimit {
  /** `class` (#1103): the target column's limit for the card's class; `name` is the column, `className` the class. */
  scope: "column" | "swimlane" | "class";
  /** `entry` (#2656): the target column's entry requirements the card does not meet. */
  kind: "wip" | "weight" | "entry";
  mode: LimitMode;
  name: string;
  /** Cards (wip) or weight (weight) already counted, the moved card excluded; for `entry`, the unmet count. */
  current: number;
  /** For `entry`, the column's requirement count. */
  limit: number;
  cardWeight: number;
  /** For `entry` (#3174): the unmet requirements' field (or field set) names, in requirement order, so the
   *  forecast can name what is missing. Absent from an older caller: the wording falls back to the count. */
  fields?: string[];
  /** Set for scope `class` only. */
  className?: string;
}

interface VerdictInput {
  flags: LimitFlags;
  columns: Column[];
  cards: Card[];
  /** The card being placed, as it is now (its current cell and weight). */
  card: Pick<Card, "id" | "column" | "swimlane" | "weight" | "archived_at"> & Partial<Pick<Card, "custom_field_values">>;
  column: Column;
  lane: Swimlane;
  /** Field definitions and sets for the entry-requirements check (#2656); omitted, it is skipped. */
  entry?: EntryContext;
}

/**
 * Every limit a move of `card` into (`column`, `lane`) would trip, strictest
 * first. Empty when the move is allowed (or not checked at all).
 */
export function placementVerdict({ flags, columns, cards, card, column, lane, entry }: VerdictInput): TrippedLimit[] {
  const tripped: TrippedLimit[] = [];
  const others = cards.filter((c) => c.id !== card.id && !c.archived_at);

  // Entry requirements (#2656), first so that within one mode entry comes
  // before WIP, as the server orders them. Checked only for a forward move
  // into another column, for the target lane. Warn gives no verdict: the move
  // goes through and is flagged, so nothing here should hold it back.
  const mode = entryMode(column);
  if (entry && (mode === "block" || mode === "hard") && isForwardMove(columns, card.column, column)) {
    const unmet = unmetRequirements({ custom_field_values: card.custom_field_values ?? [] }, column, lane, entry);
    if (unmet.length > 0) {
      const fields = unmet
        .map((r) => (r.field_uid
          ? entry.customFieldDefinitions.find((d) => d.uid === r.field_uid)?.name
          : entry.customFieldSets?.find((s) => s.uid === r.field_set_uid)?.name))
        .filter((n): n is string => !!n);
      tripped.push({ scope: "column", kind: "entry", mode, name: column.name, current: unmet.length, limit: (column.entry_requirements ?? []).length, cardWeight: card.weight, fields });
    }
  }

  if (card.column !== column.id) {
    const modes = columnLimitModes(flags);
    const inColumn = others.filter((c) => c.column === column.id);
    // A limit of 0 is no limit (#3245): the server never enforces it.
    const columnWip = activeWipLimit(column.wip_limit);
    if (modes.wip && columnWip !== null && inColumn.length >= columnWip) {
      tripped.push({ scope: "column", kind: "wip", mode: modes.wip, name: column.name, current: inColumn.length, limit: columnWip, cardWeight: card.weight });
    }
    const weight = sumWeight(inColumn);
    if (modes.weight && column.weight_limit !== null && weight + countedWeight(card.weight) > column.weight_limit) {
      tripped.push({ scope: "column", kind: "weight", mode: modes.weight, name: column.name, current: weight, limit: column.weight_limit, cardWeight: countedWeight(card.weight) });
    }
  }

  const sourceColumn = columns.find((c) => c.id === card.column);
  const alreadyCounted = card.swimlane === lane.id && sourceColumn !== undefined && laneCountsColumn(lane, sourceColumn);
  if (laneCountsColumn(lane, column) && !alreadyCounted) {
    const modes = swimlaneLimitModes(flags, lane);
    const usage = laneUsage(lane, columns, others);
    const wipLimit = activeWipLimit(lane.wip_limit);
    const weightLimit = lane.weight_limit ?? null;
    if (modes.wip && wipLimit !== null && usage.count >= wipLimit) {
      tripped.push({ scope: "swimlane", kind: "wip", mode: modes.wip, name: lane.name, current: usage.count, limit: wipLimit, cardWeight: card.weight });
    }
    if (modes.weight && weightLimit !== null && usage.weight + countedWeight(card.weight) > weightLimit) {
      tripped.push({ scope: "swimlane", kind: "weight", mode: modes.weight, name: lane.name, current: usage.weight, limit: weightLimit, cardWeight: countedWeight(card.weight) });
    }
  }

  if (card.column !== column.id) {
    const mode = columnLimitModes(flags).wip;
    const className = cardClass(card, flags.class_of_service_field);
    const limit = activeClassLimits(column, flags.class_of_service_field).get(className);
    if (mode && limit !== undefined) {
      const current = others.filter((c) => c.column === column.id && cardClass(c, flags.class_of_service_field) === className).length;
      if (current >= limit) tripped.push({ scope: "class", kind: "wip", mode, name: column.name, className, current, limit, cardWeight: card.weight });
    }
  }

  // Array.prototype.sort is stable: the push order above (column before
  // swimlane before class, WIP before weight) breaks ties, as on the server.
  return tripped.sort((a, b) => Number(a.mode !== "hard") - Number(b.mode !== "hard"));
}

/** One sentence per tripped limit, for live regions and the toast's second line. */
export function trippedLimitSentence(t: TrippedLimit, allowAssigneeOverride?: boolean, viewerCanOverride?: boolean): string {
  const subject = t.scope === "swimlane" ? `Swimlane "${t.name}"` : `Column "${t.name}"`;
  // #1923: with the board's switch on, the card's assignee can override a block too.
  const who = allowAssigneeOverride ? "admins and the card's assignee can override" : "admins can override";
  const override = t.mode === "hard" ? "no one can override it" : who;
  if (t.kind === "entry") {
    // #2656: "Column "Proposal" has 2 entry requirements this card doesn't meet." plus one of
    // "You can override." (the viewer is an admin or the eligible assignee),
    // "Admins can override." or, for Hard, "No one can override."
    const n = `${t.current} entry requirement${t.current === 1 ? "" : "s"}`;
    const can = t.mode === "hard"
      ? "No one can override."
      : viewerCanOverride ? "You can override." : "Admins can override.";
    return `Column "${t.name}" has ${n} this card doesn't meet. ${can}`;
  }
  if (t.scope === "class") return `${subject} is at its ${t.className} limit (${t.current}/${t.limit}), ${override}.`;
  if (t.kind === "wip") {
    return `${subject} is at its WIP limit (${t.current}/${t.limit}), ${override}.`;
  }
  return `${subject} would go over its weight limit (${t.current + t.cardWeight}/${t.limit}), ${override}.`;
}

/**
 * Short visible label for a blocked drop target: the numbers first, so a long
 * column or swimlane name is what truncates (ux-review on #1150).
 */
export function trippedLimitLabel(t: TrippedLimit): string {
  if (t.kind === "entry") return `${t.current} entry requirement${t.current === 1 ? "" : "s"} unmet · ${t.name}`;
  if (t.scope === "class") return `${t.className} limit ${t.current}/${t.limit} · ${t.name}`;
  const what = t.kind === "wip" ? "WIP" : "Weight";
  const value = t.kind === "wip" ? `${t.current}/${t.limit}` : `${t.current + t.cardWeight}/${t.limit}`;
  return `${what} limit ${value} · ${t.name}`;
}

/**
 * Drop a deleted column's id from every swimlane's `limit_column_ids` (#1150),
 * as the server's column-delete cleanup does: a list left empty becomes null
 * (the default). The server also sends a `swimlane.updated` for each lane it
 * changed; applying the prune locally on `column.deleted` keeps this client
 * right if that frame is missed, and is idempotent when it arrives. Returns
 * the same array when no lane named the column.
 */
export function pruneLaneLimitColumn(swimlanes: Swimlane[], columnId: number): Swimlane[] {
  if (!swimlanes.some((s) => s.limit_column_ids?.includes(columnId))) return swimlanes;
  return swimlanes.map((s) => {
    if (!s.limit_column_ids?.includes(columnId)) return s;
    const kept = s.limit_column_ids.filter((id) => id !== columnId);
    return { ...s, limit_column_ids: kept.length > 0 ? kept : null };
  });
}

/** Whether any weight limit on the board is enforced: a column's under the
 * board flag, or a lane's under its own mode or the inherited flag. The card
 * face's weight chip (#2887) and the opened card's Weight fact and Set weight
 * button (#2905) show only while this holds; the peek's metrics line and the
 * dense row's screen-reader text show any weight above 1 whatever this says.
 * Callers: BoardView (the `WeightLimitActiveContext` the card face reads),
 * CardDetail, which may render outside the provider (BoardView's first
 * CardDetail), so it reads the same function from the board it is given, and
 * CardSectionsSettings (the Weight switch's prompt). */
export function hasActiveWeightLimit(
  flags: LimitFlags,
  columns: Pick<Column, "weight_limit">[],
  swimlanes: Swimlane[],
): boolean {
  if (columnLimitModes(flags).weight !== null && columns.some((c) => c.weight_limit != null)) return true;
  return swimlanes.some((l) => l.weight_limit != null && swimlaneLimitModes(flags, l).weight !== null);
}
