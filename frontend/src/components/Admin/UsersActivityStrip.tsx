import type { AdminUserActivityCounts } from "../../types";

/**
 * Sign-ins by active accounts (#3184), one line under the Users heading. Counts browser sign-ins
 * only; the Inactive filter also counts personal access token use, so these need not add up to it.
 */
export default function UsersActivityStrip({ activity, search }: { activity: AdminUserActivityCounts; search: string }) {
  const items: [string, number][] = [
    ["Signed in, last 7 days", activity.active_7d],
    ["Last 30 days", activity.active_30d],
    ["Last 90 days", activity.active_90d],
    ["Never signed in", activity.never_signed_in],
  ];
  return (
    <div>
      <dl aria-label="Sign-ins by active accounts" className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-secondary">
        {items.map(([term, n]) => (
          <div key={term} className="flex gap-1">
            <dt>{term}</dt>
            <dd className="text-fg font-medium tabular-nums">{n}</dd>
          </div>
        ))}
      </dl>
      {search && <p className="text-xs text-fg-muted">Matching “{search}”</p>}
    </div>
  );
}
