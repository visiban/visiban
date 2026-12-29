import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { SocketStatus } from "../../hooks/useBoardSocket";
import { useIsStale } from "../../hooks/useIsStale";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { relativeTime } from "../../utils/relativeTime";
import { isCompensatingScroll } from "../../utils/compensatingScroll";
import { refocusOpener } from "../../utils/refocusOpener";

interface Props {
  status: SocketStatus;
  lastEventAt: number | null;
  reconnectAttempt?: number;
  /** Chip text while reconnecting. The Board passes "Offline" to match its banner; pages with no banner keep the default. */
  reconnectingLabel?: string;
  /** Fires the board's silent resync (or any consumer-provided refetch). */
  onRefresh?: () => void;
  /** Custom reload implementation for test environments; defaults to window.location.reload. */
  onReloadPage?: () => void;
  className?: string;
  /** Phone chrome (#2348): drop the healthy dot below 640px; a degraded state (stale, offline, failed) still shows. */
  hideWhenHealthyOnPhone?: boolean;
  /** #2907: below 640px a non-healthy status drops its word and keeps the dot, so the Board toolbar's view tab strip keeps its width. The accessible name (aria-label) is unchanged. */
  iconOnlyOnPhone?: boolean;
  /** #3126: with hideWhenHealthyOnPhone's label, but drawn on phones while healthy too (the phone board header). */
  keepHealthyOnPhone?: boolean;
  /**
   * #2927 — where the one `role="status"` live region is rendered. Omitted: next to the trigger. Given (even as
   * `null` before it mounts): portaled into that element, which the caller keeps outside any `aria-hidden` or
   * `inert` subtree, so a status that changes while the Board's tabs row is collapsed is still announced.
   */
  liveRegionHost?: HTMLElement | null;
}

type EffectiveState = SocketStatus | "stale";

/**
 * Canonical connection-status indicator (#851).
 *
 * Prominence rule: quiet when healthy (green dot + "Live" label: from 640px in the board header, at lg+ elsewhere),
 * loud when degraded (amber or red background + always-visible label). Clicking the
 * trigger opens a popover with per-state context and — when appropriate — an action
 * (Refresh board, Reload page).
 */
export default function ConnectionStatus({
  status,
  lastEventAt,
  reconnectAttempt,
  reconnectingLabel = "Reconnecting…",
  onRefresh,
  onReloadPage,
  className = "",
  hideWhenHealthyOnPhone = false,
  iconOnlyOnPhone = false,
  keepHealthyOnPhone = false,
  liveRegionHost,
}: Props) {
  const isStale = useIsStale(status, lastEventAt);
  const effective: EffectiveState = status === "connected" && isStale ? "stale" : status;

  const [open, setOpen] = useState(false);
  // Popover anchor captured at click time. `null` = closed. Stored as state
  // (not ref) so position survives a re-render without re-measuring.
  // We portal the popover to document.body to escape the board toolbar's
  // `overflow-x-auto` (which forces overflow-y clipping per CSS spec) —
  // without the portal, the popover is hidden below the toolbar row.
  const [anchor, setAnchor] = useState<{ top: number; right: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  useEscapeStack(() => {
    if (!open) return false;
    setOpen(false);
    setAnchor(null);
    triggerRef.current?.focus();
  }, 20);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      const t = e.target as Node;
      if (popoverRef.current?.contains(t)) return;
      if (triggerRef.current?.contains(t)) return;
      setOpen(false);
      setAnchor(null);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  // #1171: the panel is anchored once, at click time, and a breakpoint
  // (the healthy label's, or the header's own) can move the trigger. Dismiss
  // rather than re-measure (frontend/CLAUDE.md); a scroll inside the panel is not one.
  useEffect(() => {
    if (!open) return;
    const dismiss = () => {
      setOpen(false);
      setAnchor(null);
    };
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && popoverRef.current?.contains(e.target)) return;
      // A board scrollTop compensation while the tabs row folds moves nothing on screen (#3122).
      if (isCompensatingScroll(e.target)) return;
      refocusOpener(popoverRef.current, triggerRef.current);
      dismiss();
    };
    const onResize = () => { refocusOpener(popoverRef.current, triggerRef.current); dismiss(); };
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  const toggleOpen = () => {
    if (open) {
      setOpen(false);
      setAnchor(null);
      return;
    }
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect) {
      setAnchor({ top: rect.bottom + 4, right: window.innerWidth - rect.right });
    }
    setOpen(true);
  };

  // The board header (the only caller that hides the healthy dot on phones) spells "Live" wherever the
  // trigger shows (#3122). Other pages keep the word for lg and up.
  const healthyLabelClass = hideWhenHealthyOnPhone ? "" : "hidden lg:inline";

  // Reconnecting reads "Offline" (#2325, spec § States): the board banner says the
  // same word, and the popover still says it is reconnecting and on which attempt.
  const variant = {
    connected:    { wrapper: "text-success px-1 py-0.5",                                       dot: "w-1.5 h-1.5 rounded-full bg-success-emphasis shrink-0",             label: "Live",           labelClass: healthyLabelClass, aria: "Live, real-time updates active" },
    connecting:   { wrapper: "text-warning-on-tint bg-warning/10 border border-warning/30 rounded px-2 py-0.5", dot: "w-2 h-2 rounded-full bg-warning-emphasis animate-pulse motion-reduce:animate-none shrink-0",  label: "Connecting\u2026", labelClass: "",                    aria: "Connecting to real-time updates" },
    reconnecting: { wrapper: "text-warning-on-tint bg-warning/10 border border-warning/30 rounded px-2 py-0.5", dot: "w-2 h-2 rounded-full bg-warning-emphasis animate-pulse motion-reduce:animate-none shrink-0",  label: reconnectingLabel, labelClass: "",                    aria: "Offline, reconnecting to real-time updates" },
    stale:        { wrapper: "text-warning-on-tint bg-warning/10 border border-warning/30 rounded px-2 py-0.5", dot: "w-2 h-2 rounded-full bg-warning-emphasis shrink-0",                label: "Stale",          labelClass: "",                    aria: "Stale, real-time updates delayed" },
    failed:       { wrapper: "text-danger-on-tint bg-danger-bg/30 border border-danger-emphasis/40 rounded px-2 py-0.5", dot: "w-2 h-2 rounded-full bg-danger-emphasis shrink-0",        label: "Offline",        labelClass: "",                    aria: "Offline, real-time updates unavailable" },
  }[effective];

  const liveRegionEl = (
    <span role="status" aria-live="polite" aria-atomic="true" className="sr-only">
      {effective === "connected" ? "" : variant.aria}
    </span>
  );
  const liveRegion = liveRegionHost === undefined ? liveRegionEl : liveRegionHost && createPortal(liveRegionEl, liveRegionHost);

  const handleReload = () => {
    setOpen(false);
    setAnchor(null);
    if (onReloadPage) onReloadPage();
    else window.location.reload();
  };

  const handleRefresh = () => {
    setOpen(false);
    setAnchor(null);
    onRefresh?.();
  };

  const panel = open && anchor ? (
    <div
      ref={popoverRef}
      role="dialog"
      aria-label="Connection status"
      style={{ position: "fixed", top: anchor.top, right: anchor.right }}
      className="w-64 bg-surface border border-line-strong rounded-lg shadow-xl p-3 z-50 flex flex-col gap-2 max-sm:[&_button]:min-h-11"
    >
      <PopoverBody
        state={effective}
        lastEventAt={lastEventAt}
        reconnectAttempt={reconnectAttempt}
        onRefresh={onRefresh ? handleRefresh : undefined}
        onReload={handleReload}
      />
    </div>
  ) : null;

  return (
    <div className={className}>
      <button
        ref={triggerRef}
        type="button"
        onClick={toggleOpen}
        onMouseDown={(e) => { if (open) e.stopPropagation(); }}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={variant.aria}
        data-testid="connection-status"
        data-focus-key="connection"
        className={`flex items-center justify-center gap-1 max-sm:min-h-11 max-sm:min-w-11 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 text-xs font-medium shrink-0 rounded transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${variant.wrapper}${hideWhenHealthyOnPhone && !keepHealthyOnPhone && effective === "connected" ? " max-sm:hidden" : ""}`}
      >
        <span className={variant.dot} aria-hidden="true" />
        {variant.label && <span className={`${variant.labelClass}${iconOnlyOnPhone && effective !== "connected" ? " max-sm:hidden" : ""}${keepHealthyOnPhone ? " max-[359px]:sr-only" : ""}`}>{variant.label}</span>}
      </button>
      {/* Outside the button, so hiding the healthy dot on phones never unmounts the live region: a change to reconnecting or offline must still be announced. */}
      {liveRegion}
      {panel && createPortal(panel, document.body)}
    </div>
  );
}

