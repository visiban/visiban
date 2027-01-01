import { flushSync } from "react-dom";
import { focusEnclosingDialog } from "../../utils/focusEnclosingDialog";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { formatDateStr, isPlausibleDateInput, onPageHide } from "../../utils/date";
import type { FieldDefinitionShape } from "../../types";
import SingleSelectDropdown from "../Common/SingleSelectDropdown";
import { ToggleField } from "../Common/Toggle";
import { CUSTOM_FIELD_VALUE_MAX, URL_ERROR_COPY, isFormattedNumberField, isValidForType, normalizeUrl, sameStoredValue } from "../../utils/customFieldValue";
import GroupedNumberInput from "../Common/GroupedNumberInput";
import CustomFieldLink from "./CustomFieldLink";
import MultiSelectValueInput from "./MultiSelectValueInput";
import PersonValueInput from "./PersonValueInput";
import { isImeComposing } from "../../utils/imeComposition";
import { buttonClasses } from "../Page/buttonClasses";

interface Props {
  definition: FieldDefinitionShape;
  value: string | undefined;
  /**
   * "" clears. The component owns its own commit timing per type — text and
   * number debounce 600ms (mirrors `CardDetail`'s Weight field), date
   * commits on blur / Enter (#3363, like the card's due date), dropdown /
   * checkbox commit immediately (mirrors the priority / label
   * pattern), url commits only on blur / Enter and only a valid address
   * (#1390) — so every call site gets consistent behavior without
   * reimplementing a timer. The caller is responsible for turning this into
   * an actual save (sending only this field's `custom_field_values` entry,
   * calling the API), and for wrapping that in whatever autosave/optimistic
   * pattern its surface uses.
   */
  onCommit: (value: string) => void | Promise<void>;
  disabled?: boolean;
  /** Draw a dashed border while the value is empty (#2570 field set blocks). */
  dashedWhenEmpty?: boolean;
  /** `sm` = quick-edit popover chrome (card face). `md` = card-detail / Fields-tab. */
  size?: "sm" | "md";
  autoFocus?: boolean;
  /**
   * Debounce for the text and number types, in ms. Defaults to 600, matching
   * the autosave surfaces this was written for. A surface that commits behind
   * an explicit Save button must pass `0` (#1140): with a debounce, clicking
   * Save within the window silently drops the last keystrokes, because the
   * timer never fires before the form is read.
   */
  debounceMs?: number;
  /**
   * Forwarded to the dropdown type's `SingleSelectDropdown` (#1140) and the
   * multi-select menu (#1391). Pass a value above 40 when this input is
   * rendered inside a `ModalWrapper`, or Escape closes the modal instead of
   * the open menu. Unset, the multi-select menu uses 39 (inside `CardDetail`).
   */
  escapePriority?: number;
  /**
   * URL type only (#1390): inline copy for a save the server refused, mapped
   * by the caller (`urlErrorFromServer`). Shown in the same reserved slot as
   * the client-side error, and only while the input still holds the value
   * that was rejected — editing or Escape hides it.
   */
  serverError?: string | null;
  /**
   * URL type only (#1390): called from the blur / Enter / Escape handlers with
   * whether the input now holds text that failed validation (and so was *not*
   * committed). A Save-button surface (EditSwimlaneModal) needs this: clicking
   * Save blurs the input first, the invalid text is refused, and without this
   * signal the form would save without it and close as if nothing was wrong.
   * Called synchronously in the event handler, not from an effect, so the
   * Save click that caused the blur already sees it.
   */
  onInvalidChange?: (invalid: boolean) => void;
  /**
   * The user's `date_format` preference (#1993). Only changes the visible text
   * of a date field; the stored value and the native input stay ISO.
   */
  userDateFormat?: string;
  /**
   * Id of text that describes the field on this surface (#2571: the entry requirement's hint in
   * EntryResolveDialog), set as the editor's `aria-describedby`. A URL error is described first.
   */
  ariaDescribedBy?: string;
  /** Number type only: fill the row below `sm`, where a sheet stacks its fields full width (#2571). */
  fullWidthOnPhone?: boolean;
}

