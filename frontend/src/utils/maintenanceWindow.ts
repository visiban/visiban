import { browserTimezone, type UserDatePrefs } from "./date";

/**
 * Dates of a scheduled maintenance window (#1128): the wording shared by the site banner and the
 * admin panel, and the conversion between the admin's date and time inputs and the stored instant.
 */

/** Before the final hour the notice can be dismissed; inside it, it always shows. */
export const FINAL_HOUR_MS = 60 * 60_000;

/** The zone the viewer reads times in: their preference, else the browser's. */
export function viewerTimezone(user: UserDatePrefs | null | undefined): string {
  const zone = user?.timezone;
  if (!zone) return browserTimezone();
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return zone;
  } catch {
    return browserTimezone();
  }
}

function partsIn(zone: string, at: number): Record<string, string> {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(at));
  return Object.fromEntries(parts.map((p) => [p.type, p.value]));
}

/** An instant as the values of a date and a time input in `zone`. */
export function toInputParts(iso: string, zone: string): { date: string; time: string } {
  const p = partsIn(zone, Date.parse(iso));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

/** The instant a date and a time input name in `zone`, as ISO 8601 UTC; null when either is incomplete. */
export function fromInputParts(date: string, time: string, zone: string): string | null {
  const wall = Date.parse(`${date}T${time}Z`);
  if (!date || !time || Number.isNaN(wall)) return null;
  // Read the wall time as if it were UTC, then subtract the zone's offset. Twice, because the
  // offset at the first guess can differ from the one at the answer across a clock change.
  let at = wall;
  for (let i = 0; i < 2; i++) {
    const p = toInputParts(new Date(at).toISOString(), zone);
    at += wall - Date.parse(`${p.date}T${p.time}Z`);
  }
  return new Date(at).toISOString();
}

/** "2:00 PM", or "14:00" for a 24-hour preference. */
function clockText(iso: string, user: UserDatePrefs | null | undefined): string {
  const hour12 = user?.time_format !== "24h";
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: viewerTimezone(user), hour: hour12 ? "numeric" : "2-digit", minute: "2-digit", hourCycle: hour12 ? "h12" : "h23",
  }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return hour12 ? `${get("hour")}:${get("minute")} ${get("dayPeriod")}` : `${get("hour")}:${get("minute")}`;
}

/** "Nov 3, 2:00 PM" in the viewer's zone and time format. */
export function momentText(iso: string, user: UserDatePrefs | null | undefined): string {
  const day = new Intl.DateTimeFormat("en-US", { timeZone: viewerTimezone(user), month: "short", day: "numeric" }).format(new Date(iso));
  return `${day}, ${clockText(iso, user)}`;
}

/** The expected end beside a reference instant: the time alone on the same day, else with its date. */
export function endText(endIso: string, reference: string | number, user: UserDatePrefs | null | undefined): string {
  const zone = viewerTimezone(user);
  const sameDay = toInputParts(endIso, zone).date === toInputParts(new Date(reference).toISOString(), zone).date;
  return sameDay ? clockText(endIso, user) : momentText(endIso, user);
}

const dismissKey = (startsAt: string) => `visiban.maintenance.dismissed.${startsAt}`;

/** Per window, so rescheduling announces the new start again. */
export function isWindowDismissed(startsAt: string): boolean {
  try {
    return localStorage.getItem(dismissKey(startsAt)) !== null;
  } catch {
    return false;
  }
}

export function dismissWindow(startsAt: string): void {
  try {
    localStorage.setItem(dismissKey(startsAt), "1");
  } catch {
    // Storage is blocked or full: the notice is dismissed for this page view only.
  }
}
