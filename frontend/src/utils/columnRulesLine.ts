import type { BoardFull, CardChildrenColumn, ChildRequirementField, Column, ColumnEntryRequirement } from "../types";
import { boardStaleDays, effectiveStaleDays } from "./staleness";
import { activeWipLimit } from "./wipLimit";

/** Fields named before "+N more" (the line stays one short line). */
const NAMED_MAX = 2;

/**
 * One short line of what a column asks of a card that enters it (#3198): "Needs Design link ·
 * WIP limit 5 · Stale after 14 days". The Move to… lists show it under every column even where a
 * column's rules are otherwise hidden, because choosing a destination is the moment the rules
 * matter. A column with no rules reads "No rules", so every row has a line. Requirements that are
 * turned off (`entry_enforcement: null`) keep their rows but ask nothing of the card, so they are
 * left out (#3520). A payload with no mode at all still names them: "No rules" could be wrong
 * there. Display only: the server's verdict on the move is `moveRefusalsFor`.
 */
export function columnRulesLine(
  column: Pick<Column, "wip_limit" | "is_done" | "effective_staleness_threshold_days"> & {
    entry_enforcement?: Column["entry_enforcement"];
    entry_requirements?: readonly Pick<ColumnEntryRequirement, "field_uid">[];
  },
  board: Pick<BoardFull, "staleness_threshold_days"> & {
    custom_field_definitions?: readonly ChildRequirementField[];
  },
): string {
  const parts: string[] = [];
  const reqs = column.entry_enforcement === null ? [] : column.entry_requirements ?? [];
  if (reqs.length > 0) {
    const names = reqs
      .map((r) => board.custom_field_definitions?.find((d) => d.uid === r.field_uid)?.name)
      .filter((n): n is string => !!n);
    if (names.length === 0) parts.push(`${reqs.length} entry requirement${reqs.length === 1 ? "" : "s"}`);
    else {
      const shown = names.slice(0, NAMED_MAX).join(", ");
      parts.push(`Needs ${shown}${names.length > NAMED_MAX ? ` +${names.length - NAMED_MAX}` : ""}`);
    }
  }
  // A limit of 0 is no limit (#3245), as the server enforces it.
  const wip = activeWipLimit(column.wip_limit);
  if (wip !== null) parts.push(`WIP limit ${wip}`);
  const stale = effectiveStaleDays(column, boardStaleDays(board.staleness_threshold_days));
  if (stale !== null) parts.push(`Stale after ${stale} ${stale === 1 ? "day" : "days"}`);
  return parts.length > 0 ? parts.join(" · ") : "No rules";
}

/** The line for every column, by column id, for a Move to… list. */
export function columnRulesById(
  board: Pick<BoardFull, "columns" | "custom_field_definitions" | "staleness_threshold_days">,
): ReadonlyMap<number, string> {
  return new Map(board.columns.map((c) => [c.id, columnRulesLine(c, board)]));
}

/**
 * The line for a child board's column in the Children Move dialog (#3218), from the children read.
 * The server resolves the threshold (`effective_staleness_threshold_days`), so there is no board
 * default to fall back on here: a payload without it states no stale rule rather than guessing one.
 */
export function childColumnRulesLine(
  column: CardChildrenColumn,
  fields: readonly ChildRequirementField[] | undefined,
): string {
  return columnRulesLine(
    { ...column, effective_staleness_threshold_days: column.effective_staleness_threshold_days ?? null },
    { custom_field_definitions: fields ?? [], staleness_threshold_days: 0 },
  );
}
