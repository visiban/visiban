import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useDropdownEscape } from "../../hooks/useDropdownEscape";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { POPOVER_VIEWPORT_MARGIN, visibleMaxHeight } from "../../hooks/useAnchoredPlacement";
import { useLiveAnnouncer, laneStateMessage } from "../../hooks/useLiveAnnouncer";
import { isCompensatingScroll } from "../../utils/compensatingScroll";
import { MENU_ATTACH_GAP, notchLeft } from "../../utils/menuNotch";
import MenuNotch from "../Common/MenuNotch";
import Tooltip from "../Common/Tooltip";

/** The canvas's Lanes panel width (#3124). */
export const LANES_PANEL_WIDTH = 320;

interface Props {
  /** The trigger's visible text: "Lanes", or "Lanes (only you): <order>" while a personal sort is on. */
  label: string;
  /** A personal sort is on: the trigger takes the active tint. */
  sortActive?: boolean;
  /** The header line's counts: "3 lanes · 29 cards · 12 in progress". */
  laneCount: number;
  cardCount: number;
  /** Null when the board has no commitment column: the header line then leaves the part out. */
  inProgress: number | null;
  /** "Go to lane": the inline LaneJumpPicker, given `active` (the menu is open). Omitted where jumping is off. */
  renderJump?: (active: boolean) => React.ReactNode;
  /** "Filter by lane…": opens the Filter panel's lane filters. The lane filter itself keeps its one home there. */
  onFilterByLane?: () => void;
  /** "Sort lanes by": the LaneOrderControl (variant "menu"). It stays mounted while the menu is closed, so its
   *  status line under the toolbar stays. */
  laneOrder?: React.ReactNode;
  isAdmin: boolean;
  allCollapsed: boolean;
  allExpanded: boolean;
  onCollapseAll: () => void;
  onExpandAll: () => void;
  /** "Hide lanes with no matching cards" (#2214). */
  hideUnmatched?: boolean;
  onHideUnmatchedChange?: (on: boolean) => void;
  /** Phone width: a labeled button and a bottom sheet with 44px rows and no shortcut hints (#3126). */
  phone?: boolean;
}

const focusRing = "focus:outline-none focus:ring-2 focus:ring-primary-emphasis";
const SECTION_LABEL = "text-xs font-medium uppercase tracking-wider text-fg-secondary";
const CAPTION = "text-xs text-fg-secondary";
const KBD = "ml-1 normal-case tracking-normal text-fg-secondary";
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * The board toolbar's Lanes menu (#3124, canvas "Board Header & Toolbar" › Menus › Lanes): one home for Go to lane,
 * Filter by lane, Sort lanes by, Collapse all / Expand all and Hide lanes with no matching cards. A non-modal dialog
 * attached to its trigger (8px gap, notch, open tint) on desktop and a bottom sheet on phones. The panel stays mounted
 * (hidden) while closed so the lane-order control inside it keeps its status line under the toolbar.
 */
