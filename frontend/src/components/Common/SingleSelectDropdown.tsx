import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ReactNode } from "react";
import { POPOVER_VIEWPORT_MARGIN, useAnchoredPlacement, visibleMaxHeight, clampLeftToVisible } from "../../hooks/useAnchoredPlacement";
import { useOverflowFade } from "../../hooks/useOverflowFade";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { MENU_ITEM_FOCUS_RING } from "./menuItemFocusRing";
import SelectedCheck from "./SelectedCheck";
import { useTypeahead } from "../../hooks/useTypeahead";

export interface SingleSelectDropdownProps<T extends string | number> {
  label: string;
  /**
   * `description` (#1146) is an optional second line under the option's label
   * (`text-xs text-fg-tertiary`), e.g. a board preset's summary. It is part of
   * the menu item's text, so it is read with the label.
   */
  /**
   * `icon` (#2205) is an optional trailing glyph after the label (e.g. the
   * admin-only padlock on a lane-filter field option). It carries its own
   * accessible name, if any, and is read after the label.
   */
  /**
   * `group` (#2336) is an optional heading the option sits under. Headings
   * render only when the options carry two or more distinct groups; then
   * consecutive same-group options share a `role="group"` named by its
   * heading. Headings are not menu items: arrow keys, Home and End skip them.
   */
  /** `leading` (#1392) is a decorative node before the label (a person's avatar); hidden from screen readers. */
  options: { value: T; label: string; description?: string; icon?: ReactNode; group?: string; leading?: ReactNode }[];
  selected: T | null;
  onChange: (selected: T | null) => void;
  /**
   * Optional element rendered before the trigger label (e.g. an icon).
   * Decorative — the component wraps it in aria-hidden.
   */
  triggerPrefix?: ReactNode;
  /**
   * Extra classes merged onto the trigger button (#371) — e.g. `"w-full
   * justify-between"` when the dropdown needs to fill a form-field-width
   * container instead of the default inline/auto width. Additive only; the
   * component's own base classes always apply.
   */
  className?: string;
  /**
   * Escape-stack priority for the open menu (#1140). Defaults to the
   * dropdown tier, 25. A dropdown rendered inside a `ModalWrapper` (priority
   * 40) MUST pass a higher value, or Escape closes the modal and discards the
   * form instead of just closing this menu.
   */
  escapePriority?: number;
  /**
   * #964 — fired on every open/close transition (click-toggle, outside-click,
   * and Escape via useDropdownEscape). Additive and optional: no existing
   * consumer passes it, so no existing behavior changes.
   */
  onOpenChange?: (open: boolean) => void;
  /**
   * #1147 — render the menu into a `document.body` portal, anchored with
   * `getBoundingClientRect` + `position: fixed`.
   *
   * #1478 — placement now comes from the shared `useAnchoredPlacement` hook
   * (below, else above, else pinned; side kept while it fits; hidden until
   * measured) and the menu dismisses on window resize or a scroll outside it,
   * per the "Anchored fixed popovers" rule in frontend/CLAUDE.md. Required for
   * any menu inside a clipping or scrolling ancestor, such as the Edit
   * Swimlane modal's field list.
   *
   * Required for any dropdown placed inside the Row 2 board toolbar: that strip is
   * `overflow-x-auto` on an `h-10` box, and per the CSS spec `overflow-x: auto` with
   * the default `overflow-y: visible` promotes the y-axis to `auto` too — so an
   * `absolute top-full` menu is clipped to 40px of height.
   *
   * Opt-in rather than the default because the in-flow menu is inside the component's
   * own DOM subtree, which is what modal focus traps and existing call sites assume.
   */
  portalMenu?: boolean;
  /**
   * #1444 — accessible name for the trigger when the visible text is only the
   * selected value (e.g. "Member", "7 days"). Applied as
   * `aria-label="<selected label>, <ariaLabel>"` (#3049: the visible text comes
   * first, WCAG 2.5.3 Label in Name; the context follows). Optional: callers that omit
   * it keep the trigger's text as its name, unchanged.
   */
  ariaLabel?: string;
  /**
   * #1146 — placed after the visible text and before the `ariaLabel` context
   * (`"Default, modified, Preset"`), so state shown by `triggerSuffix` is in the accessible name
   * too. Ignored without `ariaLabel`.
   */
  ariaLabelDetail?: string;
  /** Id of text describing the trigger (#2571: an entry requirement's hint), set as its `aria-describedby`. */
  ariaDescribedBy?: string;
  /**
   * #1146 — rendered after the trigger text, before the chevron (e.g. a
   * `Modified` tag). Visible text, not decorative: mirror it in
   * `ariaLabelDetail` when `ariaLabel` is set, because the label overrides it.
   */
  triggerSuffix?: ReactNode;
  /**
   * #1146 — classes for a span wrapping the trigger text (e.g. `"truncate"`
   * with a `max-w-*` on `className`). Omitted, the text is rendered bare,
   * exactly as before.
   */
  labelClassName?: string;
  /**
   * #2124 — native `title` on the trigger, so a name truncated by `labelClassName`
   * is reachable by hover. Omitted, no title is rendered.
   */
  triggerTitle?: string;
  /**
   * #1146 — non-interactive content at the top of the menu (e.g. what a
   * modified preset changed). Not a menu item, so arrow keys skip it.
   */
  menuHeader?: ReactNode;
  /**
   * #1146 — command items (e.g. `Reset to \u201cDefault\u201d`) listed before the
   * options. They are `role="menuitem"` like the options and share the
   * roving Arrow/Home/End focus, and choosing one closes the menu without
   * calling `onChange`.
   */
  menuActions?: { key: string; label: string; onSelect: () => void }[];
  /**
   * #1146 — `"menuitemradio"` exposes the selection to assistive tech: options get
   * that role plus `aria-checked`. Opt-in: flipping the default would rename the
   * role of every caller's options and every test and e2e spec that queries them.
   *
   * Every caller, opted in or not, marks its selected option with a check mark and
   * (for the default `"menuitem"` role, which cannot carry `aria-checked`)
   * `aria-current="true"` (#2108): color alone (`text-info`) fails WCAG 1.4.1.
   */
  optionRole?: "menuitem" | "menuitemradio";
  /**
   * #2388 — what the trigger reads while nothing is selected, instead of `label`
   * (the View menu's Overlay shows its value, "None", under its own section label).
   * Opt-in: every other caller keeps showing `label`.
   */
  unselectedLabel?: string;
  /**
   * #2742 — style the trigger as active (the selected-value border and text) though no option is selected,
   * for a filter set by something other than these options (the filter bar's Due date with a Custom range).
   * Defaults to `selected !== null`.
   */
  active?: boolean;
  /**
   * #2754 — the accessible name of a search box at the top of the menu that narrows the options by
   * label (a long list, such as the Analytics parent filter). It takes focus when the menu opens;
   * ArrowDown moves into the options and ArrowUp from the first option returns to it. Omitted, no box.
   */
  searchLabel?: string;
  /** #1392 — what the menu says when there is no option to show. With `searchLabel` it defaults to "No matches". */
  emptyText?: string;
}

