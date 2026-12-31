import { CHECKS_EXPLAINED, SUB_COLUMNS_EXPLAINED } from "./firstMeetCopy";
import { activeWipLimit } from "./wipLimit";

/**
 * The compact column header (#2926) keeps one visible line: name, count, WIP and weight
 * (`13/23 · W 45/81`) and a marker for over-limit or entry-requirement state. Everything
 * the line no longer spells out ("over", "Weight", the entry-requirements text, "N unmet")
 * is in the header's tooltip, from `columnTooltipLines`, and in the screen-reader sentence
 * from `columnStatSentence`, so no count, limit or state is lost.
 */
export interface ColumnStats {
  name: string;
  cardCount: number;
  /** null or 0: no WIP limit. */
  wipLimit: number | null;
  totalWeight: number;
  weightLimit: number | null;
  hardWip?: boolean;
  entryText?: string | null;
  entryUnmet?: number;
  /** The header's marker is a button that shows the unmet cards (#3652). */
  entryShowable?: boolean;
  /** The header draws sub-columns, or the column has checks: the tooltip says what they are (#3260). */
  showsSubColumns?: boolean;
  hasChecks?: boolean;
  /** The viewer can rename: the cue follows the state lines and comes before the explanations. */
  canRename?: boolean;
}

const cardsWord = (n: number) => (n === 1 ? "card" : "cards");

function derived(s: ColumnStats) {
  // A limit of 0 is no limit (#3245), the one rule in `activeWipLimit`.
  const hasLimit = activeWipLimit(s.wipLimit) !== null;
  const overWip = hasLimit && s.cardCount > (s.wipLimit as number);
  const overWeight = s.weightLimit !== null && s.totalWeight > s.weightLimit;
  return { hasLimit, overWip, overWeight };
}

/** Tooltip lines, in reading order. */
export function columnTooltipLines(s: ColumnStats): string[] {
  const { hasLimit, overWip, overWeight } = derived(s);
  const lines = [s.name];
  lines.push(hasLimit ? `${s.cardCount} of ${s.wipLimit} ${cardsWord(s.wipLimit as number)} (WIP limit ${s.wipLimit})` : `${s.cardCount} ${cardsWord(s.cardCount)}`);
  if (s.weightLimit !== null) lines.push(`Weight ${s.totalWeight} of ${s.weightLimit} (total card weight, set per card in card details)`);
  if (overWip) lines.push(s.hardWip ? "WIP hard limit, no override possible" : "Over WIP limit");
  if (overWeight) lines.push("Over weight budget");
  if (s.entryText) lines.push(s.entryText);
  if (s.entryText && (s.entryUnmet ?? 0) > 0) {
    const show = s.entryShowable ? `. Select the marker to show ${s.entryUnmet === 1 ? "it" : "them"}` : "";
    lines.push(`${s.entryUnmet} ${cardsWord(s.entryUnmet as number)} ${s.entryUnmet === 1 ? "doesn't" : "don't"} meet them${show}`);
  }
  if (s.canRename) lines.push("Click to rename");
  if (s.showsSubColumns) lines.push(SUB_COLUMNS_EXPLAINED);
  if (s.hasChecks) lines.push(CHECKS_EXPLAINED);
  return lines;
}

/** The screen-reader sentence beside the aria-hidden visible stats, e.g. "13 of 23 cards, weight 45 of 81, over WIP limit". */
export function columnStatSentence(s: ColumnStats): string {
  const { hasLimit, overWip, overWeight } = derived(s);
  const parts = [hasLimit ? `${s.cardCount} of ${s.wipLimit} cards` : `${s.cardCount} ${cardsWord(s.cardCount)}`];
  if (s.weightLimit !== null) parts.push(`weight ${s.totalWeight} of ${s.weightLimit}`);
  if (overWip) parts.push(s.hardWip ? "over hard WIP limit" : "over WIP limit");
  if (overWeight) parts.push("over weight budget");
  if (s.entryText && (s.entryUnmet ?? 0) > 0) parts.push(`${s.entryUnmet} ${cardsWord(s.entryUnmet as number)} ${s.entryUnmet === 1 ? "doesn't" : "don't"} meet entry requirements`);
  return parts.join(", ");
}
