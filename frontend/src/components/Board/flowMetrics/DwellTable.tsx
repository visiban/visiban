import { Fragment, useState } from "react";
import type { ReactNode } from "react";
import { agingStage, warningFraction } from "../../../utils/agingTint";
import { staleLimitShort } from "../../../utils/staleness";
import ActiveMark from "../../Common/ActiveMark";
import { ClockIcon, InfoIcon } from "../../Common/StatusIcons";
import { segmentPadding } from "../../Common/segmentPadding";
import { splitOfCell, subColumnsOf, subMedianOfCell, swimlanesNote, rowsCapped, columnThreshold, thresholdChangesNote } from "./heatmap";
import type { AnalyticsData, HeatLevel, SwimlaneStat, ViewMode } from "./heatmap";
import { excludedNote, periodPhrase } from "./flowFormat";

// ── Helpers ───────────────────────────────────────────────────────────────────

// Two colored tiers (#3304, artboard 5): Near and Stale. A cell under the warning band is uncolored, so
// the server's "ok" tier renders as no tier here. Each tier carries a non-color cue (glyph + word) so
// the threshold is not conveyed by hue alone (WCAG 1.4.1, #1591). Glyphs differ in shape.
// The tiers are this table's presentation only: `HeatLevel` and the server's heat levels are unchanged.
type ShownTier = Exclude<HeatLevel, "ok">;
const HEAT_LEVELS: Record<ShownTier, { glyph: string; label: string; cls: string }> = {
  high: { glyph: "▲\uFE0E", label: "Stale", cls: "bg-danger/30 text-danger-on-tint font-semibold" },
  warning: { glyph: "◆\uFE0E", label: "Near", cls: "bg-warning/20 text-warning-on-tint" },
};

// Shares the card tint's threshold math (agingStage) so the two can never
// disagree about where "warning" starts again — they did, inverted, for any
// stale_warning_pct other than 50 (#1841). The heatmap keeps three levels:
// every stale multiple collapses to "high".
function heatLevel(avg: number, threshold: number, warningPct: number): HeatLevel {
  const stage = agingStage(avg / Math.max(1, threshold), warningPct);
  if (stage === "none") return "ok";
  if (stage === "warning") return "warning";
  return "high";
}

function HeatmapLegend({ warningPct }: { warningPct: number }) {
  const warn = warningFraction(warningPct);
  const entries: { tier: ShownTier | null; text: string }[] = [];
  // No Near band when it is off (0) or starts at the threshold (100): nothing could be colored by it.
  if (warn !== null && warn < 1) entries.push({ tier: "warning", text: `Near: at ${Math.round(warn * 100)}% of the column's threshold` });
  entries.push({ tier: "high", text: "Stale: at the column's threshold" });
  entries.push({ tier: null, text: "Never stale: a column with no threshold is not colored" });
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-tertiary" aria-label="Heatmap legend">
      {entries.map(({ tier, text }) => (
        <li key={text} className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className={`inline-flex items-center justify-center w-5 h-5 rounded text-[10px] ${tier ? HEAT_LEVELS[tier].cls : "border border-line-strong"}`}
          >
            {tier ? HEAT_LEVELS[tier].glyph : ""}
          </span>
          <span>{text}</span>
        </li>
      ))}
    </ul>
  );
}

function ThresholdChangesCard({ note }: { note: NonNullable<ReturnType<typeof thresholdChangesNote>> }) {
  return (
    <div className="flex items-start gap-2 rounded border border-dashed border-line-strong p-3 text-xs text-fg-tertiary" data-testid="dwell-threshold-changes">
      <InfoIcon className="mt-0.5 text-info" />
      <div className="flex flex-col gap-1 min-w-0">
        {note.sentences.map((t, i) => <p key={i}>{t}</p>)}
        {note.more > 0 && <p>and {note.more} more</p>}
        <p>{note.closing}</p>
      </div>
    </div>
  );
}

// ── Sub-components ────────────────────────────────────────────────────────────