interface BodyProps {
  state: EffectiveState;
  lastEventAt: number | null;
  reconnectAttempt?: number;
  onRefresh?: () => void;
  onReload: () => void;
}

function PopoverBody({ state, lastEventAt, reconnectAttempt, onRefresh, onReload }: BodyProps) {
  const now = Date.now();
  const secondary = "text-xs text-fg-secondary hover:text-fg hover:bg-surface-hover px-3 py-1.5 rounded transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis";
  const danger = "bg-danger-bg hover:bg-danger-bg-hover text-on-danger px-3 py-1.5 rounded text-xs font-medium focus:outline-none focus:ring-2 focus:ring-danger-emphasis";

  if (state === "connected") {
    return (
      <>
        <p className="text-sm text-fg-secondary">Real-time updates active.</p>
        {lastEventAt !== null && (
          <p className="text-xs text-fg-muted">Last update: {relativeTime(lastEventAt, now)}</p>
        )}
        {onRefresh && (
          <div className="flex justify-end">
            <button type="button" onClick={onRefresh} className={secondary}>Refresh board</button>
          </div>
        )}
      </>
    );
  }

  if (state === "stale") {
    return (
      <>
        <p className="text-sm text-fg-secondary">No updates for over a minute.</p>
        {lastEventAt !== null && (
          <p className="text-xs text-fg-muted">Last update: {relativeTime(lastEventAt, now)}</p>
        )}
        {onRefresh && (
          <div className="flex justify-end">
            <button type="button" onClick={onRefresh} className={secondary}>Refresh board</button>
          </div>
        )}
      </>
    );
  }

  if (state === "connecting") {
    return <p className="text-sm text-fg-secondary">Establishing real-time connection…</p>;
  }

  if (state === "reconnecting") {
    const n = reconnectAttempt ?? 1;
    return <p className="text-sm text-fg-secondary">Reconnecting… attempt {n}.</p>;
  }

  // failed
  return (
    <>
      <p className="text-sm text-fg-secondary">Real-time updates unavailable. Refresh the page to reconnect.</p>
      <div className="flex justify-end">
        <button type="button" onClick={onReload} className={danger}>Reload page</button>
      </div>
    </>
  );
}
