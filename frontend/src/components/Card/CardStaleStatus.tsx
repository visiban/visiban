import { useEffect, useRef } from "react";
import type { Card, Column } from "../../types";
import { agingReference } from "../../utils/agingTint";
import { effectiveStaleDays, staleSourceLabel } from "../../utils/staleness";
import { formatDateStr, todayInTimezone } from "../../utils/date";
import { instanceTimezone } from "../../utils/instanceTimezone";

interface Props {
  card: Card;
  column: Column | undefined;
  boardStalenessDays: number;
  userDateFormat: string;
  /** Bumped by "Why is this stale?": the row scrolls into view and takes focus. */
  focusRequest?: number;
  /** The request was honored: the owner drops it, so a tab switch back does not take focus again. */
  onFocused?: () => void;
}

/**
 * The opened card's Status row (#2913 AC-10): how long it has been in its column, since when,
 * and against which number. Nothing for a done column, a planned card or an unknown column.
 */
export default function CardStaleStatus({ card, column, boardStalenessDays, userDateFormat, focusRequest, onFocused }: Props) {
  const ref = useRef<HTMLParagraphElement>(null);
  const since = column && !column.is_done ? agingReference(card) : null;
  const shown = since !== null;

  useEffect(() => {
    if (!focusRequest || !shown) return;
    // After the sheet's own initial focus has run.
    const t = setTimeout(() => {
      ref.current?.scrollIntoView?.({ block: "center" });
      ref.current?.focus();
      onFocused?.();
    }, 0);
    return () => clearTimeout(t);
  }, [focusRequest, shown, onFocused]);

  if (!column || since === null) return null;
  const days = Math.max(0, Math.floor((Date.now() - Date.parse(since)) / 86_400_000));
  const limit = effectiveStaleDays(column, boardStalenessDays);
  const date = formatDateStr(todayInTimezone(instanceTimezone(), new Date(since)), userDateFormat);
  return (
    <p ref={ref} tabIndex={-1} data-testid="card-stale-status" className="text-xs text-fg-secondary rounded px-1 py-0.5 focus:outline-none focus:ring-2 focus:ring-primary-emphasis">
      <span className="font-semibold text-fg">Status:</span>{" "}
      {`In ${column.name} for ${days} ${days === 1 ? "day" : "days"}, since ${date}. `}
      {limit === null
        ? "This column never goes stale."
        : `${card.is_stale ? "Stale" : "Goes stale"} after ${limit} days (${staleSourceLabel(column.staleness_source)}).`}
      {" Age counts from when the card entered the column."}
    </p>
  );
}
