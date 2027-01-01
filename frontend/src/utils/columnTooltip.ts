import { CHECKS_SENTENCES, SUB_COLUMNS_EXPLAINED } from "./firstMeetCopy";
import { activeWipLimit } from "./wipLimit";

/**
 * The compact column header (#2926) keeps one visible line: name, count, WIP and weight
 * (`13/23 · W 45/81`) and a marker for over-limit or entry-requirement state. Everything
 * the line no longer spells out ("over", "Weight", the entry-requirements text, "N unmet")
 * is in the header's tooltip, from `columnTooltipDetail`, and in the screen-reader sentence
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

/**
 * One tooltip line with what the renderer needs to weigh it: `alert` is a state that needs action, `help` explains a
 * word the board uses. `strong` is the leading part of the first sentence drawn bold. Each sentence gets its own
 * visual line, and the line's text is the sentences joined by a space.
 */
export interface ColumnTooltipLine {
  kind: "name" | "info" | "alert" | "help";
  sentences: readonly string[];
  strong?: string;
}

/** Tooltip lines, in reading order. */
export function columnTooltipDetail(s: ColumnStats): ColumnTooltipLine[] {
  const { hasLimit, overWip, overWeight } = derived(s);
  const lines: ColumnTooltipLine[] = [{ kind: "name", sentences: [s.name] }];
  const add = (kind: ColumnTooltipLine["kind"], text: string, strong?: string) => lines.push({ kind, sentences: [text], strong });
  const count = hasLimit ? `${s.cardCount} of ${s.wipLimit} ${cardsWord(s.wipLimit as number)}` : `${s.cardCount} ${cardsWord(s.cardCount)}`;
  add("info", hasLimit ? `${count} (WIP limit ${s.wipLimit})` : count, count);
  if (s.weightLimit !== null) {
    const weight = `Weight ${s.totalWeight} of ${s.weightLimit}`;
    add("info", `${weight} (total card weight, set per card in card details)`, weight);
  }
  if (overWip) add("alert", s.hardWip ? "WIP hard limit, no override possible" : "Over WIP limit");
  if (overWeight) add("alert", "Over weight budget");
  if (s.entryText) add("info", s.entryText);
  if (s.entryText && (s.entryUnmet ?? 0) > 0) {
    const unmet = `${s.entryUnmet} ${cardsWord(s.entryUnmet as number)} ${s.entryUnmet === 1 ? "doesn't" : "don't"} meet them`;
    const show = `Select the marker to show ${s.entryUnmet === 1 ? "it" : "them"}`;
    lines.push({ kind: "alert", sentences: s.entryShowable ? [`${unmet}.`, show] : [unmet] });
  }
  if (s.canRename) add("info", "Click to rename");
  if (s.showsSubColumns) add("help", SUB_COLUMNS_EXPLAINED, "Sub-columns");
  if (s.hasChecks) lines.push({ kind: "help", sentences: CHECKS_SENTENCES, strong: "Checks" });
  return lines;
}

/** The same lines as plain text. */
export function columnTooltipLines(s: ColumnStats): string[] {
  return columnTooltipDetail(s).map((l) => l.sentences.join(" "));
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
