import { useLayoutEffect, useRef, useState } from "react";
import type { ChangeEvent, ClipboardEvent, FocusEvent, KeyboardEvent } from "react";
import { groupDigits, parseExact, sumExact, toFixedExact } from "../utils/exactNumber";

export const PASTE_NUMBER_ERROR = "Paste a number, like 1,234.50.";

/** What the user can be in the middle of typing, and so what may be grouped. */
const TYPED = /^-?\d*(\.\d*)?$/;
/**
 * A pasted number once currency, percent and spaces are gone. No exponents, and
 * a comma only as a US thousands separator: `1,5` or `1.234,50` is refused
 * rather than silently read as a number many times larger.
 */
const PASTED = /^[+-]?((\d{1,3}(,\d{3})+|\d+)(\.\d*)?|\.\d+)$/;

/** Whether this browser's own number keys produce a decimal comma. */
function localeUsesDecimalComma(): boolean {
  return new Intl.NumberFormat().format(1.1).includes(",");
}

/** Digits, one '.', and a leading '-'; everything else is dropped. */
export function sanitizeTypedNumber(text: string): string {
  let out = "";
  for (const ch of text) {
    if (ch >= "0" && ch <= "9") out += ch;
    else if (ch === "." && !out.includes(".")) out += ch;
    else if (ch === "-" && out === "") out += ch;
  }
  return out;
}

/**
 * `1234567.5` -> `1,234,567.5`. Anything that is not a typed plain decimal (a
 * legacy stored `1e3` or `+5`) is returned unchanged until it is edited.
 */
export function groupTypedNumber(raw: string): string {
  if (!TYPED.test(raw)) return raw;
  const negative = raw.startsWith("-");
  const body = negative ? raw.slice(1) : raw;
  const dot = body.indexOf(".");
  const int = dot === -1 ? body : body.slice(0, dot);
  return `${negative ? "-" : ""}${groupDigits(int)}${dot === -1 ? "" : body.slice(dot)}`;
}

/** The position in `text` after `count` characters that are not commas. */
function caretAfter(text: string, count: number): number {
  let pos = 0;
  for (let seen = 0; pos < text.length && seen < count; pos++) {
    if (text[pos] !== ",") seen++;
  }
  return pos;
}

/**
 * The string to hand to the owner for what is in the box, or null while it is
 * not a number yet (`-`, `.`, `-.`). A trailing '.' is not part of the value.
 */
function committable(text: string): string | null {
  if (text === "") return "";
  return parseExact(text) ? text.replace(/\.$/, "") : null;
}

interface Options {
  /** The plain stored string; commas are only ever on screen. */
  value: string;
  onValueChange: (value: string) => void;
  /** Show thousands separators (a field with some number format). */
  grouped: boolean;
  /** Told when a paste is refused, and with null on the next edit. */
  onPasteError?: (message: string | null) => void;
  onBlur?: (e: FocusEvent<HTMLInputElement>) => void;
}

/**
 * A number typed into a text input (#3018): live thousands separators with a
 * stable caret, paste normalization and ArrowUp/ArrowDown stepping. Only the
 * plain number string reaches `onValueChange`.
 */
export function useGroupedNumberInput({ value, onValueChange, grouped, onPasteError, onBlur }: Options) {
  const ref = useRef<HTMLInputElement>(null);
  // What is on screen while it differs from the formatted value ("5.", "-").
  // `value` is the owner's value it belongs to: an outside change drops it.
  const [draft, setDraft] = useState<{ text: string; value: string } | null>(null);
  // A counter, so the caret is restored even when a dropped key changed nothing.
  const [edit, setEdit] = useState(0);
  const caret = useRef<number | null>(null);
  const format = (raw: string) => (grouped ? groupTypedNumber(raw) : raw);
  const text = draft && draft.value === value ? draft.text : format(value);

  useLayoutEffect(() => {
    const el = ref.current;
    if (caret.current === null || !el || document.activeElement !== el) return;
    el.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  }, [edit]);

  /** Take the plain text `plain` with the caret after `before` of its characters. */
  const accept = (plain: string, before: number) => {
    const next = format(plain);
    const commit = committable(plain);
    caret.current = caretAfter(next, before);
    setDraft({ text: next, value: commit ?? value });
    setEdit((n) => n + 1);
    onPasteError?.(null);
    if (commit !== null && commit !== value) onValueChange(commit);
  };

  const onChange = (e: ChangeEvent<HTMLInputElement>) => {
    let typed = e.target.value;
    const at = e.target.selectionStart ?? typed.length;
    // A decimal-comma keypad may have no '.', so the comma the user just typed
    // is their decimal point. Commas already on screen are separators.
    if ((e.nativeEvent as InputEvent).data === "," && typed[at - 1] === "," && localeUsesDecimalComma()) {
      typed = `${typed.slice(0, at - 1)}.${typed.slice(at)}`;
    }
    accept(sanitizeTypedNumber(typed), sanitizeTypedNumber(typed.slice(0, at)).length);
  };

  const onPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const el = e.currentTarget;
    if (el.readOnly || el.disabled) return;
    e.preventDefault();
    const pasted = e.clipboardData.getData("text").replace(/[$%\s]/g, "");
    if (!PASTED.test(pasted)) {
      onPasteError?.(PASTE_NUMBER_ERROR);
      return;
    }
    const shown = el.value;
    const head = shown.slice(0, el.selectionStart ?? shown.length) + pasted.replace(/(?:^\+)|,/g, "");
    const tail = shown.slice(el.selectionEnd ?? shown.length);
    accept(sanitizeTypedNumber(head + tail), sanitizeTypedNumber(head).length);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    const el = e.currentTarget;
    if (el.readOnly || el.disabled) return;
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      const sign = e.key === "ArrowUp" ? 1 : -1;
      const current = parseExact(el.value.replace(/,/g, ""));
      const by = BigInt(sign * (current && e.shiftKey ? 10 : 1));
      const sum = sumExact([...(current ? [current] : []), { units: by, scale: 0 }])!;
      const next = toFixedExact(sum, sum.scale);
      accept(next, next.length);
      return;
    }
    // Deleting "through" a comma would only have it come straight back, so step
    // over it first and let the browser delete the digit beyond it.
    const at = el.selectionStart;
    if (at === null || at !== el.selectionEnd) return;
    if (e.key === "Backspace" && el.value[at - 1] === ",") el.setSelectionRange(at - 1, at - 1);
    if (e.key === "Delete" && el.value[at] === ",") el.setSelectionRange(at + 1, at + 1);
  };

  return {
    ref,
    value: text,
    onChange,
    onPaste,
    onKeyDown,
    onBlur: (e: FocusEvent<HTMLInputElement>) => {
      // "-" or "5." goes back to the last committed value.
      setDraft(null);
      onBlur?.(e);
    },
  };
}
