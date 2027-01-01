import { useCallback, useEffect, useId, useRef, useState } from "react";
import { POPOVER_VIEWPORT_MARGIN, useAnchoredPlacement, visibleMaxHeight } from "../../hooks/useAnchoredPlacement";
import { useOverflowFade } from "../../hooks/useOverflowFade";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import type { FieldDefinitionShape } from "../../types";
import CustomFieldValueInput from "./CustomFieldValueInput";
import { CheckIcon } from "../Common/StatusIcons";
import { TrackIcon } from "./TrackChips";
import type { CheckOption } from "../../utils/dimensionChips";

interface Props {
  anchorRect: DOMRect;
  choices: string[];
  selected: string;
  onSelect: (value: string) => void;
  onDismiss: () => void;
  /** Names the listbox; default "Choices". */
  label?: string;
  /** #3491: a check's rows (Not set, then its choices), each led by the state it counts as. Replaces `choices`. */
  checks?: CheckOption[];
  /**
   * The control that opened the popover. A pick, Escape and Tab put focus back on it, and a press on it is left to
   * its own click (which closes the popover). Absent: the host returns focus itself.
   */
  returnFocusTo?: () => HTMLElement | null;
  /**
   * #2921: every other field type edits through the shared `CustomFieldValueInput` (the same editor, validation and
   * Escape handling as the card detail), held as a draft and saved with Save. Absent keeps the dropdown listbox.
   */
  editor?: {
    definition: FieldDefinitionShape;
    /** The value the editor opened on; the draft starts here and is never replaced by a later live value. */
    value: string;
    /** Resolves when saved (the popover then closes) or rejects (it stays open with the draft). */
    onSave: (value: string) => void | Promise<void>;
    /** A refusal to show beside the draft: the card changed under it, or the save failed. */
    notice: string | null;
    userDateFormat?: string;
  };
}

const POPOVER_WIDTH = 190;
const EDITOR_WIDTH = 272;
/** Above the popover (32): the editor's own Escape (revert text, close a menu) runs first; the next Escape closes the popover. */
const EDITOR_ESCAPE_PRIORITY = 33;

/**
 * The dropdown quick-edit popover for a pinned custom-field chip on the card
 * face (#371) — click a dropdown chip, pick a value, never open the card.
 * Positioning technique borrowed from `CardPeekPopover` (anchor rect +
 * viewport-edge flip). Once placed, focus moves to the selected option, or the
 * first (#3491): arrows, Home and End move it without wrapping, Enter or Space
 * picks, and Tab closes. No other key leaves the list, so board shortcuts stay
 * quiet; Escape goes through the shared stack.
 *
 * A field may define many choices, so the panel follows the #1455 rules for
 * anchored `fixed` popovers: sized to content up to the viewport, placed from
 * its measured height (below, else above, else bottom-pinned), dismissed on
 * resize and on any scroll outside the panel (never its own list), and — when the list overflows — a focusable scroll region with a
 * bottom fade.
 */
