import { useState } from "react";
import type { InstanceFlags } from "../../contexts/InstanceFlagsContext";
import { useNowAtBoundaries } from "../../hooks/useNowAtBoundaries";
import type { User } from "../../types";
import { dismissWindow, endText, FINAL_HOUR_MS, isWindowDismissed, momentText } from "../../utils/maintenanceWindow";
import MaintenanceBanner, { MaintenanceScheduledBanner } from "./MaintenanceBanner";

const instant = (iso: string | null | undefined): number | null => (iso ? Date.parse(iso) : null);

interface MaintenanceNoticeProps {
  flags: Pick<InstanceFlags, "maintenance_mode" | "maintenance_message" | "maintenance_window">;
  user: Pick<User, "is_site_admin" | "timezone" | "date_format" | "time_format">;
  /** Moves focus somewhere useful once the dismissed notice, which held it, is gone. */
  onDismissed: () => void;
}

/**
 * Which maintenance notice the shell shows, if any (#1128): the amber one while maintenance is on,
 * else the announcement of a scheduled window. The server's `maintenance_mode` alone decides which;
 * this clock only decides whether the announcement may be dismissed and when an estimate is stale.
 */
export default function MaintenanceNotice({ flags, user, onDismissed }: MaintenanceNoticeProps) {
  const window_ = flags.maintenance_window ?? null;
  const start = instant(window_?.starts_at);
  const end = instant(window_?.expected_end_at);
  const finalHour = start === null ? null : start - FINAL_HOUR_MS;
  const now = useNowAtBoundaries([finalHour, start, end]);
  // Dismissed in this view, so the ✕ works even where localStorage is blocked.
  const [dismissedHere, setDismissedHere] = useState<string | null>(null);

  if (flags.maintenance_mode) {
    // Only for a window that has begun: maintenance turned on by hand says nothing about a later one.
    const estimate = window_?.expected_end_at && start !== null && start <= now && end !== null && end > now
      ? endText(window_.expected_end_at, now, user)
      : null;
    return <MaintenanceBanner message={flags.maintenance_message} isSiteAdmin={user.is_site_admin} expectedEnd={estimate} />;
  }

  if (!window_ || finalHour === null || Number.isNaN(finalHour)) return null;
  const startsAt = window_.starts_at;
  const dismissible = now < finalHour;
  if (dismissible && (dismissedHere === startsAt || isWindowDismissed(startsAt))) return null;

  return (
    <MaintenanceScheduledBanner
      start={momentText(startsAt, user)}
      expectedEnd={window_.expected_end_at ? endText(window_.expected_end_at, startsAt, user) : null}
      onDismiss={dismissible
        ? () => {
            dismissWindow(startsAt);
            setDismissedHere(startsAt);
            onDismissed();
          }
        : undefined}
    />
  );
}
