import { InfoIcon, WarningIcon } from "./StatusIcons";

interface MaintenanceBannerProps {
  /** The operator's notice. The server guarantees this is non-empty whenever
   *  maintenance mode is active, substituting its own default for a blank
   *  message, so there is no client-side fallback string to keep in sync. */
  message: string;
  isSiteAdmin: boolean;
  /** When a scheduled window is expected to be over, already worded ("4:00 PM"); null once it has passed (#1128). */
  expectedEnd?: string | null;
}

/**
 * Non-dismissible notice shown to every signed-in user while the instance is in
 * maintenance mode (#783).
 *
 * Amber rather than the `bg-primary/15` mode-indicator treatment: that token set
 * is reserved for a mode the viewer opted into and can leave (focus mode). This
 * is an operator-imposed degraded state the viewer did not choose and cannot
 * exit, which is the same semantic ConnectionStatus already encodes in amber.
 * See "Degraded-state site banners" in frontend/CLAUDE.md.
 *
 * `message` is admin-supplied text and is rendered as a React text node, which
 * escapes it. Never switch this to dangerouslySetInnerHTML.
 */
export function MaintenanceBanner({ message, isSiteAdmin, expectedEnd = null }: MaintenanceBannerProps) {
  return (
    <div
      // role="status" + polite, not role="alert": the viewer did not cause this
      // and has nothing to act on, so it must not interrupt what they are doing.
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className="bg-warning/10 border-b border-warning/30 px-4 py-2 flex items-center gap-3 text-sm text-warning-on-tint shrink-0"
    >
      {/* The canonical amber-severity glyph, same as ColumnHeader,
          MoveBlockedToast and LensProvenanceBanner. A bespoke SVG triangle
          here would give the app two different renderings of one meaning. */}
      <WarningIcon />
      <span className="font-medium shrink-0">Maintenance mode is active.</span>
      {/* #2747: the notice wraps, so touch and phone users can read all of it. */}
      <span className="break-words min-w-0 flex-1" title={message}>
        {message}
        {expectedEnd && ` Expected back about ${expectedEnd}.`}
      </span>
      {isSiteAdmin && (
        // Dropped first at narrow widths — it is the least critical text here,
        // and an admin who loses it still has their working write access as the
        // stronger signal.
        <span className="hidden sm:inline text-xs text-fg-muted shrink-0">
          You have full access as a site admin.
        </span>
      )}
    </div>
  );
}

interface MaintenanceScheduledBannerProps {
  /** The start in the viewer's zone, already worded ("Nov 3, 2:00 PM"). */
  start: string;
  /** The expected end, already worded; null when the operator gave none. */
  expectedEnd: string | null;
  /** Absent in the final hour before the start, when the notice cannot be dismissed. */
  onDismiss?: () => void;
}

/**
 * The announcement of a scheduled maintenance window, before it starts (#1128).
 *
 * Blue, not the amber above: nothing is degraded yet. And dismissible until the final hour, the one
 * exception to the non-dismissible rule for site banners: it describes the future, for hours or
 * days, and the amber notice still follows. See "Degraded-state site banners" in
 * ui-conventions/status-and-feedback.md.
 */
export function MaintenanceScheduledBanner({ start, expectedEnd, onDismiss }: MaintenanceScheduledBannerProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-testid="maintenance-scheduled-banner"
      className="bg-primary/15 border-b border-primary-emphasis/30 px-4 py-2 flex items-center gap-3 text-sm text-info-on-tint shrink-0"
    >
      <InfoIcon />
      <span className="break-words min-w-0 flex-1">
        Maintenance starts {start} (your time). Changes will be paused until {expectedEnd ? `about ${expectedEnd}` : "an admin ends maintenance"}.
      </span>
      {onDismiss && (
        <button
          type="button"
          aria-label="Dismiss maintenance notice"
          onClick={onDismiss}
          className="w-6 h-6 max-sm:w-11 max-sm:h-11 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:h-11 rounded hover:bg-surface-hover flex items-center justify-center shrink-0 focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
        >
          <span aria-hidden="true">✕</span>
        </button>
      )}
    </div>
  );
}

export default MaintenanceBanner;
