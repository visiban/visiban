import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import PhoneSheetHeader, { PHONE_SHEET_PANEL, PHONE_SHEET_SCRIM } from "../shared/PhoneSheetHeader";
import { useIsPhoneViewport } from "../../hooks/useIsPhoneViewport";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { createPortal } from "react-dom";
import type { ReactNode } from "react";
import { useDropdownEscape } from "../../hooks/useDropdownEscape";
import { POPOVER_VIEWPORT_MARGIN, clampLeftToVisible, useAnchoredPlacement, visibleMaxHeight } from "../../hooks/useAnchoredPlacement";
import { refocusOpener } from "../../utils/refocusOpener";
import { MENU_ITEM_FOCUS_RING, MENU_ITEM_FOCUS_RING_DANGER } from "../Common/menuItemFocusRing";
import SelectedCheck from "../Common/SelectedCheck";
import { useTypeahead } from "../../hooks/useTypeahead";
import MenuNotch from "../Common/MenuNotch";
import { MENU_ATTACH_GAP, notchLeft } from "../../utils/menuNotch";

const PANEL_MIN_WIDTH = 240;

export interface OverflowItem {
  /** Stable identity (used for key + for test hooks). */
  id: string;
  /** Visible label. */
  label: string;
  /** Optional inline SVG or icon node (decorative — wrapped in aria-hidden). */
  icon?: ReactNode;
  /** Optional keyboard shortcut hint rendered right-aligned in a <kbd>. */
  shortcut?: string;
  /**
   * Click handler; menu closes automatically after. Focus moves to the menu
   * trigger before this runs, so a focus-trapped surface opened here returns
   * focus to the trigger on close (#1775).
   */
  onSelect: () => void;
  /** Disables the item; always pair with disabledReason for accessibility. */
  disabled?: boolean;
  /** Why the item is disabled: shown as a visible line under it and linked by aria-describedby (no aria-label, no tooltip). */
  disabledReason?: string;
  /** Render an engraved separator before this item. */
  separatorBefore?: boolean;
  /** Render the item with destructive (red) styling — for delete-type actions. */
  danger?: boolean;
  /**
   * Marks one of a set of choices (the Board menu's current tab, #2927). When defined the item is a
   * `menuitemradio` with `aria-checked`, and a check mark shows the chosen one; tint is never the only cue.
   */
  checked?: boolean;
  /**
   * With `checked`: the item is an on/off switch of its own (`menuitemcheckbox`), not one of a set of choices
   * (#3233: Board actions › Show column rules on a phone). The same check mark shows its state.
   */
  toggle?: boolean;
}

