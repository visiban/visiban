import { forwardRef, useRef } from "react";
import { stashBoardSeed } from "../../hooks/boardSeed";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { Link, useNavigate } from "react-router-dom";
import type { CardMovement } from "../../types";
import { formatBlockedDuration } from "../../utils/blockedState";
import { isImeComposing } from "../../utils/imeComposition";
import { shortAge } from "./childrenRollup";
import { PREVIEW_BLOCKED_SHOWN, PREVIEW_ERROR_COPY, PREVIEW_UNAVAILABLE_COPY, PREVIEW_MOVES_SHOWN, PREVIEW_TILE_MAX_COLUMNS, clockTime, moveTime, summarizePreview, type PreviewEntry } from "./childBoardPreviewState";
import { singleKeyShortcutBlocked, useSingleKeyShortcuts } from "../../utils/singleKeyShortcuts";

interface Props {
  /** The well's DOM id, which the toggle's `aria-controls` names. */
  id: string;
  boardId: number;
  /** Already in the Children payload, so Loading and Error can name the board before the read answers. */
  boardName: string;
  entry: PreviewEntry | undefined;
  /** This card's children on the board: "this card's" on a blocked row, and the Empty test. */
  childIds: ReadonlySet<number>;
  /** "min-h-11" below the tab's wide threshold: 44px targets on a phone (Mobile "D → same well"). */
  tgt: string;
  inRouter: boolean;
  userTimezone?: string;
  /** The tab's minute clock, for the relative times in each move's `title`. */
  now: number;
  /** #2737: the "You clicked …" line pinned at the top when a child row opened this well. */
  pinnedLine?: string | null;
  /** Where Open board goes; defaults to the board itself. A row-opened well passes the clicked card + `from_parent`. */
  getOpenHref?: () => string;
  onRefresh: () => void;
  /** Esc: collapse and return focus to what opened the well. */
  onClose: () => void;
}

/** Above the sheet (30), the scoped board (30.4) and Maximize (30.5); see the registry in useEscapeStack. */
const PREVIEW_ESCAPE_PRIORITY = 30.7;

const btn = "px-2.5 py-1 text-sm text-fg-secondary border border-line rounded bg-surface hover:bg-surface-hover hover:text-fg aria-disabled:opacity-40 aria-disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-primary-emphasis";

function actorName(m: CardMovement): string {
  return m.moved_by ? m.moved_by.display_name || m.moved_by.username : "Someone";
}

/**
 * Open board inside a router. The target is re-read at click time (the parent board's scroll can move while a docked
 * sheet is open, #2740), so a plain left click navigates there itself; a modified click keeps the rendered link.
 */
const OpenBoardLink = forwardRef<HTMLAnchorElement, { href: string; getHref: () => string; onOpen: () => void; className: string }>(
  function OpenBoardLink({ href, getHref, onOpen, className }, ref) {
    const navigate = useNavigate();
    return (
      <Link
        ref={ref}
        to={href}
        className={className}
        onClick={(e) => {
          if (e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
            // Stash only when this tab navigates: a modified click opens another tab that never reads the seed.
            onOpen();
            e.preventDefault();
            void navigate(getHref());
          }
        }}
      >
        Open board<span aria-hidden="true">↗</span>
      </Link>
    );
  },
);

/**
 * The "Preview board" well (#2736, option D): a dashed, labeled, strictly read-only look at the whole child
 * board, in place in the Children tab. Move and Unlink stay on the child rows; the only navigation is Open board.
 * Esc goes through the Escape stack and acts only while focus is inside the well, so the card sheet stays open
 * (a second Esc, from the toggle, closes it). O is bound on the well itself, never globally.
 */
