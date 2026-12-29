import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { analyticsErrorMessage, analyticsErrorRetryable } from "../../api/analyticsErrors";
import { POPOVER_VIEWPORT_MARGIN, visibleMaxHeight } from "../../hooks/useAnchoredPlacement";
import { ATTENTION_DAYS, useAttentionQueue } from "../../hooks/useAttentionQueue";
import { BOARD_SCROLL_SELECTOR, findBoardCardElement } from "../../hooks/useCardSheetPlacement";
import { useDropdownEscape } from "../../hooks/useDropdownEscape";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { formatFrozenTime } from "../../hooks/useLiveLaneOrder";
import type { Card } from "../../types";
import { attentionCountText, attentionTotal, moreReasonsText } from "../../utils/attentionReasons";
import { revealUnderStickyLayers } from "../../utils/boardCardNav";
import { isCompensatingScroll } from "../../utils/compensatingScroll";
import { refocusOpener } from "../../utils/refocusOpener";
import PhoneSheetHeader, { PHONE_SHEET_PANEL, PHONE_SHEET_SCRIM } from "../shared/PhoneSheetHeader";
import { ATTENTION_TONE, AttentionPanelBody, AttentionPanelFooter } from "./AttentionPanel";
import { attentionRows, type AttentionBoard, type AttentionRow } from "./attentionRows";

const PANEL_WIDTH = 420;
/** Items drawn in the strip; CSS hides the later ones as it narrows. */
const STRIP_ITEMS = 3;
const ITEM_WIDTH_CLASS = ["", "max-md:hidden", "max-lg:hidden"];
const FOCUS_RING = "focus:outline-none focus:ring-2 focus:ring-primary-emphasis [@media(pointer:coarse)]:focus:ring-inset";
const ACTION_CLASS = `shrink-0 h-7 max-sm:h-11 max-sm:min-w-11 px-2 text-xs font-medium rounded border border-line-strong text-fg hover:bg-surface-hover [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-w-11 aria-disabled:opacity-60 aria-disabled:cursor-default ${FOCUS_RING}`;
const PHONE_ACTION_CLASS = `min-h-11 px-3 text-sm font-medium rounded border border-line-strong text-fg hover:bg-surface-hover aria-disabled:opacity-60 aria-disabled:cursor-default ${FOCUS_RING}`;
const FOCUSABLE = "button:not([disabled])";

interface Props extends AttentionBoard {
  boardId: number;
  userId: number | null;
  /** Below 600px: one button that opens a bottom sheet. */
  phone: boolean;
  onOpenCard: (card: Card) => void;
  onOpenAnalytics: () => void;
}

/**
 * The opt-in "Needs attention" line under the board toolbar (#1358): the first cards of
 * `metrics/attention`, in the server's order, with the reason each is listed, and the rest behind
 * "All N". One fixed height in every state, so nothing it says ever moves the board. A labelled
 * group inside the toolbar, not a landmark. When it may send a request is `useAttentionQueue`'s rule.
 */
