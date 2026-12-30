import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getBoardSummary } from "../../api/boards";
import { analyticsErrorKind, analyticsErrorMessage, analyticsErrorRetryable, cancelableWait, withAnalyticsBusyRetry } from "../../api/analyticsErrors";
import type { AnalyticsErrorKind } from "../../api/analyticsErrors";
import type { BoardSummary } from "../../types";
import { parseExtensionPanels } from "./parseExtensionPanels";
import ExtensionPanels from "./ExtensionPanels";

interface Props {
  boardId: number;
  columns: string[];
  /**
   * Rendered first inside the scroll root, above the swimlane table (#2664: Summary widgets).
   * The table's loading and error states render below it, so neither hides the other.
   */
  before?: ReactNode;
  /** #3103: opens the board narrowed to a swimlane; without it the names are plain text. */
  onOpenSwimlane?: (swimlaneId: number) => void;
}

export default function SummaryView({ boardId, columns, before, onOpenSwimlane }: Props) {
  const [data, setData] = useState<BoardSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<AnalyticsErrorKind | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Every state renders the same root <div>, so React keeps one DOM node across loading,
  // refusal and loaded. Retry focuses it, so focus survives the button unmounting (#2428).
  const regionRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let current = true;
    // The summary is admitted through the analytics limits (#2428): a busy server is retried
    // once after Retry-After. Unmount or a board change aborts the request and any pending retry (#2776).
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    withAnalyticsBusyRetry(() => getBoardSummary(boardId, { signal: controller.signal }), cancelableWait, controller.signal)
      .then((d) => { if (current) { setData(d); setLoading(false); } })
      .catch((reason: unknown) => { if (current) { setError(analyticsErrorKind(reason)); setLoading(false); } });
    return () => { current = false; controller.abort(); };
  }, [boardId, attempt]);

  // Hook sits above the early returns; the parser tolerates a missing key.
  const panels = useMemo(() => parseExtensionPanels(data?.extension_panels), [data]);

  // One scroll root in every state: Retry focuses it, so focus survives the button unmounting (#2428),
  // and `before` stays mounted while the table loads or fails.
  let body: ReactNode;
  if (loading) {
    body = (
      <div className="py-12 flex items-center justify-center text-fg-tertiary">
        Loading summary…
      </div>
    );
  } else if (error) {
    body = (
      <div className="py-12 flex flex-col items-center justify-center gap-2">
        <p role="alert" className="text-sm text-danger">
          {analyticsErrorMessage(error, { noPeriod: true }) ?? "Failed to load summary."}
        </p>
        {/* Too much history is not retried: the same request would be refused again (#2428). */}
        {analyticsErrorRetryable(error) && (
          <button
            type="button"
            onClick={() => {
              regionRef.current?.focus();
              setAttempt((n) => n + 1);
            }}
            className="px-3 py-1.5 text-sm rounded border border-line-strong bg-surface text-fg-secondary hover:text-fg hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          >
            Retry
          </button>
        )}
      </div>
    );
  } else if (data) {
    body = (
      <>
      {/* The table scrolls in its own box, so on a phone it never drags the notices and panels sideways (#3145). */}
      <div role="group" aria-label="Swimlane summary table" tabIndex={0} className="overflow-x-auto rounded p-0.5 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis">
        <table className="w-full text-sm border-collapse">
          <thead>
            <tr className="border-b border-line text-xs text-fg-muted uppercase tracking-wider">
              {/* Row 1: Section headers */}
              <th className="pb-2 pr-4 font-medium text-left sticky left-0 z-10 bg-sunken" rowSpan={2}>Swimlane</th>
              <th className="pb-2 pr-4 font-medium text-right" rowSpan={2}>Cards</th>
              {/* #1149 — blocked now, manual or relation (the card's is_blocked). */}
              <th className="pb-2 pr-4 font-medium text-right" rowSpan={2}>Blocked</th>
              <th className="pb-2 pr-6 font-medium" rowSpan={2}>Column Distribution</th>
              <th className="pb-2 pr-4 font-medium text-right" rowSpan={2}>Finished (7d)</th>
              <th className="pb-2 pr-4 font-medium text-right" rowSpan={2}>Finished (30d)</th>
              <th className="pb-2 font-medium text-center border-l border-line pl-4" colSpan={2}>
                Metrics (30d)
              </th>
            </tr>
            <tr className="border-b border-line text-xs text-fg-muted uppercase tracking-wider">
              <th className="pb-2 font-medium text-right border-l border-line pl-4">Active</th>
              <th className="pb-2 font-medium text-right pl-4">Avg cycle (days)</th>
            </tr>
          </thead>
          <tbody>
            {data.swimlanes.map((row) => {
              const total = row.total_cards || 1;
              return (
                <tr key={row.id} className="group border-b border-line hover:bg-surface/50">
                  {/* z-10: keeps the pinned cell above any row content that forms a stacking context (#3533). */}
                  <td className="py-2 pr-4 sticky left-0 z-10 bg-sunken group-hover:bg-surface">
                    {/* The name's max-width caps an unbroken token; `break-words` keeps the column's
                        min-content at the longest word, so ordinary words are never split (#3145). */}
                    <div className="flex items-center gap-2">
                      <span className="color-dot w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: row.color }} />
                      {onOpenSwimlane ? (
                        // #3103: a row leads to its cards: the board, narrowed to this swimlane.
                        <button
                          type="button"
                          onClick={() => onOpenSwimlane(row.id)}
                          aria-label={`Show ${row.name} on the board`}
                          title={`Show ${row.name} on the board`}
                          className="font-medium text-info text-left break-words max-w-[min(16rem,45vw)] min-h-6 rounded hover:underline focus:outline-none focus:ring-2 focus:ring-primary-emphasis max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11"
                        >
                          {row.name}
                        </button>
                      ) : (
                        <span className="font-medium text-fg break-words max-w-[min(16rem,45vw)]">{row.name}</span>
                      )}
                    </div>
                  </td>
                  <td className="py-2 pr-4 text-right font-mono text-fg-secondary">{row.total_cards}</td>
                  <td className="py-2 pr-4 text-right font-mono" data-testid="summary-blocked-count">
                    {(row.blocked_cards ?? 0) > 0
                      ? <span className="text-danger font-semibold">{row.blocked_cards}</span>
                      : <span className="text-fg-muted">—</span>}
                  </td>
                  <td className="py-2 pr-6">
                    <div className="flex h-5 rounded overflow-hidden border border-line-boundary min-w-[120px]" style={{ width: 200 }}>
                      {columns.map((col, idx) => {
                        const count = row.stage_distribution[col] ?? 0;
                        const pct = (count / total) * 100;
                        const initials = col.slice(0, 2).toUpperCase();
                        // text-xs (12px) needs more horizontal room than the old text-[8px]
                        // did, so the reveal threshold moves up too — below it the segment
                        // stays unlabeled (title still carries the "{column}: {count}" name)
                        // rather than clipping bold initials against the segment edge.
                        const showInitials = pct >= 12;
                        return (
                          <div
                            key={col}
                            title={`${col}: ${count}`}
                            className={`overflow-hidden flex items-center justify-center text-xs font-bold text-fg leading-none ${count > 0 ? "border-l border-line-boundary first:border-l-0" : ""}`}
                            style={{
                              width: `${pct}%`,
                              // #3581: alpha on the fill only, never `opacity`, which fades the label with it.
                              // Capped below 0.55 so `text-fg` holds 4.5:1 in dark on a hovered row too.
                              backgroundColor: `rgb(var(--primary-soft) / ${0.4 + (idx / columns.length) * 0.15})`,
                            }}
                          >
                            {showInitials ? initials : ""}
                          </div>
                        );
                      })}
                    </div>
                  </td>
                  <td className="py-2 pr-4 text-right font-mono">
                    <span className={row.velocity_7d > 0 ? "text-success font-semibold" : "text-fg-tertiary"}>
                      {row.velocity_7d}
                    </span>
                  </td>
                  <td className="py-2 pr-4 text-right font-mono">
                    <span className={row.velocity_30d > 0 ? "text-success font-semibold" : "text-fg-tertiary"}>
                      {row.velocity_30d}
                    </span>
                  </td>
                  {/* New #342 metrics columns */}
                  <td className="py-2 text-right font-mono text-fg-secondary border-l border-line pl-4">
                    {row.active_cards > 0 ? row.active_cards : <span className="text-fg-muted">—</span>}
                  </td>
                  <td className="py-2 text-right font-mono text-fg-secondary pl-4">
                    {row.avg_cycle_days != null ? row.avg_cycle_days : <span className="text-fg-muted">—</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <ExtensionPanels panels={panels} />
      </>
    );
  }

  return (
    <div ref={regionRef} tabIndex={-1} className="flex-1 relative overflow-auto p-4 bg-sunken focus:outline-none">
      {before}
      {body}
    </div>
  );
}