export default function ChildBoardPreview({ id, boardId, boardName, entry, childIds, tgt, inRouter, userTimezone = "", now, pinnedLine, getOpenHref, onRefresh, onClose }: Props) {
  const singleKeys = useSingleKeyShortcuts();
  const openRef = useRef<HTMLAnchorElement>(null);
  const wellRef = useRef<HTMLElement>(null);
  useEscapeStack(() => {
    if (!wellRef.current?.contains(document.activeElement)) return false;
    onClose();
  }, PREVIEW_ESCAPE_PRIORITY);
  const status = entry?.status ?? "loading";
  const data = entry?.data ?? null;
  const loading = status === "loading";
  const showError = status === "error" || (loading && entry?.failed === true);
  const href = getOpenHref?.() || `/boards/${boardId}`;

  const onKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (isImeComposing(e)) return;
    const t = e.target as HTMLElement;
    const typing = t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName);
    if ((e.key === "o" || e.key === "O") && !e.ctrlKey && !e.metaKey && !e.altKey && !singleKeyShortcutBlocked(e) && !typing && openRef.current) {
      e.preventDefault();
      e.stopPropagation();
      openRef.current.click();
    }
  };

  // #2749: hand the read this well already holds to the board that Open board lands on, so its first paint
  // needs no second /full/ wait. The board revalidates in the background.
  const stashSeed = () => { if (data) stashBoardSeed(data.board); };
  const openCls = `${tgt} inline-flex items-center gap-1 px-3 py-1.5 text-sm font-medium rounded bg-button-primary hover:bg-button-primary-hover text-on-primary focus:outline-none focus:ring-2 focus:ring-primary-emphasis`;
  const openBoard = inRouter
    ? <OpenBoardLink ref={openRef} href={href} getHref={() => getOpenHref?.() || `/boards/${boardId}`} onOpen={stashSeed} className={openCls} />
    : <a ref={openRef} href={href} onClick={stashSeed} className={openCls}>Open board<span aria-hidden="true">↗</span></a>;

  const body = (() => {
    if (status === "unavailable") {
      return <p className="text-sm text-fg-secondary" data-testid="preview-unavailable">{PREVIEW_UNAVAILABLE_COPY}</p>;
    }
    if (showError) {
      return (
        <div className="flex items-center gap-2 flex-wrap">
          <p className="text-sm text-fg-secondary">{PREVIEW_ERROR_COPY}</p>
          <button type="button" onClick={() => { if (!loading) onRefresh(); }} aria-disabled={loading || undefined} className={`${tgt} ${btn}`}>Retry</button>
        </div>
      );
    }
    if (!data) {
      // Static blocks: no shimmer, so nothing moves under reduced motion either.
      return (
        <div className="flex flex-col gap-2" data-testid="preview-skeleton">
          <p className="text-sm text-fg-muted">Loading preview…</p>
          <div aria-hidden="true" className="h-1.5 w-full rounded bg-surface-active" />
          <div aria-hidden="true" className="flex gap-2">{[0, 1, 2, 3].map((i) => <div key={i} className="h-10 flex-1 rounded bg-surface-active" />)}</div>
        </div>
      );
    }
    const s = summarizePreview(data.board, childIds);
    if (s.empty) {
      return (
        <div className="flex flex-col gap-1" data-testid="preview-empty">
          <p className="text-sm text-fg">This board has no cards besides this card&apos;s children.</p>
          <p className="text-xs text-fg-muted">{s.columns.length} {s.columns.length === 1 ? "column" : "columns"} · {s.blocked} blocked</p>
        </div>
      );
    }
    const chips = s.columns.length > PREVIEW_TILE_MAX_COLUMNS;
    const moves = data.moves.slice(0, PREVIEW_MOVES_SHOWN);
    return (
      <div className="flex flex-col gap-3">
        {s.blockedLeads && (
          <p className="text-sm font-semibold text-danger" data-testid="preview-blocked-lead"><span aria-hidden="true">⊘ </span>{s.blocked} of {s.total} blocked</p>
        )}
        <div className="flex flex-col gap-1">
          <p className={s.blockedLeads ? "text-sm text-fg-secondary" : "text-sm font-semibold text-fg"}>{s.done} of {s.total} done · {s.pct}%</p>
          <div aria-hidden="true" className="h-1.5 w-full rounded bg-surface-hover overflow-hidden">
            <span className="block h-full bg-success" style={{ width: `${s.pct}%` }} />
          </div>
        </div>
        <ul aria-label={`Columns on ${boardName}`} data-testid={chips ? "preview-column-chips" : "preview-column-tiles"} className={chips ? "flex flex-wrap gap-1.5" : "grid gap-2 grid-cols-[repeat(auto-fit,minmax(6rem,1fr))]"}>
          {s.columns.map((c) => (
            chips ? (
              <li key={c.id} title={c.name} className={`max-w-full truncate rounded-full border px-2 py-0.5 text-xs bg-surface ${c.wip ? "border-warning text-warning" : "border-line text-fg-secondary"}`}>
                {c.name} {c.count}{c.wip && ` · ${c.wip}`}
              </li>
            ) : (
              <li key={c.id} className={`flex flex-col min-w-0 rounded border bg-surface px-2 py-1.5 ${c.wip ? "border-warning" : "border-line"}`}>
                <span className="text-xs text-fg-secondary truncate" title={c.name}>{c.name}</span>
                <span className="text-sm font-semibold text-fg">{c.count}</span>
                {c.wip && <span className="text-xs text-warning">{c.wip}</span>}
              </li>
            )
          ))}
        </ul>
        {s.blocked > 0 && (
          <div className="flex flex-col gap-1">
            <p className="text-xs font-semibold text-fg-secondary">Oldest blocked · {s.blocked} on the board</p>
            <ul className="flex flex-col gap-0.5" data-testid="preview-blocked-list">
              {s.oldestBlocked.map(({ card, columnName }) => (
                <li key={card.id} className="text-sm text-fg">
                  {card.title}
                  <span className="text-fg-muted">
                    {columnName && ` · ${columnName}`}
                    {card.blocked_at && ` · ${formatBlockedDuration(now - Date.parse(card.blocked_at), 1)}`}
                  </span>
                  {childIds.has(card.id) && <span className="text-accent-violet"> · this card&apos;s</span>}
                </li>
              ))}
            </ul>
            {s.blocked > PREVIEW_BLOCKED_SHOWN && <p className="text-xs text-fg-muted">+{s.blocked - PREVIEW_BLOCKED_SHOWN} more blocked</p>}
          </div>
        )}
        {moves.length > 0 && (
          <div className="flex flex-col gap-1">
            <p className="text-xs font-semibold text-fg-secondary">Recent movement</p>
            <ul className="flex flex-col gap-0.5" data-testid="preview-moves">
              {moves.map((m) => (
                <li key={m.id} className="text-sm text-fg-secondary">
                  <span className="font-medium text-fg">{m.card_title}</span>
                  {m.from_column_name ? ` ${m.from_column_name} → ${m.to_column_name}` : ` → ${m.to_column_name}`}
                  {` · ${actorName(m)} · `}
                  <time dateTime={m.moved_at} title={shortAge(m.moved_at, now)}>{moveTime(m.moved_at, userTimezone)}</time>
                </li>
              ))}
            </ul>
          </div>
        )}
        {s.nestedParents > 0 && (
          <p className="text-xs text-fg-muted" data-testid="preview-nested">
            {s.nestedParents} of this board&apos;s cards {s.nestedParents === 1 ? "has" : "have"} children on other boards. Open the board to see them.
          </p>
        )}
      </div>
    );
  })();

  return (
    <section
      ref={wellRef}
      id={id}
      aria-label={`Preview of ${boardName}`}
      aria-busy={loading}
      onKeyDown={onKeyDown}
      tabIndex={-1}
      data-testid="child-board-preview"
      className="flex flex-col gap-3 rounded-lg border border-dashed border-line-boundary bg-sunken p-3"
    >
      <div className="flex items-center gap-2 flex-wrap">
        <span className="inline-block min-w-0 max-w-full break-words rounded border border-info/40 px-1.5 py-0.5 text-xs font-semibold text-info">Whole board · Preview of {boardName}</span>
        <span className="flex-1" />
        {data && status !== "unavailable" && !showError && (
          <>
            <span className="text-xs text-fg-muted" data-testid="preview-updated">Updated {clockTime(data.fetchedAt, userTimezone)}</span>
            <button type="button" onClick={() => { if (!loading) onRefresh(); }} aria-disabled={loading || undefined} className={`${tgt} ${btn}`}>
              {loading ? "Refreshing…" : "Refresh"}
            </button>
          </>
        )}
      </div>
      {pinnedLine && (
        <p className="text-sm font-medium text-fg rounded border border-primary-emphasis px-2 py-1 break-words" data-testid="preview-pinned">{pinnedLine}</p>
      )}
      {body}
      {status !== "unavailable" && (
        <div className="flex items-center gap-3 flex-wrap justify-end">
          <p className="text-xs text-fg-muted mr-auto">
            {singleKeys && <><kbd className="px-1 rounded border border-line bg-surface font-sans text-fg-secondary">O</kbd> open · </>}<kbd className="px-1 rounded border border-line bg-surface font-sans text-fg-secondary">Esc</kbd> hide
          </p>
          {openBoard}
        </div>
      )}
    </section>
  );
}
