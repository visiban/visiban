import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MutableRefObject } from "react";
import PhoneSheetHeader, { PHONE_SHEET_PANEL, PHONE_SHEET_SCRIM } from "../shared/PhoneSheetHeader";
import { createPortal } from "react-dom";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { useNavigate } from "react-router-dom";
import type { Board } from "../../types";
import { StatusDot } from "../Page";
import { useShellNavData } from "../../contexts/ShellNavContext";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { useIsPhoneViewport } from "../../hooks/useIsPhoneViewport";
import { formatShortcut } from "../../utils/platform";
import { buildFlowIndex, buildSwitcherSections, homeGroupName } from "./shellNavModel";
import { ArrowTurnIcon, ArrowTurnUpIcon, ChevronDownIcon } from "./shellIcons";
import ClippedName from "../Common/ClippedName";
import MenuNotch from "../Common/MenuNotch";
import { MENU_ATTACH_GAP, notchLeft } from "../../utils/menuNotch";

/**
 * The board page's `h1` button and its "Switch board" popover (#2473). The
 * popover is a dialog holding a "Find a board" combobox that controls a
 * listbox; on phones the same list opens as a bottom sheet.
 */
export default function BoardSwitcher({ board, triggerRef: externalTriggerRef }: {
  board: Pick<Board, "id" | "name" | "group"> & { group_name?: string | null };
  /** The page focuses the trigger after an inline rename closes (#3122). */
  triggerRef?: MutableRefObject<HTMLButtonElement | null>;
}) {
  const data = useShellNavData();
  const navigate = useNavigate();
  // #3253: the switcher is drawn only in a board page's header, which goes phone below 600px (Navbar's board scope),
  // so the sheet and the trigger's phone styling (`max-[599px]:`) flip with it, never at 640px.
  const isPhone = useIsPhoneViewport("board");
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const baseId = useId();
  const listId = `${baseId}-list`;

  // The panel is portaled out of the page's h1 (a heading must not hold a
  // listbox or a field), so it is placed from the trigger's rect on open.
  // #3122: attached to the trigger, 8px below it and left-aligned, with a notch over the trigger.
  const [anchor, setAnchor] = useState<{ top: number; left: number; notch: number | null } | null>(null);
  const openPanel = () => {
    const r = triggerRef.current?.getBoundingClientRect();
    const left = r ? Math.max(8, Math.min(r.left, window.innerWidth - 368)) : 8;
    setAnchor(r ? { top: r.bottom + MENU_ATTACH_GAP, left, notch: notchLeft(r.left, r.width, left, 360) } : { top: 56, left, notch: null });
    setOpen(true);
  };
  // The phone sheet dims the page, so it is modal: trap Tab, restore to the trigger.
  useFocusTrap(panelRef, open && isPhone, () => triggerRef.current);

  // The current board's flow neighbors (#2643). A failed or pending load
  // leaves them empty, so the flow sections are simply absent: finding a
  // board still works, and no error is shown here.
  const flowIndex = useMemo(() => buildFlowIndex(data.flows, data.boards), [data.flows, data.boards]);
  const sections = useMemo(() => {
    const downstream = flowIndex.down.get(board.id) ?? [];
    const upstream = flowIndex.up.get(board.id) ?? [];
    const flows = downstream.length > 0 || upstream.length > 0
      ? { currentName: board.name, downstream, upstream, homeGroup: (b: Board) => homeGroupName(b, data.groups) }
      : undefined;
    return buildSwitcherSections(board, data, query, Date.now(), flows);
  }, [board, data, query, flowIndex]);
  const flat = sections.flatMap((s) => s.options);

  const close = (refocus = true) => {
    setOpen(false);
    setQuery("");
    if (refocus) triggerRef.current?.focus();
  };

  useEscapeStack(() => {
    if (!open) return false;
    close();
  }, 25);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);
  useEffect(() => setActive(0), [query]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (panelRef.current?.contains(t) || triggerRef.current?.contains(t)) return;
      close(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  });

  const go = (id: number) => {
    close(false);
    if (id !== board.id) void navigate(`/boards/${id}`);
  };

  const onInputKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((i) => Math.min(flat.length - 1, i + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => Math.max(0, i - 1)); }
    else if (e.key === "Enter") { e.preventDefault(); const o = flat[active]; if (o) go(o.id); }
    else if (e.key === "Tab" && !isPhone) { close(false); }
  };

  // #3122: from 768px the name keeps 12 characters, or all of it when it is shorter (so it gains no empty space);
  // a group crumb gives way first (Navbar). Below 768px the header's 44px controls leave no room for a floor.
  // CSS cannot say "no wider than the text", so the text's full width is measured (33px: padding, border, gap, chevron).
  const nameRef = useRef<HTMLSpanElement>(null);
  const [nameWidth, setNameWidth] = useState(0);
  useLayoutEffect(() => {
    let live = true;
    const measure = () => { if (live && nameRef.current) setNameWidth(nameRef.current.scrollWidth); };
    measure();
    void document.fonts?.ready.then(measure);
    return () => { live = false; };
  }, [board.name]);

  const palette = formatShortcut({ mod: true, key: "K" });
  // Each section's first index in `flat`, for the active-option highlight.
  const offsets = sections.map((_, si) => sections.slice(0, si).reduce((sum, s) => sum + s.options.length, 0));

  return (
    <span className="relative inline-flex min-w-0">
      <ClippedName name={board.name} interactive textRef={nameRef} suspended={open}>
      <button
        ref={(el) => { triggerRef.current = el; if (externalTriggerRef) externalTriggerRef.current = el; }}
        type="button"
        onClick={() => (open ? close() : openPanel())}
        aria-label={`${board.name}, switch board`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? `${baseId}-panel` : undefined}
        // #3593: the header draws this button anew across 600px, so focus has to be able to follow it.
        data-focus-key="board-switcher"
        style={{ "--name-w": `${nameWidth}px` } as CSSProperties}
        className={`inline-flex items-center gap-1 min-w-0 md:min-w-[max(2.75rem,calc(min(12ch,var(--name-w))+33px))] max-w-[200px] min-[900px]:max-w-[240px] min-[1180px]:max-w-[320px] h-9 max-[599px]:max-w-none max-[599px]:w-full max-[599px]:h-auto max-[599px]:min-h-11 max-[599px]:py-1 max-[599px]:text-left max-[599px]:text-base [@media(pointer:coarse)]:min-h-11 max-md:[@media(pointer:coarse)]:min-w-11 px-1.5 rounded-md border text-sm font-semibold transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${open ? "text-info-on-tint bg-info/10 border-primary-soft" : "text-fg hover:bg-surface-hover border-transparent"}`}
      >
        {/* #3126 (fixes #3079): on a phone the name wraps to two lines and clamps; the full name stays the accessible name. */}
        <span ref={nameRef} data-testid="board-name-text" className="truncate max-[599px]:whitespace-normal max-[599px]:line-clamp-2 max-[599px]:[overflow-wrap:anywhere] max-[599px]:leading-tight">{board.name}</span>
        <ChevronDownIcon className="w-4 h-4 text-fg-tertiary" />
      </button>
      </ClippedName>
      {open && createPortal(
        <>
          {isPhone && <div className={PHONE_SHEET_SCRIM} aria-hidden="true" data-testid="switcher-scrim" onClick={() => close()} />}
          {!isPhone && anchor?.notch != null && <MenuNotch top={anchor.top} left={anchor.notch} />}
          <div
            ref={panelRef}
            id={`${baseId}-panel`}
            role="dialog"
            aria-label={isPhone ? undefined : "Switch board"}
            aria-labelledby={isPhone ? `${baseId}-title` : undefined}
            aria-modal={isPhone ? true : undefined}
            data-shortcut-scope="popover"
            data-variant={isPhone ? "sheet" : "popover"}
            style={isPhone || !anchor ? undefined : { top: anchor.top, left: anchor.left }}
            className={`z-50 bg-surface border border-line-strong shadow-xl flex flex-col font-normal ${
              isPhone
                ? PHONE_SHEET_PANEL.replace("overflow-y-auto", "")
                : "fixed w-[360px] max-w-[calc(100vw-1rem)] max-h-[28rem] rounded-lg"
            }`}
          >
            {/* #3126: the phone sheet shell every board sheet shares (handle, title, 44px Close). */}
            {isPhone && <PhoneSheetHeader titleId={`${baseId}-title`} title="Switch board" onClose={() => close()} />}
            <div className={isPhone ? "py-2 border-b border-line" : "p-2 border-b border-line"}>
              <input
                ref={inputRef}
                type="text"
                role="combobox"
                aria-label="Find a board"
                placeholder="Find a board"
                aria-expanded="true"
                aria-controls={listId}
                aria-autocomplete="list"
                aria-activedescendant={flat[active] ? `${baseId}-opt-${flat[active].id}` : undefined}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={onInputKey}
                className="w-full h-9 max-[599px]:h-11 [@media(pointer:coarse)]:min-h-11 px-3 text-sm rounded-md bg-sunken border border-line-strong text-fg placeholder:text-fg-muted focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
              />
            </div>
            <div id={listId} role="listbox" aria-label="Boards" className="flex-1 relative overflow-y-auto py-1">
              {sections.map((s, si) => (
                <div key={s.title} role="group" aria-label={s.ariaLabel ?? s.title}>
                  <div role="presentation" className="flex items-center gap-1.5 px-3 pt-2 pb-1 text-xs font-medium uppercase tracking-wide text-fg-tertiary">
                    {s.icon === "downstream" && <ArrowTurnIcon className="w-3.5 h-3.5" />}
                    {s.icon === "upstream" && <ArrowTurnUpIcon className="w-3.5 h-3.5" />}
                    <span className="min-w-0 break-words">{s.title}</span>
                  </div>
                  {s.options.map((o, oi) => {
                    const i = offsets[si] + oi;
                    const current = o.id === board.id;
                    // fg-tertiary is below 4.5:1 on the highlight fill (#2871).
                    const metaTone = i === active ? "text-fg-secondary" : "text-fg-tertiary";
                    return (
                      <div
                        key={o.id}
                        id={`${baseId}-opt-${o.id}`}
                        role="option"
                        tabIndex={-1}
                        aria-selected={current}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => go(o.id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(o.id); }
                        }}
                        onMouseEnter={() => setActive(i)}
                        className={`flex items-center gap-2.5 min-h-9 max-[599px]:min-h-11 [@media(pointer:coarse)]:min-h-11 px-3 py-1 mx-1 rounded-md text-sm cursor-pointer ${
                          i === active ? "bg-surface-hover text-fg ring-1 ring-inset ring-primary-emphasis" : "text-fg-secondary"
                        }`}
                      >
                        <StatusDot tone={o.tone} />
                        <span className={`min-w-0 flex-1 break-words${current ? " font-medium text-fg" : ""}`}>{o.name}</span>
                        {o.meta && o.metaIsGroup && <span className="sr-only">, in </span>}
                        {o.meta && <span className={`shrink-0 max-w-[10rem] break-words text-xs ${metaTone}`}>{o.meta}</span>}
                        {!o.meta && current && <span className={`text-xs ${metaTone}`}>Current</span>}
                        {!o.meta && !current && o.ago && <span className={`text-xs ${metaTone}`}>{o.ago}</span>}
                        {/* Context for screen readers goes after the visible text, not in an aria-label, so the
                            accessible name always contains what is on screen (WCAG 2.5.3, axe label-content-name-mismatch). */}
                        {o.label && <span className="sr-only">, {o.label}</span>}
                      </div>
                    );
                  })}
                </div>
              ))}
              {flat.length === 0 && query.trim() === "" && (
                <p className="px-3 py-4 text-sm text-fg-secondary">{data.loading ? "Loading boards…" : "No other boards yet."}</p>
              )}
              {flat.length === 0 && query.trim() !== "" && (
                <p className="px-3 py-4 text-sm text-fg-secondary">
                  No board named &ldquo;{query.trim()}&rdquo;. Press {palette} to search cards and actions too.
                </p>
              )}
            </div>
            <div className="flex items-center justify-between gap-2 px-3 py-2 border-t border-line text-xs text-fg-tertiary">
              <span className="max-[599px]:hidden">↑↓ move · Enter open · Esc close</span>
              <span>{palette} for everything</span>
            </div>
          </div>
        </>,
        document.body,
      )}
    </span>
  );
}
