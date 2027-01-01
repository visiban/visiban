import { useEffect, useRef, useState } from "react";
import { getCardTimeline } from "../../../api/cards";
import { useEscapeStack } from "../../../hooks/useEscapeStack";
import { useFocusTrap } from "../../../hooks/useFocusTrap";
import type { CardTimelineEntry, FlowCard } from "../../../types";
import { formatAgeWithBlocked, formatDate, formatDays, periodPhrase, pluralize, resolveZone } from "./flowFormat";
import type { FlowRowSubColumn } from "./flowRowData";
import type { GateData, MoveData, StageColumns } from "./drillMoves";
import { gateText, moveText, skippedText, TRANSITION_LIMIT } from "./drillMoves";
import { ChevronDownIcon } from "../../Layout/shellIcons";

export interface DrillFact {
  label: string;
  value: string;
}

/** A gated stage's part of one card's time (#2765), from the server's per-card split. */
export interface DwellSplit {
  /** Null when no visit has a sub-column record: unknown, never shown as zero. */
  work: number | null;
  wait: number | null;
  unrecorded: number;
  subColumns: { uid: string; isWait: boolean; days: number; blockedDays: number }[];
  /** The names line, when the record cannot name every part of `subColumns` (#3719). */
  named?: { uid: string | null; days: number; blockedDays: number }[];
}

export interface DrillDwell {
  /** The column's uid; absent in a hand-built entry. */
  uid?: string | null;
  name: string;
  days: number;
  /** Gated stages only (#2765). */
  split?: DwellSplit;
}

/** What the drawer shows: one card, or the cards behind a point. */
export type DrillSelection =
  | {
      kind: "card";
      uid: string;
      facts: DrillFact[];
      dwell?: DrillDwell[];
      /** The list this card was opened from. */
      back?: DrillSelection;
    }
  | {
      kind: "cards";
      title: string;
      /**
       * Null while the list is loading. `total` is the group's full size when the response
       * listed only its first cards (#2779: a capped cumulative-flow day).
       */
      /** `key` tells apart groups that share a label (several deleted columns). */
      groups: { key?: string; label: string | null; uids: string[]; total?: number }[] | null;
      /** Cards the response counted but did not list (#2429: a capped period). */
      more?: number;
      failed?: boolean;
      /** Why it failed, when the server said (#2428); the generic line otherwise. */
      failedMessage?: string;
      onRetry?: () => void;
    }
  | {
      /** One column's cards, oldest first (#2262): the flow row and the bottleneck panel open this. */
      kind: "column";
      uid: string;
      name: string;
      limit: number | null;
      count: number;
      medianTime: number | null;
      /** Cards in the column older than the 85th percentile of cycle time; null when the server withholds it. */
      pastP85: number | null;
      /** Cards with an age left out of `cards` because the Overview downsamples a large column (#2429). */
      notSampled?: number;
      cards: ColumnDrillCard[];
      /** Gated stages (#2753): the median's work and wait parts; absent for a plain column. */
      split?: { work: number | null; wait: number | null };
      /** Gated stages (#2752): each sub-column now, its own median and queue change. */
      subColumns?: FlowRowSubColumn[];
      /** Gated stages (#2757): blocked days in work and in wait sub-columns; absent with no blocked time. */
      blocked?: { work: number; wait: number };
      /** Gated stages (#2765): finished visits in the period with and without a sub-column record. */
      splitSample?: { recorded: number; unrecorded: number };
      /** The period the dwell figures cover, in days, for the sample sentence. */
      days?: number;
      /** #3105: an explicit window, named in the sample sentence instead of the last `days`. */
      fromDate?: string;
      toDate?: string;
      /** The card row expanded in place (#2765); one at a time. It is the link's `a_card`. */
      expanded?: string;
      /** A linked card (`a_card`) that is not among this column's listed cards (#2765). */
      linkMissing?: boolean;
      /**
       * #3132: a heatmap cell's swimlane. `cards` and `count` are that swimlane's cards with an age in
       * the column; `limit` and `medianTime` are null (they are the whole column's). Not linkable.
       */
      lane?: { id: number; name: string };
      /** #3132: the column is downsampled (#2429), so this swimlane may have more cards than listed. */
      laneSampled?: boolean;
    };

/** A card in a column drawer: its days in progress, blocked state and time by column. */
export interface ColumnDrillCard {
  uid: string;
  days: number;
  /** Days spent in this column so far. */
  inColumnDays: number;
  blocked: boolean;
  blockedDays: number;
  dwell: DrillDwell[];
}

const COLUMN_PREVIEW = 5;
/** Above the drawer's own 30: Escape first collapses an expanded row (#2765). */
const EXPANDED_ROW_ESCAPE = 30.2;

