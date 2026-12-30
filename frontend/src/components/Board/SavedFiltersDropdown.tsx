import { errorFieldProps } from "../../utils/fieldError";
import HelpLink from "../Common/HelpLink";
import React, { useCallback, useEffect, useRef, useState } from "react";
import AnchoredMenuPanel from "../Common/AnchoredMenuPanel";
import { captureMenuAnchor, type MenuAnchor } from "../../utils/menuAnchor";
import { useDropdownEscape } from "../../hooks/useDropdownEscape";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import type { FilterState } from "./FilterBar";
import { countActiveFilters } from "./FilterBar";
import type { SavedFilter } from "../../types";
import { isImeComposing } from "../../utils/imeComposition";

interface Props {
  boardId: number;
  filters: FilterState;
  savedFilters: SavedFilter[];
  loading: boolean;
  /** Called with the selected SavedFilter; the parent is responsible for hydrating it into FilterState. */
  onLoad: (saved: SavedFilter) => void;
  onSave: (name: string) => Promise<{ error?: string }>;
  onDelete: (filterId: number) => void;
  /**
   * #3202: set while the list must not change (a Preview as… is on). Loading a saved filter still
   * works; "Save current filters…" is disabled with this reason and the delete buttons are not drawn.
   */
  readOnlyReason?: string;
  /** When provided, called with the trigger button element so the parent can focus it programmatically. */
  firstElementRef?: React.RefCallback<HTMLButtonElement>;
  /**
   * When provided, called with the trigger button element so the parent can
   * programmatically click it (e.g. to open the dropdown from the "+ Save current"
   * pill in SavedFilterTabs without duplicating the save-form UI).
   */
  externalTriggerRef?: React.RefCallback<HTMLButtonElement>;
}

/**
 * A dropdown button in the filter bar that exposes three affordances:
 *   1. Load a previously saved filter preset in one click.
 *   2. Save the current filter state under a new name.
 *   3. Delete an existing saved filter.
 *
 * The component is intentionally small and self-contained — it owns only the
 * popover UI; all API state lives in useSavedFilters and is passed via props.
 */
