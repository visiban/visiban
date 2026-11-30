import type { Column, FlowCumulativeFlow, FlowDwell, FlowDwellColumn, FlowWipAge } from "../../../types";
import { effectiveLimit, subColumnsOf, wipCount } from "./flowRowData";
import type { DrillSelection } from "./FlowDrillDrawer";

/**
 * A gated stage's blocked days split into work and wait (#2757), or nothing when it had none.
 * Owner decision: blocked time is never subtracted; it counts in the sub-column where it
 * happened, so the last sub-column's is wait and the others' is work. `blocked_days` is absent
 * from a server that predates it, which reads as no blocked time.
 */
function blockedSplit(column: Pick<FlowDwellColumn, "sub_columns"> | undefined): { blocked?: { work: number; wait: number } } {
  let work = 0;
  let wait = 0;
  for (const sub of column?.sub_columns ?? []) {
    if (sub.is_wait) wait += sub.blocked_days ?? 0;
    else work += sub.blocked_days ?? 0;
  }
  return work + wait > 0 ? { blocked: { work, wait } } : {};
}

/**
 * The column drawer's contents (#2262), from the responses already on screen.
 * "Past 85th percentile" is the aging chart's line (cycle time), so the drawer
 * and the chart agree; a withheld percentile gives null, shown as a dash.
 * `count` is every card in the column (#2287), the count the WIP limit
 * applies to; `cards` lists only those with an age, so it can be shorter.
 */
export function buildColumnSelection(
  uid: string,
  { cumulative, dwell, wipAge, columns }: {
    cumulative: FlowCumulativeFlow | undefined;
    dwell: FlowDwell | undefined;
    wipAge: FlowWipAge | undefined;
    columns: Pick<Column, "uid" | "wip_limit">[];
  },
  filtered = false,
): Extract<DrillSelection, { kind: "column" }> {
  const name = cumulative?.columns.find((c) => c.column_uid === uid)?.column_name
    ?? wipAge?.columns.find((c) => c.column_uid === uid)?.column_name
    ?? "this column";
  const names = new Map(wipAge?.columns.map((c) => [c.column_uid, c.column_name]));
  const p85 = wipAge?.cycle_time_percentiles.p85 ?? null;
  const samples = (wipAge?.samples ?? [])
    .filter((s) => s.column_uid === uid)
    .sort((a, b) => b.value_days - a.value_days);
  // A capped response (#2429) downsamples the samples and states the column's counts from the whole set.
  const column = wipAge?.columns.find((c) => c.column_uid === uid);
  const aged = column?.sample_count ?? samples.length;
  const dwellColumn = dwell?.columns.find((c) => c.column_uid === uid);
  return {
    kind: "column",
    uid,
    name,
    limit: effectiveLimit(columns.find((c) => c.uid === uid)?.wip_limit, filtered),
    count: wipCount(wipAge, uid),
    medianTime: dwellColumn?.percentiles.p50 ?? null,
    // Gated stages (#2752, #2753): the work and wait medians, over visits with a gate record only, so
    // not parts of `medianTime` (every visit), and each sub-column's figures.
    ...(dwellColumn?.work_percentiles && dwellColumn.wait_percentiles && {
      split: { work: dwellColumn.work_percentiles.p50, wait: dwellColumn.wait_percentiles.p50 },
    }),
    ...(subColumnsOf(dwellColumn) && { subColumns: subColumnsOf(dwellColumn) }),
    ...blockedSplit(dwellColumn),
    pastP85: p85 === null ? null : (column?.past_p85_count ?? samples.filter((s) => s.value_days > p85).length),
    notSampled: Math.max(0, aged - samples.length),
    cards: samples.map((s) => ({
      uid: s.card_uid,
      days: s.value_days,
      inColumnDays: s.dwell_by_column.find((d) => d.column_uid === uid)?.value_days ?? 0,
      blocked: s.is_blocked,
      blockedDays: s.blocked_days,
      dwell: s.dwell_by_column.map((entry) => ({
        name: (entry.column_uid && names.get(entry.column_uid)) || "Deleted column",
        days: entry.value_days,
      })),
    })),
  };
}
