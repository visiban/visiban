import { useLayoutEffect, useRef, useState } from "react";
import type { SavedFilter } from "../../types";
import { fitCount } from "../../utils/chipOverflow";
import ActiveMark from "../Common/ActiveMark";

interface Props {
  savedFilters: SavedFilter[];
  /** id of currently-applied saved filter preset, or null when no preset is active */
  activeFilterId: number | null;
  onLoad: (saved: SavedFilter) => void;
  /** Called when the user clicks the "All" pill — parent should clear all filter dimensions */
  onClearAll: () => void;
  /** Called when the user clicks "+ Save current" — parent opens the save flow */
  onSaveCurrentClick: () => void;
  /** true when any filter dimension is non-empty (determines pill highlight and save affordance) */
  hasActiveFilters: boolean;
  /** #2744 — "+N more": open the Filters panel on the first preset the row has no room for. */
  onShowMore?: (firstHiddenId: number, from: HTMLElement) => void;
}

/** The gap between pills and the room the "+N more" button takes, in px. */
const GAP_PX = 4;
const MORE_PX = 80;

const focusClass = "focus:outline-none focus:ring-2 focus:ring-primary-emphasis";
const activeClass = `inline-flex items-center gap-1 bg-primary text-on-primary font-medium px-2.5 py-1 rounded ${focusClass}`;
const inactiveClass = `inline-flex items-center gap-1 text-fg-tertiary hover:text-fg px-[1.125rem] py-1 rounded hover:bg-surface-hover transition ${focusClass}`;

/** The presets the one line shows: `count` of them in their own order, always including the applied one. */
function visiblePresets(presets: SavedFilter[], count: number, activeId: number | null): SavedFilter[] {
  const active = presets.find((f) => f.id === activeId);
  if (!active) return presets.slice(0, count);
  const others = new Set(presets.filter((f) => f !== active).slice(0, Math.max(0, count - 1)));
  return presets.filter((f) => f === active || others.has(f));
}

/**
 * A compact row of tab pills that gives one-click access to saved filter presets,
 * living above the filter chip row. It is one line: presets that do not fit move into the Filters panel's
 * Saved row, behind "+N more" (#2744). The SavedFiltersDropdown remains the canonical
 * affordance for save/delete operations; this component is purely a quick-load
 * complement.
 *
 * Only rendered when savedFilters.length > 0 — the parent may guard on that
 * condition, but this component also returns null when the list is empty so it is
 * safe to render unconditionally.
 */
export default function SavedFilterTabs({
  savedFilters,
  activeFilterId,
  onLoad,
  onClearAll,
  onSaveCurrentClick,
  hasActiveFilters,
  onShowMore,
}: Props) {
  const listRef = useRef<HTMLDivElement>(null);
  const keys = savedFilters.map((f) => `${f.id}:${f.name}`).join("|") + `#${activeFilterId}`;
  // Null (new presets or a resize) renders every pill so its width can be measured before paint.
  const [fit, setFit] = useState<{ keys: string; count: number } | null>(null);
  const settled = fit !== null && fit.keys === keys;
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || settled) return;
    // The applied preset is measured first, so the count that fits always has room for it.
    const widths = Array.from(list.querySelectorAll<HTMLElement>("[data-saved-pill]"))
      .sort((a, b) => Number(b.getAttribute("aria-pressed") === "true") - Number(a.getAttribute("aria-pressed") === "true"))
      .map((el) => el.offsetWidth);
    setFit({ keys, count: fitCount(widths, list.clientWidth, GAP_PX, MORE_PX) });
  }, [settled, keys]);
  const hasPresets = savedFilters.length > 0;
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || typeof ResizeObserver === "undefined") return;
    let last = list.clientWidth;
    const ro = new ResizeObserver(() => {
      if (list.clientWidth === last) return;
      last = list.clientWidth;
      setFit(null);
    });
    ro.observe(list);
    return () => ro.disconnect();
  }, [hasPresets]);

  if (savedFilters.length === 0) return null;

  const shown = settled ? visiblePresets(savedFilters, fit.count, activeFilterId) : savedFilters;
  const hidden = savedFilters.filter((f) => !shown.includes(f));

  // "All" is active when no preset is loaded and no filter dimensions are non-empty.
  const allIsActive = activeFilterId === null && !hasActiveFilters;

  // Show "+ Save current" when filters are active but not yet saved as a preset.
  const showSaveCurrent = hasActiveFilters && activeFilterId === null;

  // role="group" + aria-pressed (toggle-button semantics) rather than role="tab"
  // because we do not implement the full ARIA tabs keyboard pattern (arrow-key
  // roving tabindex, Home/End). Screen readers interpret a partial tabs pattern
  // as broken; plain buttons with aria-pressed is a simpler, complete contract.
  return (
    <div
      role="group"
      aria-label="Saved filter presets"
      className="flex items-center gap-1 flex-nowrap min-w-0 text-xs"
    >
      {/* "All" pill — clears every filter dimension */}
      <button
        type="button"
        aria-pressed={allIsActive}
        onClick={onClearAll}
        className={`${allIsActive ? activeClass : inactiveClass} shrink-0`}
      >
        {allIsActive && <ActiveMark active />}
        All
      </button>

      {/* One pill per saved filter */}
      {/* The padding keeps the pills' focus rings inside the clipping box. */}
      {/* "+N more" is outside the clipping box, so it can never be cut off. The outer box is what is measured:
          its width does not change when the button appears. */}
      <div ref={listRef} className="flex items-center gap-1 flex-1 min-w-0">
      <div className="flex items-center gap-1 min-w-0 overflow-hidden p-0.5 -m-0.5">
      {shown.map((f) => {
        const isActive = f.id === activeFilterId;
        return (
          <button
            key={f.id}
            type="button"
            data-saved-pill
            aria-pressed={isActive}
            onClick={() => onLoad(f)}
            className={`${isActive ? activeClass : inactiveClass} max-w-[10rem] shrink-0`}
          >
            {isActive && <ActiveMark active />}
            <span className="min-w-0 break-words text-left">{f.name}</span>
          </button>
        );
      })}
      </div>
      {hidden.length > 0 && (
        <button
          type="button"
          aria-label={`${hidden.length} more saved filter${hidden.length === 1 ? "" : "s"}. Open the filter panel.`}
          onClick={(e) => onShowMore?.(hidden[0].id, e.currentTarget)}
          className={`shrink-0 whitespace-nowrap font-medium text-info border border-line rounded px-2 py-0.5 hover:bg-surface-hover ${focusClass}`}
        >
          +{hidden.length} more
        </button>
      )}
      </div>

      {/* Shown only when the user has active unsaved filters */}
      {showSaveCurrent && (
        <button
          type="button"
          onClick={onSaveCurrentClick}
          className={`shrink-0 whitespace-nowrap text-fg-muted hover:text-fg-secondary px-2.5 py-1 rounded hover:bg-surface-hover transition ${focusClass}`}
        >
          + Save current
        </button>
      )}
    </div>
  );
}