export default function SavedFiltersDropdown({
  filters,
  savedFilters,
  loading,
  onLoad,
  onSave,
  onDelete,
  readOnlyReason,
  firstElementRef,
  externalTriggerRef,
}: Props) {
  const [open, setOpenState] = useState(false);
  // Trigger rect captured at open: the menu is a `fixed` portal so no scroll
  // region can clip it, and it lists user-saved filters (#1482).
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);
  const [saveMode, setSaveMode] = useState(false);
  const [newName, setNewName] = useState("");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const setOpen = useCallback((next: boolean) => {
    setOpenState(next);
    if (!next) setAnchor(null);
  }, []);

  const ref = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useDropdownEscape(open, () => { setOpen(false); setSaveMode(false); }, triggerRef);

  // Priority 27 — above useDropdownEscape (25) so save mode cancels first, keeping
  // the dropdown open. A second Escape then closes the dropdown via priority 25.
  useEscapeStack(() => {
    if (!saveMode) return false;
    setSaveMode(false);
    setSaveError(null);
  }, 27);

  // Close on outside click.
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      const target = e.target as Node;
      // The menu is portaled out of `ref`, so it needs its own check.
      if (panelRef.current?.contains(target)) return;
      if (ref.current && !ref.current.contains(target)) {
        setOpen(false);
        setSaveMode(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open, setOpen]);

  // Portaled out of the trigger's DOM, so Tab from the trigger would skip the
  // menu: move focus in once it is placed and visible (#1482).
  const focusFirst = useCallback(() => {
    panelRef.current?.querySelector<HTMLElement>("button:not([disabled]), input, a[href]")?.focus();
  }, []);

  const dismiss = useCallback(() => { setOpen(false); setSaveMode(false); }, [setOpen]);

  // Focus the name input whenever save mode is entered.
  useEffect(() => {
    if (saveMode && inputRef.current) {
      inputRef.current.focus();
    }
  }, [saveMode]);

  const hasActiveFilters = countActiveFilters(filters) > 0;
  const canSave = hasActiveFilters && !readOnlyReason;

  function handleToggle() {
    if (open) {
      setOpen(false);
      setSaveMode(false);
    } else {
      setSaveMode(false);
      setSaveError(null);
      setNewName("");
      setAnchor(captureMenuAnchor(triggerRef.current));
      setOpen(true);
    }
  }

  async function handleSave() {
    const trimmed = newName.trim();
    if (!trimmed) {
      setSaveError("Filter name is required.");
      return;
    }
    setSaving(true);
    setSaveError(null);
    const result = await onSave(trimmed);
    setSaving(false);
    if (result.error) {
      setSaveError(result.error);
    } else {
      setNewName("");
      setSaveMode(false);
      setOpen(false);
    }
  }

  return (
    <div ref={ref} className="relative shrink-0">
      <button
        ref={(el) => {
          (triggerRef as React.MutableRefObject<HTMLButtonElement | null>).current = el;
          // firstElementRef lets the parent focus the trigger programmatically (filter bar keyboard nav)
          if (firstElementRef && el) firstElementRef(el);
          // externalTriggerRef lets SavedFilterTabs' "+ Save current" open the dropdown via .click()
          if (externalTriggerRef && el) externalTriggerRef(el);
        }}
        onClick={handleToggle}
        title="Saved filters"
        aria-label="Saved filters"
        aria-expanded={open}
        className={`bg-surface border rounded px-2 py-1 text-sm outline-none flex items-center gap-1 transition focus:ring-2 focus:ring-primary-emphasis focus:ring-offset-1 focus:ring-offset-sunken ${
          savedFilters.length > 0
            ? "border-line-strong text-fg-secondary hover:border-line-emphasis"
            : "border-line-strong text-fg-muted hover:border-line-emphasis"
        }`}
      >
        {/* Bookmark icon */}
        <svg className="w-3.5 h-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 2h10v12l-5-3-5 3V2z" />
        </svg>
        <span className="text-xs">Saved</span>
        {savedFilters.length > 0 && (
          <span className="bg-primary-emphasis/20 text-info-on-tint rounded-full px-2 py-0.5 text-xs leading-none">
            {savedFilters.length}
          </span>
        )}
        <svg className="w-3 h-3 text-fg-muted" viewBox="0 0 16 16" fill="currentColor">
          <path d="M4 6l4 4 4-4" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round"/>
        </svg>
      </button>

      {open && anchor && (
        <AnchoredMenuPanel
          anchor={anchor}
          panelRef={panelRef}
          onDismiss={dismiss}
          minWidth={256}
          onPlaced={focusFirst}
          returnFocusRef={triggerRef}
          role="group"
          aria-label="Saved filters"
          className="max-[599px]:[&_button]:min-h-11 max-[599px]:[&_input[type=text]]:min-h-11"
          deps={[saveMode, saveError, loading, savedFilters.length]}
        >
          {/* Save current filter section */}
          {saveMode ? (
            <div className="px-3 py-2">
              <p className="text-xs text-fg-tertiary mb-1.5">Save current filters as:</p>
              <input
                ref={inputRef}
                type="text"
                value={newName}
                onChange={(e) => { setNewName(e.target.value); setSaveError(null); }}
                {...errorFieldProps(saveError, "saved-filter-name-error")}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !isImeComposing(e)) { e.preventDefault(); void handleSave(); }
                  // Escape is handled by useEscapeStack at priority 27 (exits save mode)
                  // followed by priority 25 (closes dropdown) on a second press.
                }}
                placeholder="Filter name…"
                maxLength={100}
                className="w-full bg-surface border border-line rounded px-2 py-1 text-sm text-fg-secondary placeholder-fg-muted focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent"
              />
              {/* Reserve vertical space for error so the panel height is stable */}
              <p id="saved-filter-name-error" role="alert" className="text-xs h-4 mt-1">
                {saveError && <span className="text-danger">{saveError}</span>}
              </p>
              <div className="flex gap-2 mt-1">
                <button
                  onClick={() => void handleSave()}
                  disabled={saving}
                  className="bg-button-primary hover:bg-button-primary-hover text-on-primary px-3 py-1.5 text-sm font-medium rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis disabled:opacity-40 transition"
                >
                  {saving ? "Saving…" : "Save"}
                </button>
                <button
                  onClick={() => { setSaveMode(false); setSaveError(null); }}
                  className="text-fg-secondary hover:text-fg hover:bg-surface-hover px-3 py-1.5 text-sm rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis transition"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div>
              <button
                onClick={() => { if (canSave) { setSaveMode(true); setSaveError(null); setNewName(""); } }}
                disabled={!canSave}
                className={`w-full text-left px-3 py-1.5 text-sm transition flex items-center gap-2 ${
                  canSave
                    ? "text-fg-secondary hover:bg-surface-hover hover:text-fg focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:ring-inset"
                    : "text-fg-faint cursor-not-allowed"
                }`}
                title={readOnlyReason ?? (hasActiveFilters ? undefined : "Set at least one filter to save it")}
              >
                <svg className="w-3.5 h-3.5 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M8 3v10M3 8l5-5 5 5" />
                </svg>
                Save current filters…
              </button>

              {savedFilters.length > 0 && (
                <div role="separator" className="mx-4 my-0.5">
                  <div className="h-px bg-sunken" />
                  <div className="h-px bg-surface-active/50" />
                </div>
              )}
            </div>
          )}

          {/* Saved filter list */}
          {!saveMode && (
            <>
              {loading && (
                <p className="px-3 py-2 text-xs text-fg-muted italic">Loading…</p>
              )}
              {!loading && savedFilters.length === 0 && (
                <p className="px-3 py-2 text-xs text-fg-muted italic">No saved filters yet.</p>
              )}
              {!loading && savedFilters.map((f, i) => (
                <div key={f.id}>
                  {i > 0 && (
                    <div role="separator" className="mx-4">
                      <div className="h-px bg-sunken" />
                      <div className="h-px bg-surface-active/50" />
                    </div>
                  )}
                  <div className="flex items-center group px-1">
                    <button
                      onClick={() => { onLoad(f); setOpen(false); setSaveMode(false); }}
                      className="flex-1 text-left px-2 py-1.5 text-sm text-fg-secondary hover:text-fg hover:bg-surface-hover rounded transition min-w-0 break-words focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:ring-inset"
                      title={f.name}
                    >
                      {f.name}
                    </button>
                    {!readOnlyReason && <button type="button"
                      onClick={(e) => { e.stopPropagation(); onDelete(f.id); }}
                      aria-label={`Delete saved filter "${f.name}"`}
                      className="opacity-0 group-hover:opacity-100 focus:opacity-100 [@media(hover:none)]:opacity-100 p-1 text-fg-muted hover:text-danger rounded transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
                    >
                      <svg className="w-3 h-3" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
                        <path d="M3 3l10 10M13 3L3 13" />
                      </svg>
                    </button>}
                  </div>
                </div>
              ))}
            </>
          )}
          <div className="px-3 py-1.5 border-t border-line text-xs">
            <HelpLink topic="saved-filters" variant="text" />
          </div>
        </AnchoredMenuPanel>
      )}
    </div>
  );
}
