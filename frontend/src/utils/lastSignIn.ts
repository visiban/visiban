/**
 * "Last sign-in" wording for the admin Users list (#3184).
 *
 * Meant to be read, not skimmed, so it spells units out ("3 days ago") rather than reusing
 * `formatRelativeTime`'s "3d ago". Past 30 days it switches to a date, because "214 days ago"
 * is harder to place than "on Mar 4".
 */
export interface LastSignInText {
  /** "just now", "5 minutes ago", "yesterday", "3 days ago", "on Mar 4", "on Mar 4, 2025", or "never". */
  relative: string;
  /** Full local date and time, or null when the account never signed in. */
  absolute: string | null;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export function formatLastSignIn(iso: string | null, nowMs: number = Date.now()): LastSignInText {
  if (!iso) return { relative: "never", absolute: null };
  const then = new Date(iso);
  const ms = then.getTime();
  if (Number.isNaN(ms)) return { relative: "never", absolute: null };
  const absolute = then.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  // A clock slightly ahead of ours reads as "just now", never as "in 2 minutes".
  const elapsed = Math.max(0, nowMs - ms);
  const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  let relative: string;
  if (elapsed < MINUTE) relative = "just now";
  else if (elapsed < HOUR) relative = rtf.format(-Math.floor(elapsed / MINUTE), "minute");
  else if (elapsed < DAY) relative = rtf.format(-Math.floor(elapsed / HOUR), "hour");
  else if (elapsed <= 30 * DAY) relative = rtf.format(-Math.floor(elapsed / DAY), "day");
  else {
    const sameYear = then.getFullYear() === new Date(nowMs).getFullYear();
    relative = `on ${then.toLocaleDateString("en-US", sameYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" })}`;
  }
  return { relative, absolute };
}