export default function CustomFieldQuickEditPopover({ anchorRect, choices, selected, onSelect, onDismiss, label = "Choices", checks, returnFocusTo, editor }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const optionIds = useId();
  const rows: CheckOption[] | { value: string; label: string; state?: undefined; notSet?: undefined; description?: undefined }[] =
    checks ?? [{ value: "", label: "— No value —" }, ...choices.map((choice) => ({ value: choice, label: choice }))];
  const dismissAndReturn = () => {
    const trigger = returnFocusTo?.() ?? null;
    onDismiss();
    trigger?.focus({ preventScroll: true });
  };
  // A scroll or resize is not a choice: focus goes back only if it was in here, never away from where it is.
  const dismissByLayout = () => (ref.current?.contains(document.activeElement) ? dismissAndReturn() : onDismiss());
  const pick = (value: string) => { onSelect(value); dismissAndReturn(); };
  // A menu the editor portaled to document.body (the person picker, #1392) is part of this panel: scrolling its
  // list is not a scroll outside. It is ours when the trigger that labels it is in here.
  const isOwnMenu = useCallback((target: Element) => {
    const labelledBy = target.closest('[role="menu"]')?.getAttribute("aria-labelledby");
    return !!labelledBy && !!ref.current?.querySelector(`[id="${labelledBy}"]`);
  }, []);
  const top = useAnchoredPlacement(ref, {
    anchor: { top: anchorRect.top, bottom: anchorRect.bottom },
    deps: [rows.length, editor?.notice ? 1 : 0],
    onResize: dismissByLayout,
    onOutsideScroll: dismissByLayout,
    ignoreScrollFrom: isOwnMenu,
  });
  const { moreBelow, onScroll } = useOverflowFade(listRef, [rows.length]);

  // Only once placed: a browser ignores focus() on the hidden measuring pass.
  // One-shot so re-placement never steals it.
  const focusedRef = useRef(false);
  const placed = top !== null;
  useEffect(() => {
    if (!placed || focusedRef.current) return;
    focusedRef.current = true;
    const list = listRef.current;
    (list?.querySelector<HTMLElement>('[aria-selected="true"]') ?? list?.querySelector<HTMLElement>('[role="option"]'))?.focus();
  }, [placed]);

  const onListKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") return;
    e.stopPropagation();
    if (e.key === "Tab") { e.preventDefault(); dismissAndReturn(); return; }
    const options = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? []);
    const at = options.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      // A held key that opened the list must not also pick from it.
      if (at >= 0 && !e.repeat) pick(rows[at].value);
      return;
    }
    const to = e.key === "ArrowDown" ? Math.min(at + 1, options.length - 1)
      : e.key === "ArrowUp" ? Math.max(at - 1, 0)
        : e.key === "Home" ? 0 : e.key === "End" ? options.length - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    options[to]?.focus();
  };

  // Escape goes through the shared stack (#1856) so it is consumed here: a raw
  // document listener left the keypress to reach BoardView's selection-clear
  // (10), focus-exit (12) and view-toggle (15) handlers, so one Escape closed
  // the popover and also cleared the card selection. 32 sits above all of
  // them, above the card panel's close (30) and the rich-text edit-mode cancel (31); the popover is mounted only
  // while open, so a closed one never consumes Escape.
  useEscapeStack(() => { dismissAndReturn(); }, 32);

  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (ref.current && !ref.current.contains(target) && !returnFocusTo?.()?.contains(target)) onDismiss();
    };
    document.addEventListener("mousedown", onMouseDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
    };
  }, [onDismiss, returnFocusTo]);

  const [draft, setDraft] = useState(editor?.value ?? "");
  const [invalid, setInvalid] = useState(false);
  const [saving, setSaving] = useState(false);
  const width = editor ? EDITOR_WIDTH : POPOVER_WIDTH;
  const save = async () => {
    if (!editor || saving || invalid) return;
    setSaving(true);
    try {
      await editor.onSave(draft);
    } finally {
      setSaving(false);
    }
  };

  const wouldOverflowRight = anchorRect.left + width > window.innerWidth;
  const style: React.CSSProperties = {
    position: "fixed",
    top: top ?? 0,
    // Hidden only for the pre-paint measuring pass.
    visibility: top === null ? "hidden" : undefined,
    zIndex: 50,
    width,
    ...(wouldOverflowRight
      ? { right: window.innerWidth - anchorRect.right }
      : { left: anchorRect.left }),
  };

  return (
    <div
      ref={ref}
      data-testid="custom-field-quick-edit-popover"
      style={{ ...style, maxHeight: visibleMaxHeight(2 * POPOVER_VIEWPORT_MARGIN) }}
      className="flex flex-col bg-surface border border-line-strong rounded-lg shadow-xl py-1.5"
      onMouseDown={(e) => e.stopPropagation()}
    >
      {editor ? (
        <div className="px-2.5 py-1 space-y-2" role="group" aria-label={`Edit ${editor.definition.name}`}>
          <p className="text-xs font-semibold text-fg-secondary break-words">{editor.definition.name}</p>
          <CustomFieldValueInput
            definition={editor.definition}
            value={draft}
            onCommit={(v) => { setDraft(v); }}
            onInvalidChange={setInvalid}
            size="sm"
            autoFocus
            debounceMs={0}
            escapePriority={EDITOR_ESCAPE_PRIORITY}
            userDateFormat={editor.userDateFormat}
          />
          <p role="alert" data-testid={editor.notice ? "quick-edit-notice" : undefined} className={editor.notice ? "text-xs text-danger" : "sr-only"}>{editor.notice}</p>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onDismiss} className="max-sm:min-h-11 rounded-md px-2.5 py-1 text-xs text-fg-secondary hover:text-fg hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis">Cancel</button>
            <button
              type="button"
              data-testid="quick-edit-save"
              aria-disabled={saving || invalid}
              onClick={() => void save()}
              className="max-sm:min-h-11 rounded-md bg-button-primary px-2.5 py-1 text-xs font-semibold text-on-primary hover:bg-button-primary-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis aria-disabled:opacity-60"
            >Save</button>
          </div>
        </div>
      ) : (
      <div className="relative min-h-0 flex flex-col">
      <div
        ref={listRef}
        role="listbox"
        aria-label={label}
        tabIndex={0}
        onKeyDown={onListKeyDown}
        onScroll={onScroll}
        className="min-h-0 relative overflow-y-auto scroll-pb-8 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis"
      >
      {rows.map((row, i) => (
        <button
          key={row.value}
          type="button"
          role="option"
          tabIndex={-1}
          aria-selected={selected === row.value}
          // The name is the label alone; what it counts as is the description, as in SelectDropdown.
          aria-labelledby={row.description ? `${optionIds}-${i}` : undefined}
          aria-describedby={row.description ? `${optionIds}-${i}-counts` : undefined}
          onClick={() => pick(row.value)}
          className={`w-full text-left px-2.5 py-1 text-xs rounded transition flex items-center justify-between gap-2 [@media(pointer:coarse)]:min-h-11 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis ${selected === row.value ? "bg-surface-hover text-fg" : row.value === "" ? "text-fg-muted hover:bg-surface-hover hover:text-fg-secondary" : "text-fg-secondary hover:bg-surface-hover"}`}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            {row.state && <TrackIcon state={row.state} notSet={row.notSet} />}
            <span className="min-w-[8ch]">
              <span id={`${optionIds}-${i}`} className="block break-words">{row.label}</span>
              {row.description && <span id={`${optionIds}-${i}-counts`} className="block text-xs text-fg-tertiary">{row.description}</span>}
            </span>
          </span>
          {/* Non-color selection cue (#2171). */}
          {selected === row.value && <span data-testid={row.value === "" ? "quick-edit-no-value-mark" : undefined} className="text-info shrink-0"><CheckIcon size={12} /></span>}
        </button>
      ))}
      </div>
      {moreBelow && (
        <div
          data-testid="quick-edit-more-below"
          className="absolute bottom-0 left-0 right-0 h-8 bg-gradient-to-t from-surface to-transparent pointer-events-none"
        />
      )}
      </div>
      )}
    </div>
  );
}