function AttentionStrip({ boardId, userId, phone, cards, columns, swimlanes, onOpenCard, onOpenAnalytics }: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const allRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const pointerInside = useRef(false);
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<{ top: number; right: number } | null>(null);
  const panelId = `${useId()}-attention`;

  const isBusy = useCallback(() => {
    const active = document.activeElement;
    return pointerInside.current || !!rootRef.current?.contains(active) || !!panelRef.current?.contains(active);
  }, []);
  const { data, fetchedAt, errorKind, loading, outOfDate, refresh, release } = useAttentionQueue({ boardId, userId, cards, isBusy });

  const rows = useMemo(() => (data ? attentionRows(data, { cards, columns, swimlanes }, ATTENTION_DAYS) : []), [data, cards, columns, swimlanes]);
  const total = data ? attentionTotal(data) : null;

  // ── What it says ──
  let status = "";
  if (!data) {
    status = errorKind && !loading
      ? analyticsErrorMessage(errorKind, { noPeriod: true }) ?? "Couldn't load this list."
      : "Checking cards…";
  } else if (errorKind && !loading) status = `Couldn't update. Showing ${fetchedAt ? formatFrozenTime(new Date(fetchedAt)) : "earlier"}.`;
  else if (outOfDate) status = "Cards changed";
  else if (total === 0) status = "Nothing needs attention.";
  const action = loading === "user" || (loading && outOfDate) ? "Updating…"
    : errorKind ? (analyticsErrorRetryable(errorKind) ? "Retry" : null)
    : outOfDate ? "Update" : null;

  // One live region: the answer to a press, and the moment the list goes out of date. Never the rows.
  const [announcement, setAnnouncement] = useState("");
  const awaitingAnswer = useRef(false);
  const press = () => { awaitingAnswer.current = true; refresh(); };
  useEffect(() => {
    if (loading === "user") { setAnnouncement(""); return; }
    if (loading || !awaitingAnswer.current) return;
    awaitingAnswer.current = false;
    setAnnouncement(errorKind ? status : attentionCountText(total ?? 0));
    // The button that was pressed goes with a good answer: keep focus in this surface, never on <body>.
    if (document.activeElement === document.body || document.activeElement === null) {
      (panelRef.current?.querySelector<HTMLElement>(FOCUSABLE) ?? focusTarget())?.focus();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when a request starts or ends; the text it reads is that render's
  }, [loading]);
  const wasOutOfDate = useRef(outOfDate);
  useEffect(() => {
    if (outOfDate && !wasOutOfDate.current) setAnnouncement("Cards changed. The list of cards that need attention is out of date.");
    wasOutOfDate.current = outOfDate;
  }, [outOfDate]);

  // ── Open, close, focus ──
  /** "All N", else the strip's first control, else the board: the list can empty while it is open. */
  const focusTarget = () => allRef.current
    ?? rootRef.current?.querySelector<HTMLElement>(FOCUSABLE)
    ?? document.querySelector<HTMLElement>(BOARD_SCROLL_SELECTOR);
  // A panel that closes under the pointer sends no pointerleave, so the hold is dropped here.
  const close = useCallback(() => { setOpen(false); setAnchor(null); pointerInside.current = false; }, []);
  // Crossing 600px swaps the panel for the sheet, which has no anchor: start closed.
  useEffect(() => close, [phone, close]);
  // It also swaps the strip's own buttons. Read during render, before the commit removes the focused one (#3590).
  const drawnPhone = useRef(phone);
  const lostFocus = useRef(false);
  if (drawnPhone.current !== phone) {
    drawnPhone.current = phone;
    lostFocus.current = !!rootRef.current?.contains(document.activeElement);
  }
  useEffect(() => {
    if (!lostFocus.current) return;
    lostFocus.current = false;
    focusTarget()?.focus({ preventScroll: true });
  }, [phone]);
  const closeToTrigger = () => { close(); focusTarget()?.focus(); };
  useDropdownEscape(open, closeToTrigger, allRef, 25);
  useFocusTrap(panelRef, open && phone, focusTarget);

  const toggle = () => {
    if (open) { closeToTrigger(); return; }
    const rect = allRef.current?.getBoundingClientRect();
    if (rect && !phone) {
      const farthest = window.innerWidth - Math.min(PANEL_WIDTH, window.innerWidth - 2 * POPOVER_VIEWPORT_MARGIN) - POPOVER_VIEWPORT_MARGIN;
      setAnchor({ top: rect.bottom + 4, right: Math.max(POPOVER_VIEWPORT_MARGIN, Math.min(window.innerWidth - rect.right, farthest)) });
    }
    setOpen(true);
  };

  useEffect(() => { if (open) panelRef.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus(); }, [open]);

  useEffect(() => {
    // The phone sheet closes from its scrim, Close and Escape only.
    if (!open || phone) return;
    const inside = (target: EventTarget | null) => target instanceof Node && !!panelRef.current?.contains(target);
    const onDown = (e: MouseEvent) => {
      if (!inside(e.target) && !(e.target instanceof Node && rootRef.current?.contains(e.target))) close();
    };
    const onScroll = (e: Event) => {
      if (inside(e.target) || isCompensatingScroll(e.target)) return;
      refocusOpener(panelRef.current, focusTarget());
      close();
    };
    const onResize = () => { refocusOpener(panelRef.current, focusTarget()); close(); };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open, phone, close]);

  // Portaled to <body>, so Tab off either end closes it and goes on from "All N", as in the View menu.
  const onPanelKeyDown = (e: React.KeyboardEvent) => {
    if (phone || e.key !== "Tab") return;
    const items = Array.from(panelRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []);
    const edge = e.shiftKey ? items[0] : items[items.length - 1];
    if (items.length > 0 && document.activeElement !== edge) return;
    closeToTrigger();
    if (e.shiftKey) e.preventDefault();
  };

  // Focus the control the card was opened from before the card opens: its sheet returns focus there on close.
  const select = (row: AttentionRow, from?: HTMLElement) => {
    if (!row.card) return;
    close();
    (from ?? focusTarget())?.focus({ preventScroll: true });
    const el = findBoardCardElement(row.card.id);
    if (el) {
      el.scrollIntoView({ block: "nearest", inline: "nearest" });
      const scroller = el.closest<HTMLElement>(BOARD_SCROLL_SELECTOR);
      if (scroller) revealUnderStickyLayers(el, scroller);
    }
    onOpenCard(row.card);
  };

  const actionButton = (className: string) => action && (
    // aria-disabled, not disabled, while it runs: a disabled button drops keyboard focus to <body>.
    <button type="button" className={className} aria-disabled={loading !== null || undefined} onClick={() => { if (!loading) press(); }} data-testid="attention-action">
      {action}
    </button>
  );
  const footer = (
    <AttentionPanelFooter
      shown={rows.length} total={total ?? 0} waitingExcluded={data?.waiting_excluded ?? 0} periodDays={ATTENTION_DAYS} phone={phone}
      onOpenAnalytics={() => { close(); onOpenAnalytics(); }}
    />
  );
  const holdProps = {
    onPointerEnter: () => { pointerInside.current = true; },
    onPointerLeave: () => { pointerInside.current = false; release(); },
    // After the browser has moved focus, so going from one item to the next does not count as leaving.
    onBlur: () => { window.setTimeout(release, 0); },
  };
  const liveRegion = <span role="status" className="sr-only" data-testid="attention-status">{announcement}</span>;

  if (phone) {
    const label = ["Needs attention", total !== null ? String(total) : errorKind && !loading ? "couldn't load" : null, outOfDate ? "Cards changed" : null].filter(Boolean).join(" · ");
    return (
      <div ref={rootRef} role="group" aria-label="Needs attention" data-testid="attention-strip" className="px-4 py-1 border-t border-line" {...holdProps}>
        <button
          ref={allRef}
          type="button"
          onClick={toggle}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          data-testid="attention-all"
          className={`w-full h-11 px-2 truncate rounded border border-line-strong text-sm font-medium text-fg hover:bg-surface-hover ${FOCUS_RING}`}
        >
          {label}
        </button>
        {/* A modal sheet hides the page from a screen reader, so the region is inside it while it is open. */}
        {!open && liveRegion}
        {open && createPortal(
          <>
            <div aria-hidden="true" data-testid="attention-scrim" className={PHONE_SHEET_SCRIM} onClick={closeToTrigger} />
            <div ref={panelRef} id={panelId} role="dialog" aria-modal="true" aria-labelledby={`${panelId}-title`} data-testid="attention-panel" data-shortcut-scope="popover" className={PHONE_SHEET_PANEL}>
              <PhoneSheetHeader titleId={`${panelId}-title`} title="Needs attention" onClose={closeToTrigger} />
              <AttentionPanelBody
                phone
                rows={rows}
                onSelect={(row) => select(row)}
                status={(status || action) && (
                  <div className="flex flex-wrap items-center gap-2 text-sm text-fg-secondary">
                    {status && <p className="min-w-0 break-words">{status}</p>}
                    {actionButton(PHONE_ACTION_CLASS)}
                  </div>
                )}
              />
              {footer}
              {liveRegion}
            </div>
          </>,
          document.body,
        )}
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      role="group"
      aria-label="Needs attention"
      data-testid="attention-strip"
      className="flex items-center gap-2 px-3 h-10 max-sm:h-11 box-content [@media(pointer:coarse)]:h-11 overflow-hidden bg-surface border-t border-line"
      {...holdProps}
    >
      <span className="shrink-0 text-xs font-semibold text-fg">
        Needs attention{total !== null && <span className="ml-1.5 font-normal text-fg-secondary" data-testid="attention-total">{total}</span>}
      </span>
      {rows.length > 0 && (
        <ul className="flex flex-1 min-w-0 gap-2" aria-label="First cards that need attention">
          {rows.slice(0, STRIP_ITEMS).map((row, i) => {
            const first = row.reasons[0];
            const more = row.departed ? null : moreReasonsText(row.reasons.length);
            const reason = row.departed ?? first?.text ?? "";
            return (
              <li key={row.uid} className={`flex-1 min-w-0 ${ITEM_WIDTH_CLASS[i]}`}>
                <button
                  type="button"
                  aria-disabled={row.gone || undefined}
                  title={[row.title, ...(row.departed ? [row.departed] : row.reasons.map((r) => r.text))].join("\n")}
                  onClick={(e) => select(row, e.currentTarget)}
                  data-testid="attention-item"
                  className={`w-full h-7 max-sm:h-11 flex items-center gap-1.5 px-2 rounded-md border border-line bg-sunken text-left [@media(pointer:coarse)]:h-11 ${FOCUS_RING} ${row.departed ? "opacity-75" : ""} ${row.gone ? "cursor-default" : "hover:border-line-emphasis"}`}
                >
                  <span className="min-w-[30%] max-w-[55%] truncate text-xs font-medium text-fg">{row.title}</span>
                  {/* The space is for the accessible name: the two spans are only visually apart. */}
                  {" "}
                  {/* Title and reason each keep a floor, so neither can squeeze out which card this is or why it is here. */}
                  <span className={`min-w-[35%] flex-1 truncate text-xs ${row.departed || !first ? "text-fg-secondary" : ATTENTION_TONE[first.tone]}`}>{reason}</span>
                  {more && <> <span className="shrink-0 max-xl:hidden text-xs text-fg-secondary">{more}</span></>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {status && (
        <span className={`truncate text-xs text-fg-secondary ${rows.length > 0 ? "shrink-0 max-w-[40%]" : "flex-1 min-w-0"}`} title={status} data-testid="attention-state">{status}</span>
      )}
      {actionButton(ACTION_CLASS)}
      {total !== null && total > 0 && (
        <button
          ref={allRef}
          type="button"
          onClick={toggle}
          aria-label={total === 1 ? "All 1 card that needs attention" : `All ${total} cards that need attention`}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          data-testid="attention-all"
          className={ACTION_CLASS}
        >
          All {total}
        </button>
      )}
      {liveRegion}
      {open && anchor && createPortal(
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-labelledby={`${panelId}-title`}
          data-testid="attention-panel"
          data-shortcut-scope="popover"
          onKeyDown={onPanelKeyDown}
          style={{ position: "fixed", top: anchor.top, right: anchor.right, width: PANEL_WIDTH, maxWidth: `calc(100vw - ${2 * POPOVER_VIEWPORT_MARGIN}px)`, maxHeight: `min(30rem, ${visibleMaxHeight(anchor.top + POPOVER_VIEWPORT_MARGIN)})` }}
          className="z-50 flex flex-col bg-surface border border-line-strong rounded-lg shadow-lg"
        >
          <div className="p-3 flex items-center justify-between gap-2">
            <h2 id={`${panelId}-title`} className="text-sm font-semibold text-fg">Needs attention</h2>
            {actionButton(ACTION_CLASS)}
          </div>
          <AttentionPanelBody rows={rows} onSelect={(row) => select(row)} status={status && <p className="text-xs text-fg-secondary break-words">{status}</p>} />
          {footer}
        </div>,
        document.body,
      )}
    </div>
  );
}

// Memoized: BoardView renders on much that is not the board (a drag target, a hover, a menu).
export default memo(AttentionStrip);
