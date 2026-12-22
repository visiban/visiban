import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { listMyCards } from "../../api/cards";
import type { MyCardRow, MyCardsPage } from "../../types";
import { Button, CardHeading } from "../Page";
import { BlockedFilledIcon } from "../Common/StatusIcons";
import UrgencyGlyph from "../Card/UrgencyGlyph";
import { waitingDay } from "../../utils/cardWaiting";
import { cardLink } from "../../utils/cardActions";
import { formatDueDate } from "../../utils/date";
import { instanceTimezone } from "../../utils/instanceTimezone";
import { capSideList } from "./homeModel";
import SideListToggle from "./SideListToggle";

export const MY_CARDS_EMPTY_COPY = "No open cards are assigned to you. Cards assigned to you on any board show up here.";
export const MY_CARDS_ERROR_COPY = "Couldn't load your cards.";

/**
 * One "My cards" row (#3138): a link that opens the card on its board (`?card=`, the link
 * BoardView already opens), never just the board. Two lines at every width: the title with the
 * due label at the end, then the blocked and urgency cues and
 * "Board · Column". The board name wraps and is never truncated: across boards it is the
 * one thing that says where the card is. The title wraps in full: no clip, no title-only text (#2747).
 */
function MyCardItem({ row, timezone, dateFormat }: { row: MyCardRow; timezone: string; dateFormat: string }) {
  const due = row.due_date ? formatDueDate(row.due_date, timezone, dateFormat) : null;
  // One urgency cue at most: overdue beats stale. Due soon has no cue, the due label says it.
  const cue = due?.overdue ? "overdue" : row.is_stale ? "stale" : null;
  return (
    <li className="border-b border-line">
      <Link
        to={cardLink(row.board.id, row.id, "")}
        data-testid="mycards-row"
        className="flex min-h-11 flex-col gap-0.5 px-[18px] py-2 hover:bg-surface-hover transition-colors motion-reduce:transition-none focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis"
      >
        <span className="flex items-start gap-3">
          <span className="min-w-0 flex-1 break-words text-sm font-medium text-fg">{row.title}<span className="sr-only">,</span></span>
          {due && (
            <span className={`shrink-0 whitespace-nowrap text-xs tabular-nums ${due.overdue ? "text-danger font-semibold" : "text-fg-secondary"}`}>{due.label}<span className="sr-only">,</span></span>
          )}
        </span>
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
          {row.is_blocked && row.is_waiting && row.blocked_until && (
            <span className="inline-flex items-center gap-1 font-semibold text-fg-secondary" data-testid="mycards-waiting">
              <BlockedFilledIcon size={12} />
              Waiting · {waitingDay(row.blocked_until)}<span className="sr-only">,</span>
            </span>
          )}
          {row.is_blocked && !(row.is_waiting && row.blocked_until) && (
            <span className="inline-flex items-center gap-1 font-semibold text-danger">
              <BlockedFilledIcon size={12} />
              Blocked<span className="sr-only">,</span>
            </span>
          )}
          {cue === "overdue" && (
            <span className="inline-flex items-center gap-1 font-semibold text-danger">
              <UrgencyGlyph kind="overdue" className="w-3 h-3 shrink-0" />
              Overdue<span className="sr-only">,</span>
            </span>
          )}
          {cue === "stale" && (
            <span className="inline-flex items-center gap-1 font-semibold text-warning">
              <UrgencyGlyph kind="stale" className="w-3 h-3 shrink-0" />
              Stale<span className="sr-only">,</span>
            </span>
          )}
          <span className="min-w-0 break-words text-fg-secondary">
            {row.board.name}
            <span aria-hidden="true"> · </span>
            <span className="sr-only">, </span>
            {row.column.name}
          </span>
        </span>
      </Link>
    </li>
  );
}

/**
 * Home's "My cards" (#3138): the open cards assigned to the signed-in user across every board
 * they can open, so an occasional member finds their work without opening each board. Its own
 * fetch, loading and error state, apart from the boards and groups load: a failed card list
 * never hides the boards. No live updates; it loads on mount and on Retry.
 */
