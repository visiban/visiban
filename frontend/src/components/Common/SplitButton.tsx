import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ReactNode } from "react";
import { useDropdownEscape } from "../../hooks/useDropdownEscape";
import { domTypeaheadItem, useTypeahead } from "../../hooks/useTypeahead";
import { isCompensatingScroll } from "../../utils/compensatingScroll";
import { refocusOpener } from "../../utils/refocusOpener";

export interface SplitButtonProps {
  /** Label on the primary action segment (static — do not flip per state). */
  primaryLabel: string;
  /** Fires when the primary segment is clicked. */
  onPrimary: () => void;
  /** Accessible label for the primary segment. Defaults to primaryLabel. */
  primaryAriaLabel?: string;
  /** Accessible label for the chevron segment. Defaults to "{primaryLabel} menu". */
  menuAriaLabel?: string;
  /** Optional title attribute for the primary segment only. */
  primaryTitle?: string;
  /** Optional `aria-keyshortcuts` announcement for the primary segment. */
  primaryAriaKeyshortcuts?: string;
  /** Menu content — rendered inside the panel when open. Receives close(). */
  renderMenu: (args: { close: () => void }) => ReactNode;
  /** Optional per-half disable. */
  primaryDisabled?: boolean;
  menuDisabled?: boolean;
  /** Optional extra classes on the outer wrapper. */
  className?: string;
  /** `toolbar` matches the board toolbar's bordered `h-9` buttons (#2302). */
  size?: "default" | "toolbar";
}

/**
 * Segmented button with a primary action on the left and a chevron menu
 * trigger on the right. Each half is an independent `<button>` with its own
 * focus ring and tab stop — the WAI-ARIA split-button pattern.
 *
 * The menu panel is portaled to document.body to escape any `overflow`
 * ancestor (CSS spec: `overflow-x: auto` with the default `overflow-y: visible`
 * promotes the y-axis to `auto` too, clipping any descendant dropdown). Position is captured at click time via
 * `getBoundingClientRect` and used for `position: fixed` rendering.
 *
 * Because that anchor is measured once, the menu closes on window `resize` and
 * on any scroll outside it (#1171), as `SingleSelectDropdown`'s `portalMenu`
 * does: a resize can re-wrap the toolbar row and shift the chevron, and
 * scrolling an ancestor moves it, either of which would leave a `fixed` menu
 * behind its trigger.
 */
export default function SplitButton({
  primaryLabel,
  onPrimary,
  primaryAriaLabel,
  menuAriaLabel,
  primaryTitle,
  primaryAriaKeyshortcuts,
  renderMenu,
  primaryDisabled = false,
  menuDisabled = false,
  className = "",
  size = "default",
}: SplitButtonProps) {
  const [open, setOpen] = useState(false);
  // Menu anchor captured at click time — right-edge aligned to the chevron so
  // the menu doesn't drift off-screen at narrow widths. Stored as state (not
  // ref) so position survives a re-render without re-measuring.
  const [anchor, setAnchor] = useState<{ top: number; right: number } | null>(null);
  const chevronRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const id = useId();
  const menuId = `${id}-menu`;

  const close = () => {
    setOpen(false);
    setAnchor(null);
  };
  useDropdownEscape(open, close, chevronRef);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      const t = e.target as Node;
      if (panelRef.current?.contains(t)) return;
      if (chevronRef.current?.contains(t)) return;
      close();
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  // #1171: dismiss rather than re-measure, matching the anchored-popover rule
  // (frontend/CLAUDE.md). A scroll inside the panel itself is not a dismissal.
  useEffect(() => {
    if (!open) return;
    const onResize = () => { refocusOpener(panelRef.current, chevronRef.current); close(); };
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && panelRef.current?.contains(e.target)) return;
      // A board scrollTop compensation while the tabs row folds moves nothing on screen (#3122).
      if (isCompensatingScroll(e.target)) return;
      refocusOpener(panelRef.current, chevronRef.current);
      close();
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  const openMenu = () => {
    const rect = chevronRef.current?.getBoundingClientRect();
    if (rect) {
      setAnchor({ top: rect.bottom + 4, right: window.innerWidth - rect.right });
    }
    setOpen(true);
  };

  const toggleMenu = () => {
    if (open) close();
    else openMenu();
  };

  // Type-to-jump over the rendered menu items (#3097); the menu content is the caller's, so it is read from the DOM.
  const typeahead = useTypeahead({ wordsOnly: true });
  const jumpTo = (e: React.KeyboardEvent) => {
    const items = Array.from(panelRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? []);
    const hit = typeahead(e, items.map((el) => domTypeaheadItem(el)), items.indexOf(document.activeElement as HTMLElement));
    if (hit === null) return false;
    if (hit >= 0) items[hit].focus();
    return true;
  };

  const handleChevronKeyDown = (e: React.KeyboardEvent) => {
    if (open && jumpTo(e)) return;
    if (!open && (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      openMenu();
    } else if (open && e.key === "ArrowDown") {
      e.preventDefault();
    }
  };

  const panel = open && anchor ? (
    <div
      ref={panelRef}
      role="menu"
      id={menuId}
      aria-label={menuAriaLabel ?? `${primaryLabel} menu`}
      onKeyDown={jumpTo}
      style={{ position: "fixed", top: anchor.top, right: anchor.right }}
      className="z-50 bg-surface border border-line-strong rounded-lg shadow-lg py-1 min-w-[200px]"
    >
      {renderMenu({ close })}
    </div>
  ) : null;

  const toolbar = size === "toolbar";
  return (
    <div className={`inline-flex items-stretch shrink-0 rounded ${toolbar ? "h-9 border border-line-strong" : ""} ${className}`}>
      <button
        type="button"
        onClick={() => {
          if (open) close();
          onPrimary();
        }}
        disabled={primaryDisabled}
        aria-label={primaryAriaLabel ?? primaryLabel}
        aria-keyshortcuts={primaryAriaKeyshortcuts}
        title={primaryTitle}
        className={`font-medium hover:text-fg hover:bg-surface-hover rounded-l transition ${toolbar ? "text-sm text-fg px-3" : "text-xs text-fg-secondary px-2 py-1"} focus:outline-none focus:ring-2 focus:ring-primary-emphasis disabled:opacity-40 disabled:cursor-not-allowed`}
      >
        {primaryLabel}
      </button>
      <button
        ref={chevronRef}
        type="button"
        onClick={toggleMenu}
        onMouseDown={(e) => { if (open) e.stopPropagation(); }}
        onKeyDown={handleChevronKeyDown}
        disabled={menuDisabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={menuAriaLabel ?? `${primaryLabel} menu`}
        className={`${toolbar ? "px-2" : "px-1.5 py-1"} rounded-r border-l border-line-strong transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis disabled:opacity-40 disabled:cursor-not-allowed ${
          open
            ? "text-info-on-tint bg-info/10"
            : "text-fg-tertiary hover:text-fg hover:bg-surface-hover"
        }`}
      >
        <svg
          className="w-3 h-3"
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M4 6l4 4 4-4"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
      </button>
      {panel && createPortal(panel, document.body)}
    </div>
  );
}