/** sub-column uid → name, from the board's columns. */
function subColumnNames(columns: StageColumns): Map<string, string> {
  const names = new Map<string, string>();
  for (const column of columns) for (const sub of column.sub_columns ?? []) names.set(sub.uid, sub.name);
  return names;
}

/**
 * A card's work and wait in one gated stage (#2765), from the server's per-card split. Without a
 * sub-column record the split is unknown and says so. A sub-column this page cannot name (deleted
 * since the response) falls back to "no record", so the parts still add up to the column's time.
 */
function SplitLine({ split, subNames }: { split: DwellSplit; subNames: Map<string, string> }) {
  if (split.work === null || split.wait === null) {
    return <p className="text-xs text-fg-tertiary" data-testid="card-split">Work and wait are unknown: none of this column's time was recorded by sub-column.</p>;
  }
  // Without the board's sub-columns (a page that did not pass them) the server's parts stand as sent.
  const resolve = subNames.size > 0;
  const known = resolve ? split.subColumns.filter((sub) => subNames.has(sub.uid)) : [];
  const work = resolve ? known.filter((sub) => !sub.isWait).reduce((t, sub) => t + sub.days, 0) : split.work;
  const wait = resolve ? known.filter((sub) => sub.isWait).reduce((t, sub) => t + sub.days, 0) : split.wait;
  const unrecorded = split.unrecorded + (split.work + split.wait - work - wait);
  const parts = (resolve ? split.named ?? known : known).filter((sub) => sub.days > 0 || sub.blockedDays > 0);
  return (
    <div className="flex flex-col gap-0.5 text-xs text-fg-tertiary" data-testid="card-split">
      <span>
        Work {formatDays(work)} · wait {formatDays(wait)}
        {unrecorded >= 0.05 ? ` · unrecorded ${formatDays(unrecorded)}` : ""}
      </span>
      {parts.length > 0 && (
        <span className="break-words">
          {parts.map((sub) => `${(sub.uid && subNames.get(sub.uid)) || "sub-column not known"} ${formatDays(sub.days)}${sub.blockedDays > 0 ? ` (${formatDays(sub.blockedDays)} blocked)` : ""}`).join(" · ")}
        </span>
      )}
    </div>
  );
}
/** Cards a list group shows before its "Show N more" (#2779). */
const CARD_GROUP_PREVIEW = 20;

const ownerName = (card: FlowCard | undefined) =>
  card?.assignee ? card.assignee.display_name || card.assignee.username : "Unassigned";

/**
 * The card's moves between columns and between sub-columns, oldest first (#2753), from the card
 * timeline (`event_types=move,gate`, #2365), so they match the card's History. A kind the drawer
 * does not know is skipped.
 */
function Transitions({ boardId, card, onBeforeRetry, timeZone }: { boardId: number; card: FlowCard; onBeforeRetry: () => void; timeZone: string }) {
  const [entries, setEntries] = useState<CardTimelineEntry[] | null>(null);
  const [older, setOlder] = useState(0);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    setEntries(null);
    setFailed(false);
    getCardTimeline(boardId, card.id, { event_types: "move,gate", limit: TRANSITION_LIMIT })
      .then((page) => {
        if (!current) return;
        setOlder(Math.max(0, page.count - page.results.length));
        // Newest first from the server; the drawer reads oldest first.
        setEntries(page.results.filter((e) => e.kind === "move" || e.kind === "gate").reverse());
      })
      .catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [boardId, card.id, attempt]);

  if (failed) {
    return (
      <p className="text-sm text-danger" role="alert">
        Failed to load transitions.{" "}
        <button
          type="button"
          onClick={() => { onBeforeRetry(); setAttempt((n) => n + 1); }}
          className="underline rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
        >
          Retry
        </button>
      </p>
    );
  }
  if (!entries) return <p className="text-sm text-fg-tertiary">Loading transitions…</p>;
  const rows = entries.map((e) => ({
    id: `${e.kind}-${e.id}`,
    kind: e.kind,
    ts: e.ts,
    actor: e.actor,
    text: e.kind === "gate" ? gateText(e.data as GateData) : moveText(e.data as MoveData),
    note: e.kind === "move" ? skippedText(e.data as MoveData) : null,
  }));
  if (rows.length === 0) return <p className="text-xs text-fg-tertiary">No recorded transitions.</p>;
  return (
    <>
      {older > 0 && <p className="text-xs text-fg-tertiary">{pluralize(older, "older move")} not shown.</p>}
      <ol className="flex flex-col gap-1 text-sm" aria-label="Transitions">
        {rows.map((row) => (
          <li key={row.id} data-kind={row.kind} className={`flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-x-3 ${row.kind === "gate" ? "pl-4" : ""}`}>
            <span className="text-fg-secondary min-w-0 flex flex-col">
              <span className="break-words" title={row.text}>
                <span aria-hidden="true" className="text-fg-tertiary">{row.kind === "gate" ? "› " : "→ "}</span>
                {row.text}
              </span>
              {row.note && <span className="text-xs text-fg-tertiary">{row.note}</span>}
            </span>
            <span className="min-w-[8ch] text-xs text-fg-tertiary">
              {formatDate(row.ts, timeZone)}
              {row.actor ? ` · ${row.actor.display_name || row.actor.username}` : ""}
            </span>
          </li>
        ))}
      </ol>
    </>
  );
}

