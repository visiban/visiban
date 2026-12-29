import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { isImeComposing } from "../../utils/imeComposition";
import { createPortal } from "react-dom";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { POPOVER_VIEWPORT_MARGIN, useAnchoredPlacement, visibleMaxHeight, clampLeftToVisible } from "../../hooks/useAnchoredPlacement";
import { useOverflowFade } from "../../hooks/useOverflowFade";
import { mergePicks } from "../../utils/customFieldValue";
import { onPageHide } from "../../utils/date";

export interface MultiSelectDropdownProps {
  /** Field name: the trigger's and listbox's accessible name, and the search label. */
  label: string;
  /** The current, selectable options, in display order. */
  options: string[];
  /** The committed selection. Entries not in `options` are shown as orphans. */
  selected: string[];
  /**
   * Called once when the menu closes (or unmounts while open) with a changed selection (compared as a
   * set — order is the caller's to canonicalize), and when the page is hidden or unloaded with changed picks. Return the save promise to
   * get revert-on-failure plus `saveErrorMessage`; a form surface that only
   * updates local state may return nothing.
   */
  onCommit: (selected: string[]) => void | Promise<void>;
  disabled?: boolean;
  /**
   * Escape stack priority. Must be above whatever surface hosts the control:
   * above 30 inside `CardDetail`, above 40 inside a `ModalWrapper`. See the
   * allocation lists in frontend/CLAUDE.md.
   */
  escapePriority: number;
  /** Heading for selected entries that are not in `options`. */
  orphanLabel?: string;
  /** Shown under the trigger when the promise returned by `onCommit` rejects. */
  saveErrorMessage?: string;
  /** Renders the selection inside the trigger. Defaults to comma-joined text. */
  renderValue?: (selected: string[]) => ReactNode;
  /** Trigger text when nothing is selected. */
  placeholder?: string;
  /** Headed groups of `options`; `options` must list them in the same order. */
  groups?: { label: string; options: string[] }[];
  /** A second line under an option, part of its accessible name. */
  optionHint?: (option: string) => string | undefined;
  /**
   * An "add" menu: picks are handed to `onCommit` and forgotten, so the
   * trigger keeps reading `placeholder` and is named by `label` alone.
   */
  addOnly?: boolean;
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const VIEWPORT_MARGIN = POPOVER_VIEWPORT_MARGIN;

/**
 * Tab out of the menu: forward moves to the focusable element after `from`
 * (the trigger) in document order, skipping the portaled menu itself;
 * Shift+Tab lands back on the trigger.
 */
function focusSibling(from: HTMLElement, backwards: boolean, skip: HTMLElement | null) {
  if (backwards) { from.focus(); return; }
  const all = Array.from(document.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => !skip?.contains(el),
  );
  const next = all[all.indexOf(from) + 1];
  (next ?? from).focus();
}

function sameSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((entry) => set.has(entry));
}

/** Trigger geometry captured on open; the menu's `top` is derived from it plus the measured menu height. */
type Anchor = { left: number; minWidth: number; top: number; bottom: number };

/**
 * A searchable checklist that commits **once, on close** (#1391) — the third
 * `Common` dropdown primitive, next to `SingleSelectDropdown` and
 * `CheckboxDropdown`.
 *
 * Use `CheckboxDropdown` for a filter that applies on every click; use this
 * for a *value editor* where one change is usually several clicks and a save
 * (request, broadcast, change signal) per click would be noise. Closing —
 * Done, Escape, Tab, a click outside, or a scroll/resize of the page — commits
 * the whole set once, and only when it changed. Hiding or unloading the page
 * commits too, and leaves the list open. A change to `selected` while the list
 * is open is merged into the picks, choice by choice (#3508).
 *
 * Selected entries missing from `options` ("orphans", e.g. a renamed choice)
 * are listed under `orphanLabel`, checked, so they can be kept or dropped but
 * never silently lost.
 *
 * The menu is portaled to `document.body` and anchored with `position: fixed`
 * (same approach as `SingleSelectDropdown`'s `portalMenu`). Per the #1455
 * rules for anchored `fixed` popovers it is sized to content up to the
 * viewport, placed from its measured height (below the trigger, else above,
 * else pinned to the bottom edge, and that side is kept while filtering
 * shrinks the list), hidden until placed, and clamped to the viewport
 * horizontally. It closes on any scroll or resize outside itself
 * rather than drifting away from its trigger. Its list shows a bottom fade
 * while more options sit below the fold. The list is not a Tab stop: focus
 * lives in the search combobox, whose arrow keys scroll the active option into
 * view (the combobox pattern), and Tab there closes the menu. This is the
 * named exception to #1455 rule (a) recorded in frontend/CLAUDE.md.
 */
