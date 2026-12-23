import { useEffect, useRef, useState } from "react";
import { POPOVER_VIEWPORT_MARGIN, useAnchoredPlacement, visibleMaxHeight } from "../../hooks/useAnchoredPlacement";
import { useOverflowFade } from "../../hooks/useOverflowFade";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import type { FieldDefinitionShape } from "../../types";
import CustomFieldValueInput from "./CustomFieldValueInput";
import { CheckIcon } from "../Common/StatusIcons";

interface Props {
  anchorRect: DOMRect;
  choices: string[];
  selected: string;
  onSelect: (value: string) => void;
  onDismiss: () => void;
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
 * viewport-edge flip); the listbox a11y model is a lighter version of
 * `SelectDropdown`'s (role="listbox"/"option" + Escape + click-outside),
 * not a full roving-tabindex fork — this is a small, single-purpose chooser
 * over a chip, not a general-purpose dropdown.
 *
 * A field may define many choices, so the panel follows the #1455 rules for
 * anchored `fixed` popovers: sized to content up to the viewport, placed from
 * its measured height (below, else above, else bottom-pinned), dismissed on
 * resize and on any scroll outside the panel (never its own list), and — when the list overflows — a focusable scroll region with a
 * bottom fade that takes focus after placement.
 */
export default function CustomFieldQuickEditPopover({ anchorRect, choices, selected, onSelect, onDismiss, editor }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const top = useAnchoredPlacement(ref, {
    anchor: { top: anchorRect.top, bottom: anchorRect.bottom },
    deps: [choices.length, editor?.notice ? 1 : 0],
    onResize: onDismiss,
    onOutsideScroll: onDismiss,
  });
  const { moreBelow, onScroll } = useOverflowFade(listRef, [choices.length]);

  // Focus the list only when it overflows, and only once placed: a browser
  // ignores focus() on the hidden measuring pass. A short list keeps the
  // previous behavior (no focus move). One-shot so re-placement never steals it.
  const focusedRef = useRef(false);
  const placed = top !== null;
  useEffect(() => {
    if (!placed || focusedRef.current) return;
    focusedRef.current = true;
    const list = listRef.current;
    if (list && list.scrollHeight > list.clientHeight) list.focus({ preventScroll: true });
  }, [placed]);

  // Escape goes through the shared stack (#1856) so it is consumed here: a raw
  // document listener left the keypress to reach BoardView's selection-clear
  // (10), focus-exit (12) and view-toggle (15) handlers, so one Escape closed
  // the popover and also cleared the card selection. 32 sits above all of
  // them, above the card panel's close (30) and the rich-text edit-mode cancel (31); the popover is mounted only
  // while open, so a closed one never consumes Escape.
  useEscapeStack(() => { onDismiss(); }, 32);

  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onDismiss();
    };
    document.addEventListener("mousedown", onMouseDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
    };
  }, [onDismiss]);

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
          <p className="text-xs font-semibold text-fg-secondary">{editor.definition.name}</p>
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
          {editor.notice && <p role="alert" data-testid="quick-edit-notice" className="text-xs text-danger">{editor.notice}</p>}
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
        aria-label="Choices"
        tabIndex={0}
        onScroll={onScroll}
        className="min-h-0 relative overflow-y-auto scroll-pb-8 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis"
      >
      <button
        role="option"
        aria-selected={selected === ""}
        onClick={() => { onSelect(""); onDismiss(); }}
        className={`w-full text-left px-2.5 py-1 text-xs rounded transition flex items-center justify-between gap-2 focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${selected === "" ? "bg-surface-hover text-fg" : "text-fg-muted hover:bg-surface-hover hover:text-fg-secondary"}`}
      >
        <span className="truncate">— No value —</span>
        {/* Non-color selection cue (#2171), the same check the choice rows carry. */}
        {selected === "" && <span data-testid="quick-edit-no-value-mark" className="text-info shrink-0"><CheckIcon size={12} /></span>}
      </button>
      {choices.map((choice) => (
        <button
          key={choice}
          role="option"
          aria-selected={selected === choice}
          onClick={() => { onSelect(choice); onDismiss(); }}
          className={`w-full text-left px-2.5 py-1 text-xs rounded transition flex items-center justify-between gap-2 focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${selected === choice ? "bg-surface-hover text-fg" : "text-fg-secondary hover:bg-surface-hover"}`}
        >
          <span className="min-w-[8ch] break-words">{choice}</span>
          {selected === choice && <span className="text-info shrink-0"><CheckIcon size={12} /></span>}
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