export function ViewModeToggle({ mode, onChange }: { mode: ViewMode; onChange: (m: ViewMode) => void }) {
  return (
    <div
      className="flex rounded overflow-hidden border border-line-strong"
      role="group"
      aria-label="Table mode"
    >
      {(["age", "throughput"] as ViewMode[]).map((m, i) => (
        <button
          key={m}
          type="button"
          onClick={() => onChange(m)}
          aria-pressed={mode === m}
          className={`inline-flex items-center justify-center gap-1 ${segmentPadding(mode === m, "px-3")} py-1 text-xs transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:ring-inset ${
            i === 0 ? "border-r border-line-strong" : ""
          } ${
            mode === m
              ? "bg-primary text-on-primary"
              : "text-fg-tertiary hover:text-fg-secondary hover:bg-surface-hover"
          }`}
        >
          {mode === m && <ActiveMark active />}
          {m === "age" ? "Current" : "In period"}
        </button>
      ))}
    </div>
  );
}

/**
 * #3103: a heatmap cell's value, as a button that opens the cards behind it when the column has a
 * drawer. The name is the cell's own text plus where it goes, so the table header still reads first.
 */
function CellContent({ open, col, lane, children }: { open: (() => void) | null; col: string; lane: string; children: ReactNode }) {
  if (!open) return <>{children}</>;
  return (
    <button type="button" onClick={open} data-testid="dwell-cell-open"
      className="w-full rounded hover:underline focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:ring-offset-1 focus:ring-offset-surface max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11">
      {children}
      <span className="sr-only">, open the cards in {col} in {lane}</span>
    </button>
  );
}