function CardBody({
  boardId, selection, card, onOpenCard, onClose, onBeforeRetry, timeZone, columns,
}: {
  /** The board's columns, to name a split stage's sub-columns in the time-per-column split. */
  columns: StageColumns;
  boardId: number;
  selection: Extract<DrillSelection, { kind: "card" }>;
  /** The resolved board zone a transition's instant is dated in (#2051). */
  timeZone: string;
  card: FlowCard | undefined;
  onOpenCard?: (cardId: number) => void;
  onClose: () => void;
  /** Runs before the transitions Retry reloads: Retry unmounts, so focus moves to the dialog, which survives (#2568). */
  onBeforeRetry: () => void;
}) {
  const longest = Math.max(0, ...(selection.dwell ?? []).map((d) => d.days));
  const subNames = subColumnNames(columns);
  return (
    <div className="flex flex-col gap-4">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-fg-tertiary">Owner</dt>
        <dd className="min-w-0 text-fg-secondary">{ownerName(card)}</dd>
        {selection.facts.map((fact) => (
          <div key={fact.label} className="contents">
            <dt className="text-fg-tertiary">{fact.label}</dt>
            <dd className="min-w-0 font-mono text-fg-secondary">{fact.value}</dd>
          </div>
        ))}
      </dl>
      {selection.dwell && selection.dwell.length > 0 && (
        <section aria-label="Time per column" className="flex flex-col gap-1.5">
          <h3 className="text-sm font-medium text-fg-tertiary uppercase tracking-wide">Time per column</h3>
          {selection.dwell.map((entry, index) => (
            <div key={`${entry.name}-${index}`} className="grid grid-cols-[8rem_1fr_3.5rem] items-center gap-2 text-sm">
              <span className="text-fg-secondary min-w-0 break-words" title={entry.name}>{entry.name}</span>
              <span className="h-2 rounded-sm bg-surface-hover" aria-hidden="true">
                <span
                  className="block h-2 rounded-sm bg-primary-emphasis"
                  style={{ width: `${longest > 0 ? (entry.days / longest) * 100 : 0}%` }}
                />
              </span>
              <span className="font-mono text-right text-fg-secondary">{formatDays(entry.days)}</span>
              {entry.split && (
                <div className="col-start-2 col-span-2">
                  <SplitLine split={entry.split} subNames={subNames} />
                </div>
              )}
            </div>
          ))}
        </section>
      )}
      {card && (
        <section aria-label="Transitions section" className="flex flex-col gap-1.5">
          <h3 className="text-sm font-medium text-fg-tertiary uppercase tracking-wide">Transitions</h3>
          <Transitions boardId={boardId} card={card} onBeforeRetry={onBeforeRetry} timeZone={timeZone} />
        </section>
      )}
      {card && onOpenCard && !card.archived && (
        <div>
          <button
            type="button"
            onClick={() => { onClose(); onOpenCard(card.id); }}
            className="px-3 py-1.5 text-sm font-medium rounded bg-button-primary hover:bg-button-primary-hover text-on-primary focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          >
            Open card
          </button>
        </div>
      )}
      {card?.archived && <p className="text-xs text-fg-tertiary">This card is archived.</p>}
    </div>
  );
}

/**
 * The visits a gated stage's work/wait figures come from (#2765). Date-free by owner decision:
 * no split date is stored, and the split is over finished visits, not cards.
 */
function sampleSentence(name: string, sample: { recorded: number; unrecorded: number }, days?: number, fromDate?: string, toDate?: string): string {
  const period = days ? periodPhrase(days, fromDate, toDate) : "in this period";
  if (sample.recorded === 0) return `No visit to ${name} that ended ${period} has a sub-column record yet, so work and wait are not shown.`;
  const left = sample.unrecorded > 0
    ? ` ${pluralize(sample.unrecorded, "visit")} without one ${sample.unrecorded === 1 ? "is" : "are"} left out.`
    : "";
  return `Work and wait come from ${pluralize(sample.recorded, "visit")} to ${name} that ended ${period} and have a sub-column record.${left}`;
}