export default function LanesMenu(props: Props) {
  const { phone = false } = props;
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<{ top: number; left: number; notch: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const collapseRef = useRef<HTMLButtonElement>(null);
  const expandRef = useRef<HTMLButtonElement>(null);
  const { message, announce } = useLiveAnnouncer();
  const id = useId();
  const panelId = `${id}-lanes`;
  const captionId = `${id}-all-lanes`;

  const close = () => setOpen(false);
  useDropdownEscape(open, close, triggerRef, 25);
  useFocusTrap(panelRef, open && phone, () => triggerRef.current);

  const openMenu = () => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect) {
      const left = Math.max(POPOVER_VIEWPORT_MARGIN, Math.min(rect.left, window.innerWidth - LANES_PANEL_WIDTH - POPOVER_VIEWPORT_MARGIN));
      setAnchor({ top: rect.bottom + MENU_ATTACH_GAP, left, notch: notchLeft(rect.left, rect.width, left, LANES_PANEL_WIDTH) });
    }
    setOpen(true);
  };

  // Outside press, resize and an outside scroll close it, as the other anchored toolbar menus do. A board scrollTop
  // compensation while the tabs fold moves nothing on screen, so it lets that one pass (utils/compensatingScroll).
  useEffect(() => {
    if (!open || phone) return;
    const inside = (t: EventTarget | null) =>
      t instanceof Node && (panelRef.current?.contains(t) || triggerRef.current?.contains(t) || (t instanceof Element && !!t.closest('[role="menu"],[role="listbox"]')));
    const onDown = (e: MouseEvent) => { if (!inside(e.target)) close(); };
    const onResize = () => close();
    const onScroll = (e: Event) => {
      if (inside(e.target) || isCompensatingScroll(e.target)) return;
      close();
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open, phone]);

  const FOCUSABLE = 'button:not([disabled]),input:not([disabled]),[tabindex]:not([tabindex="-1"])';
  const focusables = () => Array.from(panelRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []);
  // The panel is portaled: move focus into it on open (the Find a lane box first, when there is one).
  useLayoutEffect(() => {
    if (open && !panelRef.current?.contains(document.activeElement)) focusables()[0]?.focus();
  }, [open]);

  // Desktop: Tab off either end closes it and hands focus back to the trigger (trigger -> panel -> next control).
  const onPanelKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (phone || e.key !== "Tab") return;
    const items = focusables();
    const edge = e.shiftKey ? items[0] : items[items.length - 1];
    if (items.length > 0 && document.activeElement !== edge) return;
    close();
    triggerRef.current?.focus();
    if (e.shiftKey) e.preventDefault();
  };

  // A button that disables itself on press would drop focus to <body>: hand it to the other one of the pair.
  const collapseAll = () => { announce(laneStateMessage(true, props.laneCount)); props.onCollapseAll(); setTimeout(() => expandRef.current?.focus(), 0); };
  const expandAll = () => { announce(laneStateMessage(false, props.laneCount)); props.onExpandAll(); setTimeout(() => collapseRef.current?.focus(), 0); };
  const allState = props.allExpanded ? "All lanes are open." : props.allCollapsed ? "All lanes are collapsed." : "";
  const row = phone ? "min-h-11" : "min-h-8 [@media(pointer:coarse)]:min-h-11";
  const pairButton = `flex-1 ${row} text-sm font-medium text-fg border border-line-strong rounded bg-surface hover:bg-surface-hover transition motion-reduce:transition-none disabled:opacity-40 disabled:cursor-not-allowed ${focusRing}`;

  const panel = (
    <>
      {phone && open && <div aria-hidden="true" data-testid="lanes-menu-scrim" className="fixed inset-0 z-40 bg-backdrop/60" onClick={() => { close(); triggerRef.current?.focus(); }} />}
      {!phone && open && anchor && <MenuNotch top={anchor.top} left={anchor.notch} />}
      <div
        ref={panelRef}
        id={panelId}
        // Closed, the panel stays mounted (`hidden`) but is no dialog: document-wide "is an overlay open?" probes
        // (the tabs-row collapse, the live lane order, keyboard.ts's aria-modal check) must not see it (#3124).
        role={open ? "dialog" : undefined}
        aria-label={open ? "Lanes" : undefined}
        aria-modal={(phone && open) || undefined}
        hidden={!open}
        // `display: flex` would override the hidden attribute, so the closed panel also drops `flex` for `hidden`.
        data-testid="lanes-menu-panel"
        data-shortcut-scope="popover"
        onKeyDown={onPanelKeyDown}
        // "Save as board order…" opens a modal dialog: the menu closes under it rather than sit over it (z-50).
        onClickCapture={(e) => { if ((e.target as Element).closest?.("[data-save-board-order-open]")) close(); }}
        style={phone ? undefined : { position: "fixed", top: anchor?.top ?? 0, left: anchor?.left ?? 0, width: LANES_PANEL_WIDTH, maxWidth: `calc(100vw - ${2 * POPOVER_VIEWPORT_MARGIN}px)`, maxHeight: visibleMaxHeight(2 * POPOVER_VIEWPORT_MARGIN) }}
        className={phone
          ? `fixed inset-x-0 bottom-0 z-50 max-h-[85dvh] overflow-y-auto rounded-t-xl bg-surface border-t border-line-strong shadow-xl px-4 pb-[max(1rem,env(safe-area-inset-bottom))] ${open ? "flex" : "hidden"} flex-col gap-3 text-sm`
          : `z-50 overflow-y-auto bg-surface border border-line-strong rounded-lg shadow-lg p-3 ${open ? "flex" : "hidden"} flex-col gap-3 text-sm`}
      >
        {phone ? (
          <div className="pt-2">
            <div aria-hidden="true" className="mx-auto mb-1 h-1 w-10 rounded-full bg-line-strong" />
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-fg">Lanes</h2>
              <button type="button" aria-label="Close" onClick={() => { close(); triggerRef.current?.focus(); }} className={`min-h-11 min-w-11 -mr-3 rounded text-fg-secondary hover:text-fg hover:bg-surface-hover flex items-center justify-center ${focusRing}`}><span aria-hidden="true">×</span></button>
            </div>
          </div>
        ) : (
          <h2 className="text-sm font-semibold text-fg">Lanes</h2>
        )}
        <p data-testid="lanes-menu-summary" className="text-[13px] text-fg-secondary">
          {plural(props.laneCount, "lane", "lanes")} · {plural(props.cardCount, "card", "cards")}{props.inProgress != null && ` · ${props.inProgress} in progress`}
        </p>

        {(props.renderJump || props.onFilterByLane) && (
          <div role="group" aria-labelledby={`${id}-jump`} className="flex flex-col gap-1.5">
            <span id={`${id}-jump`} className={SECTION_LABEL}>
              Go to lane{!phone && <><kbd aria-hidden="true" className={KBD}>J</kbd><kbd aria-hidden="true" className={KBD}>K</kbd></>}
            </span>
            {props.renderJump?.(open)}
            {props.onFilterByLane && (
              <button
                type="button"
                data-testid="lanes-menu-filter-by-lane"
                onClick={() => { close(); props.onFilterByLane?.(); }}
                className={`${row} px-2.5 rounded flex items-center justify-between gap-2 text-left text-info-on-tint hover:bg-surface-hover ${focusRing}`}
              >
                <span>Filter by lane…</span>
                {!phone && <span className="text-xs text-fg-secondary">Opens Filters<kbd aria-hidden="true" className={KBD}>F</kbd></span>}
              </button>
            )}
          </div>
        )}

        {props.laneOrder && (
          <div className="flex flex-col gap-1.5">
            <span className={SECTION_LABEL}>Sort lanes by</span>
            {props.laneOrder}
            <span className={CAPTION}>Everyone on this board sees this order. Choose a field to sort lanes for yourself.</span>
            {props.isAdmin && <span className={CAPTION}>Admins can save a sort as the board order.</span>}
          </div>
        )}

        <div role="group" aria-labelledby={`${id}-all`} className="flex flex-col gap-1.5">
          <span id={`${id}-all`} className={SECTION_LABEL}>All lanes{!phone && <kbd aria-hidden="true" className={KBD}>E</kbd>}</span>
          <div className="flex gap-2">
            <button type="button" ref={collapseRef} data-testid="lanes-menu-collapse-all" aria-keyshortcuts={phone ? undefined : "E"} aria-describedby={captionId} className={pairButton} disabled={props.allCollapsed} onClick={collapseAll}>Collapse all</button>
            <button type="button" ref={expandRef} data-testid="lanes-menu-expand-all" aria-keyshortcuts={phone ? undefined : "E"} aria-describedby={captionId} className={pairButton} disabled={props.allExpanded} onClick={expandAll}>Expand all</button>
          </div>
          <span id={captionId} className={CAPTION}>
            {allState}{!phone && <>{allState ? " " : ""}<kbd className="normal-case">C</kbd> collapses the lane under the pointer.</>}
          </span>
        </div>

        {props.onHideUnmatchedChange && (
          <label className={`flex items-center justify-between gap-2.5 ${row} border-t border-line pt-1.5 text-fg cursor-pointer`}>
            <span>Hide lanes with no matching cards</span>
            <input
              type="checkbox"
              data-testid="lanes-menu-hide-unmatched"
              checked={!!props.hideUnmatched}
              onChange={(e) => props.onHideUnmatchedChange?.(e.target.checked)}
              className={`h-4 w-4 rounded accent-primary ${focusRing}`}
            />
          </label>
        )}
      </div>
    </>
  );

  return (
    <>
      <Tooltip content="Lanes: go to, sort, collapse" disabled={open}>
        <button
          ref={triggerRef}
          type="button"
          data-testid="lanes-menu-trigger"
          data-tour-step="lanes-menu"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => (open ? close() : openMenu())}
          className={`inline-flex items-center justify-center gap-1.5 ${phone ? "h-11 px-3" : "h-9 px-3 [@media(pointer:coarse)]:min-h-11"} max-w-[18rem] text-sm rounded border transition motion-reduce:transition-none shrink-0 ${focusRing} ${
            open ? "text-info-on-tint bg-info/10 border-info/40" : props.sortActive ? "bg-primary-emphasis/20 border-primary-soft text-fg" : "text-fg border-line-strong hover:bg-surface-hover"
          }`}
        >
          <span className="min-w-0 truncate">{props.label}</span>
          {!phone && (
            <svg aria-hidden="true" className="w-3 h-3 shrink-0" viewBox="0 0 16 16" fill="none"><path d="M4 6l4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
          )}
        </button>
      </Tooltip>
      <span className="sr-only" role="status" aria-live="polite" aria-atomic="true" data-testid="lanes-menu-status">{message}</span>
      {createPortal(panel, document.body)}
    </>
  );
}