export default function DwellTable({ data, mode, days, canExport = false, onEditThresholds, timeZone, fromDate, toDate, onOpenCell }: { data: AnalyticsData; mode: ViewMode; days: number; /** #3103: opens the cards behind a cell (#3132: its column's drawer, scoped to the row's swimlane); null for a column with no drawer. */ onOpenCell?: ((col: string, lane: { id: number; name: string }) => (() => void) | null);  /** #3105: an explicit window's first and last day, named instead of the last `days`. */ fromDate?: string; toDate?: string; canExport?: boolean; /** Admins only (#2913): opens the column thresholds in Board settings. */ onEditThresholds?: () => void; /** The board's zone (#2051), for the threshold-change dates; UTC by default. */ timeZone?: string }) {
  const period = periodPhrase(days, fromDate, toDate);
  const { stale_warning_pct: warningPct } = data;

  const doneCols = new Set(data.done_columns ?? []);
  const activeCols = data.columns.filter(c => !doneCols.has(c));

  const getAvg = (sw: SwimlaneStat, col: string): number | null => {
    if (mode === "age") return sw.age_avg_days_per_column?.[col] ?? null;
    return sw.throughput_avg_days_per_column?.[col] ?? null;
  };

  const getTooltip = (sw: SwimlaneStat, col: string): string => {
    if (mode === "age") {
      const avg = getAvg(sw, col);
      return avg !== null
        ? `Average time cards have been in ${col} in this swimlane`
        : `No active cards in ${col} for this swimlane`;
    }
    const count = sw.throughput_card_count_per_column?.[col] ?? 0;
    const avg = getAvg(sw, col);
    return count > 0 && avg !== null
      ? `Avg ${avg}d — ${count} stay${count !== 1 ? "s" : ""} in ${col} ended ${period}`
      : `No stay in ${col} ended ${period}`;
  };

  const capNote = swimlanesNote(data, canExport);
  const changesNote = thresholdChangesNote(data, timeZone);
  // An empty column (#2913 AC-15): in Current mode no swimlane has a card in it.
  const isEmptyColumn = (col: string) => mode === "age" && data.column_stale_threshold_days !== undefined && !rowsCapped(data) && !data.age_excluded_incomplete_history && data.swimlanes.every((sw) => getAvg(sw, col) === null);

  // Split columns the reader has opened into their sub-columns (#2764); closed by default.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const toggle = (col: string) => setExpanded(prev => {
    const next = new Set(prev);
    if (!next.delete(col)) next.add(col);
    return next;
  });
  const openSubs = (col: string) => (expanded.has(col) ? subColumnsOf(data, col) : []);
  const anyOpen = activeCols.some(col => openSubs(col).length > 0);
  const headRows = anyOpen ? 2 : 1;
  // #3103: a button only where the drawer lists what the figure counted: a Current value. "In
  // period" counts ended stays, and a dash or "No cards" has nothing behind it.
  const openerFor = (col: string, sw: { id: number; name: string }, avg: number | null) => (mode === "age" && avg !== null ? onOpenCell?.(col, { id: sw.id, name: sw.name }) ?? null : null);
  const anyOpenable = activeCols.some(col => data.swimlanes.some(sw => openerFor(col, sw, getAvg(sw, col)) !== null));

  return (
      <div className="flex flex-col gap-4 min-w-0">
        {/* Description line — reserved height so toolbar doesn't jump */}
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 -mt-2">
          <p className="text-xs min-h-4 min-w-0 flex-1 basis-60 text-fg-tertiary">
            {mode === "throughput"
              ? <span>{`Average time in each stage for cards that exited ${period}`}</span>
              : <span>Average time cards in each stage have been there so far{anyOpenable && ". Select a value to see the cards behind it, in that swimlane and column"}</span>}
          </p>
          {/* #3304: at the right of the panel header (artboard 5), not below the legend. */}
          {onEditThresholds && (
            <button type="button" onClick={onEditThresholds} className="shrink-0 text-xs text-info rounded px-1 py-1 hover:bg-surface-hover [@media(pointer:coarse)]:min-h-11 focus:outline-none focus:ring-2 focus:ring-primary-emphasis">
              Edit column thresholds
            </button>
          )}
        </div>

        {/* A capped response says so above the rows it cut (#2548). */}
        {capNote && (
          <p id="dwell-swimlanes-note" className="text-xs text-fg-muted" data-testid="dwell-swimlanes-note">{capNote}</p>
        )}

        {/* Heatmap — capped vertically so it never consumes the full panel */}
        <div className="overflow-x-auto overflow-y-auto max-h-[40vh] min-w-0 rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:ring-inset" role="region" aria-label="Dwell time by swimlane and column" aria-describedby={capNote ? "dwell-swimlanes-note" : undefined} tabIndex={0} data-testid="dwell-scroller">
          {/* Empty state: no swimlanes yet — show a muted placeholder instead of a blank table */}
          {(!data.swimlanes || data.swimlanes.length === 0) && (
            <div className="flex flex-col items-center justify-center gap-2 py-8">
              <svg className="w-10 h-10 text-fg-faint" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 3h18v18H3V3zm0 4.5h18M7.5 3v18" />
              </svg>
              <p className="text-fg-tertiary text-sm font-medium">No analytics data yet</p>
              <p className="text-fg-tertiary text-xs">Move cards between columns to start generating heatmap data.</p>
            </div>
          )}
          <table className="text-sm border-collapse" aria-label="Dwell time heatmap">
            {/* One group per top header, so scope="colgroup" has columns to apply to (#2764). */}
            <colgroup />
            {activeCols.map(col => (
              <colgroup key={col} span={openSubs(col).length > 0 ? 1 + openSubs(col).length : 1} />
            ))}
            <colgroup />
            <thead>
              <tr className="text-left text-xs text-fg-tertiary uppercase tracking-wider">
                <th scope="col" rowSpan={headRows} className="pb-2 pr-4 font-medium sticky left-0 bg-surface">Swimlane</th>
                {activeCols.map(col => {
                  const open = openSubs(col).length > 0;
                  return (
                    // An open column heads its group: the total and one column per sub-column (#2764).
                    <th
                      key={col}
                      scope={open ? "colgroup" : "col"}
                      colSpan={open ? 1 + openSubs(col).length : 1}
                      rowSpan={open ? 1 : headRows}
                      className={`pb-2 px-3 font-medium text-center min-w-[90px]${open ? " border-b border-line-strong" : ""}`}
                    >
                      {subColumnsOf(data, col).length > 0 ? (
                        <button
                          type="button"
                          onClick={() => toggle(col)}
                          aria-expanded={expanded.has(col)}
                          title={`${expanded.has(col) ? "Hide" : "Show"} sub-columns of ${col}`}
                          className="inline-flex items-center gap-1 min-h-6 px-1 rounded uppercase tracking-wider font-medium hover:text-fg-secondary hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:ring-inset"
                        >
                          {col}
                          <svg className={`w-3 h-3 shrink-0 ${expanded.has(col) ? "rotate-90" : ""}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                          </svg>
                        </button>
                      ) : col}
                      {data.column_stale_threshold_days && col in data.column_stale_threshold_days && (
                        <span className="block normal-case tracking-normal font-normal" data-testid="dwell-column-threshold">
                          {data.column_stale_threshold_days[col] !== null && <ClockIcon size={12} className="mr-1" />}
                          {staleLimitShort(data.column_stale_threshold_days[col])}
                        </span>
                      )}
                    </th>
                  );
                })}
                <th scope="col" rowSpan={headRows} className="pb-2 px-3 font-medium text-center">Days first to last move</th>
              </tr>
              {anyOpen && (
                <tr className="text-xs text-fg-tertiary">
                  {activeCols.filter(col => openSubs(col).length > 0).map(col => (
                    <Fragment key={col}>
                      <th scope="col" className="py-1 px-3 font-medium text-center">Average</th>
                      {openSubs(col).map(sub => (
                        <th key={sub.sub_column_uid} scope="col" className="py-1 px-3 font-medium text-center min-w-[90px]">
                          <span className="block max-w-[12rem] break-words mx-auto" title={sub.name}>{sub.name}</span>
                          {sub.is_wait && <span className="block uppercase tracking-wide">Wait</span>}
                        </th>
                      ))}
                    </Fragment>
                  ))}
                </tr>
              )}
            </thead>
            <tbody>
              {data.swimlanes.map(sw => (
                <tr key={sw.id} className="border-t border-line">
                  <td className="py-1.5 pr-4 font-medium text-fg sticky left-0 bg-surface max-w-[12rem] break-words" title={sw.name}>
                    {sw.name}
                  </td>
                  {activeCols.map(col => {
                    const avg = getAvg(sw, col);
                    const tooltip = getTooltip(sw, col);
                    const limit = columnThreshold(data, col);
                    let tier = avg !== null && limit !== null ? heatLevel(avg, limit, warningPct) : null;
                    // The served average is rounded (6.96 reads 7.0); the server's flags
                    // compare the unrounded one, so they decide the tier (#2297, #2306).
                    // The server mirrors agingStage's warning rule, so the two agree.
                    const outlier = (mode === "age" ? sw.age_is_outlier : sw.throughput_is_outlier)?.[col];
                    const warning = (mode === "age" ? sw.age_is_warning : sw.throughput_is_warning)?.[col];
                    const served = (mode === "age" ? sw.age_heat_level : sw.throughput_heat_level)?.[col];
                    if (tier !== null && served) {
                      // The server's tier from the unrounded mean, with the 1-day floor on red
                      // too, so threshold 0 no longer takes red from a rounded 1.0 (#2331).
                      tier = served;
                    } else if (tier !== null && outlier !== undefined && warning !== undefined) {
                      // At a threshold of 0 the server calls every cell an outlier (mean >= 0) while the
                      // ratio divides by max(1, 0), so there the flag may only confirm a red the
                      // rounded value already shows. From 1 up the flag is exact and decides.
                      tier = warning ? "warning" : outlier && (tier === "high" || (limit ?? 0) >= 1) ? "high" : "ok";
                    } else if (tier === "high" && outlier === false) {
                      // A server older than the warning flag (#2306): only the top tier is exact.
                      // Under the threshold by the unrounded value: yellow only if a yellow band
                      // exists below it (off at 0, empty at 100), else green.
                      const warn = warningFraction(warningPct);
                      tier = warn !== null && warn < 1 ? "warning" : "ok";
                    }
                    // Under the warning band: uncolored (#3304).
                    const level = tier !== null && tier !== "ok" ? HEAT_LEVELS[tier] : null;
                    // Only "In period" is an average over a counted set of ended stays.
                    const stays = mode === "throughput" && avg !== null ? sw.throughput_card_count_per_column?.[col] || null : null;
                    // A split column (#2750): its work and wait means under the total, over the
                    // stays with a sub-column record, so on older history they need not add up to it.
                    const split = splitOfCell(sw, col, mode);
                    const subs = openSubs(col);
                    return (
                      <Fragment key={col}>
                        <td
                          className={`py-1.5 px-3 text-center rounded text-xs whitespace-nowrap ${level ? level.cls : "bg-surface text-fg-tertiary"}`}
                          title={split ? `${tooltip}. Of the stays with a sub-column record: work ${split.work}d, wait ${split.wait}d` : tooltip}
                        >
                          <CellContent open={openerFor(col, sw, avg)} col={col} lane={sw.name}>
                          {level && <span aria-hidden="true" className="mr-1 text-[10px] leading-none align-middle">{level.glyph}</span>}
                          {avg !== null ? `${avg}d` : isEmptyColumn(col) ? "No cards" : "—"}
                          {level && <span className="font-medium"> {level.label}</span>}
                          {split && subs.length === 0 && (
                            <span className="block text-xs leading-tight whitespace-nowrap" data-testid="dwell-split">
                              {`work ${split.work}d · wait ${split.wait}d`}
                            </span>
                          )}
                          {/* The sample size is text, not only a hover title: it says how far to trust the average (#2787). */}
                          {stays !== null && <span className="block whitespace-nowrap">{stays} {stays === 1 ? "stay" : "stays"}</span>}
                          </CellContent>
                        </td>
                        {/* Sub-column medians carry no heat tier: the threshold is for the whole column. */}
                        {subs.map(sub => {
                          const median = subMedianOfCell(sw, col, sub.sub_column_uid, mode);
                          const [one, many] = mode === "throughput" ? ["stay", "stays"] : ["card", "cards"];
                          return (
                            <td key={sub.sub_column_uid} className="py-1.5 px-3 text-center text-xs text-fg-secondary" data-testid="dwell-sub-cell">
                              {median?.median_days != null ? <span className="font-mono">{median.median_days}d</span> : <span className="text-fg-muted">—</span>}
                              {median && <span className="block whitespace-nowrap text-fg-tertiary">{median.sample_size} {median.sample_size === 1 ? one : many}</span>}
                            </td>
                          );
                        })}
                      </Fragment>
                    );
                  })}
                  <td className="py-1.5 px-3 text-center text-xs text-fg-tertiary">
                    {sw.deal_velocity_days !== null ? `${sw.deal_velocity_days}d` : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {anyOpen && (
          <p className="text-xs text-fg-tertiary" data-testid="dwell-sub-note">
            {mode === "throughput"
              ? "Each sub-column shows its own median time, from stays with a sub-column record, so they need not add up to the column's average. A median needs at least 5 stays; fewer shows —."
              : "Each sub-column shows its own median time so far, from cards with a sub-column record, so they need not add up to the column's average. A count is the cards now in the column that have spent time in that sub-column, not the cards in it now. A median needs at least 5 cards; fewer shows —."}
          </p>
        )}
        {/* "No exclusion is silent" (ADR #1532): Age mode names the cards it could not measure (#2834). */}
        {mode === "age" && excludedNote(data.age_excluded_incomplete_history ?? 0) && (
          <p className="text-xs text-fg-tertiary" data-testid="dwell-age-excluded">{excludedNote(data.age_excluded_incomplete_history ?? 0)}</p>
        )}
        {changesNote && <ThresholdChangesCard note={changesNote} />}
        <HeatmapLegend warningPct={warningPct} />
        {doneCols.size > 0 && (
          <p className="text-xs text-fg-tertiary">
            {doneCols.size} done {doneCols.size === 1 ? "column" : "columns"} not shown
          </p>
        )}
      </div>
  );
}
