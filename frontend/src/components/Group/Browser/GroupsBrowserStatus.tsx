import type { ReactNode } from "react";
import { Button, EmptyState } from "../../Page";
import { WarningIcon } from "../../Common/StatusIcons";
import { docsUrl } from "../../../help/docsUrl";

/** Skeleton shape: indent level of each placeholder row, so the block reads as a tree. */
const SKELETON_ROWS = [
  { depth: 0, name: "w-40" }, { depth: 1, name: "w-48" }, { depth: 2, name: "w-32" }, { depth: 2, name: "w-44" },
  { depth: 1, name: "w-36" }, { depth: 0, name: "w-52" }, { depth: 1, name: "w-44" },
] as const;

const BAR = "rounded bg-surface-active motion-safe:animate-pulse";

/**
 * Loading placeholder for the tree: same row height and the same fixed
 * columns as `GroupTree` (health 72, boards 72, members 88, role 84, star
 * 32, collapsing at the same breakpoints), so nothing jumps when data lands.
 */
export function GroupTreeSkeleton() {
  return (
    <div role="status" aria-busy="true" className="flex flex-col py-1">
      <span className="sr-only">Loading groups</span>
      {SKELETON_ROWS.map((r, i) => (
        <div key={i} aria-hidden="true" className="flex items-center min-h-[34px] [@media(pointer:coarse)]:min-h-11 px-3">
          <div className="flex-1 min-w-0 flex items-center gap-2 py-1.5" style={{ paddingLeft: `${r.depth * 20}px` }}>
            <span className={`w-3.5 h-3.5 shrink-0 ${BAR}`} />
            <span className={`h-3.5 max-w-full ${r.name} ${BAR}`} />
          </div>
          <span className="w-[72px] max-sm:w-10 shrink-0 flex justify-center"><span className={`w-3 h-3 ${BAR}`} /></span>
          <span className="w-[72px] shrink-0 pr-2 max-md:hidden"><span className={`block h-3.5 ml-auto w-6 ${BAR}`} /></span>
          <span className="w-[88px] shrink-0 pr-3 max-md:hidden"><span className={`block h-3.5 ml-auto w-8 ${BAR}`} /></span>
          <span className="w-[84px] shrink-0 max-sm:hidden" />
          <span className="w-[32px] shrink-0" />
        </div>
      ))}
    </div>
  );
}

/** First run: the viewer is in no groups. Creating a top-level group is open to every signed-in user. */
export function GroupsEmptyState({ onCreate, importAction }: {
  onCreate: () => void;
  /** The page's Import button (#3441): a group export creates a first group too. */
  importAction?: ReactNode;
}) {
  return (
    <EmptyState
      testId="groups-empty"
      icon={(
        <svg viewBox="0 0 48 48" className="w-12 h-12" fill="none" stroke="currentColor" strokeWidth="1.5" focusable="false">
          <rect x="3" y="3" width="42" height="42" rx="8" />
          <rect x="11" y="11" width="26" height="26" rx="5" />
          <rect x="17" y="20" width="14" height="8" rx="2.5" />
        </svg>
      )}
      title="Groups hold your boards and your people"
      description="Create a group for a team or project, then add subgroups beneath it. Everyone in a group automatically gets access to the groups inside it."
      action={(
        <div className="flex flex-col items-center gap-3">
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Button variant="primary" onClick={onCreate}>+ Create your first group</Button>
            {importAction}
            <a
              href={docsUrl("groups")}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center min-h-11 px-3 text-sm text-fg rounded hover:underline focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
            >
              How groups work<span className="sr-only"> (opens docs)</span>
            </a>
          </div>
          <p className="text-xs text-fg-secondary">Waiting on an invite? Boards you&rsquo;re invited to directly still appear on Home.</p>
        </div>
      )}
    />
  );
}

/** A failed load must never look like an empty list. */
export function GroupsLoadError({ onRetry, onHome }: { onRetry: () => void; onHome: () => void }) {
  return (
    <div role="alert">
      <EmptyState
        testId="groups-load-error"
        icon={<WarningIcon className="w-8 h-8 text-danger" />}
        title="Couldn’t load your groups"
        description="The server didn’t respond. Your groups haven’t changed."
        action={(
          <div className="flex items-center justify-center gap-2">
            <Button variant="secondary" onClick={onRetry} className="[@media(pointer:coarse)]:min-h-11">Retry</Button>
            <Button variant="quiet" onClick={onHome} className="[@media(pointer:coarse)]:min-h-11">Back to Home</Button>
          </div>
        )}
      />
    </div>
  );
}

/** Search or filters match nothing. "Create" is offered to admins only: omitted, not disabled, for everyone else. */
export function GroupsNoResults({ query, canCreate, onClear, onCreate }: {
  query: string;
  canCreate: boolean;
  onClear: () => void;
  onCreate: (name: string) => void;
}) {
  const q = query.trim();
  const action: ReactNode = (
    <div className="flex flex-col items-center gap-3">
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button variant="secondary" onClick={onClear} className="[@media(pointer:coarse)]:min-h-11">Clear search</Button>
        {canCreate && q && (
          <Button variant="quiet" onClick={() => onCreate(q)} className="[@media(pointer:coarse)]:min-h-11 break-all">Create “{q}”…</Button>
        )}
      </div>
    </div>
  );
  return (
    <EmptyState
      testId="groups-no-results"
      icon={(
        <svg viewBox="0 0 24 24" className="w-7 h-7 text-fg-secondary" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" focusable="false">
          <circle cx="11" cy="11" r="6.5" /><path d="m16 16 4 4" />
        </svg>
      )}
      headingLevel="h3"
      title={q ? `No groups match “${q}”` : "No groups match these filters"}
      description="Check the spelling, or clear the filters. Search matches group names, and only groups you can see."
      action={action}
    />
  );
}
