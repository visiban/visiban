import { useId, useState } from "react";
import { CHART_COLORS, ISOLATED_OPACITY, chartTint } from "../../../utils/chartScale";
import HelpLink from "../../Common/HelpLink";
import { formatDays } from "./flowFormat";
import type { FlowRowColumn } from "./flowRowData";
import { columnAlpha, DOTS_SIZE, dotsCss, HATCH } from "./flowRowData";

/** ", of which work 3.6d · wait 2.6d" for a split column (#2750), else empty. */
const splitText = (column: FlowRowColumn) =>
  column.split ? `, of which work ${formatDays(column.split.work)} · wait ${formatDays(column.split.wait)}` : "";

/** "What is wait?" (#2750): a disclosure under the bar, shown only when a column is split. */
function WhatIsWait() {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="flex flex-col gap-1 text-xs">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((v) => !v)}
        className="self-start inline-flex items-center min-h-6 max-sm:min-h-11 text-fg-secondary underline underline-offset-2 hover:text-fg rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
        data-testid="what-is-wait"
      >
        What is wait?
      </button>
      {open && (
        <p id={id} className="text-fg-tertiary" data-testid="what-is-wait-text">
          In a column split into sub-columns, wait is the time cards spend in its last sub-column, done with this
          step and not yet taken by the next, unless the column&apos;s settings count that time as work. The other
          sub-columns are work. The dotted part of a bar is the wait share of the column&apos;s median time, from the
          stays that have a sub-column record.{" "}
          <HelpLink topic="analytics.work-and-wait" variant="text" />
        </p>
      )}
    </div>
  );
}


/** "3 columns without enough data left out"; empty when none were. */
export function omittedNote(count: number) {
  if (count <= 0) return "";
  return `${count} ${count === 1 ? "column" : "columns"} without enough data left out`;
}

/** Share of the bar below which a segment's number would not fit; its hover title and the bar's aria-label carry it (the single bar's legend too). */
const MIN_LABEL_SHARE = 0.07;

/** One group's bar under a breakdown (#2268): its name and color dot, and its median time per column. */
export interface TimeBarGroup {
  name: string;
  color: string;
  /** Median days per column uid; missing or null when withheld. */
  medians: Map<string, number | null>;
}