/**
 * A card row of the column drawer, expanded in place (#2765): its time in this column with the
 * per-card split, its transitions (read only now, on expand) and Open card. Escape collapses it
 * and puts focus back on its row; the drawer's own Escape then closes the drawer.
 */
function ExpandedRow({
  id, rowId, columnUid, columnName, row, card, subNames, boardId, timeZone, onCollapse, onOpenCard, onClose,
}: {
  id: string;
  rowId: string;
  columnUid: string;
  columnName: string;
  row: ColumnDrillCard;
  card: FlowCard | undefined;
  subNames: Map<string, string>;
  boardId: number;
  timeZone: string;
  onCollapse: () => void;
  onOpenCard?: (cardId: number) => void;
  onClose: () => void;
}) {
  const regionRef = useRef<HTMLDivElement>(null);
  useEscapeStack(() => {
    onCollapse();
    document.getElementById(rowId)?.focus();
  }, EXPANDED_ROW_ESCAPE);
  const split = row.dwell.find((entry) => entry.uid === columnUid)?.split;
  return (
    <div ref={regionRef} id={id} role="region" aria-label={`${card?.title ?? row.uid} details`} tabIndex={-1} className="mx-2 mb-2 pl-3 border-l-2 border-line flex flex-col gap-2 outline-none">
      <p className="text-sm text-fg-secondary break-words">
        In {columnName}: {formatDays(row.inColumnDays)} of {formatDays(row.days)} in progress{row.blocked ? " · blocked now" : ""}
      </p>
      {split && <SplitLine split={split} subNames={subNames} />}
      {card && (
        <section aria-label="Transitions section" className="flex flex-col gap-1.5">
          <h4 className="text-sm font-medium text-fg-tertiary uppercase tracking-wide">Transitions</h4>
          <Transitions boardId={boardId} card={card} onBeforeRetry={() => regionRef.current?.focus()} timeZone={timeZone} />
        </section>
      )}
      {card && onOpenCard && !card.archived && (
        <div>
          <button
            type="button"
            onClick={() => { onClose(); onOpenCard(card.id); }}
            className="px-3 py-1.5 text-sm font-medium rounded bg-button-primary hover:bg-button-primary-hover text-on-primary focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          >
            Open card
          </button>
        </div>
      )}
      {card?.archived && <p className="text-xs text-fg-tertiary">This card is archived.</p>}
    </div>
  );
}