export default function MyCardsSection({ timezone = "", dateFormat = "MM/DD/YYYY", cap }: { timezone?: string; dateFormat?: string; cap: number }) {
  // The user's zone, else the instance's: a blank one would otherwise judge "overdue" in UTC.
  const zone = timezone || instanceTimezone();
  const [page, setPage] = useState<MyCardsPage | null>(null);
  const [failed, setFailed] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const retryRef = useRef<HTMLButtonElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const focusAfterRecovery = useRef(false);

  const load = useCallback(() => {
    let live = true;
    listMyCards()
      .then((data) => {
        if (!live) return;
        setPage(data);
        setFailed(false);
      })
      .catch(() => {
        if (live) setFailed(true);
      })
      .finally(() => {
        if (live) setRetrying(false);
      });
    return () => { live = false; };
  }, []);

  useEffect(() => load(), [load]);

  // Retry stays mounted while retrying; once the list is back, focus moves from it to the section.
  useEffect(() => {
    if (page && !failed && focusAfterRecovery.current) {
      focusAfterRecovery.current = false;
      sectionRef.current?.focus();
    }
  }, [page, failed]);

  const retry = () => {
    if (retrying) return;
    if (document.activeElement === retryRef.current) focusAfterRecovery.current = true;
    setRetrying(true);
    load();
  };

  const rows = page?.results ?? [];
  const loading = !page && !failed;

  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      aria-labelledby="home-mycards-heading"
      data-testid="home-mycards"
      className="flex flex-col overflow-hidden bg-surface border border-line rounded-[10px] focus:outline-none"
    >
      <div className="px-[18px] pt-3 pb-2 border-b border-line">
        <div className="flex items-baseline gap-2">
          <CardHeading as="h2" id="home-mycards-heading">My cards</CardHeading>
          {page && page.count > 0 && <span className="text-xs text-fg-secondary tabular-nums">{page.count} open</span>}
        </div>
        <p className="mt-0.5 text-xs text-fg-secondary">Open cards assigned to you, soonest due first</p>
      </div>

      {/* Always mounted, only its text changes: a region that mounts with its text is not reliably announced (#1435). */}
      <div className={failed ? "flex flex-wrap items-center gap-3 px-[18px] py-3" : "sr-only"}>
        <p id="home-mycards-error" role="alert" aria-atomic="true" className={failed ? "text-sm text-danger" : "sr-only"}>
          {/* Cleared while retrying, so a repeat failure is announced again (#487). */}
          {failed && !retrying ? MY_CARDS_ERROR_COPY : ""}
        </p>
        {failed && (
          <Button
            variant="quiet"
            buttonRef={retryRef}
            onClick={retry}
            aria-disabled={retrying || undefined}
            aria-describedby="home-mycards-error"
            className="aria-disabled:opacity-40 aria-disabled:cursor-not-allowed"
          >
            {retrying ? "Retrying…" : "Retry"}
          </Button>
        )}
      </div>

      {loading && (
        <div role="status" data-testid="mycards-loading">
          <span className="sr-only">Loading your cards</span>
          {[0, 1, 2].map((i) => <div key={i} aria-hidden="true" className="mx-[18px] my-2 h-14 rounded-lg bg-surface-hover animate-pulse motion-reduce:animate-none" />)}
        </div>
      )}

      {page && !failed && rows.length === 0 && (
        <p data-testid="mycards-empty" className="px-[18px] py-4 text-sm text-fg-secondary">{MY_CARDS_EMPTY_COPY}</p>
      )}

      {page && !failed && rows.length > 0 && (
        <>
          <ul id="home-mycards-list" className="[&>li:last-child]:border-b-0">
            {capSideList(rows, expanded, cap).map((row) => (
              <MyCardItem key={row.id} row={row} timezone={zone} dateFormat={dateFormat} />
            ))}
          </ul>
          {/* Said whether or not the list is expanded: "Show all 50" must not read as every card. */}
          {page.count > rows.length && (
            <p data-testid="mycards-truncated" className="border-t border-line px-[18px] py-2 text-xs text-fg-secondary">
              {`Showing ${rows.length} of ${page.count}, soonest due first.`}
            </p>
          )}
          {rows.length > cap && (
            <div className="px-[18px] pb-2">
              <SideListToggle cap={cap} total={rows.length} expanded={expanded} onToggle={() => setExpanded((v) => !v)} controls="home-mycards-list" headingId="home-mycards-heading" />
            </div>
          )}
        </>
      )}
    </section>
  );
}
