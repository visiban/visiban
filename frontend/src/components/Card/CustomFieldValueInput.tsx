import { flushSync } from "react-dom";
import { focusEnclosingDialog } from "../../utils/focusEnclosingDialog";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { formatDateStr } from "../../utils/date";
import type { FieldDefinitionShape } from "../../types";
import SingleSelectDropdown from "../Common/SingleSelectDropdown";
import { ToggleField } from "../Common/Toggle";
import { CUSTOM_FIELD_VALUE_MAX, URL_ERROR_COPY, isFormattedNumberField, isValidForType, normalizeUrl } from "../../utils/customFieldValue";
import GroupedNumberInput from "../Common/GroupedNumberInput";
import CustomFieldLink from "./CustomFieldLink";
import MultiSelectValueInput from "./MultiSelectValueInput";
import { isImeComposing } from "../../utils/imeComposition";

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
   * an actual save (building the full `custom_field_values` array and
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

  // Re-sync local state if the value changes from outside (e.g. a WS update
  // replaced the whole card) while this input isn't mid-edit. Done during
  // render, not in a useEffect: an effect also runs once after mount, and an
  // edit landing between the mount commit and that effect was overwritten by
  // it (#1319).
  const [syncedValue, setSyncedValue] = useState(value);
  if (value !== syncedValue) {
    setSyncedValue(value);
    setLocal(value ?? "");
    setUrlError(null);
    setPasteError(null);
    setLastCommitted(value ?? "");
  }

  useEffect(() => () => {
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
  }, []);

  // Text and URL inputs (#2036): Escape reverts the edit and moves focus to the
  // enclosing dialog (#2082) through the stack instead of an input-level handler, so the host panel or modal does
  // not also close. Returns false unless one of those inputs has focus, so
  // Escape still reaches the host when nothing is being edited. The default
  // sits above the card panel's close handler (30); a host inside a
  // ModalWrapper must pass `escapePriority` above 40, as for the dropdowns.
  const focusedEditRef = useRef<HTMLInputElement | null>(null);
  const cancelEditRef = useRef<(() => void) | null>(null);
  useEscapeStack(() => {
    const el = focusedEditRef.current;
    if (!el || document.activeElement !== el) return false;
    // flushSync: a URL input commits on blur from its render-time closure, which must see the
    // reverted text or it would save the half-typed value.
    flushSync(() => cancelEditRef.current?.());
    focusEnclosingDialog(el);
  }, escapePriority ?? 44);

  const debouncedCommit = (next: string) => {
    setLocal(next);
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    if (debounceMs === 0) { void onCommit(next); return; }
    debounceTimer.current = setTimeout(() => onCommit(next), debounceMs);
  };

  const dashed = dashedWhenEmpty && !local ? "border-dashed" : "";
  const inputClasses = `${dashed} max-sm:min-h-11 bg-surface border border-line rounded text-fg-secondary focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent ${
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
      if (local === (value ?? "")) { setError(null); return true; }
      if (local.trim() === "") {
        setError(null);
        setLocal("");
        if (lastCommitted !== "") { setLastCommitted(""); void onCommit(""); }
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
      if (result.url !== lastCommitted) { setLastCommitted(result.url); void onCommit(result.url); }
      return true;
    };
    cancelEditRef.current = () => { setLocal(value ?? ""); setError(null); };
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
          onChange={(e) => setLocal(e.target.value)}
          onFocus={(e) => { focusedEditRef.current = e.currentTarget; }}
          onBlur={() => { focusedEditRef.current = null; commitUrl(); }}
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
          {shownError ? (
            <span id={slotId} role="alert" className="text-danger">{shownError}</span>
          ) : (
            showHelper ? <CustomFieldLink value={value!} variant="action" /> : null
          )}
        </p>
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
        />
      </div>
    );
  }

  switch (definition.field_type) {
    case "text":
      cancelEditRef.current = () => {
        if (debounceTimer.current) clearTimeout(debounceTimer.current);
        setLocal(value ?? "");
      };
      return (
        <input
          type="text"
          className={`${inputClasses} w-full`}
          aria-label={definition.name}
          aria-describedby={ariaDescribedBy}
          value={local}
          disabled={disabled}
          autoFocus={autoFocus}
          onChange={(e) => debouncedCommit(e.target.value)}
          onFocus={(e) => { focusedEditRef.current = e.currentTarget; }}
          onBlur={() => { focusedEditRef.current = null; }}
        />
      );

    case "number": {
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
        "aria-describedby": [ariaDescribedBy, pasteError ? pasteErrorId : ""].filter(Boolean).join(" ") || undefined,
        disabled,
        autoFocus,
      };
      const withPasteError = (control: ReactNode) => (
        <div className={fullWidthOnPhone ? "max-sm:w-full" : undefined}>
          {control}
          <p className="text-xs min-h-4 mt-1 text-danger">{pasteError && <span id={pasteErrorId} role="alert">{pasteError}</span>}</p>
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
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1 cursor-pointer rounded focus-within:ring-2 focus-within:ring-primary-emphasis">
            <div className={`${dashed} text-sm border rounded px-2.5 py-1.5 w-full select-none flex items-center justify-between pointer-events-none ${local ? "bg-surface-hover border-line-strong text-fg" : "bg-surface-hover border-line-strong text-fg-secondary"}`}>
              <span>{local ? formatDateStr(local, userDateFormat) : "Select a date"}</span>
              <svg className="w-4 h-4 opacity-70 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="1.5" y="2.5" width="13" height="12" rx="1.5" /><path d="M5 1v3M11 1v3M1.5 6h13" /></svg>
            </div>
            <input
              ref={dateInputRef}
              type="date"
              aria-label={definition.name}
              aria-describedby={ariaDescribedBy}
              value={local}
              disabled={disabled}
              // #3363: saved on blur or Enter, as the card's due date is. Saving on change sent
              // each partial year while the user typed one (0002, 0020, ...).
              onChange={(e) => setLocal(e.target.value)}
              onBlur={(e) => {
                // A half-entered date reads as "" with badInput set: not a request to clear it.
                if (e.currentTarget.validity?.badInput) { setLocal(value ?? ""); return; }
                if (e.currentTarget.value !== (value ?? "")) void onCommit(e.currentTarget.value);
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
              onClick={() => { setLocal(""); void onCommit(""); }}
              className="max-sm:min-h-11 max-sm:min-w-11 text-fg-muted hover:text-danger transition text-xs shrink-0 focus:outline-none focus:ring-2 focus:ring-danger-emphasis rounded"
              title="Clear date"
              aria-label="Clear date"
            >
              ✕
            </button>
          )}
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
          onChange={(v) => { const next = v ?? ""; setLocal(next); void onCommit(next); }}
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
          onChange={(checked) => { const next = checked ? "true" : "false"; setLocal(next); void onCommit(next); }}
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
