import type { FlowCycleTimeGroup, FlowGrouping, FlowWipAge } from "../../../types";
import { colorOfGroup, groupName } from "./breakdown";
import { pluralize } from "./flowFormat";

/** ADR #1532's sample-size rule: a median needs this many finished cards. */
export const PARENT_MIN_FINISHED = 5;

export interface ParentBreakdownRow {
  /** React key: "g:<group key>", "other" or "none". The prefix keeps a choice named "other" or "none" apart (#1103). */
  id: string;
  kind: "parent" | "other" | "none";
  label: string;
  finished: number;
  /** Median cycle time, or null under the sample-size rule. */
  p50: number | null;
  /** The parent to filter to; only a named parent has one, so a choice named "42" never links to card 42. */
  parentId: number | null;
  /** The dot color; null draws the hollow "No initiative" / "No value" dot. */
  color: string | null;
  /** The row's index in the response's groups, for legend isolation; null for the ungrouped row, which is in no group. */
  groupIndex: number | null;
}

/** "No initiative" from the term "Initiative"; "No parent" without one. */
export const noParentLabel = (term: string | undefined) => `No ${(term ?? "Parent").toLowerCase()}`;

/**
 * The rows of "Cycle time by <term or field>" (#2754 design note; card fields since #1103): the
 * named groups slowest first (a group under the sample-size rule after them, most finished
 * first), then "Other · N" (N groups folded into it), then "No <term>" (parents) or "No value"
 * (fields) last. Only visible parents ever reach the grouping, so the cards of a hidden parent
 * are in "No <term>" with the cards that have none.
 */
export function parentBreakdownRows(grouping: FlowGrouping<FlowCycleTimeGroup>, term: string | undefined): ParentBreakdownRow[] {
  const { groups } = grouping;
  const median = (g: FlowCycleTimeGroup) => (g.sample_size >= PARENT_MIN_FINISHED ? g.percentiles.p50 : null);
  const named: ParentBreakdownRow[] = groups.flatMap((g, index) => (g.key === null ? [] : [{
    id: `g:${g.key}`, kind: "parent" as const, label: groupName(g), finished: g.sample_size, p50: median(g),
    parentId: grouping.by === "parent" ? Number(g.key) : null, color: colorOfGroup(groups, index), groupIndex: index,
  }]));
  const measured = named.filter((r) => r.p50 !== null).sort((a, b) => (b.p50 ?? 0) - (a.p50 ?? 0));
  const tooFew = named.filter((r) => r.p50 === null).sort((a, b) => b.finished - a.finished);
  const rows = [...measured, ...tooFew];
  const otherIndex = groups.findIndex((g) => g.key === null);
  if (otherIndex >= 0) {
    const other = groups[otherIndex];
    rows.push({
      id: "other", kind: "other", label: `Other · ${other.member_keys.length}`, finished: other.sample_size, p50: median(other),
      parentId: null, color: colorOfGroup(groups, otherIndex), groupIndex: otherIndex,
    });
  }
  if (grouping.excluded > 0) {
    const p50 = grouping.excluded >= PARENT_MIN_FINISHED ? grouping.excluded_percentiles?.p50 ?? null : null;
    rows.push({ id: "none", kind: "none", label: grouping.by === "parent" ? noParentLabel(term) : "No value", finished: grouping.excluded, p50, parentId: null, color: null, groupIndex: null });
  }
  return rows;
}

/**
 * The Bottleneck panel's parent line (#2754 design note): "3 of the 5 waiting cards belong to
 * Mobile offline mode." It reads the WIP-age samples of the bottleneck column under
 * `group_by=parent`, and names only a visible parent: the line is left out when the largest
 * share is "No <term>" (no parent, or a hidden one), "Other", or a tie for the largest share.
 */
export function bottleneckParentLine(wipAge: FlowWipAge | undefined, columnUid: string | null): string | null {
  const grouping = wipAge?.grouping;
  // A downsampled list (`limit`) is a subset, so its shares could name the wrong parent.
  if (!wipAge || !grouping || grouping.by !== "parent" || columnUid === null || wipAge.sampled) return null;
  const waiting = wipAge.samples.filter((s) => s.column_uid === columnUid);
  if (waiting.length === 0) return null;
  const counts = new Map<string | null, number>();
  for (const sample of waiting) {
    const group = grouping.groups.find((g) => g.member_keys.some((k) => sample.group_keys?.includes(k)));
    const key = group ? group.key : "none";
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const [topKey, topCount] = ranked[0];
  if (topKey === null || topKey === "none" || (ranked[1] && ranked[1][1] === topCount)) return null;
  const top = grouping.groups.find((g) => g.key === topKey);
  if (!top) return null;
  if (waiting.length === 1) return `The 1 waiting card belongs to ${groupName(top)}.`;
  return `${topCount} of the ${pluralize(waiting.length, "waiting card")} belong${topCount === 1 ? "s" : ""} to ${groupName(top)}.`;
}
