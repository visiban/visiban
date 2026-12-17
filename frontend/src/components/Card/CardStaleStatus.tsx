import { useEffect, useRef, useState } from "react";
import type { Card, Column } from "../../types";
import { agingReference } from "../../utils/agingTint";
import { effectiveStaleDays, staleReaderFact, staleSummary, staleWhy } from "../../utils/staleness";
import { formatDateStr, todayInTimezone } from "../../utils/date";
import { instanceTimezone } from "../../utils/instanceTimezone";

interface Props {
  card: Card;
  column: Column | undefined;
  boardStalenessDays: number;
  userDateFormat: string;
  /** #3194: board admins see the threshold and source inline; everyone else sees the fact, and the rest behind "Why is this stale?". Absent = reader. */
  canConfigureColumns?: boolean;
  /** Bumped by "Why is this stale?": the row scrolls into view and takes focus. */
  focusRequest?: number;
  /** The request was honored: the owner drops it, so a tab switch back does not take focus again. */
  onFocused?: () => void;
}

/**
 * The opened card's Status row (#2913 AC-10): how long it has been in its column, since when,
 * and against which number. Nothing for a done column, a planned card or an unknown column.
 */
export default function CardStaleStatus({ card, column, boardStalenessDays, userDateFormat, canConfigureColumns = false, focusRequest, onFocused }: Props) {
  const ref = useRef<HTMLParagraphElement>(null);
  const since = column && !column.is_done ? agingReference(card) : null;
  const shown = since !== null;
  const [whyOpen, setWhyOpen] = useState(false);

  useEffect(() => {
    if (!focusRequest || !shown) return;
    // After the sheet's own initial focus has run.
    // A reader asking "Why is this stale?" gets the threshold and source opened for them.
    setWhyOpen(true);
    const t = setTimeout(() => {
      ref.current?.scrollIntoView?.({ block: "center" });
      ref.current?.focus();
      onFocused?.();
    }, 0);
    return () => clearTimeout(t);
  }, [focusRequest, shown, onFocused]);

  if (!column || since === null) return null;
  const ageDays = Math.max(0, (Date.now() - Date.parse(since)) / 86_400_000);
  const limit = effectiveStaleDays(column, boardStalenessDays);
  const date = formatDateStr(todayInTimezone(instanceTimezone(), new Date(since)), userDateFormat);
  return (
    <p ref={ref} tabIndex={-1} data-testid="card-stale-status" className="text-xs text-fg-secondary rounded px-1 py-0.5 focus:outline-none focus:ring-2 focus:ring-primary-emphasis">
      <span className="font-semibold text-fg">Status:</span>{" "}
      {canConfigureColumns ? (
        <>
          {`In ${column.name} for ${Math.floor(ageDays)} ${Math.floor(ageDays) === 1 ? "day" : "days"}, since ${date}. `}
          {`${staleSummary(limit, column.staleness_source, card.is_stale ? "stale" : "fresh")}.`}
          {" Age counts from when the card entered the column."}
        </>
      ) : (
        <>
          {`${staleReaderFact(ageDays, column.name, limit, card.is_stale)}, since ${date}.`}
          {" "}
          <button type="button" className="inline-flex items-center rounded px-1 text-info underline underline-offset-2 focus:outline-none focus:ring-2 focus:ring-primary-emphasis max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11" aria-expanded={whyOpen} onClick={() => setWhyOpen((o) => !o)}>Why is this stale?</button>
          {whyOpen && ` ${staleWhy(limit, column.staleness_source)}. Age counts from when the card entered the column.`}
        </>
      )}
    </p>
  );
}
