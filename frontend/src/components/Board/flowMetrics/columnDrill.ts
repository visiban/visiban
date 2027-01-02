import type { Column, FlowAgeDwell, FlowAgeSample, FlowCumulativeFlow, FlowDwell, FlowDwellColumn, FlowWipAge } from "../../../types";
import { effectiveLimit, subColumnsOf, wipCount } from "./flowRowData";
import type { ColumnDrillCard, DrillDwell, DrillSelection } from "./FlowDrillDrawer";

/**
 * A card's time per column for the drawer (#2292), with a gated stage's own work/wait split
 * (#2765) when the server sent one. The client never rebuilds a split from the timeline: only
 * the server knows which stays have a sub-column record.
 */
export function dwellEntries(entries: FlowAgeDwell[], names: Map<string, string>): DrillDwell[] {
  return entries.map((entry) => ({
    uid: entry.column_uid,
    name: (entry.column_uid && names.get(entry.column_uid)) || "Deleted column",
    days: entry.value_days,
    ...(entry.sub_columns !== undefined && {
      split: {
        work: entry.work_days ?? null,
        wait: entry.wait_days ?? null,
        unrecorded: entry.unrecorded_days ?? 0,
        subColumns: entry.sub_columns.map((sub) => ({
          uid: sub.sub_column_uid, isWait: sub.is_wait, days: sub.value_days, blockedDays: sub.blocked_days,
        })),
        named: entry.time_by_sub_column?.map((sub) => ({
          uid: sub.sub_column_uid, days: sub.value_days, blockedDays: sub.blocked_days,
        })),
      },
    }),
  }));
}

/**
 * A gated stage's blocked days split into work and wait (#2757), or nothing when it had none.
 * Owner decision: blocked time is never subtracted; it counts in the sub-column where it
 * happened, so where `is_wait` is true it is wait and elsewhere work. `blocked_days` is absent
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
 * The drawer a linked drill (#2765, `a_drill` / `a_card`) opens to, or null for a column this page
 * does not show (deleted, done, another board's). The card is matched only against the column's
 * loaded samples, never fetched: a card that is not listed, for whatever reason (moved, finished,
 * filtered out, not sampled, on another board, or not one the viewer can open), gets one notice.
 */
export function resolveDrillLink(
  link: { column: string; card: string | null },
  data: Parameters<typeof buildColumnSelection>[1],
  filtered = false,
): Extract<DrillSelection, { kind: "column" }> | null {
  if (!data.wipAge?.columns.some((c) => c.column_uid === link.column)) return null;
  const selection = buildColumnSelection(link.column, data, filtered);
  const { card } = link;
  if (card === null) return selection;
  return selection.cards.some((c) => c.uid === card) ? { ...selection, expanded: card } : { ...selection, linkMissing: true };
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
  { cumulative, dwell, wipAge, columns, days, fromDate, toDate, lane }: {
    cumulative: FlowCumulativeFlow | undefined;
    dwell: FlowDwell | undefined;
    wipAge: FlowWipAge | undefined;
    columns: Pick<Column, "uid" | "wip_limit">[];
    /** The period the dwell figures were fetched for (#2765). */
    days?: number;
    /** #3105: the explicit window the dwell figures were fetched for. */
    fromDate?: string;
    toDate?: string;
    /**
     * #3132: a heatmap cell's swimlane. The drawer then lists only that swimlane's cards in the column,
     * the cards the cell's Current figure averages, and leaves out the column-wide figures.
     */
    lane?: { id: number; name: string };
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
  if (lane) {
    // A sample's swimlane comes from its card (FlowCard.swimlane, the card's current lane), the same
    // lane the heatmap row counts it under. The WIP limit, median and split are the whole column's,
    // so a lane drawer does not show them under the lane's name.
    // `?.`: a response that predates FlowCard.swimlane (#2283) lists none of its cards, rather than throwing.
    const laneOf = new Map((wipAge?.cards ?? []).map((c) => [c.uid, c.swimlane?.id]));
    const inLane = samples.filter((s) => laneOf.get(s.card_uid) === lane.id);
    return {
      ...columnSelection(uid, name, inLane, names),
      lane,
      limit: null,
      count: inLane.length,
      medianTime: null,
      pastP85: p85 === null ? null : inLane.filter((s) => s.value_days > p85).length,
      // A downsampled column (#2429) may leave out some of this lane's cards: say so, without a count.
      ...(aged > samples.length && { laneSampled: true }),
    };
  }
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
    // The visits the split is over (#2765): finished visits with a sub-column record, and the rest.
    ...(dwellColumn && dwellColumn.split_sample_size != null && {
      splitSample: { recorded: dwellColumn.split_sample_size, unrecorded: Math.max(0, dwellColumn.sample_size - dwellColumn.split_sample_size) },
    }),
    ...blockedSplit(dwellColumn),
    ...(days !== undefined && { days }),
    ...(fromDate && toDate && { fromDate, toDate }),
    pastP85: p85 === null ? null : (column?.past_p85_count ?? samples.filter((s) => s.value_days > p85).length),
    notSampled: Math.max(0, aged - samples.length),
    cards: drillCards(uid, samples, names),
  };
}

function drillCards(uid: string, samples: readonly FlowAgeSample[], names: Map<string, string>): ColumnDrillCard[] {
  return samples.map((s) => ({
    uid: s.card_uid,
    days: s.value_days,
    inColumnDays: s.dwell_by_column.find((d) => d.column_uid === uid)?.value_days ?? 0,
    blocked: s.is_blocked,
    blockedDays: s.blocked_days,
    dwell: dwellEntries(s.dwell_by_column, names),
  }));
}

/** The fields a lane-scoped column drill (#3132) shares with the column's own. */
function columnSelection(uid: string, name: string, samples: readonly FlowAgeSample[], names: Map<string, string>) {
  return { kind: "column" as const, uid, name, notSampled: 0, cards: drillCards(uid, samples, names) };
}
