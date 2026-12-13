import { memo } from "react";
import type { FlowBlocked } from "../../../types";
import { formatBlockedDuration } from "../../../utils/blockedState";
import { blockedSubtitle } from "./flowFormat";
import HelpLink from "../../Common/HelpLink";
import { PanelPlaceholder } from "./FlowChartPanels";
import type { Result } from "./useAnalyticsOverviewData";

/**
 * Blocked time for display: one decimal from a day up (6.5d, as the redesign
 * draws it; `formatBlockedDuration` would floor it to "6d"), hours below a day,
 * never a misleading "0d".
 */
export const blockedTimeText = (days: number) =>
  days >= 1 ? `${Math.round(days * 10) / 10}d` : formatBlockedDuration(days * 86_400_000, 1);

interface Props {
  /** Undefined until the first answer. */
  blocked: Result<FlowBlocked> | undefined;
  days: number;
  /** #3105: the explicit window the figures cover, named instead of the last `days`. */
  fromDate?: string;
  toDate?: string;
  /** The data was fetched without External blocks (#3020). */
  excludeExternalBlocks?: boolean;
}

/**
 * Region 9, right (#2263): block reasons ranked by total time blocked, from
 * `metrics/blocked` so the page's filters apply. When no block overlapped the
 * period it shows an empty state that names the next action (#2457), and
 * Cycle time keeps its half width.
 */
function BlockedSection({ blocked, days, fromDate, toDate, excludeExternalBlocks = false }: Props) {
  const data = blocked?.data;
  if (!data) return <PanelPlaceholder title="Why cards get blocked" failed={blocked?.error !== undefined} height="h-24" />;
  if (data.total.blocks === 0 && data.reasons.length === 0) {
    // Not hidden (#2457): the empty panel says what to do next, so "why is it stuck" always has an answer slot.
    return (
      <section
        aria-labelledby="analytics-blocked-heading"
        className="bg-surface border border-line rounded-lg p-4 flex flex-col gap-2 min-w-0"
        data-testid="analytics-blocked"
      >
        <div className="flex items-center gap-2"><h2 id="analytics-blocked-heading" className="text-sm font-semibold text-fg">Why cards get blocked</h2><HelpLink topic="analytics.blocked" /></div>
        <p className="text-sm text-fg-tertiary" data-testid="analytics-blocked-empty">
          {excludeExternalBlocks
            ? "No Internal or uncategorized block reasons in this period. External blocks are excluded."
            : "No block reasons recorded in this period. Mark a card as blocked and give a reason on the board, and the reasons rank here by time blocked."}
        </p>
      </section>
    );
  }

  const reasons = [...data.reasons].sort((a, b) => b.days - a.days);
  const max = Math.max(...reasons.map((r) => r.days), 0);
  // Where most blocks started: the column with the most blocks (ties keep column order).
  const top = data.columns.reduce<FlowBlocked["columns"][number] | null>(
    (best, c) => (c.blocks > (best?.blocks ?? 0) ? c : best), null,
  );
  const totalBlocks = data.total.blocks;
  return (
    <section
      aria-labelledby="analytics-blocked-heading"
      className="bg-surface border border-line rounded-lg p-4 flex flex-col gap-3 min-w-0"
      data-testid="analytics-blocked"
    >
      <div>
        <div className="flex items-center gap-2"><h2 id="analytics-blocked-heading" className="text-sm font-semibold text-fg">Why cards get blocked</h2><HelpLink topic="analytics.blocked" /></div>
        <p className="text-xs text-fg-tertiary">{blockedSubtitle(data, days, { fromDate, toDate })}</p>
      </div>
      <ol className="flex flex-col gap-3" aria-label="Block reasons">
        {reasons.map((r) => (
          <li key={r.reason} className="min-w-0">
            <div className="flex items-baseline justify-between gap-2 text-sm">
              <span className="text-fg break-words min-w-0" title={r.reason}>{r.reason}</span>
              <span className="font-mono text-fg-secondary shrink-0">{blockedTimeText(r.days)} · {r.blocks}</span>
            </div>
            <div className="mt-1 h-1.5 rounded-full bg-surface-hover" aria-hidden="true">
              <div className="h-full rounded-full bg-danger" style={{ width: `${max > 0 ? Math.max(2, (r.days / max) * 100) : 0}%` }} />
            </div>
          </li>
        ))}
      </ol>
      <p className="text-xs text-fg-tertiary">
        Days blocked · number of blocks.
        {top && totalBlocks > 0 && ` ${top.blocks} of ${totalBlocks} ${totalBlocks === 1 ? "block" : "blocks"} started in ${top.column_name}.`}
      </p>
    </section>
  );
}

// Memoized (#2786): a board update re-renders the page around it.
export default memo(BlockedSection);
