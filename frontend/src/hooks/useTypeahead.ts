import { useCallback, useEffect, useRef } from "react";
import type { KeyboardEvent } from "react";

/** Typed characters count as one search until this long passes without a key. */
export const TYPEAHEAD_RESET_MS = 700;

export interface TypeaheadItem {
  label: string;
  disabled?: boolean;
}

/** The label of a menu item read from the DOM: its accessible name when set, else its text. */
export function domTypeaheadItem(el: HTMLElement): TypeaheadItem {
  return {
    label: (el.getAttribute("aria-label") ?? el.textContent ?? "").trim(),
    disabled: (el as HTMLButtonElement).disabled === true || el.getAttribute("aria-disabled") === "true",
  };
}

/**
 * Type-to-jump for listboxes and menus (#2051, #3097): the first enabled item whose label starts with the typed
 * text. One repeated character cycles through the items starting with it, like a native select; disabled items
 * are skipped; the typed text is forgotten after `TYPEAHEAD_RESET_MS`.
 *
 * Returns a handler to call first from `onKeyDown`. It answers `null` when the key is not a typeahead key (handle
 * it as usual), else it consumes the event (so the letter never reaches the board's document-level shortcuts) and
 * answers the index to move to, or -1 for no match. A space counts only mid-word. With `wordsOnly` (menus), only
 * letters and digits count, so `.` and `?` keep working.
 */
export function useTypeahead({ wordsOnly = false }: { wordsOnly?: boolean } = {}) {
  const state = useRef<{ text: string; timer: ReturnType<typeof setTimeout> | null }>({ text: "", timer: null });

  useEffect(() => () => {
    if (state.current.timer) clearTimeout(state.current.timer);
  }, []);

  return useCallback(
    (e: KeyboardEvent, items: readonly TypeaheadItem[], current: number): number | null => {
      const buffer = state.current;
      if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey) return null;
      if (e.key === " " ? !buffer.text : wordsOnly && !/[\p{L}\p{N}]/u.test(e.key)) return null;
      e.preventDefault();
      e.stopPropagation();
      if (buffer.timer) clearTimeout(buffer.timer);
      buffer.text += e.key.toLowerCase();
      buffer.timer = setTimeout(() => { buffer.text = ""; buffer.timer = null; }, TYPEAHEAD_RESET_MS);
      const repeated = buffer.text.length > 1 && [...buffer.text].every((c) => c === buffer.text[0]);
      const needle = repeated ? buffer.text[0] : buffer.text;
      const from = Math.max(repeated || buffer.text.length === 1 ? current + 1 : current, 0);
      for (let n = 0; n < items.length; n++) {
        const i = (from + n) % items.length;
        if (!items[i].disabled && items[i].label.toLowerCase().startsWith(needle)) return i;
      }
      return -1;
    },
    [wordsOnly],
  );
}