const MIN_MENU_WIDTH = 140;

/**
 * #3049 — accessible name for a trigger with an `ariaLabel`. WCAG 2.5.3 (Label
 * in Name): the name must BEGIN with the visible text. A string `triggerPrefix`
 * is visible text ("Sort: Slowest first") and already names the control, so the
 * name is that exact visible text (+ detail) and `ariaLabel` is not appended.
 * Otherwise (no prefix, or an icon node) the visible text is `displayLabel` and
 * the `ariaLabel` context follows it: "<label>[, <detail>], <ariaLabel>".
 */
function triggerNameFor(
  ariaLabel: string,
  displayLabel: string,
  detail: string | undefined,
  prefix: ReactNode,
): string {
  const detailPart = detail ? `, ${detail}` : "";
  if (typeof prefix === "string" && prefix !== "") return `${prefix} ${displayLabel}${detailPart}`;
  return `${displayLabel}${detailPart}, ${ariaLabel}`;
}

export default function SingleSelectDropdown<T extends string | number>({
  label,
  options: allOptions,
  selected,
  onChange,
  triggerPrefix,
  className,
  escapePriority,
  onOpenChange,
  portalMenu = false,
  ariaLabel,
  ariaLabelDetail,
  ariaDescribedBy,
  triggerSuffix,
  labelClassName,
  triggerTitle,
  menuHeader,
  menuActions,
  optionRole = "menuitem",
  unselectedLabel,
  active,
  searchLabel,
  emptyText,
}: SingleSelectDropdownProps<T>) {
  // The search box's text (#2754): the options shown are the ones whose label contains it.
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const needle = query.trim().toLocaleLowerCase();
  const options = searchLabel !== undefined && needle !== ""
    ? allOptions.filter((o) => o.label.toLocaleLowerCase().includes(needle))
    : allOptions;
  // Commands are hidden while the search has text (#1392), so ArrowDown goes to a match, never to "Clear".
  const actions = needle !== "" ? [] : menuActions ?? [];
  // Actions come first in the roving order, then the options (#1146).
  const itemCount = actions.length + options.length;
  const [open, setOpenState] = useState(false);
  // Menu anchor captured at open time (portal mode only), so the position survives a
  // re-render without re-measuring. Same approach as SplitButton.
  const [anchor, setAnchor] = useState<{ top: number; bottom: number; left: number; minWidth: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const id = useId();
  const menuId = `${id}-menu`;

  // #964 — onOpenChange fires as a plain call after setOpenState, never
  // inside a state-updater function (see the identical comment in
  // CheckboxDropdown.tsx for why). Every call site here already knows the
  // resolved next value up front.
  const setOpen = useCallback(
    (next: boolean) => {
      if (next && portalMenu) {
        const rect = triggerRef.current?.getBoundingClientRect();
        if (rect) {
          // Menu is at least as wide as its trigger (a `w-full` field trigger
          // must not get a narrower menu) and is clamped so it never runs off
          // the viewport's right edge (#1478).
          const minWidth = Math.max(rect.width, MIN_MENU_WIDTH);
          const left = clampLeftToVisible(rect.left, minWidth);
          setAnchor({ top: rect.top, bottom: rect.bottom, left, minWidth });
        }
      }
      if (!next) { setAnchor(null); setQuery(""); }
      setOpenState(next);
      onOpenChange?.(next);
    },
    [onOpenChange, portalMenu],
  );

  // Measured placement; the side chosen at open is kept while it still fits.
  const closeFromViewport = useCallback(() => setOpen(false), [setOpen]);
  const top = useAnchoredPlacement(panelRef, {
    anchor: anchor ? { top: anchor.top, bottom: anchor.bottom } : null,
    deps: [open, itemCount],
    onResize: closeFromViewport,
    onOutsideScroll: closeFromViewport,
    opener: () => triggerRef.current,
  });

  const { moreBelow, onScroll } = useOverflowFade(listRef, [open, itemCount]);

  // useDropdownEscape's behavior, plus (#2754) a first Escape that only clears a typed search.
  useEscapeStack(() => {
    if (!open) return false;
    if (query !== "") { setQuery(""); return; }
    setOpen(false);
    triggerRef.current?.focus();
  }, escapePriority ?? 25);

  // The search box takes focus once the menu is placed: a portaled menu is `visibility: hidden`
  // until `top` is measured, and a browser ignores focus() on a hidden element.
  const placed = open && (!portalMenu || top !== null);
  useEffect(() => {
    // Not on a touch screen (#1392): the on-screen keyboard resizes the viewport, which closes a portaled menu.
    if (placed && searchLabel !== undefined && !window.matchMedia?.("(pointer: coarse)").matches) searchRef.current?.focus({ preventScroll: true });
  }, [placed, searchLabel]);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      const target = e.target as Node;
      // In portal mode the menu is not inside `ref`, so it needs its own check or
      // every click on an option would first close the menu.
      if (panelRef.current?.contains(target)) return;
      if (ref.current && !ref.current.contains(target)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open, setOpen]);

  // Type-to-jump over the actions and options, in roving order (#3097). A menu with a search box has that instead.
  const typeahead = useTypeahead({ wordsOnly: true });
  const jumpTo = (e: React.KeyboardEvent, current: number) => {
    if (searchLabel !== undefined) return false;
    const hit = typeahead(e, [...actions, ...options], current);
    if (hit === null) return false;
    if (hit >= 0) itemRefs.current[hit]?.focus();
    return true;
  };

  const displayLabel =
    selected === null
      ? unselectedLabel ?? label
      : allOptions.find((o) => o.value === selected)?.label ?? label;

  const handleTriggerKeyDown = (e: React.KeyboardEvent) => {
    if (!open) {
      if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
        setOpen(true);
        e.preventDefault();
      }
      return;
    }
    if (jumpTo(e, -1)) return;
    if (e.key === "Tab" && portalMenu) {
      setOpen(false);
      return;
    }
    if (e.key === "ArrowDown") {
      (searchRef.current ?? itemRefs.current[0])?.focus();
      e.preventDefault();
    }
  };

  const handleItemKeyDown = (e: React.KeyboardEvent, i: number) => {
    if (jumpTo(e, i)) return;
    if (e.key === "Tab" && portalMenu) {
      // The portaled menu sits at the end of <body>, so Tab from it would leave
      // the dialog. Close and hand focus back to the trigger; the browser's own
      // Tab then moves on from there (#1478).
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    if (e.key === "ArrowDown") {
      itemRefs.current[Math.min(i + 1, itemCount - 1)]?.focus();
      e.preventDefault();
    } else if (e.key === "ArrowUp") {
      if (i === 0) (searchRef.current ?? triggerRef.current)?.focus();
      else itemRefs.current[i - 1]?.focus();
      e.preventDefault();
    } else if (e.key === "Home") {
      itemRefs.current[0]?.focus();
      e.preventDefault();
    } else if (e.key === "End") {
      itemRefs.current[itemCount - 1]?.focus();
      e.preventDefault();
    }
  };

  // One option row; `withSeparator` draws the double line above it.
  const renderOption = (opt: SingleSelectDropdownProps<T>["options"][number], optIndex: number, withSeparator: boolean) => {
    const i = actions.length + optIndex;
    return (
        <div key={opt.value}>
          {withSeparator && (
            <div role="separator" className="mx-4">
              <div className="h-px bg-sunken" />
              <div className="h-px bg-surface-active/50" />
            </div>
          )}
          <button
            ref={(el) => { itemRefs.current[i] = el; }}
            role={optionRole}
            aria-checked={optionRole === "menuitemradio" ? selected === opt.value : undefined}
            aria-current={optionRole === "menuitem" && selected === opt.value ? "true" : undefined}
            onClick={() => {
              onChange(selected === opt.value ? null : opt.value);
              setOpen(false);
              // The focused item unmounts with the menu; without this focus drops to <body>,
              // which for a portaled menu is outside the surrounding dialog (#1478).
              triggerRef.current?.focus();
            }}
            onKeyDown={(e) => handleItemKeyDown(e, i)}
            // Menu items are real tab stops, reached by roving arrow-key
            // focus — `hover:` alone is invisible to a keyboard user who
            // arrowed here without touching the mouse. Pre-existing gap,
            // fixed here because #1140 newly routes modal-hosted dropdowns
            // through this primitive. Shared with every other menuitem site
            // via MENU_ITEM_FOCUS_RING (see menuItemFocusRing.ts) so it can't
            // drift a third time (#1234).
            className={`w-full text-left px-3 py-1.5 max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 hover:bg-surface-hover text-sm transition ${MENU_ITEM_FOCUS_RING} ${
              selected === opt.value ? "text-info" : "text-fg-secondary"
            }`}
          >
            <span className="flex items-start gap-2">
              {/* Non-color selection cue (#2108). Reserves its width on every option so labels stay aligned. */}
              <SelectedCheck selected={selected === opt.value} testId="singleselect-selected-mark" slotClassName="w-3 h-5 shrink-0 flex items-center" />
              {opt.leading && <span aria-hidden="true" className="shrink-0 flex items-center h-5">{opt.leading}</span>}
              {opt.description !== undefined ? (
                <span className="min-w-0">
                  <span className="block">{opt.label}</span>
                  <span className="block text-xs text-fg-tertiary">{opt.description}</span>
                </span>
              ) : (
                <span className="min-w-0 break-words">{opt.label}</span>
              )}
              {opt.icon && <span className="ml-auto self-center shrink-0">{opt.icon}</span>}
            </span>
          </button>
        </div>
    );
  };
  // Option groups (#2336): only with two or more distinct groups, so a menu
  // with none (or one) renders exactly as before.
  const groupRuns: { group: string; start: number; opts: SingleSelectDropdownProps<T>["options"] }[] = [];
  if (new Set(options.flatMap((o) => (o.group === undefined ? [] : [o.group]))).size >= 2) {
    options.forEach((opt, optIndex) => {
      const last = groupRuns[groupRuns.length - 1];
      if (last && last.group === (opt.group ?? "")) last.opts.push(opt);
      else groupRuns.push({ group: opt.group ?? "", start: optIndex, opts: [opt] });
    });
  }

  const menu = (
    <div
      ref={panelRef}
      role="menu"
      id={menuId}
      aria-labelledby={`${id}-trigger`}
      aria-describedby={menuHeader !== undefined && menuHeader !== null ? `${id}-header` : undefined}
      style={
        portalMenu && anchor
          ? {
              position: "fixed",
              top: top ?? 0,
              left: anchor.left,
              minWidth: anchor.minWidth,
              // Hidden only for the pre-paint measuring pass.
              visibility: top === null ? "hidden" : undefined,
              maxHeight: visibleMaxHeight(2 * POPOVER_VIEWPORT_MARGIN),
              maxWidth: `calc(100vw - ${2 * POPOVER_VIEWPORT_MARGIN}px)`,
              display: "flex",
              flexDirection: "column",
            }
          : undefined
      }
      className={`${portalMenu ? "" : "absolute top-full mt-1 left-0 "}z-50 bg-surface border border-line-strong rounded-lg shadow-lg py-1 min-w-[140px]`}
    >
      {searchLabel !== undefined && (
        <div className="px-2 pt-2 pb-1">
          <input
            ref={searchRef}
            type="search"
            aria-label={searchLabel}
            placeholder="Search…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { itemRefs.current[0]?.focus(); e.preventDefault(); }
              // Enter in the box must not submit the form around the dropdown (#1392).
              else if (e.key === "Enter") e.preventDefault();
              else if (e.key === "Tab" && portalMenu) { setOpen(false); triggerRef.current?.focus(); }
            }}
            className="min-h-11 sm:min-h-0 [@media(pointer:coarse)]:min-h-11 w-full bg-surface border border-line text-fg-secondary text-sm rounded px-3 py-1.5 focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent placeholder-fg-muted"
          />
        </div>
      )}
      {/* Inner scroll region so the overflow fade can sit over it (#1455 rule (b)). */}
      <div ref={listRef} onScroll={onScroll} className={portalMenu ? "min-h-0 relative overflow-y-auto scroll-pb-8" : undefined}>
      {menuHeader !== undefined && menuHeader !== null && (
        <div id={`${id}-header`} className="px-3 py-1.5 text-xs text-fg-tertiary">{menuHeader}</div>
      )}
      {actions.map((action, i) => (
        <div key={`action-${action.key}`}>
          {(i > 0 || (menuHeader !== undefined && menuHeader !== null)) && (
            <div role="separator" className="mx-4">
              <div className="h-px bg-sunken" />
              <div className="h-px bg-surface-active/50" />
            </div>
          )}
          <button
            ref={(el) => { itemRefs.current[i] = el; }}
            role="menuitem"
            onClick={() => {
              setOpen(false);
              triggerRef.current?.focus();
              action.onSelect();
            }}
            onKeyDown={(e) => handleItemKeyDown(e, i)}
            className={`w-full text-left px-3 py-1.5 max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 hover:bg-surface-hover text-sm transition ${MENU_ITEM_FOCUS_RING} text-fg-secondary`}
          >
            {action.label}
          </button>
        </div>
      ))}
      {(searchLabel !== undefined || emptyText !== undefined) && options.length === 0 && (
        <p role="status" className="px-3 py-1.5 text-sm text-fg-tertiary">{emptyText ?? "No matches"}</p>
      )}
      {groupRuns.length === 0
        ? options.map((opt, optIndex) => renderOption(opt, optIndex, actions.length + optIndex > 0))
        : groupRuns.map((run, gi) => (
            <div key={`group-${gi}`} role="group" aria-labelledby={run.group === "" ? undefined : `${id}-group-${gi}`}>
              {/* The separator goes between groups, above the heading, never between a heading and its first option. */}
              {(gi > 0 || actions.length > 0) && (
                <div role="separator" className="mx-4">
                  <div className="h-px bg-sunken" />
                  <div className="h-px bg-surface-active/50" />
                </div>
              )}
              {run.group !== "" && (
                <div id={`${id}-group-${gi}`} className="px-3 pt-2 pb-1 text-xs font-semibold uppercase tracking-wide text-fg-tertiary">{run.group}</div>
              )}
              {run.opts.map((opt, k) => renderOption(opt, run.start + k, k > 0))}
            </div>
          ))}
      </div>
      {portalMenu && moreBelow && (
        <div
          data-testid="singleselect-more-below"
          className="absolute bottom-0 left-0 right-0 h-8 bg-gradient-to-t from-surface to-transparent pointer-events-none rounded-b-lg"
        />
      )}
    </div>
  );

  // #2883: as a block box the button would be as wide as its longest word. A flex item with `min-w-0` stops at the
  // container instead and the label wraps; `max-w-full` here, not on the button, leaves a caller's own `max-w-*` alone.
  return (
    <div ref={ref} className="relative flex items-start max-w-full">
      <button
        ref={triggerRef}
        id={`${id}-trigger`}
        onClick={() => setOpen(!open)}
        onKeyDown={handleTriggerKeyDown}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        aria-describedby={ariaDescribedBy}
        title={triggerTitle}
        aria-label={
          ariaLabel !== undefined
            ? triggerNameFor(ariaLabel, displayLabel, ariaLabelDetail, triggerPrefix)
            : undefined
        }
        className={`max-sm:min-h-11 min-w-0 text-left bg-surface border rounded px-2 py-1 text-sm outline-none flex items-center gap-1 transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:ring-offset-1 focus:ring-offset-sunken ${
          (active ?? selected !== null)
            ? "border-primary-soft text-info"
            : "border-line-strong text-fg-secondary hover:border-line-emphasis"
        } ${className ?? ""}`}
      >
        {triggerPrefix !== undefined && (
          <span aria-hidden="true" className="flex items-center">
            {triggerPrefix}
          </span>
        )}
        {labelClassName !== undefined ? <span className={labelClassName}>{displayLabel}</span> : <span className="min-w-0 break-words">{displayLabel}</span>}
        {triggerSuffix}
        <svg
          className="w-3 h-3 text-fg-muted shrink-0"
          viewBox="0 0 16 16"
          fill="currentColor"
        >
          <path
            d="M4 6l4 4 4-4"
            stroke="currentColor"
            strokeWidth="1.5"
            fill="none"
            strokeLinecap="round"
          />
        </svg>
      </button>

      {open && (portalMenu ? createPortal(menu, document.body) : menu)}
    </div>
  );
}
