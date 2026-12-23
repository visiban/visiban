import HelpLink from "../../Common/HelpLink";
import SingleSelectDropdown from "../../Common/SingleSelectDropdown";
import { arrangeAttention, GROUP_OPTIONS, SORT_OPTIONS, type AttentionGroup, type AttentionGroupId, type AttentionSort } from "./attentionArrange";
import { laneChoices } from "../../../utils/laneFilter";
import { memo, useId, useState, type ReactNode } from "react";
import type { FlowAttention, FlowAttentionItem } from "../../../types";
import { staleAttentionReason } from "../../../utils/staleness";
import { PanelPlaceholder } from "./FlowChartPanels";
import { dayUnit, formatDays, formatNumber, isTinyDays } from "./flowFormat";
import type { Result } from "./useAnalyticsOverviewData";

const PREVIEW_ROWS = 5;
const PAGE_SIZE = 25;


interface Props {
  /** Undefined until the first answer. */
  attention: Result<FlowAttention> | undefined;
  swimlanes: { id: number; name: string }[];
  /** Board columns, to turn an item's `column_uid` into a name. */
  columns?: { uid: string; name?: string }[];
  onOpenCard?: (cardId: number) => void;
}

// One decimal, as the tile and chart show the same p85 (8.4, not "8 days") (#2297).
const days = (n: number) => `${formatNumber(n)} ${dayUnit(n)}`;

/**
 * The row's figure, spoken: the age with its blocked days beside it (#3019), or the days without
 * movement for a card with no age. `blocked_days` is null exactly when `age_days` is, and absent
 * from an API older than #3019.
 */
function ageLabel(item: FlowAttentionItem): string {
  if (item.age_days === null) return `${days(item.unmoved_days ?? 0)} without movement`;
  const blocked = item.blocked_days ?? 0;
  if (isTinyDays(blocked)) return `${days(item.age_days)} old, under 0.1 days blocked`;
  return blocked > 0 ? `${days(item.age_days)} old, ${days(blocked)} blocked` : `${days(item.age_days)} old`;
}

/**
 * The reason line: every reason the card qualifies for, in the service's order, except that
 * a block with text goes last (#2281). The text is free (up to 500 characters, commas and all),
 * so ahead of the short fixed reasons it would truncate them out of view and blur where it ends.
 * It is only ever rendered as a text node; the row's `truncate` plus `title` carry a long one,
 * and the card detail shows it in full. The backend trims it and sends null, never "", for none.
 */
function reasonText(item: FlowAttentionItem, p85: number | null, stalledDays: number | null, columnName?: string): string {
  const reasons = item.block_reason
    ? [...item.reasons.filter((r) => r !== "blocked"), ...item.reasons.filter((r) => r === "blocked")]
    : item.reasons;
  return reasons
    .map((r) => {
      if (r === "blocked") return item.block_reason ? `blocked: ${item.block_reason}` : "blocked";
      if (r === "past_p85") return p85 !== null ? `past ${days(p85)}` : "past the 85th percentile";
      // Time in the column against that column's own threshold, as the card's Status row says it (#3055).
      if (item.column_age_days != null && item.stale_threshold_days != null) {
        return staleAttentionReason(days(item.column_age_days), columnName || "its column", days(item.stale_threshold_days));
      }
      return stalledDays !== null ? `no movement for ${days(stalledDays)}` : "no movement";
    })
    .join(", ");
}

/**
 * Region 8, right (#2263): one list of blocked, stalled and long-running cards,
 * oldest first, from `metrics/attention` so the page's filters apply. Each row names the
 * card's owner (#3102) ahead of its column, swimlane and reason. Five rows
 * show first; "All N cards" (or "Show first N cards" when capped) expands the list in place, 25 per page.
 */
function AttentionSection({ attention, swimlanes, columns = [], onOpenCard }: Props) {
  const data = attention?.data;
  if (!data) return <PanelPlaceholder title="Needs attention" failed={attention?.error !== undefined} height="h-24" />;
  return <NeedsAttention data={data} swimlanes={swimlanes} columns={columns} onOpenCard={onOpenCard} />;
}

