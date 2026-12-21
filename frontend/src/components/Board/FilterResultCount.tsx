import Tooltip from "../Common/Tooltip";
import type { AppliedSavedFilter } from "../../hooks/useAppliedSavedFilter";

interface Props {
  /** Null when nothing filters cards (a preset of lane rules only): the preset is named without a count. */
  resultCount: { shown: number; total: number } | null;
  /** #2706 — the saved filter to name before the count, or null. */
  preset?: AppliedSavedFilter | null;
  as?: "span" | "p";
  className?: string;
}

/**
 * "24 of 61 cards", or "My open deals · 24 of 61 cards" while a saved filter is on (#2706). The name gives
 * way first at narrow widths; the full name is in its tooltip, the group's name and the panel's Saved pill.
 */
export default function FilterResultCount({ resultCount, preset = null, as: Tag = "span", className = "" }: Props) {
  const count = resultCount ? `${resultCount.shown} of ${resultCount.total} cards` : null;
  if (!count && !preset) return null;
  return (
    <Tag
      data-testid="filters-result-count"
      role={preset ? "group" : undefined}
      aria-label={preset ? `Saved filter ${preset.name}${preset.changed ? ", changed since saved" : ""}${count ? `, ${count}` : ""}` : undefined}
      className={`flex items-center gap-1 min-w-0 text-xs text-fg-secondary ${className}`}
    >
      {preset && (
        <>
          <Tooltip content={preset.name}>
            <span data-testid="applied-filter-name" className="min-w-0 truncate max-w-[8rem] lg:max-w-[16rem] max-[599px]:max-w-none font-medium text-fg">{preset.name}</span>
          </Tooltip>
          {preset.changed && (
            <Tooltip content="Changed since saved">
              <span
                role="img"
                tabIndex={0}
                aria-label="Changed since saved"
                data-testid="applied-filter-changed"
                className="shrink-0 inline-flex items-center justify-center w-4 h-6 rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
              >
                <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-primary-emphasis" />
              </span>
            </Tooltip>
          )}
          {count && <span aria-hidden="true" className="shrink-0">·</span>}
        </>
      )}
      {count && <span className="shrink-0 whitespace-nowrap">{count}</span>}
    </Tag>
  );
}