interface OverflowMenuProps {
  items: OverflowItem[];
  /** Show the first-encounter dot on the kebab. Defaults to false (no dot). */
  showDot?: boolean;
  /** Fires on intentional click of the kebab — never on external open. */
  onDismissDot?: () => void;
  /** Optional controlled open state (for the `.` keyboard shortcut). */
  externalOpen?: boolean;
  onExternalOpenChange?: (open: boolean) => void;
  /**
   * Accessible name for both the trigger button and the menu panel.
   * Defaults to "Board actions" so the Row 2 board-toolbar usage
   * stays unchanged. Per-column kebabs pass "Column actions".
   */
  ariaLabel?: string;
  /**
   * Optional id of an element that explains the menu (for example why it is
   * shorter than usual). Sets `aria-describedby` on the trigger only; omitted
   * by default so other callers render no attribute (#2083).
   */
  triggerDescribedBy?: string;
  /**
   * Replaces the kebab dots inside the trigger (for example a "+"). Callers that
   * pass it also pass `triggerClassName` and `triggerAriaLabel`; the open-state
   * `aria-haspopup`/`aria-expanded` wiring is unchanged (#2317).
   */
  triggerIcon?: ReactNode;
  /** Replaces the trigger's default kebab styling; receives no open-state tint. */
  triggerClassName?: string;
  /** Trigger accessible name when it differs from the menu panel's `ariaLabel`. */
  triggerAriaLabel?: string;
  /** Trigger tooltip; defaults to the trigger's accessible name. */
  triggerTitle?: string;
  triggerTestId?: string;
  /** #3122/#3043: a 44px trigger on coarse pointers at every width (the default trigger is 44px on phones only). */
  coarseTarget?: boolean;
  /**
   * #3126: below the `phoneScope` width (640px; 600px for "board"), open as the shared phone bottom sheet with this title (Board actions ⋮ in the board header).
   * Unset, the menu is a popover at every width.
   */
  phoneSheetTitle?: string;
  /**
   * #3253: which phone width decides the sheet. `"app"` (default) is below 640px; `"board"` is below 600px, for a menu
   * whose items and footer come from BoardView's board-scope check (Board actions ⋮), so the sheet and its contents
   * flip at the same width.
   */
  phoneScope?: "app" | "board";
  /** `aria-keyshortcuts` on the trigger, for a menu with its own shortcut (Board actions: `.`). */
  triggerAriaKeyshortcuts?: string;
  /** Which trigger edge the panel lines up with. Defaults to "right" (the kebab case). */
  align?: "left" | "right";
  /**
   * #3122: a board header menu attached to its trigger: 8px below it, with a 10px notch while it sits below and
   * left-aligned, and the trigger takes the open tint with a `border-primary-soft` edge. Pair with `align="left"`.
   */
  attached?: boolean;
  /**
   * Escape-stack priority. The default (25) sits below the side panels, so a
   * menu inside the card sheet or a modal must raise it or Escape closes the
   * surface instead of the menu (#2890).
   */
  escapePriority?: number;
  /** A muted, non-interactive line under the items (the Board menu's "Live: connected", #2927). */
  footer?: ReactNode;
  /** A non-interactive line above the items (the column menu's color dot and name, #3115). Decorative: the menu's
   *  `ariaLabel` already names what it acts on, so it is aria-hidden and never takes focus. */
  heading?: ReactNode;
  /** `data-focus-key` on the trigger, for a layout that draws it anew (`useFocusAcrossLayoutSwap`). */
  triggerFocusKey?: string;
}

/**
 * Row 2 board toolbar overflow kebab (`⋮`) with an items-driven menu.
 *
 * The menu panel is portaled to document.body so future Row 2 restructures
 * don't reintroduce the `overflow-x-auto` clipping trap that hid the
 * SplitButton dropdown on narrow viewports.
 *
 * Also used per row in the admin user table, where a bottom-row kebab sits
 * near the viewport's bottom edge, so the panel follows the #1455 rules for
 * anchored `fixed` popovers (#1457): placed from its measured height (below
 * the trigger, else above, else pinned to the bottom edge), capped at the
 * viewport, hidden until placed, and closed on resize or an outside scroll.
 */
