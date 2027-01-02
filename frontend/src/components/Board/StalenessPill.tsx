import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Tooltip from "../Common/Tooltip";
import { daysText } from "../../utils/stalenessSettings";
import { staleHiddenLine } from "../../utils/columnStaleCount";
import { boardStaleDays, staleClockPopoverNote, staleFact, staleHeaderPill, staleLimitShort, staleSummary } from "../../utils/staleness";
import { useDropdownEscape } from "../../hooks/useDropdownEscape";
import { useAnchoredPlacement, POPOVER_VIEWPORT_MARGIN, clampLeftToVisible } from "../../hooks/useAnchoredPlacement";

interface Props {
  /** `data-focus-group` on the trigger: the column whose phone tab stands in for it (#3630). */
  focusGroup?: string;
  columnName: string;
  /** Days when custom; `null` when the column never goes stale. */
  days: number | null;
  boardDays: number;
  isAdmin: boolean;
  /** "Change for <column>": opens this column's settings. */
  onChangeColumn?: () => void;
  /** "Edit all columns": opens Board settings › Rules & limits. */
  onEditAll?: () => void;
  /** "Show stale cards": turns the Stale Show chip on. Offered to every reader. */
  onShowStale?: () => void;
  /** Phone (#3056): the icon only, a 44x44 hit area around the 24px drawn pill. */
  phone?: boolean;
  /** Cards in this column; 0 adds the "No cards in <column> right now." line. */
  cardCount?: number;
  /** Cards in this column that are stale now; a custom pill adds the "N cards in <column> are stale now." line. */
  staleCount?: number;
  /** #3174: how many of `staleCount` the filters leave on screen; fewer adds "N are hidden by your filters." */
  staleShown?: number;
}

const PANEL_WIDTH = 280;

function ClockGlyph({ never }: { never: boolean }) {
  return (
    <svg aria-hidden="true" className="w-3 h-3 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="8" cy="8" r="6" />
      <path d="M8 4.5V8l2.25 1.5" />
      {never && <path d="M2.5 13.5l11-11" />}
    </svg>
  );
}

/**
 * The column header's stale-threshold pill (#2913 AC-9): only for a custom number or a never-stale
 * column. The word drops first on a narrow header, then the number; the icon stays (container
 * queries on the header). Non-modal anchored popover, the pattern of `CommitmentPopover`.
 */