export default function MultiSelectDropdown({
  label, options, selected, onCommit, disabled, escapePriority,
  orphanLabel = "No longer a choice",
  saveErrorMessage = "Couldn't save. Try again.",
  renderValue,
  placeholder = "— No value —",
  groups, optionHint, addOnly = false,
}: MultiSelectDropdownProps) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string[]>([]);
  const [orphans, setOrphans] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const openRef = useRef(false);
  // The selection the draft started from: what differs from it is the viewer's own picks.
  const [base, setBase] = useState<string[]>([]);
  // The draft last handed to onCommit. Hiding the page fires two events before a render, and may be followed by an unmount.
  const handedRef = useRef<string[] | null>(null);
  // The last selection handed to onCommit, shown until `selected` catches up
  // (or the save fails), so the trigger does not flash the old selection.
  const [pending, setPending] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const id = useId();
  const listboxId = `${id}-listbox`;

  // `selected` is usually a freshly parsed array each render; key the reset
  // on its content, not its identity.
  const selectedKey = selected.join("\u0000");
  const selectedKeyRef = useRef(selectedKey);
  selectedKeyRef.current = selectedKey;
  // The commit still being saved. Saves of one field go out in turn, so `selected` first catches up with an earlier
  // one: dropping the newer picks then would leave them out of the next commit (#3509).
  const savingRef = useRef<object | null>(null);
  useEffect(() => { if (!savingRef.current) setPending(null); }, [selectedKey]);

  const current = pending ?? selected;

  // Changed elsewhere while the list is open (#3508): the list shows the change with the viewer's picks still
  // applied, so closing it neither undoes the change nor saves something the viewer did not see.
  if (open && !sameSet(base, current)) {
    const merged = mergePicks(base, draft, current);
    setBase(current);
    setDraft(merged);
    setOrphans((shown) => [...shown, ...merged.filter((entry) => !options.includes(entry) && !shown.includes(entry))]);
  }

  const q = query.trim().toLowerCase();
  const matches = (entry: string) => q === "" || entry.toLowerCase().includes(q);
  const visibleOptions = options.filter((option) => matches(option));
  const visibleOrphans = orphans.filter((orphan) => matches(orphan));
  const all = [...visibleOptions, ...visibleOrphans];
  const optionId = (i: number) => `${id}-opt-${i}`;

  const openMenu = () => {
    if (disabled) return;
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect) {
      const minWidth = Math.max(rect.width, 200);
      const left = clampLeftToVisible(rect.left, minWidth, VIEWPORT_MARGIN);
      setAnchor({ left, minWidth, top: rect.top, bottom: rect.bottom });
    }
    setDraft(current);
    setOrphans(current.filter((entry) => !options.includes(entry)));
    setQuery("");
    setActive(0);
    setError(null);
    openRef.current = true;
    setBase(current);
    setOpen(true);
  };

  const commitDraft = () => {
    // The list can still be open after a failed save (the page was hidden): this attempt's outcome replaces that one.
    setError(null);
    // Untouched, or already what is stored: writing it could only undo a change that arrived while open (#3487).
    if (sameSet(draft, current) || handedRef.current === draft) return;
    handedRef.current = draft;
    if (!addOnly) setPending(draft);
    const result = onCommit(draft);
    if (result && typeof (result as Promise<void>).then === "function") {
      const saving = {};
      const before = selectedKey;
      const storedBefore = selected;
      savingRef.current = saving;
      // Only the last commit's outcome counts: it holds what the ones before it picked.
      const settle = (apply: () => void) => () => {
        if (savingRef.current !== saving) return;
        savingRef.current = null;
        apply();
      };
      (result as Promise<void>).then(
        settle(() => { if (selectedKeyRef.current !== before) setPending(null); }),
        settle(() => {
          handedRef.current = null;
          // An open list keeps the picks that were not saved: they count from what was stored before them.
          setBase(storedBefore);
          setPending(null);
          setError(saveErrorMessage);
        }),
      );
    }
  };

  const closeMenu = () => {
    openRef.current = false;
    setOpen(false);
    setAnchor(null);
    commitDraft();
  };

  // Listeners below always call this render's closeMenu (it reads `draft`).
  const closeRef = useRef(closeMenu);
  closeRef.current = closeMenu;
  const closeFromViewport = useCallback(() => closeRef.current(), []);
  // Unmounting with the list open (the card or dialog goes away) is a close too, or the picks are lost (#3487).
  // A ref rather than `open`: a close and an unmount in one batch must not commit twice.
  useEffect(() => () => { if (openRef.current) closeRef.current(); }, []);
  // Hiding or unloading the page runs no unmount effect, so the picks are saved here (#3508). The list stays open for
  // a viewer who comes back. An "add" menu saves nothing by itself, and would add its picks again on closing.
  const hideRef = useRef(() => {});
  hideRef.current = () => { if (openRef.current && !addOnly) commitDraft(); };
  useEffect(() => onPageHide(() => hideRef.current()), []);
  // The side chosen at open is kept while filtering shrinks the list (#1457).
  const top = useAnchoredPlacement(menuRef, {
    anchor: anchor ? { top: anchor.top, bottom: anchor.bottom } : null,
    deps: [open, all.length, orphans.length],
    onResize: closeFromViewport,
    // A scroll of any ancestor (not just the window) moves the trigger out
    // from under the fixed-position menu; scrolling its own list is ignored.
    onOutsideScroll: closeFromViewport,
    opener: () => triggerRef.current,
  });
  const { moreBelow, onScroll } = useOverflowFade(listRef, [open, all.length, orphans.length]);

  const closeFromOutside = useCallback((e: MouseEvent) => {
    const target = e.target as Node | null;
    if (target && (menuRef.current?.contains(target) || wrapperRef.current?.contains(target))) return;
    closeRef.current();
  }, []);

  useEffect(() => {
    if (!open) return;
    // Capture phase (#3487): a popover host that stops mousedown propagation (the card preview's) would
    // otherwise keep the list open when its Save is pressed, and save the value from before the picks.
    document.addEventListener("mousedown", closeFromOutside, true);
    return () => document.removeEventListener("mousedown", closeFromOutside, true);
  }, [open, closeFromOutside]);

  // Focus the search only once the menu is placed: a browser ignores focus()
  // on the `visibility: hidden` measuring pass (#1455). One-shot per open.
  const placed = top !== null;
  useEffect(() => {
    if (!open || !placed) return;
    searchRef.current?.focus({ preventScroll: true });
  }, [open, placed]);

  // Keep the keyboard-highlighted option visible as the arrows move it.
  useEffect(() => {
    if (!open) return;
    document.getElementById(optionId(active))?.scrollIntoView?.({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- optionId derives only from the stable useId value
  }, [open, active]);

  useEscapeStack(() => {
    if (!open) return false;
    // A first Escape with a search typed clears the search; the next closes.
    if (query !== "") { setQuery(""); setActive(0); return; }
    closeMenu();
    triggerRef.current?.focus();
  }, escapePriority);

  const toggle = (entry: string) => {
    setDraft((d) => (d.includes(entry) ? d.filter((x) => x !== entry) : [...d, entry]));
  };

  const onSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => Math.min(i + 1, Math.max(all.length - 1, 0)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if ((e.key === "Enter" && !isImeComposing(e)) || (e.key === " " && query === "")) {
      // Space types into a non-empty search; with no search it toggles.
      // Enter never submits an enclosing form.
      e.preventDefault();
      const entry = all[active];
      if (entry !== undefined) toggle(entry);
    } else if (e.key === "Tab") {
      e.preventDefault();
      closeMenu();
      if (triggerRef.current) focusSibling(triggerRef.current, e.shiftKey, menuRef.current);
    }
  };

  const renderOption = (entry: string, i: number, orphan: boolean) => {
    const isSelected = draft.includes(entry);
    const isActive = i === active;
    return (
      <div
        key={`${orphan ? "o" : "c"}:${entry}`}
        id={optionId(i)}
        role="option"
        aria-selected={isSelected}
        // mousedown, not click, with preventDefault: focus stays in the search
        // input so the keyboard map keeps working after a mouse toggle.
        onMouseDown={(e) => { e.preventDefault(); setActive(i); toggle(entry); }}
        className={[
          "flex items-center gap-2 px-3 py-2 max-sm:min-h-11 text-sm cursor-pointer",
          isSelected ? "bg-primary-emphasis/20" : "hover:bg-surface-hover",
          isActive ? "ring-2 ring-inset ring-primary-emphasis" : "",
          orphan ? "text-fg-muted hover:text-fg-secondary" : "text-fg-secondary",
        ].join(" ")}
      >
        <input
          type="checkbox"
          checked={isSelected}
          readOnly
          tabIndex={-1}
          aria-hidden="true"
          className="rounded accent-primary pointer-events-none shrink-0"
        />
        <span className="min-w-0">
          <span className="block break-words" title={entry}>{entry}</span>
          {optionHint?.(entry) && <span className="block text-xs text-fg-muted">{optionHint(entry)}</span>}
        </span>
      </div>
    );
  };

  const menu = (
    <div
      ref={menuRef}
      data-testid="multiselect-menu"
      style={anchor ? {
        position: "fixed",
        left: anchor.left,
        minWidth: anchor.minWidth,
        top: top ?? 0,
        // Hidden only for the pre-paint measuring pass.
        visibility: top === null ? "hidden" : undefined,
        maxHeight: visibleMaxHeight(2 * VIEWPORT_MARGIN),
      } : undefined}
      className="z-50 bg-surface shadow-xl border border-line rounded flex flex-col"
    >
      <div className="shrink-0 bg-surface p-1.5 border-b border-line">
        <input
          ref={searchRef}
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-autocomplete="list"
          aria-haspopup="listbox"
          value={query}
          placeholder="Type to filter"
          aria-label={`Filter ${label} choices`}
          aria-controls={listboxId}
          aria-activedescendant={all.length > 0 ? optionId(active) : undefined}
          onChange={(e) => { setQuery(e.target.value); setActive(0); }}
          onKeyDown={onSearchKeyDown}
          className="bg-surface border border-line rounded px-3 py-1.5 max-sm:min-h-11 text-sm text-fg-secondary placeholder-fg-muted w-full focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent"
        />
      </div>
      {all.length === 0 && (
        <p className="px-3 py-2 text-sm text-fg-muted italic">No matching choices</p>
      )}
      <div className="relative min-h-0 flex flex-col">
      <div
        ref={listRef}
        id={listboxId}
        role="listbox"
        aria-multiselectable="true"
        aria-label={label}
        onScroll={onScroll}
        className="py-1 min-h-0 relative overflow-y-auto scroll-pb-8"
      >
        {groups ? groups.map((group) => group.options.some((o) => matches(o)) && (
          <div key={group.label} role="group" aria-label={group.label}>
            <div role="presentation" className="px-3 pt-1.5 pb-1 text-xs text-fg-muted">{group.label}</div>
            {group.options.filter((o) => matches(o)).map((entry) => renderOption(entry, visibleOptions.indexOf(entry), false))}
          </div>
        )) : visibleOptions.map((entry, i) => renderOption(entry, i, false))}
        {visibleOrphans.length > 0 && (
          <div role="group" aria-label={orphanLabel}>
            <div role="presentation" className="mx-3 mt-1 pt-1.5 pb-1 border-t border-line text-xs text-fg-muted">
              {orphanLabel}
            </div>
            {visibleOrphans.map((entry, j) => renderOption(entry, visibleOptions.length + j, true))}
          </div>
        )}
      </div>
      {moreBelow && (
        <div
          data-testid="multiselect-more-below"
          className="absolute bottom-0 left-0 right-0 h-8 bg-gradient-to-t from-surface to-transparent pointer-events-none"
        />
      )}
      </div>
      <div className="shrink-0 bg-surface border-t border-line px-3 py-1.5 flex items-center justify-between gap-3">
        <span role="status" className="text-xs text-fg-muted">{draft.length} selected</span>
        <button
          type="button"
          onClick={() => { closeMenu(); triggerRef.current?.focus(); }}
          className="text-sm text-info hover:underline rounded px-3 py-1.5 max-sm:min-h-11 max-sm:min-w-11 focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
        >
          Done
        </button>
      </div>
    </div>
  );

  return (
    <div ref={wrapperRef}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={() => (open ? closeMenu() : openMenu())}
        onKeyDown={(e) => {
          if (!open && e.key === "ArrowDown") { e.preventDefault(); openMenu(); }
        }}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        // #3067 (WCAG 2.5.3): the name begins with the visible text (the values, or the placeholder), then the field label.
        aria-label={addOnly ? placeholder : `${current.length > 0 ? current.join(", ") : placeholder}, ${label}`}
        className={`max-sm:min-h-11 bg-surface border rounded px-2 py-1 text-sm w-full flex items-center justify-between gap-2 transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis disabled:opacity-40 ${
          open ? "border-primary-soft" : "border-line-strong hover:border-line-emphasis"
        }`}
      >
        {current.length > 0 ? (
          renderValue ? renderValue(current) : <span className="text-fg-secondary truncate">{current.join(", ")}</span>
        ) : (
          <span className="text-fg-muted">{placeholder}</span>
        )}
        <svg className="w-3 h-3 text-fg-muted shrink-0" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M4 6l4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </button>
      <p role="alert" className={error ? "text-xs text-danger mt-1" : "sr-only"}>{error}</p>
      {open && createPortal(menu, document.body)}
    </div>
  );
}
