import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { chartTint } from "../../utils/chartScale";
import { getCardStageHistory } from "../../api/cards";
import type { Card, CardStageHistory, Column } from "../../types";
import { formatDateTimeUser, type UserDatePrefs } from "../../utils/date";
import { buildStageVisits, daysLabel, type StageVisit } from "../../utils/stageHistory";
import { BlockedFilledIcon } from "../Common/StatusIcons";
import SectionLoadFailure from "./SectionLoadFailure";
import SectionSkeleton from "./SectionSkeleton";

/** The list shows this many visits, the latest ones, until "Show N earlier visits". */
const VISITS_SHOWN = 8;
/** Past this many visits the 3px gaps, then the 3px floor, drop to 1px, so a 320px phone still shows the current visit. */
const DENSE_GAPS = 40;
const DENSE_BAR = 60;

interface Props {
  boardId: number;
  card: Card;
  columns: Column[];
  userPrefs?: UserDatePrefs | null;
  /** Whether the failed read is on screen, so CardDetail holds Progress open (#3175 Rule A). */
  onErrorChange?: (failed: boolean) => void;
}

const fill = (current: boolean) => ({ backgroundColor: chartTint(current ? 1 : 0.4) });

/**
 * Time per stage (#2905, visit by visit since #1388), in the opened card's
 * Progress section: every stay of the card in a column, as one proportional
 * bar plus a list that says the same in words. The stays come from the server
 * (`stage-history/`), which reads them the way the board's dwell metrics do,
 * so an archived card stops at the archive. It refetches when the card moves,
 * changes, is archived or is blocked, so a move made in another session shows
 * up while the card stays open. A failed read says so with Retry, never an
 * empty list (card-detail.md, States).
 */