export default function StalenessPill({ columnName, days, boardDays, isAdmin, onChangeColumn, onEditAll, onShowStale, phone = false, cardCount, staleCount, staleShown, focusGroup }: Props) {
  const [rect, setRect] = useState<DOMRect | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const never = days === null;
  const button = (
      <button
        ref={triggerRef}
        data-focus-key={`staleness-${columnName}`}
        data-focus-group={focusGroup}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={rect !== null}
        aria-label={isAdmin ? `${staleLimitShort(days)}, ${staleHeaderPill(days, staleCount)}, ${columnName}` : `${staleLimitShort(days)}, ${columnName}: ${staleFact(days)}`}
        data-testid="column-stale-pill"
        onClick={(e) => {
          e.stopPropagation();
          const r = e.currentTarget.getBoundingClientRect();
          setRect((prev) => (prev ? null : r));
        }}
        onDoubleClick={(e) => e.stopPropagation()}
        className={phone
          // -mx-1, not -m-2.5 (#3060): a flex item's negative margin also shrinks its row footprint. -m-2.5 left a 24px
          // box top-aligned in the 44px row (drawn pill 10px above its neighbors' midline) whose 44px hit area ran 2px into
          // both neighbors across the 8px gap; -mx-1 keeps the full 44px row height and 4px clear on each side.
          ? "shrink-0 inline-flex items-center justify-center w-11 h-11 -mx-1 rounded-full text-fg-secondary hover:text-fg focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          : "shrink-0 inline-flex items-center gap-1 h-5 px-1.5 rounded-full border border-line-strong text-xs text-fg-secondary hover:text-fg hover:bg-surface-hover transition motion-reduce:transition-none focus:outline-none focus:ring-2 focus:ring-primary-emphasis [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-w-11 [@media(pointer:coarse)]:justify-center [@media(pointer:coarse)]:shrink"}
      >
        {phone ? (
          <span data-testid="column-stale-pill-drawn" className="inline-flex items-center justify-center w-6 h-6 rounded-full border border-line-strong"><ClockGlyph never={never} /></span>
        ) : <ClockGlyph never={never} />}
        {/* Admin text (#3303, owner ruling 2026-12-21): the short "Stale 14d" from a ~215px header (content box 193px), the long "Stale after 14 days · N stale cards" once the header is wide enough (content box 300px). Both are aria-hidden; the aria-label starts with the short text (label in name), then the long form, at every width. */}
        {!phone && isAdmin && <span aria-hidden="true" data-testid="column-stale-pill-short" className="hidden [@container(min-width:193px)]:inline [@container(min-width:300px)]:hidden whitespace-nowrap tabular-nums">{staleLimitShort(days)}</span>}
        {!phone && isAdmin && <span aria-hidden="true" data-testid="column-stale-pill-text" className="hidden [@container(min-width:300px)]:inline whitespace-nowrap tabular-nums [@media(pointer:coarse)]:min-w-0 [@media(pointer:coarse)]:truncate">{staleHeaderPill(days, staleCount)}</span>}
        {/* Non-admin thresholds are the content box (header minus ~22px padding and border): 238/178px = a 260/200px header, the canvas widths (#3060). */}
        {!phone && !isAdmin && <span aria-hidden="true" className="hidden [@container(min-width:238px)]:inline">{never ? "Never" : "Stale"}</span>}
        {!phone && !isAdmin && !never && <span aria-hidden="true" className="hidden [@container(min-width:178px)]:inline tabular-nums">{days}d</span>}
        {!phone && !isAdmin && never && <span aria-hidden="true" className="hidden [@container(min-width:238px)]:inline">stale</span>}
      </button>
  );
  return (
    <>
      <Tooltip content={staleSummary(days, "column")} disabled={rect !== null}>{button}</Tooltip>
      {rect && (
        <StalenessPopover
          columnName={columnName}
          days={days}
          boardDays={boardDays}
          isAdmin={isAdmin}
          anchorRect={rect}
          triggerRef={triggerRef}
          onDismiss={() => setRect(null)}
          onChangeColumn={onChangeColumn}
          onEditAll={onEditAll}
          onShowStale={onShowStale}
          cardCount={cardCount}
          staleCount={staleCount}
          staleShown={staleShown}
        />
      )}
    </>
  );
}

interface PopoverProps extends Props {
  anchorRect: DOMRect;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  onDismiss: () => void;
}

function StalenessPopover({ columnName, days, boardDays, isAdmin, anchorRect, triggerRef, onDismiss, onChangeColumn, onEditAll, onShowStale, cardCount, staleCount, staleShown }: PopoverProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const top = useAnchoredPlacement(panelRef, {
    anchor: { top: anchorRect.top, bottom: anchorRect.bottom },
    deps: [columnName, days, isAdmin],
    onResize: onDismiss,
    onOutsideScroll: onDismiss,
    opener: () => triggerRef.current,
  });
  useDropdownEscape(true, onDismiss, triggerRef);

  useEffect(() => {
    const outside = (e: Event) => {
      const target = e.target as Node;
      if (panelRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      onDismiss();
    };
    document.addEventListener("mousedown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [onDismiss, triggerRef]);

  const focusedRef = useRef(false);
  const placed = top !== null;
  useEffect(() => {
    if (!placed || focusedRef.current) return;
    focusedRef.current = true;
    panelRef.current?.focus();
  }, [placed]);

  // Focus goes to the pill first: the modal opened next restores focus to its opener on close.
  const run = (action: () => void) => () => { triggerRef.current?.focus(); onDismiss(); action(); };
  const actionClass = "text-left text-sm text-info rounded px-1 py-1 hover:bg-surface-hover max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 focus:outline-none focus:ring-2 focus:ring-primary-emphasis";

  // Portaled: the header is a size container, which would otherwise contain a `fixed` child.
  // The wrapper keeps portal-bubbled clicks off the header's rename and double-click handlers.
  return createPortal(
    <div role="presentation" onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
    <div
      ref={panelRef}
      role="dialog"
      tabIndex={-1}
      aria-labelledby={titleId}
      data-testid="column-stale-popover"
      className="fixed z-50 bg-surface border border-line-strong rounded-lg shadow-xl p-3 flex flex-col gap-2 text-left cursor-default focus:outline-none"
      style={{
        top: top ?? 0,
        left: clampLeftToVisible(anchorRect.left, PANEL_WIDTH),
        width: `min(${PANEL_WIDTH}px, calc(100vw - ${2 * POPOVER_VIEWPORT_MARGIN}px))`,
        visibility: top === null ? "hidden" : undefined,
      }}
    >
      <h2 id={titleId} className="text-sm font-semibold text-fg">
        {staleFact(days)}
      </h2>
      {days === null ? (
        <p className="text-xs text-fg-secondary break-words">Cards in {columnName} show no stale label or aging color, however long they wait. Board default is {daysText(boardStaleDays(boardDays))}.</p>
      ) : (
        <>
          <p className="text-xs text-fg-secondary">Set on this column. Board default is {daysText(boardStaleDays(boardDays))}.</p>
          <p className="text-xs text-fg-secondary break-words">{staleClockPopoverNote(columnName)}</p>
          {staleCount !== undefined && (
            <p className="text-xs text-fg-secondary break-words" data-testid="column-stale-count">
              {staleCount === 1 ? `1 card in ${columnName} is stale now.` : `${staleCount} cards in ${columnName} are stale now.`}
            </p>
          )}
          {staleCount !== undefined && staleShown !== undefined && staleHiddenLine({ total: staleCount, shown: staleShown }) && (
            <p className="text-xs text-fg-secondary" data-testid="column-stale-hidden">{staleHiddenLine({ total: staleCount, shown: staleShown })}</p>
          )}
          {cardCount === 0 && <p className="text-xs text-fg-secondary break-words" data-testid="column-stale-empty">No cards in {columnName} right now.</p>}
        </>
      )}
      <div className="flex flex-col">
        {days !== null && onShowStale && <button type="button" className={actionClass} onClick={run(onShowStale)}>Show stale cards</button>}
        {isAdmin && onChangeColumn && <button type="button" className={`${actionClass} break-words`} onClick={run(onChangeColumn)}>Change for {columnName}</button>}
        {isAdmin && onEditAll && <button type="button" className={actionClass} onClick={run(onEditAll)}>Edit all columns</button>}
      </div>
      {!isAdmin && <p className="text-xs text-fg-tertiary">Only board admins can change this.</p>}
    </div>
    </div>,
    document.body,
  );
}
