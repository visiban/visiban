import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { Board, Group, User } from "../../../types";
import { getGroupBoards } from "../../../api/groups";
import { HealthListingPill } from "../../Common/HealthStatusPill";
import Avatar from "../../Common/Avatar";
import { Button, ListRow, ListWell, SectionLabel, buttonClasses } from "../../Page";
import AccessBadge from "./AccessBadge";
import { accessLine, adminBadgeFor, navigationOnlyTip } from "../../../utils/groupsBrowser";
import { useSingleKeyShortcuts } from "../../../utils/singleKeyShortcuts";


/** "Reviewed today", "Reviewed 1 day ago", "Reviewed 3 days ago" from the status change time. */
function reviewedWords(changedAt: string | null | undefined): string | null {
  if (!changedAt) return null;
  const then = new Date(changedAt).getTime();
  if (Number.isNaN(then)) return null;
  const days = Math.max(0, Math.floor((Date.now() - then) / 86_400_000));
  if (days === 0) return "Reviewed today";
  return `Reviewed ${days} ${days === 1 ? "day" : "days"} ago`;
}

function Glyph({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 12 12" className="w-3 h-3 shrink-0" aria-hidden="true" focusable="false">
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
const CHEVRON = "M4.5 2.5 8 6l-3.5 3.5";
const PLUS = "M6 2v8M2 6h8";
const BOARD = "M2 2.5h8v7H2zM6 2.5v7";

/**
 * Detail for the selected tree row (#3029). Selecting never navigates; Open
 * group does. Boards load on a 250 ms debounce so arrowing through the tree
 * does not fire a request per row, and never for a navigation-only group
 * (the server would answer 403).
 */
export default function GroupDetailPanel({ user, group, path, subgroups, onStar, onStartSubgroup, onSelect, onMove, phone = false }: {
  user: User;
  group: Group;
  path: Group[];
  subgroups: Group[];
  onStar: (group: Group) => void;
  onStartSubgroup?: (group: Group) => void;
  onSelect: (id: number) => void;
  /** Full-screen phone variant: one column, no card chrome, 44 px actions. Admin-only actions are omitted, not disabled. */
  /** Opens Move to… (#3031); omitted when the viewer may not move this group. */
  onMove?: (group: Group) => void;
  phone?: boolean;
}) {
  const singleKeys = useSingleKeyShortcuts();
  const [boards, setBoards] = useState<Board[] | null>(null);
  const [boardsFailed, setBoardsFailed] = useState(false);
  useEffect(() => {
    setBoards(null);
    setBoardsFailed(false);
    if (group.navigation_only) return;
    let live = true;
    const timer = window.setTimeout(() => {
      getGroupBoards(group.id)
        .then((b) => { if (live) setBoards(b); })
        .catch(() => { if (live) setBoardsFailed(true); });
    }, 250);
    return () => { live = false; window.clearTimeout(timer); };
  }, [group.id, group.navigation_only]);

  const badge = adminBadgeFor(group);
  const line = accessLine(group);
  const level = path.length + 1;
  const healthSource = group.health_status_source;
  const reviewed = healthSource ? null : reviewedWords(group.health_status_changed_at);
  // Settings is admin-only on the group page; placing boards is its own right.
  // Same test as the group page's `isAdmin`, which decides whether the settings tab opens. The
  // "site_admin" role (can_access_all_content) does not pass it, so it gets no dead link.
  // 44 px actions: always on a phone, on touch screens elsewhere.
  const tall = phone ? "min-h-11" : "[@media(pointer:coarse)]:min-h-11";
  const canSettings = user.is_site_admin || group.current_user_role === "admin";

  // The group's access line for admins (#3034): custom when someone holds a direct role that
  // raises them above what they inherit; otherwise it inherits; a root has nothing to say.
  const customCount = group.custom_direct_count ?? 0;
  const parent = path.length > 0 ? path[path.length - 1] : null;
  const accessSummary = customCount > 0
    ? { variant: "direct" as const, label: `Custom access · ${customCount} direct` }
    : parent ? { variant: "inherited" as const, label: `Inherits access from ${parent.name}` } : null;

  // Plain wording for everyone else (#3034): where their access comes from, no badges.
  // "site_admin" is can_access_all_content, not a membership, so it is never a "direct member".
  const memberLine = !group.current_user_role
    ? null
    : group.current_user_role === "site_admin"
      ? "You have full access"
      : group.current_user_role_source ? `Access comes from ${group.current_user_role_source.name}` : "You're a direct member";

  return (
    <aside aria-label={`${group.name} details`} className={phone ? "flex flex-col gap-4" : "w-[400px] max-lg:w-full shrink-0 p-5 flex flex-col gap-4 bg-surface border border-line rounded-lg relative overflow-y-auto"}>
      <div className="flex flex-col gap-1">
        {path.length > 0 && (
          <nav aria-label="Group path" className="text-xs text-fg-tertiary">
            {path.map((p, i) => (
              <span key={p.id}>
                {i > 0 && <span aria-hidden="true"> › </span>}
                <button type="button" onClick={() => onSelect(p.id)} className={`inline-flex max-w-full items-center text-left ${tall} hover:text-fg hover:underline focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded`}><span className="min-w-0 break-words">{p.name}</span></button>
              </span>
            ))}
          </nav>
        )}
        <div className="flex items-start gap-2">
          <h3 className="flex-1 min-w-0 break-words text-lg font-semibold text-fg">{group.name}</h3>
          <button
            type="button"
            aria-pressed={group.is_starred}
            aria-label={`Star ${group.name}`}
            onClick={() => onStar(group)}
            className={`${phone ? "w-11 h-11" : "w-8 h-8 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:h-11"} inline-flex items-center justify-center rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${group.is_starred ? "text-warning" : "text-fg-tertiary hover:text-fg"}`}
          >
            <svg viewBox="0 0 16 16" className="w-4 h-4" aria-hidden="true" focusable="false">
              <path d="M8 1.5 9.9 5.6l4.4.5-3.3 3 .9 4.4L8 11.3l-3.9 2.2.9-4.4-3.3-3 4.4-.5z" fill={group.is_starred ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
            </svg>
          </button>
        </div>
      </div>

      {group.navigation_only ? (
        <p className="text-sm text-fg-secondary">{navigationOnlyTip(group)}</p>
      ) : (
        <>
          {group.effective_health_status && (
            <div className="flex flex-wrap items-center gap-2 text-sm text-fg-secondary">
              <HealthListingPill fields={group} />
              <span className="min-w-0">{healthSource ? `Inherited from ${healthSource.name}` : `Set on this group${reviewed ? ` · ${reviewed}` : ""}`}</span>
            </div>
          )}
          {group.description && <p className="text-sm text-fg whitespace-pre-line break-words">{group.description}</p>}
          {(badge || line) && (
            <div className="flex flex-wrap items-center gap-2 text-sm text-fg-secondary">
              {badge && <AccessBadge variant={badge.variant} label="Admin" />}
              <span className="min-w-0">{line}{line ? " · " : ""}Level {level} of 6</span>
            </div>
          )}
          {canSettings && accessSummary && (
            <div className="flex flex-wrap items-center gap-2 text-sm text-fg-secondary" data-testid="panel-access-summary">
              <AccessBadge wrap variant={accessSummary.variant} label={accessSummary.label} />
            </div>
          )}
          {!canSettings && memberLine && (
            <p className="text-sm text-fg-secondary" data-testid="panel-access-plain">{memberLine}</p>
          )}
          <div className={phone ? "grid grid-cols-2 gap-2" : "flex flex-wrap gap-2"}>
            <Link to={`/groups/${group.id}`} className={buttonClasses("primary", { className: `gap-1.5 ${tall} ${phone ? "col-span-2" : ""}` })}>Open group<Glyph d={CHEVRON} /></Link>
            {group.can_place_boards && onStartSubgroup && (
              <Button variant="secondary" className={`gap-1.5 ${tall}`} onClick={() => onStartSubgroup(group)}><Glyph d={PLUS} />New subgroup</Button>
            )}
            {group.can_place_boards && (
              <Link to={`/groups/${group.id}?newBoard=1`} className={buttonClasses("secondary", { className: tall })}>New board</Link>
            )}
            {onMove && (
              <Button variant="secondary" className={tall} onClick={() => onMove(group)} aria-keyshortcuts={singleKeys ? "M" : undefined}>Move…</Button>
            )}
            {canSettings && (
              <Link to={`/groups/${group.id}?tab=settings`} className={buttonClasses(phone ? "secondary" : "quiet", { className: tall })}>Settings</Link>
            )}
          </div>

          <section aria-labelledby={`members-${group.id}`} className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <SectionLabel id={`members-${group.id}`}>Members · {group.member_count}</SectionLabel>
              <Link to={`/groups/${group.id}`} className={`text-xs text-info underline underline-offset-2 hover:text-info-on-tint focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded inline-flex items-center ${tall}`}>View all</Link>
            </div>
            <div className="flex items-center gap-3">
              <div className="flex -space-x-2">
                {(group.member_preview ?? []).map((m) => (
                  <Avatar key={m.id} user={m} size="sm" className="ring-2 ring-surface" />
                ))}
              </div>
              {group.member_count > (group.member_preview?.length ?? 0) && (
                <span className="text-xs text-fg-secondary">+{group.member_count - (group.member_preview?.length ?? 0)}</span>
              )}
            </div>
            <p className="text-xs text-fg-tertiary">Includes people inherited from parent groups</p>
          </section>

          <section aria-labelledby={`boards-${group.id}`} className="flex flex-col gap-2">
            <SectionLabel id={`boards-${group.id}`}>Boards · {group.board_count}</SectionLabel>
            {boardsFailed ? (
              <p className="text-sm text-fg-secondary">Boards didn&rsquo;t load.</p>
            ) : boards === null ? (
              group.board_count > 0 ? <p className="text-sm text-fg-tertiary" aria-busy="true">Loading boards…</p> : <p className="text-sm text-fg-tertiary">No boards in this group.</p>
            ) : boards.length === 0 ? (
              <p className="text-sm text-fg-tertiary">No boards in this group.</p>
            ) : (
              <ListWell as="ul" label={`Boards in ${group.name}`}>
                {boards.map((b) => (
                  <ListRow key={b.id} as="li" interactive>
                    <Link to={`/boards/${b.id}`} className="flex-1 min-w-0 break-words text-fg hover:underline focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded inline-flex items-start gap-2"><span className="mt-1 text-fg-tertiary"><Glyph d={BOARD} /></span><span className="min-w-0 break-words">{b.name}</span></Link>
                    {typeof b.card_count === "number" && <span className="text-xs text-fg-tertiary whitespace-nowrap">{b.card_count} cards</span>}
                  </ListRow>
                ))}
              </ListWell>
            )}
          </section>

          {subgroups.length > 0 && (
            <section aria-labelledby={`subgroups-${group.id}`} className="flex flex-col gap-2">
              <SectionLabel id={`subgroups-${group.id}`}>Subgroups · {subgroups.length}</SectionLabel>
              <ListWell as="ul" label={`Subgroups of ${group.name}`}>
                {subgroups.map((s) => (
                  <ListRow key={s.id} as="li" interactive>
                    <button type="button" onClick={() => onSelect(s.id)} className={`flex-1 min-w-0 text-left break-words text-fg hover:underline ${tall} focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded`}>{s.name}</button>
                  </ListRow>
                ))}
              </ListWell>
            </section>
          )}
        </>
      )}
    </aside>
  );
}