/** The "Where the time goes" bar for each group, lengths on one shared scale so the longest is the slowest group. */
function GroupedTimeBars({ columns, groups, isolated }: { columns: FlowRowColumn[]; groups: TimeBarGroup[]; isolated: number | null }) {
  const rows = groups.map((group, gi) => {
    const segments = columns
      .map((column, index) => ({ column, index, time: group.medians.get(column.uid) ?? null }))
      .filter((s): s is { column: FlowRowColumn; index: number; time: number } => s.time !== null && s.time > 0);
    return { group, gi, segments, omitted: columns.filter((c) => group.medians.get(c.uid) == null).length, total: segments.reduce((sum, s) => sum + s.time, 0) };
  });
  const longest = Math.max(0, ...rows.map((r) => r.total));
  return (
    <div className="flex flex-col gap-2" data-testid="time-bar-groups">
      {rows.map(({ group, gi, segments, omitted, total }) => (
        <div
          key={gi}
          data-testid="time-bar-group"
          className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-3"
        >
          <span className="flex items-center gap-2 text-sm font-semibold text-fg sm:w-28 shrink-0 min-w-0">
            <span aria-hidden="true" className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: group.color, opacity: isolated === null || isolated === gi ? 1 : ISOLATED_OPACITY }} />
            <span className="min-w-0 break-words" title={group.name}>{group.name}</span>
          </span>
          <div className="flex-1 min-w-0">
            {segments.length === 0 ? (
              <span className="text-sm text-fg-tertiary">Too few finished cards.</span>
            ) : (
              <div className={`overflow-x-auto rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:ring-inset`} style={isolated === null || isolated === gi ? undefined : { opacity: ISOLATED_OPACITY }} role="region" aria-label={`Where the time goes for ${group.name}, scrolls sideways`} tabIndex={0}>
                <div
                  className="flex h-8 rounded gap-px bg-surface bg-clip-padding min-w-[8rem]"
                  style={{ width: `${(total / longest) * 100}%` }}
                  role="img"
                  aria-label={`${group.name}, median days in each column: ${segments.map((s) => `${s.column.name} ${formatDays(s.time)}`).join(", ")}. Sum of medians ${formatDays(total)}${omitted > 0 ? `, ${omittedNote(omitted)}` : ""}.`}
                >
                  {segments.map(({ column, index, time }) => (
                    <div
                      key={column.uid}
                      data-testid="time-segment"
                      data-bottleneck={column.bottleneck ? "true" : "false"}
                      title={`${column.name} ${formatDays(time)}`}
                      className="flex items-center justify-center min-w-0 overflow-hidden bg-surface"
                      style={{
                        flexGrow: time,
                        flexBasis: 0,
                        backgroundImage: column.bottleneck ? HATCH : `linear-gradient(${chartTint(columnAlpha(index, columns.length))}, ${chartTint(columnAlpha(index, columns.length))})`,
                      }}
                    >
                      {time / total >= MIN_LABEL_SHARE && <span className="text-xs font-semibold bg-surface text-fg rounded px-1 shadow-sm">{time.toFixed(1)}</span>}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
          <span className="flex flex-col shrink-0 sm:w-28">
            <span className="text-sm font-semibold text-fg font-mono" data-testid="time-group-total" title="Sum of the columns' median days">{total > 0 ? formatDays(total) : ""}</span>
            {omitted > 0 && <span className="text-xs text-fg-tertiary" data-testid="time-group-omitted">{omittedNote(omitted)}</span>}
          </span>
        </div>
      ))}
    </div>
  );
}

/** "Where the time goes": one segmented bar, "All cards" (#2262), or one per group under a breakdown (#2268). Width is median days. */
export default function TimeBar({ columns, groups, isolated = null }: { columns: FlowRowColumn[]; groups?: TimeBarGroup[]; isolated?: number | null }) {
  const segments = columns
    .map((column, index) => ({ column, index }))
    .filter((s): s is { column: FlowRowColumn & { medianTime: number }; index: number } => s.column.medianTime !== null && s.column.medianTime > 0);
  const total = segments.reduce((sum, s) => sum + s.column.medianTime, 0);
  // A split column's wait is drawn only on the All cards bar: the groups' medians carry no split.
  const anySplit = segments.some((s) => s.column.split);
  // The legend keys the dots only when a dotted segment is drawn, in the shade of the first one.
  const firstDotted = segments.find((s) => (s.column.split?.wait ?? 0) > 0);
  // Under a breakdown the bars are per group, so the all-cards medians would contradict them.
  const grouped = !!(groups && groups.length > 0);
  // Only withheld medians count as left out; a 0-day median had enough data (no segment, but not omitted).
  const omitted = columns.filter((c) => c.medianTime === null).length;
  if (segments.length === 0 && !(groups && groups.length > 0)) {
    return <p className="text-sm text-fg-tertiary" data-testid="time-bar-empty">Too few finished cards to show where the time goes.</p>;
  }
  return (
    <div className="flex flex-col gap-2" data-testid="time-bar">
      {groups && groups.length > 0 ? <GroupedTimeBars columns={columns} groups={groups} isolated={isolated} /> : (
      <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-3">
        <span className="text-sm text-fg-secondary w-20 shrink-0">All cards</span>
        <div className="flex-1 min-w-0 overflow-x-auto rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:ring-inset" role="region" aria-label="Where the time goes, scrolls sideways" tabIndex={0}><div className="flex h-8 rounded gap-px bg-surface bg-clip-padding min-w-full w-max" role="img"
          aria-label={`Median days in each column: ${segments.map((s) => `${s.column.name} ${formatDays(s.column.medianTime)}${splitText(s.column)}`).join(", ")}. Sum of medians ${formatDays(total)}${omitted > 0 ? `, ${omittedNote(omitted)}` : ""}.`}>
          {segments.map(({ column, index }) => (
            <div
              key={column.uid}
              data-testid="time-segment"
              data-bottleneck={column.bottleneck ? "true" : "false"}
              title={`${column.name} ${formatDays(column.medianTime)}${splitText(column)}`}
              className="relative flex items-center justify-center min-w-0 overflow-hidden bg-surface"
              style={{
                flexGrow: column.medianTime,
                flexBasis: 0,
                ...(column.bottleneck ? { backgroundImage: HATCH } : { backgroundImage: `linear-gradient(${chartTint(columnAlpha(index, columns.length))}, ${chartTint(columnAlpha(index, columns.length))})` }),
              }}
            >
              {column.split && column.split.wait > 0 && (
                <span
                  aria-hidden="true"
                  data-testid="time-segment-wait"
                  title={`${column.name}: wait ${formatDays(column.split.wait)}`}
                  className={`absolute inset-y-0 right-0 ${column.bottleneck ? "" : "bg-surface"}`}
                  style={{ width: `${(column.split.wait / column.medianTime) * 100}%`, ...waitFill(column, index, columns.length) }}
                />
              )}
              {column.medianTime / total >= MIN_LABEL_SHARE && <span className="relative text-xs font-semibold bg-surface text-fg rounded px-1 shadow-sm">{formatNumberShort(column.medianTime)}</span>}
            </div>
          ))}
        </div></div>
        <span className="text-sm font-semibold text-fg font-mono shrink-0" data-testid="time-total" title="Sum of the columns' median days">{formatDays(total)}</span>
      </div>
      )}
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-secondary" aria-label="Time bar legend">
        {segments.map(({ column, index }) => (
          <li key={column.uid} className="flex max-w-full items-center gap-1.5">
            <span
              aria-hidden="true"
              className="w-3 h-3 shrink-0 rounded-sm bg-surface"
              style={column.bottleneck ? { backgroundImage: HATCH } : { backgroundImage: `linear-gradient(${chartTint(columnAlpha(index, columns.length))}, ${chartTint(columnAlpha(index, columns.length))})` }}
            />
            <span className="min-w-0 break-words">{column.name}{grouped ? "" : ` ${formatDays(column.medianTime)}`}{column.bottleneck ? " (bottleneck, hatched)" : ""}</span>
          </li>
        ))}
        {!grouped && firstDotted && (
          <li className="flex items-center gap-1.5" data-testid="time-legend-wait">
            <span aria-hidden="true" className="w-3 h-3 rounded-sm bg-surface" style={legendWaitFill(firstDotted.column, firstDotted.index, columns.length)} />
            Dotted: wait, the last sub-column of a split column
          </li>
        )}
      </ul>
      {!grouped && anySplit && <WhatIsWait />}
      <p className="text-xs text-fg-tertiary" data-testid="time-footnote">
        {groups && groups.length > 0 ? "Bar length is the sum of each column's median days, on one scale across groups." : "Bar length is the sum of each column's median days."}
        {" "}It is not the cycle time, and columns with too few finished cards are left out of it.
        {!(groups && groups.length > 0) && omitted > 0 && <> <strong className="font-semibold text-fg-secondary" data-testid="time-omitted">{omittedNote(omitted)}.</strong></>}
      </p>
    </div>
  );
}

const formatNumberShort = (days: number) => days.toFixed(1);

/**
 * The wait part's dots (#2750): the column's own tint on a surface underlay, or on the bottleneck
 * warning dots with no underlay, so its hatch still shows through and both cues stay visible.
 */
function waitFill(column: FlowRowColumn, index: number, total: number) {
  const color = column.bottleneck ? CHART_COLORS.warning : chartTint(columnAlpha(index, total));
  return { backgroundImage: dotsCss(color), backgroundSize: DOTS_SIZE };
}

/** The legend swatch draws the wait exactly as the bar does, hatch underneath on the bottleneck. */
function legendWaitFill(column: FlowRowColumn, index: number, total: number) {
  const dots = waitFill(column, index, total);
  return column.bottleneck
    ? { backgroundImage: `${dots.backgroundImage}, ${HATCH}`, backgroundSize: `${DOTS_SIZE}, auto` }
    : dots;
}