function NeedsAttention({ data, swimlanes, columns, onOpenCard }: Omit<Props, "attention"> & { data: FlowAttention; columns: NonNullable<Props["columns"]> }) {
  const [expanded, setExpanded] = useState(false);
  const [requestedPage, setPage] = useState(1);
  const [sort, setSort] = useState<AttentionSort>("default");
  const [group, setGroup] = useState<AttentionGroup>("none");
  const lanes = new Map(swimlanes.map((s) => [s.id, s.name]));
  // #3133: the Lane filter's own labels, so "Backend (2)" is the same lane in both.
  const laneLabels = laneChoices(swimlanes).choiceLabels;
  const colNames = new Map(columns.map((c) => [c.uid, c.name ?? ""]));
  const cards = new Map(data.cards.map((c) => [c.uid, c]));
  const p85 = data.cycle_time_percentiles.p85;
  const age = (i: FlowAttentionItem) => i.age_days ?? i.unmoved_days ?? 0;
  // Membership and the default order come from one backend service (the spec: #1358 reuses it);
  // #3109 re-arranges only what it returned, for this list (arrangeAttention).
  const ownerOf = (i: FlowAttentionItem): string | undefined => {
    const card = cards.get(i.card_uid);
    // #3102: a card nobody owns says so, as the drill drawer does, rather than leaving the slot out.
    return card?.assignee ? card.assignee.display_name || card.assignee.username : card ? "Unassigned" : undefined;
  };
  // Keyed by id (#3109): two lanes, columns or owners that share a name stay two groups.
  const groupOf = (i: FlowAttentionItem, g: Exclude<AttentionGroup, "none">): AttentionGroupId => {
    if (g === "column") return { key: `c:${i.column_uid}`, label: colNames.get(i.column_uid) || "Unknown column", order: columns.findIndex((c) => c.uid === i.column_uid) };
    if (g === "swimlane") return { key: `s:${i.swimlane_id}`, label: laneLabels[i.swimlane_id] || "Unknown swimlane", order: i.swimlane_id };
    const assignee = cards.get(i.card_uid)?.assignee;
    return assignee ? { key: `u:${assignee.id}`, label: ownerOf(i) || "Unassigned", order: assignee.id } : { key: "u:", label: "Unassigned", order: 0 };
  };
  const sorted = arrangeAttention(data.items, sort, group, age, groupOf);
  const groupSizes = new Map<string, number>();
  for (const r of sorted) if (r.group !== null) groupSizes.set(r.group.key, (groupSizes.get(r.group.key) ?? 0) + 1);
  const total = sorted.length;
  // A capped response (#2429) lists the oldest items and states how many there are in all.
  const overall = data.items_total ?? total;
  const waitingExcluded = data.waiting_excluded ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(requestedPage, totalPages);
  const rows = expanded ? sorted.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE) : sorted.slice(0, PREVIEW_ROWS);
  const expandButton = total > PREVIEW_ROWS && (
    <button
      type="button"
      aria-expanded={expanded}
      onClick={() => { setExpanded((e) => !e); setPage(1); }}
      className="text-xs text-info underline rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis [@media(pointer:coarse)]:min-h-11"
    >
      {/* "All" only when expanding really shows them all: a capped response holds fewer (#2787). */}
      {expanded ? "Show fewer" : overall > total ? `Show first ${total} cards` : `All ${overall} cards`}
    </button>
  );
  // #3109: consecutive rows of one group on this page, each its own labelled list under its heading.
  const segments: { group: AttentionGroupId | null; rows: typeof rows }[] = [];
  for (const r of rows) {
    const last = segments[segments.length - 1];
    if (last && last.group?.key === r.group?.key) last.rows.push(r);
    else segments.push({ group: r.group, rows: [r] });
  }

  const renderRow = (item: FlowAttentionItem) => {
    const card = cards.get(item.card_uid);
    const title = card?.title ?? item.card_uid;
    const columnName = colNames.get(item.column_uid);
    // #3102: who to ask, first, so it survives the truncation a long reason gets. A card
    // nobody owns says so, as the drill drawer does, rather than leaving the slot out.
    const owner = ownerOf(item);
    const where = [owner, columnName, lanes.get(item.swimlane_id), reasonText(item, p85, item.unmoved_days, columnName)]
      .filter(Boolean)
      .join(" · ");
    const pastP85 = item.reasons.includes("past_p85");
    const content = (
      <>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium text-fg truncate" title={title}>{title}</span>
          <span className="block text-xs text-fg-tertiary group-hover:text-fg-secondary truncate" title={where}>{where}</span>
        </span>
        {/* The status color is the age's (past p85 or not); blocked days sit under it in neutral text,
            so a long blocked figure neither borrows that alarm nor squeezes the title (#3019). */}
        <span aria-label={ageLabel(item)} className="flex flex-col items-end shrink-0">
          <span className={`font-mono text-sm font-semibold ${pastP85 ? "text-danger" : "text-warning"}`}>{formatDays(age(item))}</span>
          {item.age_days !== null && (item.blocked_days ?? 0) > 0 && (
            <span className="font-mono text-xs text-fg-secondary">{formatDays(item.blocked_days as number)} blocked</span>
          )}
        </span>
      </>
    );
    const rowClass = "w-full flex items-center gap-3 rounded-md group border border-line bg-sunken px-3 py-2 text-left";
    const id = card?.id;
    return (
      <li key={item.card_uid}>
        {onOpenCard && id !== undefined ? (
          <button
            type="button"
            onClick={() => onOpenCard(id)}
            className={`${rowClass} hover:border-line-emphasis transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis`}
          >
            {content}
          </button>
        ) : (
          <div className={rowClass}>{content}</div>
        )}
      </li>
    );
  };

  return (
    <section aria-labelledby="analytics-attention-heading" className="bg-surface border border-line rounded-lg p-4 flex flex-col gap-3 min-w-0" data-testid="analytics-attention">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2"><h2 id="analytics-attention-heading" className="text-sm font-semibold text-fg">Needs attention</h2><HelpLink topic="analytics.attention" /></div>
        {/* #3109: offered once there is something to arrange; a page change would hide the moved rows, so each
            resets to page 1. One group at the right, in visual order, so Tab follows what is seen. */}
        {total > 1 && (
          <div className="flex flex-wrap items-center gap-2 max-sm:w-full">
            {/* SingleSelectDropdown's className styles the trigger, so the wrapper carries the flex sizing. The menu
                stays in flow: a portaled one closes on the page scroll that opening it low on this page can cause. */}
            <div className="max-sm:flex-1 min-w-0">
              <SingleSelectDropdown<AttentionSort>
                label={SORT_OPTIONS.find((o) => o.value === sort)?.label ?? "Default order"}
                triggerPrefix="Sort:"
                ariaLabel="Sort cards that need attention"
                className="w-full justify-between max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11"
                options={SORT_OPTIONS}
                selected={sort}
                // A re-pick of the chosen option sends null: keep the choice rather than reset it.
                onChange={(v) => { if (v) { setSort(v); setPage(1); } }}
                optionRole="menuitemradio"
              />
            </div>
            <div className="max-sm:flex-1 min-w-0">
              <SingleSelectDropdown<AttentionGroup>
                label={GROUP_OPTIONS.find((o) => o.value === group)?.label ?? "None"}
                triggerPrefix="Group by:"
                ariaLabel="Group cards that need attention"
                className="w-full justify-between max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11"
                options={GROUP_OPTIONS}
                selected={group}
                onChange={(v) => { if (v) { setGroup(v); setPage(1); } }}
                optionRole="menuitemradio"
              />
            </div>
            {expandButton}
          </div>
        )}
      </div>
      {/* Sorting or grouping the collapsed preview arranges only the cards held, so it says so too (#3133). */}
      {overall > total && (expanded || sort !== "default" || group !== "none") && (
        <p className="text-xs text-fg-tertiary">Showing {total} of {overall} cards, picked with cards in progress first.</p>
      )}
      {total === 0 ? (
        <p className="text-sm text-fg-tertiary">No card is blocked, stalled or older than most finished cards.</p>
      ) : (
        group === "none" ? (
          <ul className="flex flex-col gap-2" aria-label="Cards that need attention">{rows.map(({ item }) => renderRow(item))}</ul>
        ) : (
          <div className="flex flex-col gap-3" role="group" aria-label="Cards that need attention">
            {segments.map((seg) => (
              <AttentionGroupList key={seg.group?.key ?? ""} label={seg.group?.label ?? ""} count={groupSizes.get(seg.group?.key ?? "") ?? seg.rows.length}>
                {seg.rows.map(({ item }) => renderRow(item))}
              </AttentionGroupList>
            ))}
          </div>
        )
      )}
      {expanded && totalPages > 1 && (
        <div className="flex items-center justify-between">
          <span className="text-xs text-fg-tertiary">
            {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, total)} of {total}
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setPage(Math.max(1, page - 1))}
              disabled={page === 1}
              className="px-2 py-1 text-xs rounded border border-line-strong text-fg-tertiary hover:bg-surface-hover hover:text-fg-secondary disabled:opacity-40 disabled:cursor-not-allowed transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
            >
              ← Prev
            </button>
            <span className="text-xs text-fg-tertiary px-2">{page} / {totalPages}</span>
            <button
              type="button"
              onClick={() => setPage(Math.min(totalPages, page + 1))}
              disabled={page === totalPages}
              className="px-2 py-1 text-xs rounded border border-line-strong text-fg-tertiary hover:bg-surface-hover hover:text-fg-secondary disabled:opacity-40 disabled:cursor-not-allowed transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
            >
              Next →
            </button>
          </div>
        </div>
      )}
      {/* #3436: cards waiting until a date (#1842) are left out on purpose; say how many, in neutral text. */}
      {waitingExcluded > 0 && (
        <p className="text-xs text-fg-tertiary" data-testid="attention-waiting-excluded">
          {waitingExcluded === 1 ? "1 waiting card not shown" : `${formatNumber(waitingExcluded)} waiting cards not shown`}. Waiting cards return to this list on their date.
        </p>
      )}
      <p className="text-xs text-fg-tertiary">One list for blocked, stalled and long-running cards, {sort === "newest" ? "newest first" : sort === "oldest" ? "oldest first" : "in progress first, oldest first"}{group === "none" ? "" : `, grouped by ${group}`}.</p>
    </section>
  );
}

/** #3109: one group's heading and its own list, labelled by the heading, so list navigation reads it as a group. */
function AttentionGroupList({ label, count, children }: { label: string; count: number; children: ReactNode }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <h3 id={id} className="text-xs font-medium text-fg-tertiary uppercase tracking-wide break-words" data-testid="attention-group">
        {label} <span className="font-normal normal-case">· {count}</span>
      </h3>
      <ul className="flex flex-col gap-2" aria-labelledby={id}>{children}</ul>
    </div>
  );
}

// Memoized (#2786): a board update re-renders the page around it.
export default memo(AttentionSection);