export default function OverflowMenu({
  items,
  showDot = false,
  onDismissDot,
  externalOpen,
  onExternalOpenChange,
  ariaLabel = "Board actions",
  phoneSheetTitle,
  phoneScope = "app",
  triggerDescribedBy,
  triggerIcon,
  triggerClassName,
  triggerAriaLabel,
  triggerTitle,
  triggerTestId,
  coarseTarget = false,
  triggerAriaKeyshortcuts,
  align = "right",
  attached = false,
  escapePriority,
  footer,
  heading,
  triggerFocusKey,
}: OverflowMenuProps) {
  const isControlled = externalOpen !== undefined;
  const [internalOpen, setInternalOpen] = useState(false);
  const open = isControlled ? externalOpen : internalOpen;
  const isPhone = useIsPhoneViewport(phoneScope);
  const sheet = !!phoneSheetTitle && isPhone;

  const [anchor, setAnchor] = useState<{ top: number; bottom: number; right: number; left: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const id = useId();
  const menuId = `${id}-menu`;

  const setOpen = (v: boolean) => {
    if (isControlled) onExternalOpenChange?.(v);
    else setInternalOpen(v);
    if (!v) setAnchor(null);
  };

  useDropdownEscape(open, () => setOpen(false), triggerRef, escapePriority);
  // The phone sheet is modal: Tab stays inside, and closing returns focus to the trigger (§ Phone toolbar sheets).
  useFocusTrap(panelRef, open && sheet, () => triggerRef.current);
  const typeahead = useTypeahead({ wordsOnly: true });

  // Listeners registered by the placement hook always close via this render's setOpen.
  const setOpenRef = useRef(setOpen);
  setOpenRef.current = setOpen;
  const closeFromViewport = useCallback(() => setOpenRef.current(false), []);
  const closeFromResize = useCallback(() => { refocusOpener(panelRef.current, triggerRef.current); setOpenRef.current(false); }, []);
  const top = useAnchoredPlacement(panelRef, {
    // The hook's gap is 4px; an attached menu sits 8px off its trigger, so the anchor grows by the difference.
    anchor: anchor ? (attached
      ? { top: anchor.top - (MENU_ATTACH_GAP - 4), bottom: anchor.bottom + (MENU_ATTACH_GAP - 4) }
      : { top: anchor.top, bottom: anchor.bottom }) : null,
    deps: [items.length],
    onResize: closeFromResize,
    onOutsideScroll: closeFromViewport,
  });
  const placed = top !== null;

  // The panel's real width (items can widen it past PANEL_MIN_WIDTH up to 320),
  // read in the hidden measuring pass so horizontal placement can keep it on screen (#2988).
  const [panelWidth, setPanelWidth] = useState(0);
  useLayoutEffect(() => {
    if (!open || !anchor) return;
    setPanelWidth(panelRef.current?.offsetWidth ?? 0);
  }, [open, anchor, items.length]);

  // Capture position whenever the menu opens (internally or externally).
  useEffect(() => {
    if (!open) {
      setAnchor(null);
      return;
    }
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect) {
      setAnchor({ top: rect.top, bottom: rect.bottom, right: window.innerWidth - rect.right, left: rect.left });
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      const t = e.target as Node;
      if (panelRef.current?.contains(t)) return;
      if (triggerRef.current?.contains(t)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- handler reads panelRef/triggerRef/setOpen, all stable across renders
  }, [open]);

  // Focus the first enabled item when opened (keyboard or external path),
  // only once placed: a browser ignores focus() on the hidden measuring pass.
  useEffect(() => {
    if (!open || !placed) return;
    const t = window.setTimeout(() => {
      const firstEnabled = itemRefs.current.findIndex(
        (el, i) => el !== null && !items[i]?.disabled,
      );
      if (firstEnabled >= 0) itemRefs.current[firstEnabled]?.focus({ preventScroll: true });
    }, 0);
    return () => window.clearTimeout(t);
  }, [open, placed, items]);

  const handleTriggerClick = () => {
    const next = !open;
    // Dismiss the first-encounter dot only on intentional kebab click, never
    // on the `.` shortcut path (that path never calls this handler).
    if (showDot) onDismissDot?.();
    setOpen(next);
  };

  const handleTriggerKeyDown = (e: React.KeyboardEvent) => {
    if (!open && (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      if (showDot) onDismissDot?.();
      setOpen(true);
    }
  };

  const focusItem = (i: number) => {
    const el = itemRefs.current[i];
    if (el) el.focus();
  };

  const findNextEnabled = (from: number, direction: 1 | -1): number => {
    const n = items.length;
    for (let step = 1; step <= n; step++) {
      const i = (from + step * direction + n) % n;
      // aria-disabled rows stay in the roving order (#3201): the reader must be able to reach the reason.
      if (items[i]) return i;
    }
    return from;
  };

  const handleItemKeyDown = (e: React.KeyboardEvent, i: number) => {
    // A key an item shows as its shortcut runs that item: typeahead would otherwise keep it from the board (#3097).
    const shortcut = e.ctrlKey || e.metaKey || e.altKey
      ? -1
      : items.findIndex((it) => !it.disabled && it.shortcut?.toLowerCase() === e.key.toLowerCase());
    if (shortcut >= 0) {
      e.preventDefault();
      e.stopPropagation();
      itemRefs.current[shortcut]?.click();
      return;
    }
    const hit = typeahead(e, items, i);
    if (hit !== null) {
      if (hit >= 0) focusItem(hit);
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      focusItem(findNextEnabled(i, 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      focusItem(findNextEnabled(i, -1));
    } else if (e.key === "Home") {
      e.preventDefault();
      if (items.length > 0) focusItem(0);
    } else if (e.key === "End") {
      e.preventDefault();
      if (items.length > 0) focusItem(items.length - 1);
    } else if (e.key === "Tab") {
      // The panel is portaled to the end of <body>: move to the trigger first so
      // Tab continues from there instead of leaving the surface behind it.
      triggerRef.current?.focus({ preventScroll: true });
      setOpen(false);
    }
  };

  if (items.length === 0) return null;

  // Horizontal anchoring (#2988). A left-aligned panel flips to right-aligned when it would
  // run past the right edge; a right-aligned one (the default) flips to left-aligned from the
  // trigger's left edge, clamped, when it would run past the left edge (a leftmost column's kebab).
  let horizontalPlacement: { left: number } | { right: number } | null = null;
  if (open && anchor) {
    const width = panelWidth || PANEL_MIN_WIDTH;
    if (align === "left" && anchor.left + width + POPOVER_VIEWPORT_MARGIN <= window.innerWidth) {
      horizontalPlacement = { left: anchor.left };
    } else if (window.innerWidth - anchor.right - width < POPOVER_VIEWPORT_MARGIN && width + 2 * POPOVER_VIEWPORT_MARGIN <= window.innerWidth) {
      // (A viewport narrower than the panel fits neither side; keep the right anchor.)
      horizontalPlacement = { left: clampLeftToVisible(anchor.left, width) };
    } else {
      horizontalPlacement = { right: anchor.right };
    }
  }

  const notch = attached && placed && anchor && top !== null && top >= anchor.bottom && horizontalPlacement && "left" in horizontalPlacement
    ? <MenuNotch top={top} left={notchLeft(anchor.left, window.innerWidth - anchor.right - anchor.left, horizontalPlacement.left, panelWidth || PANEL_MIN_WIDTH)} />
    : null;
  const menuBody = (
    <>
      {heading !== undefined && (
        <div aria-hidden="true" data-testid="overflow-menu-heading" className="flex items-center gap-2 px-4 pt-1.5 pb-2 mb-1 border-b border-line text-xs font-semibold text-fg-secondary min-w-0">
          {heading}
        </div>
      )}
      {items.map((item, i) => (
        <div key={item.id}>
          {item.separatorBefore && (
            <div role="separator" className="mx-4 my-1">
              <div className="h-px bg-sunken" />
              <div className="h-px bg-surface-active/50" />
            </div>
          )}
          <button
            ref={(el) => {
              itemRefs.current[i] = el;
            }}
            type="button"
            role={item.checked === undefined ? "menuitem" : item.toggle ? "menuitemcheckbox" : "menuitemradio"}
            aria-checked={item.checked}
            // aria-disabled, not native disabled: the row stays in the focus order and its visible reason line
            // (aria-describedby) is read; a title alone does not exist on touch (#3201).
            aria-disabled={item.disabled || undefined}
            aria-describedby={item.disabled && item.disabledReason ? `${menuId}-reason-${item.id}` : undefined}
            onClick={() => {
              if (item.disabled) return;
              // #1775: the focused item unmounts with the menu, so a surface
              // that onSelect opens would capture it as its opener and never
              // get focus back. Hand focus to the surviving trigger first; the
              // invariant is that the trigger holds focus before onSelect runs,
              // so useFocusTrap captures it as the opener.
              triggerRef.current?.focus({ preventScroll: true });
              item.onSelect();
              setOpen(false);
            }}
            onKeyDown={(e) => handleItemKeyDown(e, i)}
            className={`w-full flex items-center gap-3 px-3 py-1.5 text-sm transition aria-disabled:opacity-40 aria-disabled:cursor-not-allowed ${
              item.danger
                ? `text-danger hover:bg-danger-bg/20 focus:bg-danger-bg/20 ${MENU_ITEM_FOCUS_RING_DANGER}`
                : `text-fg-secondary hover:bg-surface-hover focus:bg-surface-hover ${MENU_ITEM_FOCUS_RING}`
            }`}
          >
            {item.icon !== undefined && (
              <span
                className="w-4 text-center flex-shrink-0 text-fg-muted"
                aria-hidden="true"
              >
                {item.icon}
              </span>
            )}
            <span className="flex-1 text-left min-w-0 break-words" title={item.label}>
              {item.label}
              {item.disabled && item.disabledReason && (
                <span id={`${menuId}-reason-${item.id}`} className="block text-xs text-fg-tertiary" aria-hidden="true" data-testid="menu-item-reason">
                  {item.disabledReason}
                </span>
              )}
            </span>
            {item.checked !== undefined && (
              // Fixed-width slot either way, so checking an item never shifts the row (#2183).
              <SelectedCheck selected={item.checked} testId="menu-item-check" slotClassName="w-3 shrink-0 text-fg" />
            )}
            {item.shortcut && (
              <kbd
                className="bg-surface-hover text-fg-secondary text-xs font-mono px-1.5 py-0.5 rounded border border-line-strong flex-shrink-0"
                aria-hidden="true"
              >
                {item.shortcut}
              </kbd>
            )}
          </button>
        </div>
      ))}
      {footer !== undefined && (
        // Not a menu item: arrow keys skip it, and the menu's aria-describedby reads it once.
        <div id={`${menuId}-footer`} role="none" data-testid="overflow-menu-footer" className="mx-3 mt-1 pt-1.5 pb-0.5 border-t border-line text-xs text-fg-muted">
          {footer}
        </div>
      )}
    </>
  );
  const menuProps = {
    role: "menu",
    id: menuId,
    "aria-label": ariaLabel,
    "aria-describedby": footer !== undefined ? `${menuId}-footer` : undefined,
  } as const;
  const panel = open && anchor ? (
    sheet ? (
      // #3126: on a phone, a menu with `phoneSheetTitle` (Board actions ⋮) opens as the shared bottom sheet: scrim,
      // handle, title and 44px Close around the same menu. `kbd` hints are hidden by PHONE_SHEET_PANEL.
      <>
        <div aria-hidden="true" data-testid="overflow-menu-scrim" className={PHONE_SHEET_SCRIM} />
        <div ref={panelRef} role="dialog" aria-modal="true" aria-labelledby={`${menuId}-title`} data-variant="sheet" className={PHONE_SHEET_PANEL}>
          <PhoneSheetHeader titleId={`${menuId}-title`} title={phoneSheetTitle ?? ariaLabel} onClose={() => setOpen(false)} />
          <div {...menuProps} className="-mx-4 pb-1 [&_[role^=menuitem]]:min-h-11">{menuBody}</div>
        </div>
      </>
    ) : (
    <>
    {notch}
    <div
      ref={panelRef}
      {...menuProps}
      style={{
        position: "fixed",
        top: top ?? 0,
        ...horizontalPlacement,
        maxHeight: visibleMaxHeight(2 * POPOVER_VIEWPORT_MARGIN),
        // Hidden only for the pre-paint measuring pass.
        visibility: placed ? undefined : "hidden",
      }}
      className="z-50 bg-surface border border-line-strong rounded-lg shadow-lg py-1 min-w-[240px] max-w-[320px] overflow-y-auto max-sm:[&_[role^=menuitem]]:min-h-11 [@media(pointer:coarse)]:[&_[role^=menuitem]]:min-h-11"
    >
      {menuBody}
    </div>
    </>
    )
  ) : null;

  return (
    <div className="relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={handleTriggerClick}
        onMouseDown={(e) => { if (open) e.stopPropagation(); }}
        onKeyDown={handleTriggerKeyDown}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={triggerAriaLabel ?? ariaLabel}
        aria-describedby={triggerDescribedBy}
        title={triggerTitle ?? triggerAriaLabel ?? ariaLabel}
        data-testid={triggerTestId}
        data-focus-key={triggerFocusKey}
        aria-keyshortcuts={triggerAriaKeyshortcuts}
        className={triggerClassName ?? `relative p-1.5 max-sm:inline-flex max-sm:items-center max-sm:justify-center max-sm:min-h-11 max-sm:min-w-11 ${coarseTarget ? "[@media(pointer:coarse)]:inline-flex [@media(pointer:coarse)]:items-center [@media(pointer:coarse)]:justify-center [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 " : ""}rounded transition shrink-0 focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${attached ? "border " : ""}${
          open
            ? `text-info-on-tint bg-info/10${attached ? " border-primary-soft" : ""}`
            : `text-fg-tertiary hover:text-fg hover:bg-surface-hover${attached ? " border-transparent" : ""}`
        }`}
      >
        {triggerIcon ?? <svg
          className="w-4 h-4"
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
        >
          <circle cx="12" cy="5" r="1.75" />
          <circle cx="12" cy="12" r="1.75" />
          <circle cx="12" cy="19" r="1.75" />
        </svg>}
        {showDot && (
          <span
            className="absolute top-0 right-0 w-2 h-2 bg-primary-emphasis rounded-full pointer-events-none"
            aria-hidden="true"
          />
        )}
      </button>
      {panel && createPortal(panel, document.body)}
    </div>
  );
}
