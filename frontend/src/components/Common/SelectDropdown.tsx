import { useCallback, useEffect, useId, useRef, useState } from "react";
import { hideOthersFromAT } from "../../utils/hideOthersFromAT";
import { createPortal } from "react-dom";
import { POPOVER_VIEWPORT_MARGIN, useAnchoredPlacement, visibleMaxHeight, clampLeftToVisible } from "../../hooks/useAnchoredPlacement";
import { useOverflowFade } from "../../hooks/useOverflowFade";
import { useDropdownEscape } from "../../hooks/useDropdownEscape";
import SelectedCheck from "./SelectedCheck";
import { useIsPhoneViewport } from "../../hooks/useIsPhoneViewport";

export interface SelectDropdownOption<T extends string> {
  value: T;
  label: string;
  /**
   * #2719 / #1692: a choice the user may not pick yet stays in the list, muted, with `description` saying why.
   * It carries `aria-disabled`, ignores click, Enter and Space, and arrow keys, Home/End and type-to-jump skip it,
   * so it is never highlighted. Never mark the current `value` disabled: the current choice stays selectable.
   */
  disabled?: boolean;
  /** A second line under the label (`text-xs`), tied to the option with `aria-describedby`; the reason on a disabled option, or a heads-up on a selectable one (a predicted Move refusal, #2956; text only, neutral color). */
  description?: string;
}

interface Props<T extends string> {
  value: T;
  onChange: (value: T) => void;
  options: SelectDropdownOption<T>[];
  disabled?: boolean;
  /** Shown as a tooltip on the trigger when disabled, explaining why. */
  disabledReason?: string;
  /** "xs" for compact inline selects; "sm" for form-level selects */
  size?: "xs" | "sm";
  placeholder?: string;
  className?: string;
  /** Applied to the trigger button so an external <label htmlFor> can target it. */
  id?: string;
  /**
   * Escape-stack priority while the menu is open (#1480). Defaults to 50, above
   * `ModalWrapper` (40) and the card detail panel (30), because this primitive
   * is used inside both and Escape must close only the menu. Claim a different
   * value only if a higher-priority overlay can sit over an open menu.
   */
  escapePriority?: number;
  /**
   * #439 — accessible name for the trigger when no `<label htmlFor>` targets
   * it and its visible text is only the selected value. Applied as
   * `aria-label="<selected label>, <ariaLabel>"` (#3067, WCAG 2.5.3: the name
   * begins with the visible text), the same shape as `SingleSelectDropdown`'s `ariaLabel`. A disabled trigger's
   * `disabledReason` still wins.
   */
  ariaLabel?: string;
  /** id of helper text describing the trigger (applied as `aria-describedby`). */
  ariaDescribedBy?: string;
  /**
   * Below 640px, open the options as a bottom sheet (full width, pinned to the bottom, 44px rows, a scrim)
   * instead of an anchored menu (#2552, the planned-children Needed field). Same listbox, keys and focus.
   */
  phoneSheet?: boolean;
  /** The phone sheet's accessible name (the field's label, e.g. "Needed"); falls back to `ariaLabel`. Does not rename the trigger. */
  sheetLabel?: string;
}

const MIN_MENU_WIDTH = 96;
/** Typed characters count as one search until this long passes without a key. */
const TYPEAHEAD_RESET_MS = 700;