function ColumnBody({
  selection, cards, onChange, onOpenCard, onClose, boardId, timeZone, columns,
}: {
  selection: Extract<DrillSelection, { kind: "column" }>;
  cards: Map<string, FlowCard>;
  onChange: (selection: DrillSelection) => void;
  onOpenCard?: (cardId: number) => void;
  onClose: () => void;
  boardId: number;
  timeZone: string;
  columns: StageColumns;
}) {
  // A linked card past the preview opens the full list, so the expanded row is on screen.
  const [showAll, setShowAll] = useState(() => selection.cards.findIndex((c) => c.uid === selection.expanded) > COLUMN_PREVIEW);
  const subNames = subColumnNames(columns);
  // Focus moves to the first revealed row only after a click on "Show N more", never on a linked open (#2765).
  const revealedByClick = useRef(false);
  const firstRevealed = useRef<HTMLButtonElement>(null);
  // "Show N more" unmounts on click; hand focus to the first newly revealed row so it stays inside the drawer.
  useEffect(() => {
    if (showAll && revealedByClick.current) firstRevealed.current?.focus();
  }, [showAll]);
  // A linked row is scrolled into view, without taking focus from the dialog (#2765).
  useEffect(() => {
    if (selection.expanded) document.getElementById(`drill-row-${selection.expanded}`)?.scrollIntoView?.({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- on open only: a click-expanded row is already in view
  }, []);
  const [oldest, ...rest] = selection.cards;
  const shown = showAll ? rest : rest.slice(0, COLUMN_PREVIEW);
  const oldestCard = oldest ? cards.get(oldest.uid) : undefined;
  const longest = oldest ? Math.max(0, ...oldest.dwell.map((d) => d.days)) : 0;
  const oldestSplit = oldest?.dwell.find((entry) => entry.uid === selection.uid)?.split;
  const figures: [string, string][] = [
    [selection.lane ? "In this swimlane" : "In column", selection.limit !== null ? `${selection.count} of ${selection.limit}` : String(selection.count)],
    // A lane drawer (#3132) has no median of its own (it is the whole column's), so it shows none rather than a dash for good.
    ...(selection.lane ? [] : [["Median time", selection.medianTime !== null ? formatDays(selection.medianTime) : "—"] as [string, string]]),
    ["Past 85th percentile", selection.pastP85 !== null ? String(selection.pastP85) : "—"],
  ];
  return (
    <div className="flex flex-col gap-4">
      <dl className="grid grid-cols-3 gap-2">
        {figures.map(([label, value]) => (
          <div key={label} className="bg-sunken border border-line rounded-lg p-2 flex flex-col gap-0.5 min-w-0">
            <dt className="text-xs text-fg-tertiary">{label}</dt>
            <dd className="font-mono text-base text-fg">{value}</dd>
          </div>
        ))}
      </dl>
      {selection.split && selection.medianTime !== null && (
        <p className="text-sm text-fg-secondary" data-testid="column-split">
          Median work {selection.split.work !== null ? formatDays(selection.split.work) : "—"}, median wait {selection.split.wait !== null ? formatDays(selection.split.wait) : "—"}, over visits with a sub-column record.
        </p>
      )}
      {selection.splitSample && (
        <p className="text-xs text-fg-tertiary" data-testid="column-split-sample">
          {sampleSentence(selection.name, selection.splitSample, selection.days, selection.fromDate, selection.toDate)}
        </p>
      )}
      {selection.subColumns && (
        <section aria-label={`Inside ${selection.name}`} className="flex flex-col gap-1.5">
          <h3 className="text-sm font-medium text-fg-tertiary uppercase tracking-wide">Inside {selection.name}</h3>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-xs text-fg-tertiary text-left">
                <th scope="col" className="font-medium py-1">Sub-column</th>
                <th scope="col" className="font-medium py-1 text-right">Cards now</th>
                <th scope="col" className="font-medium py-1 text-right">Median time</th>
                <th scope="col" className="font-medium py-1 text-right">Queue change</th>
              </tr>
            </thead>
            <tbody>
              {selection.subColumns.map((sub) => (
                <tr key={sub.name} className="border-t border-line">
                  <th scope="row" className="font-normal text-left py-1 text-fg-secondary [overflow-wrap:anywhere]">
                    {sub.name}
                    {sub.isWait && <span className="ml-2 text-xs font-medium text-fg-tertiary uppercase tracking-wide">Wait</span>}
                  </th>
                  <td className="py-1 text-right font-mono text-fg-secondary">{sub.count}</td>
                  <td className="py-1 text-right font-mono text-fg-secondary">{sub.median !== null ? formatDays(sub.median) : "—"}</td>
                  <td className="py-1 text-right font-mono text-fg-secondary">
                    {sub.queueDelta === null ? "—" : sub.queueDelta > 0 ? `+${sub.queueDelta}` : String(sub.queueDelta)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-xs text-fg-tertiary">Each sub-column has its own median, so they need not add up to the column&apos;s.</p>
          {selection.blocked && (
            <p className="text-xs text-fg-tertiary" data-testid="column-blocked-split">
              Blocked: {formatDays(selection.blocked.work)} in work and {formatDays(selection.blocked.wait)} in wait, each counted in the sub-column where it happened.
            </p>
          )}
        </section>
      )}
      {selection.count === 0 && <p className="text-xs text-fg-tertiary">{selection.lane ? "No cards with an age in this swimlane and column now." : "No cards in this column now."}</p>}
      {selection.laneSampled && <p className="text-xs text-fg-tertiary">A large column shows a sample, so this swimlane may have more cards than listed.</p>}
      {/* One notice for every reason (#2765): the link names a card this list cannot show, and never says which. */}
      {/* Always mounted, only its text conditional, so the notice is announced (#2251). */}
      <p className="text-xs text-fg-tertiary empty:hidden" role="status">
        {selection.linkMissing ? "The linked card is not listed here. It may have moved or finished, be outside these filters, not be in this sample, or not be one you can open." : ""}
      </p>
      {/* Cap notes sit above the cards they count (#2787). The count is every card in the column (#2287); only cards with an age are listed. */}
      {(selection.notSampled ?? 0) > 0 && (
        <p className="text-xs text-fg-tertiary">
          {pluralize(selection.notSampled ?? 0, "more card")} not listed: a large column shows a sample, the oldest always included.
        </p>
      )}
      {selection.count > selection.cards.length + (selection.notSampled ?? 0) && (
        <p className="text-xs text-fg-tertiary">
          {pluralize(selection.count - selection.cards.length - (selection.notSampled ?? 0), "card")} not listed: no age yet (not started, or missing history).
        </p>
      )}
      {oldest && (
        <section aria-label="Oldest card" className="bg-sunken border border-line rounded-lg p-3 flex flex-col gap-2">
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-sm font-medium text-fg min-w-0 break-words">{oldestCard?.title ?? oldest.uid}</span>
            <span className="font-mono text-sm text-fg-secondary shrink-0">{formatAgeWithBlocked(oldest.days, oldest.blockedDays)}</span>
          </div>
          {/* break-words: a lane name with no spaces must not overflow the drawer. `swimlane?` guards a
              response from an API older than #2283 during a rolling deploy. */}
          <span className="text-xs text-fg-tertiary min-w-0 break-words">
            {[ownerName(oldestCard), oldestCard?.swimlane?.name, oldest.blocked ? "Blocked now" : null].filter(Boolean).join(" · ")}
          </span>
          <div className="flex flex-col gap-1" role="group" aria-label="Time by column">
            {oldest.dwell.map((entry, index) => (
              <div key={`${entry.name}-${index}`} className="grid grid-cols-[6rem_1fr_3.5rem] items-center gap-2 text-xs">
                <span className={`min-w-0 break-words ${entry.name === selection.name ? "font-semibold text-fg" : "text-fg-secondary"}`} title={entry.name}>{entry.name}</span>
                <span className="h-2 rounded-sm bg-surface-hover" aria-hidden="true">
                  <span
                    className="block h-2 rounded-sm bg-primary-emphasis"
                    style={{ width: `${longest > 0 ? (entry.days / longest) * 100 : 0}%` }}
                  />
                </span>
                <span className="font-mono text-right text-fg-secondary">{formatDays(entry.days)}</span>
              </div>
            ))}
          </div>
          <p className="text-sm text-fg-secondary">
            {formatDays(oldest.inColumnDays)} of its {formatDays(oldest.days)} in progress {Number(oldest.inColumnDays.toFixed(1)) === 1 ? "was" : "were"} spent in {selection.name}.
          </p>
          {oldestSplit && <SplitLine split={oldestSplit} subNames={subNames} />}
          {oldestCard && onOpenCard && !oldestCard.archived && (
            <div>
              <button
                type="button"
                onClick={() => { onClose(); onOpenCard(oldestCard.id); }}
                className="px-3 py-1.5 text-sm font-medium rounded bg-button-primary hover:bg-button-primary-hover text-on-primary focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
              >
                Open card
              </button>
            </div>
          )}
        </section>
      )}
      {rest.length > 0 && (
        <section aria-label="Other cards, oldest first" className="flex flex-col gap-1">
          <h3 className="text-sm font-medium text-fg-tertiary uppercase tracking-wide">Oldest first</h3>
          <ul className="flex flex-col">
            {shown.map((card, rowIndex) => {
              // One row open at a time (#2765): opening another closes this one.
              const open = selection.expanded === card.uid;
              const rowId = `drill-row-${card.uid}`;
              return (
                <li key={card.uid}>
                  <button
                    type="button"
                    id={rowId}
                    ref={rowIndex === COLUMN_PREVIEW ? firstRevealed : undefined}
                    aria-expanded={open}
                    aria-controls={open ? `${rowId}-details` : undefined}
                    onClick={() => onChange({ ...selection, expanded: open ? undefined : card.uid, linkMissing: false })}
                    className={`group w-full flex items-baseline justify-between gap-3 px-2 py-1.5 text-left text-sm rounded hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${open ? "bg-sunken" : ""}`}
                  >
                    {/* The title wraps, never clips (#2747): a row is read in full by keyboard and touch too, not only in a hover title. */}
                    <span className="text-fg-secondary min-w-0 break-words">
                      <ChevronDownIcon className={`w-3 h-3 inline mr-1 text-fg-tertiary group-hover:text-fg-secondary ${open ? "" : "-rotate-90"}`} />
                      {cards.get(card.uid)?.title ?? card.uid}
                    </span>
                    <span className="font-mono text-xs text-fg-tertiary group-hover:text-fg-secondary shrink-0">{formatAgeWithBlocked(card.days, card.blockedDays)}</span>
                  </button>
                  {open && (
                    <ExpandedRow
                      id={`${rowId}-details`}
                      rowId={rowId}
                      columnUid={selection.uid}
                      columnName={selection.name}
                      row={card}
                      card={cards.get(card.uid)}
                      subNames={subNames}
                      boardId={boardId}
                      timeZone={timeZone}
                      onCollapse={() => onChange({ ...selection, expanded: undefined })}
                      onOpenCard={onOpenCard}
                      onClose={onClose}
                    />
                  )}
                </li>
              );
            })}
          </ul>
          {!showAll && rest.length > COLUMN_PREVIEW && (
            <button
              type="button"
              onClick={() => { revealedByClick.current = true; setShowAll(true); }}
              className="self-start text-sm text-info rounded px-2 py-1 hover:underline focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
            >
              Show {rest.length - COLUMN_PREVIEW} more
            </button>
          )}
        </section>
      )}
    </div>
  );
}

/**
 * One group of a card list. Like the column drawer, it shows the first cards and a "Show N more"
 * for the rest of what was loaded (#2779): a cumulative-flow day can name hundreds of cards per band.
 * A capped response's unlisted cards are counted above its list.
 */
function CardGroup({
  group, cards, onSelectCard,
}: {
  group: { label: string | null; uids: string[]; total?: number };
  cards: Map<string, FlowCard>;
  onSelectCard: (uid: string) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const firstRevealed = useRef<HTMLButtonElement>(null);
  // "Show N more" unmounts on click; hand focus to the first newly revealed row so it stays inside the drawer.
  useEffect(() => {
    if (showAll) firstRevealed.current?.focus();
  }, [showAll]);
  const shown = showAll ? group.uids : group.uids.slice(0, CARD_GROUP_PREVIEW);
  const total = group.total ?? group.uids.length;
  const unlisted = total - group.uids.length;
  return (
    <section aria-label={group.label ?? "Cards"} className="flex flex-col gap-1">
      {group.label && (
        <h3 className="text-sm font-medium text-fg-tertiary uppercase tracking-wide">
          {group.label} <span className="font-mono normal-case">({total})</span>
        </h3>
      )}
      {unlisted > 0 && (
        <p className="text-xs text-fg-tertiary">{pluralize(unlisted, "other card")} not listed.</p>
      )}
      <ul className="flex flex-col">
        {shown.map((uid, index) => (
          <li key={uid}>
            <button
              ref={index === CARD_GROUP_PREVIEW ? firstRevealed : undefined}
              type="button"
              onClick={() => onSelectCard(uid)}
              className="group w-full flex items-baseline justify-between gap-3 px-2 py-1.5 text-left text-sm rounded hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
            >
              <span className="text-fg-secondary min-w-[8ch] flex-1 break-words">{cards.get(uid)?.title ?? uid}</span>
              {/* The owner name yields to the title (wraps past half the row) so a long display name cannot squeeze it (#2847). */}
              <span className="text-xs text-fg-tertiary group-hover:text-fg-secondary min-w-0 max-w-[50%] break-words">{ownerName(cards.get(uid))}</span>
            </button>
          </li>
        ))}
      </ul>
      {!showAll && group.uids.length > CARD_GROUP_PREVIEW && (
        <button
          type="button"
          onClick={() => setShowAll(true)}
          // Several bands can each show one: the name says which (it starts with the visible text).
          aria-label={group.label ? `Show ${group.uids.length - CARD_GROUP_PREVIEW} more in ${group.label}` : undefined}
          className="self-start text-sm text-info rounded px-2 py-1 hover:underline focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
        >
          Show {group.uids.length - CARD_GROUP_PREVIEW} more
        </button>
      )}
    </section>
  );
}

function CardList({
  selection, cards, onSelectCard, onBeforeRetry,
}: {
  selection: Extract<DrillSelection, { kind: "cards" }>;
  cards: Map<string, FlowCard>;
  onSelectCard: (uid: string) => void;
  /** Runs before Retry reloads: Retry unmounts, so focus moves to the dialog, which survives (#2428). */
  onBeforeRetry: () => void;
}) {
  if (selection.failed) {
    return (
      <p className="text-sm text-danger" role="alert">
        {selection.failedMessage ?? "Failed to load these cards."}{" "}
        {selection.onRetry && (
          <button
            type="button"
            onClick={() => { onBeforeRetry(); selection.onRetry?.(); }}
            className="underline rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          >
            Retry
          </button>
        )}
      </p>
    );
  }
  if (!selection.groups) return <p className="text-sm text-fg-tertiary">Loading cards…</p>;
  const groups = selection.groups.filter((group) => group.uids.length > 0);
  if (groups.length === 0) return <p className="text-xs text-fg-tertiary">No cards.</p>;
  return (
    <div className="flex flex-col gap-4">
      {(selection.more ?? 0) > 0 && (
        <p className="text-xs text-fg-tertiary">{pluralize(selection.more ?? 0, "other card")} not listed.</p>
      )}
      {groups.map((group) => (
        // The title is in the key so one list's "Show N more" never carries over to another.
        <CardGroup key={`${selection.title}|${group.key ?? group.label ?? "cards"}`} group={group} cards={cards} onSelectCard={onSelectCard} />
      ))}
    </div>
  );
}

interface Props {
  boardId: number;
  selection: DrillSelection;
  cards: Map<string, FlowCard>;
  onChange: (selection: DrillSelection) => void;
  onClose: () => void;
  onOpenCard?: (cardId: number) => void;
  /** The board zone transitions are dated in (#2051); UTC when unset or unknown to this browser. */
  timeZone?: string;
  /** The board's columns (#2753), to name sub-columns in the time-per-column split. Transitions do not read them. */
  columns?: StageColumns;
  /**
   * Copies a link to the open column drill, and the card expanded in it (#2765). Omitted where the
   * page has no shareable URL, and then the drawer offers no Copy link.
   */
  onCopyLink?: () => Promise<void>;
}

const NO_COLUMNS: StageColumns = [];

/** The click-through for every metric: the cards behind a mark, their transitions and owners. */
export default function FlowDrillDrawer({ boardId, selection, cards, onChange, onClose, onOpenCard, timeZone = "UTC", columns = NO_COLUMNS, onCopyLink }: Props) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState<"idle" | "done" | "failed">("idle");
  // The status describes the link at the time of copying: a different drill or row makes it stale.
  const linkKey = selection.kind === "column" ? `${selection.uid}|${selection.expanded ?? ""}` : "";
  useEffect(() => { setCopied("idle"); }, [linkKey]);
  // A copy that throws, synchronously or not, is a failed copy: the line says so instead of the error escaping.
  const copyLink = async () => {
    if (!onCopyLink) return;
    try {
      await onCopyLink();
      setCopied("done");
    } catch {
      setCopied("failed");
    }
  };
  useEscapeStack(onClose, 30);
  useFocusTrap(panelRef, true);
  useEffect(() => {
    panelRef.current?.focus();
  }, []);

  const card = selection.kind === "card" ? cards.get(selection.uid) : undefined;
  const title = selection.kind === "cards" ? selection.title
    : selection.kind === "column" ? (selection.lane ? `${selection.name} · ${selection.lane.name}` : selection.name)
      : (card?.title ?? selection.uid);
  const back = selection.kind === "card" ? selection.back : undefined;

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      {/* Backdrop: decorative pointer-only dismiss; keyboard parity is Escape + the Close button (#1376) */}
      <div className="absolute inset-0 bg-backdrop/50" aria-hidden="true" onClick={onClose} />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className="relative w-[540px] max-w-full h-full bg-surface border-l border-line shadow-xl flex flex-col outline-none pr-[env(safe-area-inset-right)] max-sm:pt-[env(safe-area-inset-top)] max-sm:pb-[env(safe-area-inset-bottom)]"
      >
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-5 py-4 border-b border-line shrink-0">
          {back && (
            <button
              type="button"
              onClick={() => onChange(back)}
              className="text-sm text-fg-secondary hover:text-fg hover:bg-surface-hover rounded px-2 py-1 transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
            >
              ← Back
            </button>
          )}
          <div className="min-w-[8rem] flex-1">
            <h2 className="text-sm font-medium text-fg break-words" title={title}>{title}</h2>
            {selection.kind === "column" && (
              <p className="text-xs text-fg-tertiary">
                {selection.lane
                  ? `${pluralize(selection.count, "card")} in this swimlane and column now`
                  : `${pluralize(selection.count, "card")} in this column now${selection.limit !== null ? `, limit ${selection.limit}` : ""}`}
              </p>
            )}
          </div>
          {selection.kind === "column" && onCopyLink && (
            <button
              type="button"
              onClick={() => { void copyLink(); }}
              className="text-sm text-fg-secondary hover:text-fg hover:bg-surface-hover rounded px-2 py-1 transition shrink-0 focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
            >
              Copy link
            </button>
          )}
          {/* Announced, not a toast: the drawer is modal and the result belongs beside its button. */}
          <span role="status" className="text-xs text-fg-tertiary max-sm:basis-full max-sm:order-last sm:shrink-0 empty:hidden">
            {copied === "done" ? "Link copied" : copied === "failed" ? "Could not copy the link" : ""}
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="text-fg-tertiary hover:text-fg hover:bg-surface-hover rounded p-1 transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          >
            ✕
          </button>
        </div>
        <div className="flex-1 relative overflow-y-auto px-5 py-4">
          {selection.kind === "column" ? (
            <ColumnBody selection={selection} cards={cards} onChange={onChange} onOpenCard={onOpenCard} onClose={onClose} boardId={boardId} timeZone={resolveZone(timeZone)} columns={columns} />
          ) : selection.kind === "card" ? (
            <CardBody boardId={boardId} selection={selection} card={card} onOpenCard={onOpenCard} onClose={onClose} onBeforeRetry={() => panelRef.current?.focus()} timeZone={resolveZone(timeZone)} columns={columns} />
          ) : (
            <CardList
              selection={selection}
              cards={cards}
              onSelectCard={(uid) => onChange({ kind: "card", uid, facts: [], back: selection })}
              onBeforeRetry={() => panelRef.current?.focus()}
            />
          )}
        </div>
      </div>
    </div>
  );
}
