import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { chartTint } from "../../utils/chartScale";
import { getCardMovements } from "../../api/cards";
import type { Card, CardMovement, Column } from "../../types";
import { computeTimeInColumns, type ColumnDwell } from "../../utils/cardPeek";
import SectionSkeleton from "./SectionSkeleton";

/** A key that a deleted column's name cannot collide with a live column's id. */
const dwellKey = (d: Pick<ColumnDwell, "columnId" | "name">) =>
  d.columnId != null ? `col:${d.columnId}` : `name:${d.name}`;

interface Props {
  boardId: number;
  card: Card;
  columns: Column[];
  /** Whether the failed read is on screen, so CardDetail holds Progress open (#3175 Rule A). */
  onErrorChange?: (failed: boolean) => void;
}

/**
 * Time per stage (#2905), in the opened card's Progress section: how long the
 * card has spent in each column, as one proportional bar plus a list, current
 * stage in bold. It took over from the removed peek sheet's "Time in each
 * column" (#2892), which is why it reads the same movement log through the
 * same `computeTimeInColumns`. It refetches when the card moves or changes
 * (version or column), so a move made in another session shows up while the
 * card stays open. A failed read says so with Retry, never an empty list
 * (card-detail.md, States).
 */
export default function CardTimePerStage({ boardId, card, columns, onErrorChange }: Props) {
  const [movements, setMovements] = useState<CardMovement[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    setFailed(false);
    getCardMovements(boardId, card.id)
      .then((rows) => { if (live) setMovements(rows); })
      .catch(() => { if (live) { setMovements(null); setFailed(true); } });
    return () => { live = false; };
  }, [boardId, card.id, card.version, card.column, attempt]);
  useEffect(() => { onErrorChange?.(failed); }, [onErrorChange, failed]);

  const headingRef = useRef<HTMLHeadingElement>(null);
  // Retry unmounts itself, so focus moves to the heading first rather than being dropped.
  const retry = useCallback(() => { headingRef.current?.focus(); setMovements(null); setAttempt((n) => n + 1); }, []);
  const fill = (current: boolean) => ({ backgroundColor: chartTint(current ? 1 : 0.4) });

  const dwell = useMemo(
    () => (movements ? computeTimeInColumns(card, movements, columns) : []),
    [card, movements, columns],
  );
  const totalMs = dwell.reduce((sum, d) => sum + d.ms, 0);
  const loading = movements === null && !failed;

  return (
    <div data-testid="card-time-per-stage" aria-busy={loading}>
      <h4 ref={headingRef} tabIndex={-1} className="text-xs font-semibold uppercase tracking-wide text-fg-muted mb-2 focus:outline-none">Time per stage</h4>
      {failed ? (
        // Same shape as the Next action panel's failed read: the alert is the message only.
        <p className="flex flex-wrap items-center gap-2 text-xs">
          <span role="alert" className="text-danger">Failed to load time per stage. Please try again.</span>
          <button
            type="button"
            onClick={retry}
            className="inline-flex items-center rounded border border-line-strong px-2 py-0.5 text-xs font-medium text-fg hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis max-sm:min-h-11"
          >
            Retry
          </button>
        </p>
      ) : loading ? (
        <SectionSkeleton rows={2} testId="time-per-stage-skeleton" />
      ) : dwell.length === 0 ? (
        <p className="text-xs text-fg-muted italic">No movement recorded yet.</p>
      ) : (
        <>
          <div
            className="flex h-2.5 w-full overflow-hidden rounded-full bg-sunken"
            role="img"
            aria-label={`Time per stage: ${dwell.map((d) => `${d.name} ${d.days} ${d.days === 1 ? "day" : "days"}`).join(", ")}`}
          >
            {dwell.map((d) => (
              <span
                key={dwellKey(d)}
                data-testid="time-per-stage-segment"
                data-current={d.current ? "true" : "false"}
                style={{ ...fill(d.current), width: `${totalMs > 0 ? Math.max((d.ms / totalMs) * 100, 2) : 100 / dwell.length}%` }}
                className="h-full border-r border-surface last:border-r-0"
              />
            ))}
          </div>
          <ul className="mt-2 space-y-1 text-sm">
            {dwell.map((d) => (
              <li key={dwellKey(d)} className={`flex justify-between gap-3 ${d.current ? "font-semibold text-fg" : "text-fg-secondary"}`}>
                <span className="flex items-center gap-2 min-w-0">
                  <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-sm" style={fill(d.current)} />
                  <span className="break-words">{d.name}</span>
                  {d.current && <span className="sr-only">(current stage)</span>}
                </span>
                <span className="shrink-0">{d.days} d</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