export default function CardTimePerStage({ boardId, card, columns, userPrefs = null, onErrorChange }: Props) {
  // Kept with its card, so stepping to another card never shows the last one's history (#449).
  const [loaded, setLoaded] = useState<{ cardId: number; history: CardStageHistory; at: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [expandedFor, setExpandedFor] = useState<number | null>(null);
  const headingId = useId();
  const listId = useId();

  useEffect(() => {
    let live = true;
    setFailed(false);
    getCardStageHistory(boardId, card.id)
      .then((history) => { if (live) setLoaded({ cardId: card.id, history, at: Date.now() }); })
      .catch(() => { if (live) { setLoaded(null); setFailed(true); } });
    return () => { live = false; };
  }, [boardId, card.id, card.version, card.column, card.swimlane, card.archived_at, card.blocked_at, attempt]);
  useEffect(() => { onErrorChange?.(failed); }, [onErrorChange, failed]);

  const headingRef = useRef<HTMLHeadingElement>(null);
  // Retry unmounts itself, so focus moves to the heading first rather than being dropped.
  const retry = useCallback(() => { headingRef.current?.focus(); setLoaded(null); setAttempt((n) => n + 1); }, []);

  const current = loaded?.cardId === card.id ? loaded : null;
  const visits = useMemo(() => (current ? buildStageVisits(current.history, columns, current.at) : []), [current, columns]);
  const loading = current === null && !failed;
  const expanded = expandedFor === card.id;
  const hidden = Math.max(0, visits.length - VISITS_SHOWN);
  const manyLanes = new Set(visits.map((v) => v.lane)).size > 1;

  return (
    <div data-testid="card-time-per-stage" aria-busy={loading}>
      <h4 id={headingId} ref={headingRef} tabIndex={-1} className="text-xs font-semibold uppercase tracking-wide text-fg-muted mb-2 focus:outline-none">Time per column</h4>
      {failed ? (
        <SectionLoadFailure what="time per column" onRetry={retry} />
      ) : loading ? (
        <SectionSkeleton rows={2} testId="time-per-stage-skeleton" />
      ) : visits.length === 0 ? (
        <p className="text-xs text-fg-muted italic">No movement recorded yet.</p>
      ) : (
        <>
          <StageBar visits={visits} />
          {hidden > 0 && (
            <button
              type="button"
              aria-expanded={expanded}
              aria-controls={listId}
              onClick={() => setExpandedFor(expanded ? null : card.id)}
              className="mt-2 -ml-2 inline-flex items-center rounded px-2 py-1 text-xs text-fg-secondary hover:text-fg hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11"
            >
              {expanded ? "Show fewer" : `Show ${hidden} earlier ${hidden === 1 ? "visit" : "visits"}`}
            </button>
          )}
          <ol id={listId} aria-labelledby={headingId} className="mt-2 space-y-2 text-sm">
            {(expanded ? visits : visits.slice(hidden)).map((v) => (
              <VisitRow
                key={v.key}
                visit={v}
                userPrefs={userPrefs}
                showLane={manyLanes}
                archived={card.archived_at !== null && v === visits[visits.length - 1]}
              />
            ))}
          </ol>
        </>
      )}
    </div>
  );
}

/** The bar: one piece per measured visit, wide as it was long. Decorative beyond its name; the list has the detail. */
function StageBar({ visits }: { visits: StageVisit[] }) {
  const measured = visits.filter((v) => v.ms !== null);
  if (measured.length === 0) return null;
  const floor = measured.length > DENSE_BAR ? 1 : 3;
  const gap = measured.length > DENSE_GAPS ? 1 : 3;
  const blocked = measured.some((v) => v.blocked.length > 0);
  return (
    <div
      className="flex w-full overflow-hidden"
      role="img"
      aria-label={`Time per column, ${visits.length} ${visits.length === 1 ? "visit" : "visits"}. Details in the list below.`}
    >
      {measured.map((v, i) => (
        <div
          key={v.key}
          data-testid="time-per-stage-segment"
          data-current={v.current ? "true" : "false"}
          data-lane-change={v.laneChangeFrom !== null ? "true" : undefined}
          className="group/visit"
          style={{ flexGrow: Math.max(v.ms ?? 0, 1), flexBasis: 0, minWidth: floor, marginLeft: i === 0 || v.laneChangeFrom !== null ? 0 : gap }}
        >
          <div
            style={fill(v.current)}
            className={`h-2.5 group-first/visit:rounded-l-full group-last/visit:rounded-r-full ${v.laneChangeFrom !== null ? "border-l-2 border-fg" : ""}`}
          />
          {blocked && (
            <div className="relative mt-0.5 h-1 overflow-hidden">
              {v.blocked.map((b) => (
                <span
                  key={b.from}
                  data-testid="time-per-stage-blocked"
                  className="absolute inset-y-0 bg-danger"
                  style={{ left: `${b.offset * 100}%`, width: `${b.share * 100}%` }}
                />
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function VisitRow({ visit: v, userPrefs, showLane, archived }: { visit: StageVisit; userPrefs: UserDatePrefs | null; showLane: boolean; archived: boolean }) {
  const when = (iso: string) => formatDateTimeUser(iso, userPrefs);
  const laneChange = v.laneChangeFrom !== null;
  const dates = v.from === null
    ? "Entry not recorded"
    : v.to !== null
      ? `${when(v.from)} to ${when(v.to)}${archived ? " (archived)" : ""}`
      : v.current ? `Since ${when(v.from)}` : `From ${when(v.from)}, end not recorded`;
  return (
    <li data-testid="time-per-stage-visit">
      <div className={`flex justify-between gap-3 ${v.current ? "font-semibold text-fg" : "text-fg-secondary"}`}>
        <span className="flex items-start gap-2 min-w-0">
          {/* One line tall, so the marker stays on the first line of a name that wraps. */}
          <span aria-hidden="true" className="flex h-5 w-2.5 shrink-0 items-center justify-center">
            {laneChange
              ? <span className="h-3 w-0.5 bg-fg" />
              : <span className={`h-2.5 w-2.5 rounded-sm ${v.ms === null ? "border border-line-boundary" : ""}`} style={v.ms === null ? undefined : fill(v.current)} />}
          </span>
          <span className="min-w-0 break-words">
            {laneChange ? `Lane change in ${v.name}: ${v.laneChangeFrom} to ${v.lane || "a deleted lane"}` : v.name}
            {v.current && " (current)"}
          </span>
        </span>
        <span className="shrink-0 tabular-nums">{v.ms === null ? "Not measured" : daysLabel(v.ms)}</span>
      </div>
      <div className="pl-[18px] text-xs text-fg-tertiary break-words">
        {v.restored && <p>Restored from archive</p>}
        {v.returned && <p>Returned here; the trip in between was not recorded</p>}
        <p>{dates}</p>
        {showLane && !laneChange && v.lane && <p>Lane: {v.lane}</p>}
        {v.repeat && <p>Visit {v.repeat.n} of {v.repeat.of}{v.repeat.totalMs !== null && `, ${daysLabel(v.repeat.totalMs)} in total`}</p>}
        {v.blocked.map((b) => (
          <p key={b.from} className="flex items-start gap-1">
            <BlockedFilledIcon className="mt-0.5 h-3 w-3 shrink-0 text-danger" />
            <span className="min-w-0">
              Blocked {daysLabel(b.ms)}, {b.to === null ? `since ${when(b.from)}` : `${when(b.from)} to ${when(b.to)}`}
            </span>
          </p>
        ))}
      </div>
    </li>
  );
}
