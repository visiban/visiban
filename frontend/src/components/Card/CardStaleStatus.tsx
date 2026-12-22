import { useState } from "react";
import type { Card, Column } from "../../types";
import { staleClock } from "../../utils/staleClock";
import { isWaiting, waitingStaleText } from "../../utils/cardWaiting";
import { effectiveStaleDays, staleClockNote, staleReaderFact, staleReleasedClause, staleWhyAdmin, staleWhyReader } from "../../utils/staleness";

interface Props {
  card: Card;
  column: Column | undefined;
  boardStalenessDays: number;
  userDateFormat: string;
  /** #3194: board admins see the threshold and source inline; everyone else sees the fact, and the rest behind "Why is this stale?". Absent = reader. */
  canConfigureColumns?: boolean;
}

/**
 * The opened card's Status row (#2913 AC-10): how long it has been in its column, since when,
 * and against which number. Nothing for a done column, a planned card or an unknown column.
 */
export default function CardStaleStatus({ card, column, boardStalenessDays, userDateFormat, canConfigureColumns = false }: Props) {
  const clock = staleClock(card, column, userDateFormat);
  const [whyOpen, setWhyOpen] = useState(false);

  if (!column || clock === null) return null;
  const { ageDays, sinceOn: date, releasedOn } = clock;
  const limit = effectiveStaleDays(column, boardStalenessDays);
  const why = { ageDays, columnName: column.name, limit, source: column.staleness_source, releasedOn };
  const waitingText = card.blocked_until && isWaiting(card) ? waitingStaleText(card.blocked_until, ageDays, column.name) : null;
  // A released card counts from its release, not from column entry (#3200).
  const sinceText = releasedOn ? staleReleasedClause(releasedOn) : `since ${date}`;
  return (
    <p data-testid="card-stale-status" className="text-xs text-fg-secondary rounded px-1 py-0.5 focus:outline-none focus:ring-2 focus:ring-primary-emphasis">
      <span className="font-semibold text-fg">Status:</span>{" "}
      {waitingText !== null ? waitingText : canConfigureColumns ? (
        <>
          {`${staleWhyAdmin(why)}.`}
          {` ${staleClockNote(releasedOn)}`}
        </>
      ) : (
        <>
          {`${staleReaderFact(ageDays, column.name, limit, card.is_stale)}, ${sinceText}.`}
          {" "}
          <button type="button" className="inline-flex items-center rounded px-1 text-info underline underline-offset-2 focus:outline-none focus:ring-2 focus:ring-primary-emphasis max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11" aria-expanded={whyOpen} onClick={() => setWhyOpen((o) => !o)}>Why is this stale?</button>
          {whyOpen && ` ${staleWhyReader(why)}`}
        </>
      )}
    </p>
  );
}
