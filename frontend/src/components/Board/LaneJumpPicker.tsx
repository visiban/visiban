import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { LayoutCompactIcon } from "./toolbarIcons";
import Tooltip from "../Common/Tooltip";
import { filterLaneEntries, type LaneJumpEntry } from "../../utils/laneJump";

interface Props {
  /** The lanes the board draws, in drawn order (sorted orders included). Hidden lanes are not here. */
  entries: LaneJumpEntry[];
  /** Lanes hidden by View or the lane filters: counted in the footer, never listed (they cannot be scrolled to). */
  hiddenCount: number;
  /** True when "Hide lanes with no matching cards" is hiding some of those lanes: the footer then names it. */
  hideUnmatched?: boolean;
  /** The lane the board is on now (its band is stuck at the top, or it holds focus): active on open. */
  currentLaneId: () => number | null;
  /** Scroll the lane's band to the top, focus it and announce it. Called after the picker closes. */
  onJump: (laneId: number) => void;
  /** Phone width: a 44px icon button and a modal bottom sheet. */
  phone?: boolean;
  /**
   * #3124: the Lanes menu's "Go to lane" section. No trigger and no panel of its own: the combobox and the list
   * render in place, `active` says whether the menu holding them is open (it opens, focuses and resets with it),
   * and Escape, outside presses and Tab are the menu's.
   */
  inline?: boolean;
  active?: boolean;
  /** Inline only: 44px rows (the phone Lanes sheet). */
  touchRows?: boolean;
}

const focusRing = "focus:outline-none focus:ring-2 focus:ring-primary-emphasis";
/** The desktop panel's width (`w-[360px]`) plus an 8px margin from the viewport's right edge. */
const PANEL_EDGE_PX = 360 + 8;

/**
 * Go to lane (#2928): the toolbar button and its picker. Modeled on `BoardSwitcher`: a portaled,
 * non-modal `role="dialog"` on desktop (a modal bottom sheet on a phone) holding a filter combobox
 * and a listbox driven by `aria-activedescendant`. It carries `data-shortcut-scope="popover"`, so
 * the board's single-key shortcuts (J and K included) never act behind it.
 */
