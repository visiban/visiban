import { useState } from "react";
import { Link } from "react-router-dom";
import { listMyChecks } from "../../api/cards";
import type { MyCheckRow } from "../../types";
import { Button, CardHeading } from "../Page";
import UrgencyGlyph from "../Card/UrgencyGlyph";
import { cardLink } from "../../utils/cardActions";
import { formatDateStr, todayInTimezone } from "../../utils/date";
import { instanceTimezone } from "../../utils/instanceTimezone";
import { capSideList } from "./homeModel";
import SideListToggle from "./SideListToggle";
import { useHomeList } from "./useHomeList";

export const MY_CHECKS_EMPTY_COPY = "You own no open checks.";
export const MY_CHECKS_ERROR_COPY = "Couldn't load your checks.";

/**
 * One "My checks" row (#3497): the check leads, not the card, so a card that is also in My cards
 * does not read as a duplicate. The link opens the card on its board. Three lines at every width:
 * the check and its value with the target date at the end, the next action, then the "Target
 * passed" cue and "Card · Board · Column". Every name wraps in full (#2747). The danger text turns
 * to its on-tint shade on hover: plain danger is under 4.5:1 on the row's hover fill (#2311).
 */
function MyCheckItem({ row, today, dateFormat }: { row: MyCheckRow; today: string; dateFormat: string }) {
  // The instance's day, as in the card's "To finish" section and the matrix: a target date is the
  // team's, so it must not pass at a different time for each viewer.
  const passed = row.target_date !== null && row.target_date < today;
  return (
    <li className="border-b border-line">
      <Link
        to={cardLink(row.board.id, row.card.id, "")}
        data-testid="mychecks-row"
        className="group flex min-h-11 flex-col gap-0.5 px-[18px] py-2 hover:bg-surface-hover transition-colors motion-reduce:transition-none focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis"
      >
        <span className="flex items-start gap-3">
          <span className="min-w-[8ch] flex-1 break-words text-sm text-fg">
            <span className="font-medium">{row.field.name}</span>: {row.value ?? <span className="text-fg-secondary">Not set</span>}<span className="sr-only">,</span>
          </span>
          {row.target_date && (
            <span className={`shrink-0 whitespace-nowrap text-xs tabular-nums ${passed ? "text-danger font-semibold group-hover:text-danger-on-tint" : "text-fg-secondary"}`}>{`Target ${formatDateStr(row.target_date, dateFormat)}`}<span className="sr-only">,</span></span>
          )}
        </span>
        <span className="min-w-0 break-words text-sm text-fg-secondary">{row.next_action || "No next action"}<span className="sr-only">,</span></span>
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
          {passed && (
            <span className="inline-flex items-center gap-1 font-semibold text-danger group-hover:text-danger-on-tint">
              <UrgencyGlyph kind="overdue" className="w-3 h-3 shrink-0" />
              Target passed<span className="sr-only">,</span>
            </span>
          )}
          <span className="min-w-0 break-words text-fg-secondary">
            {row.card.title}
            <span aria-hidden="true"> · </span>
            <span className="sr-only">, </span>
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
 * Home's "My checks" (#3497): the open dimensions the signed-in user owns, on any card of any
 * board they can open. Its own fetch and error state, like My cards.
 *
 * Unlike My cards it is hidden when there is nothing to show, because most people own no checks,
 * and it shows no skeleton, which would flash on their every visit. Hidden means visually only:
 * the section and its alert stay mounted, so a failure that appears is announced (#1435). After a
 * Retry that finds nothing it stays visible and says so, since focus may have moved to it.
 */
export default function MyChecksSection({ dateFormat = "MM/DD/YYYY", cap }: { dateFormat?: string; cap: number }) {
  const [expanded, setExpanded] = useState(false);
  const { page, failed, retrying, recovered, retry, retryRef, sectionRef } = useHomeList(listMyChecks);

  const rows = page?.results ?? [];
  const visible = failed || rows.length > 0 || recovered;
  const today = todayInTimezone(instanceTimezone());

  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      aria-labelledby={visible ? "home-mychecks-heading" : undefined}
      data-testid="home-mychecks"
      className={visible ? "flex flex-col overflow-hidden bg-surface border border-line rounded-[10px] focus:outline-none" : "sr-only"}
    >
      {visible && (
        <div className="px-[18px] pt-3 pb-2 border-b border-line">
          <div className="flex items-baseline gap-2">
            <CardHeading as="h2" id="home-mychecks-heading">My checks</CardHeading>
            {page && page.count > 0 && <span className="text-xs text-fg-secondary tabular-nums">{page.count} open</span>}
          </div>
          <p className="mt-0.5 text-xs text-fg-secondary">Open checks you own on any card, soonest target date first</p>
        </div>
      )}

      {/* Always mounted, only its text changes: a region that mounts with its text is not reliably announced (#1435). */}
      <div className={failed ? "flex flex-wrap items-center gap-3 px-[18px] py-3" : "sr-only"}>
        <p id="home-mychecks-error" role="alert" aria-atomic="true" className={failed ? "text-sm text-danger" : "sr-only"}>
          {/* Cleared while retrying, so a repeat failure is announced again (#487). */}
          {failed && !retrying ? MY_CHECKS_ERROR_COPY : ""}
        </p>
        {failed && (
          <Button
            variant="quiet"
            buttonRef={retryRef}
            onClick={retry}
            aria-disabled={retrying || undefined}
            aria-describedby="home-mychecks-error"
            className="aria-disabled:opacity-40 aria-disabled:cursor-not-allowed"
          >
            {retrying ? "Retrying…" : "Retry"}
          </Button>
        )}
      </div>

      {recovered && !failed && rows.length === 0 && (
        <p data-testid="mychecks-empty" className="px-[18px] py-4 text-sm text-fg-secondary">{MY_CHECKS_EMPTY_COPY}</p>
      )}

      {page && !failed && rows.length > 0 && (
        <>
          <ul id="home-mychecks-list" className="[&>li:last-child]:border-b-0">
            {capSideList(rows, expanded, cap).map((row) => (
              <MyCheckItem key={`${row.card.id}-${row.field.id}`} row={row} today={today} dateFormat={dateFormat} />
            ))}
          </ul>
          {/* Said whether or not the list is expanded: "Show all 50" must not read as every check. */}
          {page.count > rows.length && (
            <p data-testid="mychecks-truncated" className="border-t border-line px-[18px] py-2 text-xs text-fg-secondary">
              {`Showing ${rows.length} of ${page.count}, soonest target date first.`}
            </p>
          )}
          {rows.length > cap && (
            <div className="px-[18px] pb-2">
              <SideListToggle cap={cap} total={rows.length} expanded={expanded} onToggle={() => setExpanded((v) => !v)} controls="home-mychecks-list" headingId="home-mychecks-heading" />
            </div>
          )}
        </>
      )}
    </section>
  );
}