const DEBOUNCE_MS = 600;

export default function CustomFieldValueInput({ definition, value, onCommit, disabled, size = "md", autoFocus, debounceMs = DEBOUNCE_MS, escapePriority, serverError, onInvalidChange, userDateFormat = "MM/DD/YYYY", dashedWhenEmpty = false, ariaDescribedBy, fullWidthOnPhone = false }: Props) {
  const [local, setLocal] = useState(value ?? "");
  // URL type (#1390): client-side validation error, and the last value handed
  // to onCommit — so a blur right after an Enter does not save twice, and a
  // server error is shown only against the value it was about.
  const [urlError, setUrlError] = useState<string | null>(null);
  const [pasteError, setPasteError] = useState<string | null>(null);
  const pasteErrorId = useId();
  const [lastCommitted, setLastCommitted] = useState(value ?? "");
  const slotId = useId();
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dateInputRef = useRef<HTMLInputElement>(null);
  // Saves an unsent edit when the field goes away without a blur (see `unsentEdit`); renewed by each render.
  const flushRef = useRef<() => void>(() => {});

  // Values handed to onCommit whose echo (`value` coming back as that value) has not arrived yet.
  const [sent, setSent] = useState<string[]>([]);
  // #3445: `value` changed elsewhere while the input held an unsaved draft.
  const [conflict, setConflict] = useState(false);
  // True from an edit to its save, or to Escape. Tells "put back by hand" from "shows the saved value again".
  const editedRef = useRef(false);
  const inputId = useId();

  // Re-sync local state if the value changes from outside (e.g. a WS update
  // replaced the whole card). Done during render, not in a useEffect: an
  // effect also runs once after mount, and an edit landing between the mount
  // commit and that effect was overwritten by it (#1319).
  //
  // #3445: an unsaved draft (typed text not yet sent, or typed since the last
  // send) is never replaced. The echo of one of our own sends is recognized by
  // its value and leaves the draft alone; anyone else's change keeps the draft,
  // stops its pending save, and says so ("changed elsewhere", as the title and
  // next action do, #3361). With no draft the new value is simply shown.
  //
  // Values are compared as the server stores them, not as typed: it strips the
  // space around every type and stores a number typed with `_` without it ("1_000" as "1000";
  // `sameStoredValue` matches other written forms too, defensively). An
  // exact match took the echo of "hello " (stored "hello") for someone else's
  // change while "hello w" was being typed, and cancelled its save.
  const same = (a: string, b: string) => sameStoredValue(definition.field_type, a, b);
  const [syncedValue, setSyncedValue] = useState(value);
  const savedRef = useRef(value ?? "");
  savedRef.current = value ?? "";
  if (value !== syncedValue) {
    const next = value ?? "";
    const hasDraft = !same(local, syncedValue ?? "") && local !== sent[sent.length - 1];
    // A change arriving while one of our saves is unanswered is that save's echo only if it matches.
    const own = sent.findIndex((s) => same(s, next));
    setSyncedValue(value);
    setPasteError(null);
    setLastCommitted(next);
    setSent(own !== -1 ? sent.slice(own + 1) : []);
    if (hasDraft && !same(local, next)) {
      if (own === -1) {
        // Their value must not be overwritten by the timer of a draft typed before it arrived.
        if (debounceTimer.current) clearTimeout(debounceTimer.current);
        debounceTimer.current = null;
        setConflict(true);
      }
    } else {
      // Our own value back in the server's form ("hello " as "hello") leaves the text being typed alone.
      // The echo of an older send is not shown: we sent "a" then "ab", and the field holds "ab" (no
      // draft, it is the newest send), so showing "a" would wind it back and the next keystroke would
      // save "ac". Only someone else's value, or the echo of our newest send, is shown.
      if (!same(local, next) && (own === -1 || own === sent.length - 1)) setLocal(next);
      setUrlError(null);
      setConflict(false);
    }
  }
  const changedElsewhere = conflict && !same(local, value ?? "");
  // Taking theirs (typing it, or Use theirs) ends the conflict, so a later edit is not flagged.
  if (conflict && !changedElsewhere) setConflict(false);

  /** Hands `next` to onCommit, remembering it so its echo is not taken for a change elsewhere. */
  const send = (next: string) => {
    // Until the next render the flush below still sees the edit as unsent: a blur and the close can share one
    // batch, and visibilitychange and pagehide can both fire before a render.
    flushRef.current = () => {};
    editedRef.current = false;
    setSent((prev) => [...prev.slice(-9), next]);
    setConflict(false);
    return onCommit(next);
  };

  /**
   * Date and URL: the saved value, put back by hand while another one is on its way (#3509). It has to be sent too,
   * or the other one stays.
   */
  const putBack = () => editedRef.current && sent.length > 0 && !same(local, sent[sent.length - 1]);

  /** Drops the draft for the value saved elsewhere (#3445), and returns focus to the field. */
  const useTheirs = () => {
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    debounceTimer.current = null;
    setLocal(value ?? "");
    setUrlError(null);
    setConflict(false);
    document.getElementById(inputId)?.focus();
  };

  /**
   * True when focus moves to this field's own Use theirs button (or back to the field): no save then.
   * A date's Clear button counts too: it sits between the input and Use theirs, so a keyboard user
   * on their way to Use theirs would otherwise save their own date by passing it.
   */
  const stayingInField = (e: React.FocusEvent) => {
    const next = e.relatedTarget as HTMLElement | null;
    return !!next && (next.id === inputId || next.dataset.customFieldTheirs === inputId || next.dataset.customFieldClear === inputId);
  };

  /** Text and number in conflict: the draft is saved only on leaving the field or Enter (#3445). */
  const saveConflictedDraft = (e?: React.FocusEvent) => {
    if (!changedElsewhere || (e && stayingInField(e))) return;
    void send(local);
  };

  const formatShown = (raw: string) => (definition.field_type === "date" && raw ? formatDateStr(raw, userDateFormat) : raw);
  // The status region mounts as soon as the field holds a draft, before any notice fills it (a region
  // that mounts with its text is not reliably read), and not at all otherwise, so a field nobody is
  // editing adds no empty status to the dialog around it.
  const renderChangedElsewhere = (onLeave?: (e: React.FocusEvent) => void) => same(local, value ?? "") ? null : (
    <>
      <p role="status" className={changedElsewhere ? "mt-1 break-words text-xs text-warning-on-tint" : "sr-only"}>
        {changedElsewhere ? `${value ? `Changed elsewhere to "${formatShown(value)}".` : "Cleared elsewhere."} Saving replaces it.` : ""}
      </p>
      {changedElsewhere && (
        <button
          type="button"
          data-custom-field-theirs={inputId}
          onMouseDown={(e) => e.preventDefault()}
          onClick={useTheirs}
          onBlur={(e) => onLeave?.(e)}
          className={buttonClasses("quiet")}
        >
          Use theirs
        </button>
      )}
    </>
  );

  // The last date input this field rendered, kept past unmount (React clears `dateInputRef` first).
  const dateElRef = useRef<HTMLInputElement | null>(null);
  /**
   * Date (#3363): saves the picked date on leaving the field. A half-entered date reads as "" with
   * badInput set: not a request to clear it, so the shown value goes back to the saved one.
   */
  const commitDateDraft = () => {
    if (dateElRef.current?.validity?.badInput) { setLocal(value ?? ""); setConflict(false); editedRef.current = false; return; }
    if (local !== (value ?? "") || putBack()) void send(local);
  };
  /**
   * The edit to save when the field goes away without a blur (the sheet closing for a route, card or board
   * switch; the page hidden or unloaded, where unmount effects do not run), or null (#3363, #3478). Never a
   * draft held against a change elsewhere, which only leaving the field says to save, nor one already sent or
   * unchanged, nor a value the server would refuse.
   */
  const unsentEdit = (): string | null => {
    if (disabled || changedElsewhere) return null;
    if (definition.field_type === "date") {
      // Only a whole date: a year still being typed ("0002-12-31") is dropped (#3363).
      if (dateElRef.current?.validity?.badInput || !isPlausibleDateInput(local)) return null;
      return (same(local, value ?? "") && !putBack()) || local === sent[sent.length - 1] ? null : local;
    }
    // Behind an explicit Save button text and numbers reach the form on every keystroke, and a URL left
    // unfinished by Cancel must stay unsaved.
    if (debounceMs === 0) return null;
    if (definition.field_type === "url") {
      if (local === (value ?? "") && !putBack()) return null;
      const url = local.trim() === "" ? "" : normalizeUrl(local);
      const next = typeof url === "string" ? url : url.ok ? url.url : null;
      return next === lastCommitted ? null : next;
    }
    // Text, number and the replacement for a stored value that no longer parses: a debounced save still waiting.
    if (!debounceTimer.current || !isValidForType(definition, local)) return null;
    return same(local, sent.length > 0 ? sent[sent.length - 1] : value ?? "") ? null : local;
  };
  flushRef.current = () => {
    const next = unsentEdit();
    if (next === null) return;
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    debounceTimer.current = null;
    // As on blur: the field shows the address as saved.
    if (definition.field_type === "url") { setLocal(next); setLastCommitted(next); }
    void send(next);
  };
  useEffect(() => {
    const stop = onPageHide(() => flushRef.current());
    return () => {
      stop();
      flushRef.current();
      if (debounceTimer.current) clearTimeout(debounceTimer.current);
    };
  }, []);

  // Text, number, date and URL inputs (#2036): Escape reverts the edit and moves focus to the
  // enclosing dialog (#2082) through the stack instead of an input-level handler, so the host panel or modal does
  // not also close. Returns false unless one of those inputs has focus, so
  // Escape still reaches the host when nothing is being edited. The default
  // sits above the card panel's close handler (30); a host inside a
  // ModalWrapper must pass `escapePriority` above 40, as for the dropdowns.
  const focusedEditRef = useRef<HTMLInputElement | null>(null);
  const cancelEditRef = useRef<(() => void) | null>(null);
  useEscapeStack(() => {
    // Escape from this field's Use theirs button (#3445) works as from the field (#3361).
    const active = document.activeElement as HTMLElement | null;
    const onTheirs = active?.dataset?.customFieldTheirs === inputId;
    const el = onTheirs ? active : focusedEditRef.current;
    if (!el || document.activeElement !== el) return false;
    // flushSync: a URL input commits on blur from its render-time closure, which must see the
    // reverted text or it would save the half-typed value.
    flushSync(() => cancelEditRef.current?.());
    focusEnclosingDialog(el);
  }, escapePriority ?? 44);

  /** Escape in a field saved on a debounce: drops the edit and its pending save, which closing would flush (#3478). */
  const cancelTypedEdit = () => {
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    debounceTimer.current = null;
    setLocal(value ?? "");
    setConflict(false);
  };

  // Number and mismatched values: behind an explicit Save button the form already holds every keystroke, so there is
  // nothing here to drop, and Escape goes straight to the host.
  const holdEscape = (el: HTMLInputElement) => { if (debounceMs > 0) focusedEditRef.current = el; };

  const debouncedCommit = (next: string) => {
    setLocal(next);
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    debounceTimer.current = null;
    // #3445: while their value is shown in the notice, typing does not save over it on a timer.
    if (conflict && next !== (value ?? "")) return;
    if (debounceMs === 0) { void send(next); return; }
    debounceTimer.current = setTimeout(() => { debounceTimer.current = null; void send(next); }, debounceMs);
  };

  const dashed = dashedWhenEmpty && !local ? "border-dashed" : "";
  const inputClasses = `${dashed} max-sm:min-h-11 bg-surface border border-line rounded text-fg-secondary focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent placeholder-fg-muted ${
    size === "sm" ? "px-2 py-1 text-xs" : "px-3 py-1.5 text-sm"
  }`;

  // #1390: the URL editor, shared by the normal path and the legacy
  // type-mismatch fallback below so both commit on blur / Enter only — never
  // per keystroke, and never debounced, whatever `debounceMs` says. A
  // half-typed address is not a value worth a round trip, and an invalid one
  // must not be saved at all. Clicking a Save button blurs the input first, so
  // Save-button surfaces (EditSwimlaneModal) still receive the final value —
  // or, for invalid text, an `onInvalidChange(true)` so they can refuse to save.
  const renderUrlEditor = () => {
    const setError = (error: string | null) => {
      setUrlError(error);
      onInvalidChange?.(error !== null);
    };
    const commitUrl = (): boolean => {
      // Untouched (including an untouched legacy value): nothing to save, and
      // no error for a value the user has not edited yet.
      if (local === (value ?? "") && !putBack()) { setError(null); return true; }
      if (local.trim() === "") {
        setError(null);
        setLocal("");
        if (lastCommitted !== "") { setLastCommitted(""); void send(""); }
        return true;
      }
      const result = normalizeUrl(local);
      if (!result.ok) {
        // Keep the typed text visible with the error; the saved value is untouched.
        setError(URL_ERROR_COPY[result.error]);
        return false;
      }
      setError(null);
      setLocal(result.url);
      if (result.url !== lastCommitted) { setLastCommitted(result.url); void send(result.url); }
      return true;
    };
    cancelEditRef.current = () => { setLocal(value ?? ""); setError(null); setConflict(false); editedRef.current = false; };
    const shownError = urlError ?? (serverError && local === lastCommitted ? serverError : null);
    // The invalid state keeps a danger indicator while focused: the base
    // classes' focus:border-transparent + primary ring would otherwise hide it
    // exactly while the user is fixing the value.
    const urlInputClasses = [
      "max-sm:min-h-11 bg-surface border rounded text-fg-secondary focus:outline-none focus:ring-2 w-full placeholder-fg-muted",
      shownError ? "border-danger focus:ring-danger-emphasis" : "border-line focus:ring-primary-emphasis focus:border-transparent",
      size === "sm" ? "px-2 py-1 text-xs" : "px-3 py-1.5 text-sm",
    ].join(" ");
    // The helper links the *saved* value, so it is hidden while the input
    // holds unsaved text — it would otherwise open something other than what
    // the user sees.
    const showHelper = !shownError && !disabled && !!value && local === value;
    return (
      <div>
        <input
          id={inputId}
          type="url"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          placeholder="https://example.com"
          maxLength={CUSTOM_FIELD_VALUE_MAX}
          className={urlInputClasses}
          value={local}
          disabled={disabled}
          autoFocus={autoFocus}
          aria-label={definition.name}
          aria-invalid={shownError ? true : undefined}
          // Only the error describes the input; the Open link helper is a
          // separate control, not a description of this field.
          aria-describedby={[shownError ? slotId : null, ariaDescribedBy].filter(Boolean).join(" ") || undefined}
          onChange={(e) => { setLocal(e.target.value); editedRef.current = true; }}
          onFocus={(e) => { focusedEditRef.current = e.currentTarget; }}
          onBlur={(e) => { focusedEditRef.current = null; if (!stayingInField(e)) commitUrl(); }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !isImeComposing(e)) {
              // An invalid value must not submit an enclosing form either —
              // the form would save the *previous* value without saying so.
              if (!commitUrl()) e.preventDefault();
            }
            // Escape is handled by the useEscapeStack registration above (#2036).
          }}
        />
        {/* Reserved slot (frontend/CLAUDE.md § Inline status messages):
            always rendered, so the row never jumps; it holds the error when
            there is one and otherwise the `Open link ↗` helper for the saved
            value. min-h-4 because the scheme error can wrap. */}
        <p className="text-xs min-h-4 mt-1">
          <span id={slotId} role="alert" className={shownError ? "text-danger" : "sr-only"}>{shownError}</span>
          {!shownError && showHelper ? <CustomFieldLink value={value!} variant="action" /> : null}
        </p>
        {renderChangedElsewhere(() => commitUrl())}
      </div>
    );
  };

  // #1391: multi-select owns its commit timing (once, on menu close) and its
  // own defensive parse — an unparseable stored value reads as no entries
  // rather than going through the per-keystroke text fallback below, which
  // would send free text the server refuses.
  if (definition.field_type === "multi_select") {
    return (
      <MultiSelectValueInput
        definition={definition}
        value={value}
        onCommit={onCommit}
        disabled={disabled}
        escapePriority={escapePriority}
      />
    );
  }

  // #1392: the picker shows any stored value that is not a board person as "Former member", so it
  // comes before the type-mismatch fallback and never shows the raw value.
  if (definition.field_type === "person") {
    return (
      <PersonValueInput
        definition={definition}
        value={value}
        onCommit={onCommit}
        disabled={disabled}
        escapePriority={escapePriority}
        ariaDescribedBy={ariaDescribedBy}
        dashedWhenEmpty={dashedWhenEmpty}
      />
    );
  }

  // §5(b) defensive-rendering contract: a stored value that doesn't parse for
  // the field's *current* type (e.g. after a retype — #1121) must never be
  // fed into a typed control. A broken date string silently clears a native
  // <input type=date>, which would be a silent data-loss risk on next save.
  if (value !== undefined && value !== "" && !isValidForType(definition, value)) {
    if (definition.field_type === "url") {
      // A legacy URL value (e.g. a stored `javascript:`) is fixed through the
      // same blur/Enter editor and error slot as a normal one — the plain
      // fallback below saves on every keystroke, which would 400 repeatedly.
      return (
        <div>
          <p className="text-xs text-warning h-4 mb-1">Stored value doesn't match this field's current type. Edit to replace it.</p>
          {renderUrlEditor()}
        </div>
      );
    }
    cancelEditRef.current = () => {
      cancelTypedEdit();
      // Uncontrolled: it starts empty, never showing the stored value.
      if (focusedEditRef.current) focusedEditRef.current.value = "";
    };
    return (
      <div>
        <p className="text-xs text-warning h-4 mb-1">Stored value doesn't match this field's current type. Edit to replace it.</p>
        <input
          type="text"
          className={`${inputClasses} w-full`}
          placeholder="Enter a new value"
          disabled={disabled}
          autoFocus={autoFocus}
          onChange={(e) => debouncedCommit(e.target.value)}
          onFocus={(e) => holdEscape(e.currentTarget)}
          onBlur={() => { focusedEditRef.current = null; }}
        />
      </div>
    );
  }

  switch (definition.field_type) {
    case "text":
      cancelEditRef.current = cancelTypedEdit;
      return (
        <div>
          <input
            id={inputId}
            type="text"
            className={`${inputClasses} w-full`}
            aria-label={definition.name}
            aria-describedby={ariaDescribedBy}
            value={local}
            disabled={disabled}
            autoFocus={autoFocus}
            onChange={(e) => debouncedCommit(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !isImeComposing(e)) saveConflictedDraft(); }}
            onFocus={(e) => { focusedEditRef.current = e.currentTarget; }}
            onBlur={(e) => { focusedEditRef.current = null; saveConflictedDraft(e); }}
          />
          {renderChangedElsewhere(saveConflictedDraft)}
        </div>
      );

    case "number": {
      // Escape from Use theirs takes theirs, as it does from a text field (#3361).
      cancelEditRef.current = cancelTypedEdit;
      // #1391: a prefix/suffix renders as a non-editable adornment beside the
      // raw numeric input — the value typed and stored is still the plain
      // number. Without either, the input renders exactly as before.
      const prefix = definition.number_prefix ?? "";
      const suffix = definition.number_suffix ?? "";
      // #3018: a text box with live separators; only the plain string reaches
      // the debounce. The slot below is reserved for a refused paste.
      const numberProps = {
        grouped: isFormattedNumberField(definition),
        value: local,
        onValueChange: debouncedCommit,
        onPasteError: setPasteError,
        id: inputId,
        onFocus: (e: React.FocusEvent<HTMLInputElement>) => holdEscape(e.currentTarget),
        onBlur: (e: React.FocusEvent<HTMLInputElement>) => { focusedEditRef.current = null; saveConflictedDraft(e); },
        onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => { if (e.key === "Enter") saveConflictedDraft(); },
        "aria-describedby": [ariaDescribedBy, pasteError ? pasteErrorId : ""].filter(Boolean).join(" ") || undefined,
        disabled,
        autoFocus,
      };
      const withPasteError = (control: ReactNode) => (
        <div className={fullWidthOnPhone ? "max-sm:w-full" : undefined}>
          {control}
          <p className="text-xs min-h-4 mt-1 text-danger"><span className={pasteError ? undefined : "sr-only"} id={pasteErrorId} role="alert">{pasteError}</span></p>
          {renderChangedElsewhere(saveConflictedDraft)}
        </div>
      );
      if (prefix !== "" || suffix !== "") {
        const unit = [prefix, suffix].map((a) => a.trim()).filter(Boolean).join(" ");
        const adornment = `shrink-0 select-none whitespace-pre text-fg-muted ${size === "sm" ? "text-xs" : "text-sm"}`;
        return withPasteError(
          // Not fixed-width: the wrapper grows with the adornments (up to 10
          // characters each) so they never squeeze the number itself, which
          // keeps the plain input's width with a 4rem floor.
          <div className={`${dashed} inline-flex w-auto min-w-28 max-w-full ${fullWidthOnPhone ? "max-sm:flex max-sm:w-full" : ""} items-center bg-surface border ${pasteError ? "border-danger focus-within:ring-danger-emphasis" : "border-line focus-within:ring-primary-emphasis"} rounded focus-within:ring-2 focus-within:border-transparent`}>
            {prefix !== "" && <span className={`${adornment} ${size === "sm" ? "pl-1.5" : "pl-2"}`} aria-hidden="true">{prefix}</span>}
            <GroupedNumberInput
              {...numberProps}
              aria-label={unit ? `${definition.name} (${unit})` : definition.name}
              className={`bg-transparent text-fg-secondary focus:outline-none min-w-[4rem] flex-1 ${size === "sm" ? "w-20" : "w-32"} ${fullWidthOnPhone ? "max-sm:w-full" : ""} ${
                size === "sm" ? "py-1 text-xs" : "py-1.5 text-sm"
              } ${prefix !== "" ? "pl-1" : size === "sm" ? "pl-2" : "pl-3"} ${suffix !== "" ? "pr-1" : size === "sm" ? "pr-2" : "pr-3"}`}
            />
            {suffix !== "" && <span className={`${adornment} ${size === "sm" ? "pr-1.5" : "pr-2"}`} aria-hidden="true">{suffix}</span>}
          </div>
        );
      }
      return withPasteError(
        <GroupedNumberInput
          {...numberProps}
          className={`${inputClasses} ${pasteError ? "focus:ring-danger-emphasis" : ""} ${size === "sm" ? "w-20" : "w-32"}${fullWidthOnPhone ? " max-sm:w-full" : ""}`}
          aria-label={definition.name}
        />
      );
    }

    case "date": {
      // Escape in the field puts the saved date back (#2036), as in text and URL fields; the blur
      // that follows then has nothing to save.
      cancelEditRef.current = () => { setLocal(value ?? ""); setConflict(false); editedRef.current = false; };
      // Exact parity with CardDetail's due-date pattern: a transparent native
      // <input type=date> sits over a styled display div so the user always
      // sees their configured date format rather than the browser's locale
      // default. showPicker() opens the calendar on click; Safari falls back
      // to .focus().
      const openPicker = () => {
        const el = dateInputRef.current;
        if (!el || disabled) return;
        if (typeof (el as HTMLInputElement & { showPicker?: () => void }).showPicker === "function") {
          try {
            (el as HTMLInputElement & { showPicker: () => void }).showPicker();
            return;
          } catch {
            /* ignore */
          }
        }
        el.focus();
      };
      return (
        <div>
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1 cursor-pointer rounded focus-within:ring-2 focus-within:ring-primary-emphasis">
            <div className={`${dashed} max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 text-sm border rounded px-2.5 py-1.5 w-full select-none flex items-center justify-between pointer-events-none ${local ? "bg-surface-hover border-line-strong text-fg" : "bg-surface-hover border-line-strong text-fg-secondary"}`}>
              <span>{local ? formatDateStr(local, userDateFormat) : "Select a date"}</span>
              <svg className="w-4 h-4 opacity-70 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="1.5" y="2.5" width="13" height="12" rx="1.5" /><path d="M5 1v3M11 1v3M1.5 6h13" /></svg>
            </div>
            <input
              ref={dateInputRef}
              id={inputId}
              type="date"
              aria-label={definition.name}
              aria-describedby={ariaDescribedBy}
              value={local}
              disabled={disabled}
              // #3363: saved on blur or Enter, as the card's due date is. Saving on change sent
              // each partial year while the user typed one (0002, 0020, ...).
              onChange={(e) => { dateElRef.current = e.currentTarget; setLocal(e.target.value); editedRef.current = true; }}
              onFocus={(e) => { dateElRef.current = e.currentTarget; focusedEditRef.current = e.currentTarget; }}
              onBlur={(e) => {
                focusedEditRef.current = null;
                if (!stayingInField(e)) commitDateDraft();
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  e.currentTarget.blur();
                }
              }}
              onClick={openPicker}
              className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
            />
          </div>
          {local && !disabled && (
            <button type="button"
              data-custom-field-clear={inputId}
              onClick={() => { setLocal(""); void send(""); }}
              // Leaving the field from Clear saves the picked date, as leaving the input does.
              onBlur={(e) => { if (!stayingInField(e)) commitDateDraft(); }}
              className="max-sm:min-h-11 max-sm:min-w-11 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 text-fg-muted hover:text-danger transition text-xs shrink-0 focus:outline-none focus:ring-2 focus:ring-danger-emphasis rounded"
              title="Clear date"
              aria-label="Clear date"
            >
              ✕
            </button>
          )}
        </div>
        {renderChangedElsewhere((e) => { if (!stayingInField(e)) commitDateDraft(); })}
        </div>
      );
    }

    case "dropdown": {
      // §5(a): a stored value no longer in the field's current choice set
      // still displays as selected — inject it as a synthetic leading
      // option rather than erroring or silently clearing the selection.
      const stale = value && value !== "" && !definition.choices.includes(value);
      const options = [
        ...(stale ? [{ value: value!, label: `${value} (no longer a valid choice)` }] : []),
        ...definition.choices.map((c) => ({ value: c, label: c })),
      ];
      return (
        <SingleSelectDropdown
          label="— No value —"
          options={options}
          selected={local || null}
          onChange={(v) => {
            const next = v ?? "";
            setLocal(next);
            // A host that hands its save back gets the saved choice shown again when it is refused (#1103): the
            // card is not in the class the trigger would otherwise still name. A newer pick is left alone.
            void Promise.resolve(send(next)).catch(() => setLocal((cur) => (cur === next ? savedRef.current : cur)));
          }}
          className={size === "md" ? `w-full justify-between ${dashed}` : dashed || undefined}
          escapePriority={escapePriority}
          ariaLabel={definition.name}
          ariaDescribedBy={ariaDescribedBy}
          // #1478: the menu must escape scroll-clipping ancestors (the Edit
          // Swimlane modal's field list is `overflow-y-auto`).
          portalMenu
        />
      );
    }

    case "url":
      return renderUrlEditor();

    case "checkbox":
      // Per-type layout exception (ux-design spec §6): ToggleField renders
      // its own label + description, so the caller (CustomFieldEditRow) must
      // skip its own name/help_text paragraph for this type to avoid
      // duplicating the field name.
      return (
        <ToggleField
          checked={local === "true"}
          onChange={(checked) => { const next = checked ? "true" : "false"; setLocal(next); void send(next); }}
          label={definition.name}
          description={definition.help_text || undefined}
          aria-describedby={ariaDescribedBy}
          disabled={disabled}
          labelSize={size === "sm" ? "xs" : "sm"}
        />
      );

    default:
      return null;
  }
}