export default function LaneJumpPicker({ entries, hiddenCount, hideUnmatched = false, currentLaneId, onJump, phone = false, inline = false, active = false, touchRows = false }: Props) {
  const [openState, setOpen] = useState(false);
  const open = inline ? active : openState;
  const [query, setQuery] = useState("");
  const [activeId, setActiveId] = useState<number | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const optId = (id: number) => `${listId}-lane-${id}`;
  const shown = useMemo(() => filterLaneEntries(entries, query), [entries, query]);
  // Measured once, when the picker opens (it reads the DOM per lane): never while typing or hovering.
  const [current, setCurrent] = useState<number | null>(null);
  useFocusTrap(panelRef, open && phone);

  const openPicker = () => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect) setPos({ top: rect.bottom + 4, left: Math.max(8, Math.min(rect.left, window.innerWidth - PANEL_EDGE_PX)) });
    setQuery("");
    const cur = currentLaneId();
    setCurrent(cur);
    setActiveId(cur !== null && entries.some((e) => e.id === cur) ? cur : entries[0]?.id ?? null);
    setOpen(true);
  };
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus();
  };
  const choose = (id: number) => {
    if (!inline) close(false);
    onJump(id);
  };
  // Inline: reset the query and the active lane each time the holding menu opens, as openPicker does.
  useEffect(() => {
    if (!inline || !active) return;
    setQuery("");
    const cur = currentLaneId();
    setCurrent(cur);
    setActiveId(cur !== null && entries.some((e) => e.id === cur) ? cur : entries[0]?.id ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per open of the holding menu, not per entries change
  }, [inline, active]);

  useEscapeStack(() => {
    if (!open || inline) return false;
    close(true);
    return true;
  }, 25);

  useLayoutEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);
  // Keep the active option in the filtered list, and in view.
  useEffect(() => {
    if (!open) return;
    if (!shown.some((e) => e.id === activeId)) setActiveId(shown[0]?.id ?? null);
  }, [open, shown, activeId]);
  useEffect(() => {
    if (open && activeId !== null) document.getElementById(optId(activeId))?.scrollIntoView?.({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- optId is derived from the stable useId value
  }, [open, activeId]);
  // Outside pointerdown closes without refocusing (the user clicked somewhere on purpose), as BoardSwitcher does.
  useEffect(() => {
    if (!open || phone || inline) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (panelRef.current?.contains(t) || triggerRef.current?.contains(t)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open, phone, inline]);

  const onInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const i = shown.findIndex((x) => x.id === activeId);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (shown.length === 0) return;
      const next = e.key === "ArrowDown" ? Math.min(shown.length - 1, i + 1) : Math.max(0, i - 1);
      setActiveId(shown[next].id);
    } else if (e.key === "Home" || e.key === "End") {
      if (shown.length === 0) return;
      e.preventDefault();
      setActiveId(shown[e.key === "Home" ? 0 : shown.length - 1].id);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (activeId !== null && i !== -1) choose(activeId);
    } else if (e.key === "Tab" && !phone && !inline) {
      // The panel is portaled to the end of <body>: hand focus back to the trigger first (no
      // preventDefault), so this Tab moves on from the trigger instead of out of the page.
      close(true);
    }
  };

  const tall = phone || touchRows;
  const body = (
    <>
        <div className={inline ? "" : "p-2 border-b border-line"}>
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-label="Find a lane"
            placeholder="Find a lane"
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={activeId !== null && shown.some((e) => e.id === activeId) ? optId(activeId) : undefined}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onInputKeyDown}
            className={`w-full ${tall ? "h-11" : "h-8 max-sm:h-11"} px-2.5 text-sm rounded border border-line bg-surface text-fg placeholder:text-fg-tertiary ${focusRing}`}
          />
        </div>
        <ul id={listId} role="listbox" aria-label="Lanes" className={inline ? "max-h-48 relative overflow-y-auto py-1" : "flex-1 relative overflow-y-auto py-1"}>
          {shown.map((entry) => {
            const active = entry.id === activeId;
            return (
              // eslint-disable-next-line jsx-a11y/click-events-have-key-events -- options never take focus: the combobox's onKeyDown (arrows, Enter) drives them through aria-activedescendant
              <li
                key={entry.id}
                id={optId(entry.id)}
                role="option"
                tabIndex={-1}
                aria-selected={entry.id === current}
                data-lane-jump-option={entry.id}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActiveId(entry.id)}
                onClick={() => choose(entry.id)}
                className={`flex flex-wrap items-center gap-x-2 py-1.5 ${tall ? "min-h-11" : inline ? "min-h-8 max-sm:min-h-11" : "min-h-9 max-sm:min-h-11"} ${inline ? "px-2.5" : "px-3 mx-1"} rounded-md text-sm cursor-pointer ${active ? "bg-surface-hover text-fg ring-1 ring-inset ring-primary-emphasis" : "text-fg-secondary"}`}
              >
                {/* #3124: the lane's color dot, as the Lanes menu draws it. */}
                {entry.color && <span aria-hidden="true" data-lane-dot className="w-2 h-2 rounded-sm shrink-0 ring-1 ring-line-strong" style={{ backgroundColor: entry.color }} />}
                <span className="flex-1 min-w-[8ch] break-words">{entry.name}</span>
                {entry.noMatch ? (
                  <span className="text-xs text-fg-tertiary whitespace-nowrap"><span className="sr-only">, </span>No matching cards</span>
                ) : (
                  <>
                    {entry.overdue > 0 && <span className="text-xs text-danger-on-tint whitespace-nowrap tabular-nums"><span className="sr-only">, </span>{entry.overdue} overdue</span>}
                    {entry.stale > 0 && <span className="text-xs text-warning-on-tint whitespace-nowrap tabular-nums"><span className="sr-only">, </span>{entry.stale} stale</span>}
                    {entry.cardCount !== undefined && <span className="text-xs text-fg-secondary whitespace-nowrap tabular-nums"><span className="sr-only">, </span>{entry.cardCount === 1 ? "1 card" : `${entry.cardCount} cards`}</span>}
                  </>
                )}
                {entry.collapsed && <span className="text-xs text-fg-tertiary whitespace-nowrap"><span className="sr-only">, </span>Collapsed</span>}
                {entry.id === current && <span className="text-xs text-fg-secondary whitespace-nowrap"><span className="sr-only">, </span>Current</span>}
              </li>
            );
          })}
        </ul>
        {shown.length === 0 && (
          <p className="px-3 py-4 text-sm text-fg-secondary" role="status">No lane named “{query.trim()}”.</p>
        )}
        {hiddenCount > 0 && (
          <p className={`${inline ? "px-1" : "px-3 py-2 border-t border-line"} text-xs text-fg-tertiary`} data-testid="lane-jump-hidden">
            {hiddenCount === 1 ? "1 lane hidden by " : `${hiddenCount} lanes hidden by `}
            {hideUnmatched ? "View, lane filters or Hide lanes with no matching cards" : "View or lane filters"}
            {hiddenCount === 1 ? " isn't listed." : " aren't listed."}
          </p>
        )}
    </>
  );
  if (inline) return <div data-testid="lane-jump-picker" data-variant="inline" className="flex flex-col gap-1.5">{body}</div>;

  const panel = open && (
    <>
      {phone && <div className="fixed inset-0 z-40 bg-backdrop/60" aria-hidden="true" onClick={() => close(true)} />}
      <div
        ref={panelRef}
        role="dialog"
        aria-label="Go to lane"
        aria-modal={phone ? true : undefined}
        data-shortcut-scope="popover"
        data-testid="lane-jump-picker"
        style={phone || !pos ? undefined : { top: pos.top, left: pos.left }}
        className={`fixed z-50 bg-surface border border-line-strong shadow-xl flex flex-col ${
          phone ? "inset-x-0 bottom-0 max-h-[80dvh] rounded-t-xl pb-[env(safe-area-inset-bottom)]" : "w-[360px] max-h-[28rem] rounded-lg"
        }`}
      >
        {body}
      </div>
    </>
  );

  return (
    <>
      {/* #3041 — the label is hidden below 1440px (and on phones), so the shared Tooltip names it on hover and focus; no native title. */}
      <Tooltip content="Go to lane (J / K: next / previous lane)" disabled={open}>
      <button
        ref={triggerRef}
        type="button"
        data-testid="lane-jump-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => (open ? close(true) : openPicker())}
        className={`inline-flex items-center justify-center gap-1.5 rounded border text-sm shrink-0 transition motion-reduce:transition-none ${focusRing} ${
          phone ? "h-11 w-11" : "h-8 px-2.5 [@media(pointer:coarse)]:min-h-11"
        } ${open ? "text-info-on-tint bg-info/10 border-info/40" : "border-line-strong text-fg-secondary hover:text-fg hover:bg-surface-hover"}`}
      >
        <span aria-hidden="true" className="inline-flex">{LayoutCompactIcon}</span>
        <span className={phone ? "sr-only" : "max-[1439px]:sr-only"}>Go to lane</span>
      </button>
      </Tooltip>
      {panel && createPortal(panel, document.body)}
    </>
  );
}