export default function SelectDropdown<T extends string>({
  value,
  onChange,
  options,
  disabled = false,
  disabledReason,
  size = "sm",
  placeholder,
  className = "",
  id,
  escapePriority = 50,
  ariaLabel,
  ariaDescribedBy,
  phoneSheet = false,
  sheetLabel,
}: Props<T>) {
  const sheet = useIsPhoneViewport() && phoneSheet;
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState<number>(-1);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  // Trigger rect captured at open time; the menu is a `position: fixed` portal
  // so a scrolling modal or panel ancestor can never clip it (#1480).
  const [anchor, setAnchor] = useState<{ top: number; bottom: number; left: number; minWidth: number } | null>(null);
  // #2725: the nearest `aria-modal` dialog around the trigger, captured at open time. The phone sheet is portaled into
  // it, not <body>, so it is part of that dialog: a screen reader that honors `aria-modal` (WebKit, so VoiceOver)
  // prunes everything outside the dialog holding focus, and the sheet would be pruned with the page behind.
  const [modalHost, setModalHost] = useState<HTMLElement | null>(null);
  const listboxId = useId();
  const optionIdPrefix = useId();
  const disabledSummaryId = useId();
  // Type-to-jump: the characters typed so far, and the match to land on when the
  // first keystroke is what opened the menu (the open effect would otherwise
  // reset the highlight to the selected option).
  const typeaheadRef = useRef<{ text: string; timer: ReturnType<typeof setTimeout> | null }>({ text: "", timer: null });
  const pendingIndexRef = useRef<number | null>(null);

  const close = useCallback(() => {
    setOpen(false);
    setActiveIndex(-1);
    setAnchor(null);
    setModalHost(null);
  }, []);

  const openMenu = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect) {
      // At least trigger-wide, and clamped so it never runs off the right edge.
      const minWidth = Math.max(rect.width, MIN_MENU_WIDTH);
      const left = clampLeftToVisible(rect.left, minWidth);
      setAnchor({ top: rect.top, bottom: rect.bottom, left, minWidth });
    }
    setModalHost(triggerRef.current?.closest<HTMLElement>('[aria-modal="true"]') ?? null);
    setOpen(true);
  }, []);

  const top = useAnchoredPlacement(panelRef, {
    anchor: anchor ? { top: anchor.top, bottom: anchor.bottom } : null,
    deps: [open, options.length],
    onResize: close,
    // The sheet is pinned to the bottom of the viewport, so a scroll can never detach it from its trigger; closing
    // on one would only dismiss it when something scrolled the trigger into view.
    onOutsideScroll: sheet ? undefined : close,
  });
  // The anchored menu stays on <body>; only the sheet joins the trigger's modal dialog (#2725). `position: fixed`
  // still pins it to the viewport because neither host dialog has a transform, filter or contain at rest.
  const sheetHost = modalHost ?? document.body;
  const { moreBelow, onScroll } = useOverflowFade(listRef, [open, options.length]);

  useDropdownEscape(open, close, triggerRef, escapePriority);

  // Scroll lock while the sheet is open: the page behind a modal-style sheet must not scroll under a thumb. The
  // cleanup restores the prior value on close and on unmount.
  useEffect(() => {
    if (!open || !sheet) return;
    const prior = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prior; };
  }, [open, sheet]);

  // Screen-reader swipe containment (#2725): no aria-modal and no focus move (#2642), so hide the page behind
  // the sheet from the accessibility tree instead, keeping the trigger, its ancestors and the sheet exposed.
  // Runs after commit, so the portaled panel exists; `anchor` is in the deps because the panel mounts with it.
  useEffect(() => {
    if (!open || !sheet || !anchor) return;
    return hideOthersFromAT([triggerRef.current, panelRef.current]);
  }, [open, sheet, anchor]);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      const target = e.target as Node;
      // The menu is portaled out of `containerRef`, so it needs its own check.
      if (panelRef.current?.contains(target)) return;
      if (containerRef.current && !containerRef.current.contains(target)) close();
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open, close]);

  // Initialize activeIndex to the currently selected option when opening; a disabled option is never highlighted
  // (#2719), so fall back to the first enabled one, or none when every option is disabled.
  useEffect(() => {
    if (open) {
      const idx = pendingIndexRef.current ?? options.findIndex((o) => o.value === value);
      pendingIndexRef.current = null;
      setActiveIndex(idx >= 0 && !options[idx].disabled ? idx : options.findIndex((o) => !o.disabled));
    }
  }, [open, value, options]);

  // The list is viewport-capped and scrolls, so arrowing must keep the active
  // option visible (the trigger keeps focus; nothing else scrolls it).
  useEffect(() => {
    if (!open || activeIndex < 0) return;
    document.getElementById(`${optionIdPrefix}-${activeIndex}`)?.scrollIntoView?.({ block: "nearest" });
  }, [open, activeIndex, optionIdPrefix]);

  useEffect(() => () => {
    if (typeaheadRef.current.timer) clearTimeout(typeaheadRef.current.timer);
  }, []);

  /** Jump to the first option whose label starts with the typed text (#2051: a ~400-entry list). */
  const typeahead = (char: string) => {
    const state = typeaheadRef.current;
    if (state.timer) clearTimeout(state.timer);
    state.text += char.toLowerCase();
    state.timer = setTimeout(() => { state.text = ""; state.timer = null; }, TYPEAHEAD_RESET_MS);
    // One repeated character cycles through the options starting with it, like a native select.
    const repeated = state.text.length > 1 && [...state.text].every((c) => c === state.text[0]);
    const needle = repeated ? state.text[0] : state.text;
    const from = repeated || state.text.length === 1 ? activeIndex + 1 : Math.max(activeIndex, 0);
    for (let n = 0; n < options.length; n++) {
      const i = (Math.max(from, 0) + n) % options.length;
      if (!options[i].disabled && options[i].label.toLowerCase().startsWith(needle)) {
        if (open) setActiveIndex(i); else { pendingIndexRef.current = i; openMenu(); }
        return;
      }
    }
  };

  /** The nearest enabled option from `from` (inclusive) stepping by `step`, or -1 (#2719: disabled options are skipped). */
  const enabledFrom = (from: number, step: 1 | -1) => {
    for (let i = from; i >= 0 && i < options.length; i += step) if (!options[i].disabled) return i;
    return -1;
  };

  const handleSelect = (val: T) => {
    onChange(val);
    close();
    // The portaled menu is outside any surrounding dialog; hand focus back so
    // it does not drop to <body> (#1480).
    triggerRef.current?.focus();
  };

  const handleTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    // A printable key (a space counts only mid-word) jumps to the matching option.
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key !== " " || typeaheadRef.current.text)) {
      e.preventDefault();
      // Keep the letter from reaching the board's document-level shortcuts.
      e.stopPropagation();
      typeahead(e.key);
      return;
    }
    switch (e.key) {
      case "ArrowDown":
      case "ArrowUp": {
        e.preventDefault();
        if (!open) {
          openMenu();
        } else {
          // No wrap: past the last (or before the first) enabled option the highlight stays put.
          const next = e.key === "ArrowDown" ? enabledFrom(activeIndex + 1, 1) : enabledFrom(activeIndex - 1, -1);
          if (next >= 0) setActiveIndex(next);
        }
        break;
      }
      case "Home":
      case "End": {
        if (open) {
          e.preventDefault();
          setActiveIndex(e.key === "Home" ? enabledFrom(0, 1) : enabledFrom(options.length - 1, -1));
        }
        break;
      }
      case "Enter":
      case " ": {
        if (!open) {
          e.preventDefault();
          openMenu();
        } else if (activeIndex >= 0 && activeIndex < options.length && !options[activeIndex].disabled) {
          e.preventDefault();
          handleSelect(options[activeIndex].value);
        }
        break;
      }
      case "Tab": {
        // Focus stays on the trigger, so the browser's Tab moves on from it. The phone sheet is modal (#2642): the trigger
        // stands for the listbox (aria-activedescendant), so Tab and Shift+Tab alternate between it and Close and
        // never reach the page behind.
        if (open && sheet) {
          // The sheet owns Tab while open. Inside a host dialog (#2725) it is part of that dialog, so the dialog's
          // `useFocusTrap` (a document listener, after this one) would count Close as its last stop and wrap away.
          e.preventDefault();
          e.stopPropagation();
          closeRef.current?.focus();
        } else if (open) {
          close();
        }
        break;
      }
    }
  };

  const selected = options.find((o) => o.value === value);
  const label = selected?.label ?? placeholder ?? value;
  const activeDescendant = open && activeIndex >= 0 ? `${optionIdPrefix}-${activeIndex}` : undefined;

  const triggerPadding = size === "xs" ? "px-2 py-1 text-sm" : "px-2.5 py-1.5 text-sm";
  // Keyboard navigation skips disabled options, so a screen reader would never reach them: name them, with their
  // reasons, in the trigger's description instead (#2719).
  const disabledOptions = options.filter((o) => o.disabled);
  const disabledSummary = disabledOptions.length > 0
    ? `Unavailable: ${disabledOptions.map((o) => (o.description ? `${o.label} (${o.description})` : o.label)).join("; ")}.`
    : null;
  const describedBy = [ariaDescribedBy, disabledSummary ? disabledSummaryId : null].filter(Boolean).join(" ") || undefined;

  return (
    <div ref={containerRef} className={`relative inline-block ${className}`}>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        disabled={disabled}
        title={disabled && disabledReason ? disabledReason : undefined}
        aria-label={
          disabled && disabledReason ? `${label}, ${disabledReason}` : ariaLabel ? `${label}, ${ariaLabel}` : undefined
        }
        aria-describedby={describedBy}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-activedescendant={activeDescendant}
        onClick={() => (open ? close() : openMenu())}
        onKeyDown={handleTriggerKeyDown}
        className={`${triggerPadding} max-sm:min-h-11 bg-surface border rounded outline-none flex items-center gap-1 transition disabled:opacity-40 disabled:cursor-not-allowed focus:ring-2 focus:ring-primary-emphasis focus:ring-offset-1 focus:ring-offset-sunken
          ${open
            ? "border-primary-soft text-info"
            : "border-line-strong text-fg-secondary hover:border-line-emphasis"
          }`}
      >
        {/* A disabled trigger cannot open to show the option in full, so its label wraps (#2747). */}
        <span className={`${disabled ? "min-w-0 [overflow-wrap:anywhere]" : "truncate"} flex-1 text-left`}>{label}</span>
        <svg
          className={`w-3 h-3 shrink-0 text-fg-tertiary transition-transform ${open ? "rotate-180" : ""}`}
          viewBox="0 0 20 20"
          fill="currentColor"
        >
          <path
            fillRule="evenodd"
            d="M5.293 7.293a1 1 0 011.414 0L10 10.586l3.293-3.293a1 1 0 111.414 1.414l-4 4a1 1 0 01-1.414 0l-4-4a1 1 0 010-1.414z"
            clipRule="evenodd"
          />
        </svg>
      </button>
      {disabledSummary && <span id={disabledSummaryId} className="sr-only">{disabledSummary}</span>}

      {open && anchor && sheet && createPortal(
        // The scrim is outside the panel, so a tap on it is the outside mousedown that closes the menu.
        <div aria-hidden="true" data-testid="select-sheet-scrim" className="fixed inset-0 z-50 bg-backdrop/60" />,
        sheetHost,
      )}
      {open && anchor && createPortal(
        <div
          ref={panelRef}
          data-sheet={sheet ? "true" : undefined}
          // A named dialog in sheet mode ("Needed"), so a screen reader hears what the sheet is for.
          role={sheet ? "dialog" : undefined}
          aria-label={sheet ? (sheetLabel ?? ariaLabel) : undefined}
          style={sheet ? {
            position: "fixed", left: 0, right: 0, bottom: 0,
            maxHeight: "70dvh", display: "flex", flexDirection: "column",
          } : {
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
          }}
          className={sheet
            ? "z-50 bg-surface border-t border-line-strong rounded-t-xl shadow-lg py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
            : "z-50 bg-surface border border-line-strong rounded-lg shadow-lg py-1"}
        >
          <div
            id={listboxId}
            ref={listRef}
            onScroll={onScroll}
            role="listbox"
            aria-label={sheet ? (sheetLabel ?? ariaLabel) : undefined}
            className="min-h-0 overflow-y-auto scroll-pb-8"
          >
            {options.map((opt, i) => (
              <div key={opt.value}>
                {i > 0 && (
                  <div role="separator" className="mx-4">
                    <div className="h-px bg-sunken" />
                    <div className="h-px bg-surface-active/50" />
                  </div>
                )}
                <div
                  id={`${optionIdPrefix}-${i}`}
                  role="option"
                  aria-selected={opt.value === value}
                  // #2719 / #1692: aria-disabled, never removed from the list; the handlers below ignore it.
                  aria-disabled={opt.disabled ? "true" : undefined}
                  // With a description the name is the label alone (the reason is the description, not part of the name).
                  aria-labelledby={opt.description ? `${optionIdPrefix}-${i}-label` : undefined}
                  aria-describedby={opt.description ? `${optionIdPrefix}-${i}-desc` : undefined}
                  tabIndex={-1}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={opt.disabled ? undefined : () => handleSelect(opt.value)}
                  // The trigger (combobox) drives keyboard selection via aria-activedescendant;
                  // this keeps Enter/Space parity if an option ever holds focus (#1376).
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      if (!opt.disabled) handleSelect(opt.value);
                    }
                  }}
                  className={`w-full text-left px-3 py-1.5 max-sm:min-h-11 text-sm transition ${opt.disabled
                    ? "cursor-not-allowed text-fg-muted"
                    : `cursor-pointer hover:bg-surface-hover ${i === activeIndex ? "bg-surface-hover" : ""} ${opt.value === value ? "text-info" : "text-fg-secondary"}`}`}
                >
                  <span className="flex items-start gap-2">
                    {/* Non-color selection cue (#2171). Reserves its width on every option so labels stay aligned. */}
                    <SelectedCheck selected={opt.value === value} testId="select-selected-mark" slotClassName="w-3 h-5 shrink-0 flex items-center" />
                    <span className="min-w-0">
                      <span id={`${optionIdPrefix}-${i}-label`}>{opt.label}</span>
                      {opt.description && (
                        <span id={`${optionIdPrefix}-${i}-desc`} className="block text-xs text-fg-tertiary" data-testid="select-option-description">
                          {opt.description}
                        </span>
                      )}
                    </span>
                  </span>
                </div>
              </div>
            ))}
          </div>
          {sheet && (
            // Visible dismiss row (44px). Focus returns to the trigger, which keeps it for the whole interaction.
            <button
              type="button"
              ref={closeRef}
              data-testid="select-sheet-close"
              onKeyDown={(e) => {
                // Two stops (the trigger and Close), so either direction lands on the other one (#2642).
                if (e.key === "Tab") { e.preventDefault(); e.stopPropagation(); triggerRef.current?.focus(); }
              }}
              onClick={() => { close(); triggerRef.current?.focus(); }}
              className="mx-3 mt-2 min-h-11 shrink-0 rounded border border-line-strong bg-surface text-sm font-medium text-fg-secondary hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
            >
              Close
            </button>
          )}
          {moreBelow && (
            <div
              data-testid="select-more-below"
              className="absolute bottom-0 left-0 right-0 h-8 bg-gradient-to-t from-surface to-transparent pointer-events-none rounded-b-lg"
            />
          )}
        </div>,
        sheet ? sheetHost : document.body,
      )}
    </div>
  );
}
