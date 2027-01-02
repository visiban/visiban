import { useMemo, useRef, useState, type Ref } from "react";
import SelectDropdown from "../../Common/SelectDropdown";
import { Link } from "react-router-dom";
import type { BoardRole, Group, GroupMembership } from "../../../types";
import Avatar from "../../Common/Avatar";
import { FilterPill, PageHeading, SectionLabel, Button } from "../../Page/parts";
import AccessBadge from "../Browser/AccessBadge";
import AccessRuleCards from "./AccessRuleCards";
import { directRoleChange, effectiveGroupRole } from "./accessRoles";

const ROLES: BoardRole[] = ["admin", "member", "collaborator", "viewer"];
const label = (role: string) => role.charAt(0).toUpperCase() + role.slice(1);

type Filter = "all" | "direct" | "inherited";

/**
 * The group page's Access tab (#3034, artboard 8): everyone with access, the
 * role in effect and where it comes from. Group admins only; the page decides.
 * `canAdminister` answers whether the viewer administers a granting ancestor,
 * so an inherited row links there ("Change on X") or says "Ask an admin of X".
 */
export default function GroupAccessTab({
  group, members, total, loading = false, failed = false, onRetry, loadingMore = false, onLoadMore, descendantCount, subgroups,
  canAdminister, viewerIsSiteAdmin, onChangeRole, headingRef,
}: {
  group: Group;
  /** The rows loaded so far (a page at a time). */
  members: GroupMembership[];
  /** The server's count of listed people; "Showing N of M" and the All pill use it. */
  total: number;
  /** True until the first page answers: skeleton rows, never an empty list. */
  loading?: boolean;
  /** The first page could not be read: an error with Retry, never an empty list. */
  failed?: boolean;
  onRetry?: () => void;
  loadingMore?: boolean;
  /** Present while more pages remain on the server. */
  onLoadMore?: () => void;
  /** Every subgroup below, at any depth: inherited roles reach all of them. */
  descendantCount: number;
  /** The direct subgroups, listed in the side card. */
  subgroups: Group[];
  canAdminister: (groupId: number) => boolean;
  viewerIsSiteAdmin: boolean;
  /** Sends the change and re-reads the rows; resolves to an error message, or null on success. Never rejects. */
  onChangeRole: (userId: number, role: BoardRole) => Promise<string | null>;
  headingRef?: Ref<HTMLHeadingElement>;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<number | null>(null);
  // The role chosen in the open editor. Choosing only sets this; Save sends it.
  const [draft, setDraft] = useState<BoardRole>("member");
  const [error, setError] = useState<string | null>(null);
  // The row whose Change role button takes focus back when its editor closes
  // on a saved change or Escape, so focus never drops to the body.
  const restoreFocus = useRef<number | null>(null);

  const directCount = members.filter((m) => !m.is_inherited).length;
  const inheritedCount = members.length - directCount;
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return members.filter((m) => {
      if (filter === "direct" && m.is_inherited) return false;
      if (filter === "inherited" && !m.is_inherited) return false;
      if (!q) return true;
      const name = `${m.user.display_name ?? ""} ${m.user.username}`.toLowerCase();
      return name.includes(q);
    });
  }, [members, filter, query]);

  const custom = group.custom_direct_count ?? 0;
  const isRoot = group.parent == null;
  const loadFailed = failed && !loading && members.length === 0;
  const hasMore = !!onLoadMore && members.length < total;
  const startEdit = (userId: number, role: BoardRole) => { setError(null); setDraft(role); setEditing(userId); };
  const cancelEdit = (userId: number) => { restoreFocus.current = userId; setEditing(null); setError(null); };
  const changeRole = async (userId: number, role: BoardRole, current: BoardRole) => {
    setError(null);
    if (role === current) { cancelEdit(userId); return; }
    const message = await onChangeRole(userId, role);
    if (message) { setError(message); return; }
    restoreFocus.current = userId;
    setEditing(null);
  };

  return (
    <div className="flex flex-col gap-4" data-testid="group-access-tab">
      <PageHeading
        headingRef={headingRef}
        title="Access"
        accessory={custom > 0
          ? <AccessBadge variant="direct" label={`Custom access · ${custom} direct`} />
          // A root group has nothing to inherit, so it never says it does.
          : isRoot ? undefined : <AccessBadge variant="inherited" label="Inherits access" />}
      />
      <AccessRuleCards subgroupCount={descendantCount} />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
        <section aria-labelledby="access-people-heading" className="min-w-0 bg-surface border border-line rounded-lg flex flex-col">
          <h3 id="access-people-heading" className="sr-only">People with access</h3>
          <div className="flex flex-wrap items-center gap-2 p-4 border-b border-line">
            <div className="flex flex-wrap gap-2" role="group" aria-label="Filter people by source">
              <FilterPill label="All" count={loading || loadFailed ? undefined : total} selected={filter === "all"} onClick={() => setFilter("all")} />
              <FilterPill label="Direct" count={loading || hasMore ? undefined : directCount} selected={filter === "direct"} onClick={() => setFilter("direct")} />
              <FilterPill label="Inherited" count={loading || hasMore ? undefined : inheritedCount} selected={filter === "inherited"} onClick={() => setFilter("inherited")} />
            </div>
            <div className="relative ml-auto w-60 max-sm:w-full">
              <svg viewBox="0 0 16 16" className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-tertiary" aria-hidden="true" focusable="false">
                <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
                <path d="m10.5 10.5 3.5 3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search people"
                aria-label="Search people"
                className="h-8 max-sm:h-11 w-full rounded-md border border-line-strong bg-surface pl-8 pr-3 text-sm text-fg placeholder:text-fg-tertiary focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
              />
            </div>
          </div>
          <p role="status" className="sr-only">{loading ? "Loading people" : loadFailed ? "Couldn't load people" : `Showing ${rows.length} of ${total} people`}</p>
          <p role="alert" className={error ? "mx-4 mt-3 text-sm text-danger" : "sr-only"}>{error}</p>
          <table role="table" aria-busy={loading || undefined} className="w-full text-sm sm:table-fixed max-sm:block" data-testid="access-people-table">
            <caption className="sr-only">People with access to this group</caption>
            <thead role="rowgroup" className="max-sm:sr-only">
              <tr role="row" className="border-b border-line text-left">
                <th role="columnheader" scope="col" className="px-4 py-2 text-xs font-semibold uppercase tracking-wide text-fg-secondary sm:w-[26%]">Person</th>
                <th role="columnheader" scope="col" className="px-4 py-2 text-xs font-semibold uppercase tracking-wide text-fg-secondary sm:w-[22%]">Effective role</th>
                <th role="columnheader" scope="col" className="px-4 py-2 text-xs font-semibold uppercase tracking-wide text-fg-secondary sm:w-[28%]">Source</th>
                <th role="columnheader" scope="col" className="px-4 py-2 sm:w-[24%]"><span className="sr-only">Action</span></th>
              </tr>
            </thead>
            <tbody role="rowgroup" className="max-sm:block">
              {loading && [0, 1, 2].map((i) => (
                <tr role="row" key={`sk-${i}`} data-testid="access-skeleton-row" className="border-b border-line max-sm:block max-sm:px-4 max-sm:py-3">
                  <td role="cell" colSpan={4} className="px-4 py-3.5 max-sm:p-0"><div className="h-4 w-2/3 rounded bg-sunken" aria-hidden="true" /></td>
                </tr>
              ))}
              {!loading && rows.map((m) => {
                const change = directRoleChange(m);
                const source = m.inherited_from_group ?? null;
                const name = m.user.display_name || m.user.username;
                const locked = m.is_site_admin === true && !viewerIsSiteAdmin;
                return (
                  <tr role="row" key={`${m.is_inherited ? "i" : "d"}-${m.user.id}`} className="border-b border-line max-sm:flex max-sm:flex-wrap max-sm:gap-x-3 max-sm:gap-y-1 max-sm:py-3 max-sm:px-4">
                    <td role="cell" className="px-4 py-2.5 max-sm:p-0 max-sm:block max-sm:w-full">
                      <span className="flex items-center gap-2 min-w-0">
                        <Avatar user={m.user} size="sm" />
                        <span className="text-fg min-w-0 break-words">{name}</span>
                      </span>
                    </td>
                    <td role="cell" className="px-4 py-2.5 max-sm:p-0 max-sm:block">
                      <span className="text-fg">{m.has_all_content_access ? "Full access" : label(effectiveGroupRole(m))}</span>
                      {change && m.inherited_role && (
                        <span className="block text-xs text-fg-tertiary sm:whitespace-nowrap">
                          {change === "raised" ? `Raised here from ${label(m.inherited_role)}` : `Direct role here: ${label(m.role)}`}
                        </span>
                      )}
                    </td>
                    <td role="cell" className="px-4 py-2.5 max-sm:p-0 max-sm:block max-sm:min-w-0">
                      {m.is_inherited
                        ? <AccessBadge wrap variant="inherited" label={`Inherited from ${m.inherited_from ?? "a parent group"}`} />
                        : <AccessBadge variant="direct" label={change ? `Direct · ${change === "raised" ? "raises" : "below"} inherited role` : "Direct"} />}
                    </td>
                    <td role="cell" className="px-4 sm:pl-0 py-2.5 max-sm:p-0 max-sm:block max-sm:w-full max-sm:min-w-0 text-right max-sm:text-left">
                      {!m.is_inherited ? (
                        locked ? null : editing === m.user.id ? (
                          <span
                            className="inline-flex items-center gap-1.5 max-sm:flex-wrap"
                            // With the role list open, Escape belongs to the list (its escape-stack entry); the next one cancels (#3463).
                            onKeyDown={(e) => { if (e.key === "Escape" && !e.currentTarget.querySelector('[aria-expanded="true"]')) { e.stopPropagation(); cancelEdit(m.user.id); } }}
                          >
                            <SelectDropdown
                              autoFocus
                              phoneSheet
                              ariaLabel={`Role for ${name}`}
                              value={draft}
                              onChange={(v) => setDraft(v)}
                              className="[&>button]:h-8 max-sm:[&>button]:h-11"
                              options={ROLES.map((r) => ({ value: r, label: label(r) }))}
                            />
                            <Button variant="primary" aria-label={`Save role for ${name}`} onClick={() => void changeRole(m.user.id, draft, m.role)}>Save</Button>
                            <Button variant="quiet" aria-label={`Cancel role change for ${name}`} onClick={() => cancelEdit(m.user.id)}>Cancel</Button>
                          </span>
                        ) : (
                          <Button
                            buttonRef={(el) => { if (el && restoreFocus.current === m.user.id) { restoreFocus.current = null; el.focus(); } }}
                            onClick={() => startEdit(m.user.id, m.role)} aria-label={`Change role for ${name}`}>Change role</Button>
                        )
                      ) : source && canAdminister(source.id) ? (
                        <Link to={`/groups/${source.id}?tab=access`} className="text-info underline rounded max-w-full sm:inline-block focus:outline-none focus:ring-2 focus:ring-primary-emphasis max-sm:inline-flex max-sm:min-h-11 max-sm:items-center"><span className="min-w-0 break-words">Change on {source.name}</span></Link>
                      ) : (
                        <span className="text-fg-secondary break-words">Ask an admin of {m.inherited_from ?? "the parent group"}</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div role="alert" className={loadFailed ? "flex flex-wrap items-center gap-3 px-4 py-6 text-sm text-danger" : "sr-only"} data-testid={loadFailed ? "access-load-error" : undefined}>
            {loadFailed ? (
              <>
                <span>Couldn&apos;t load people.</span>
                {onRetry && <Button variant="secondary" onClick={onRetry}>Retry</Button>}
              </>
            ) : null}
          </div>
          {!loading && !loadFailed && rows.length === 0 && (
            <p className="px-4 py-6 text-sm text-fg-secondary">
              {hasMore ? `No match among the ${members.length} loaded. Load more to search the rest.` : "No people match."}
            </p>
          )}
          {hasMore && (
            <div className="flex items-center gap-3 px-4 py-3">
              <Button variant="secondary" onClick={onLoadMore} aria-busy={loadingMore || undefined} disabled={loadingMore}>{loadingMore ? "Loading…" : "Load more"}</Button>
              <span className="text-xs text-fg-secondary">{`Showing ${members.length} of ${total}`}</span>
            </div>
          )}
          <p className="mt-auto px-4 py-3 text-xs text-fg-secondary">Inherited rows can&apos;t be edited here. The link goes to the group that grants the role.</p>
        </section>
        <section aria-labelledby="access-subgroups-heading" className="min-w-0 bg-surface border border-line rounded-lg flex flex-col">
          <div className="px-3 py-2.5 border-b border-line"><SectionLabel id="access-subgroups-heading">Subgroups below</SectionLabel></div>
          {subgroups.length === 0 ? (
            <p className="px-3 py-4 text-sm text-fg-secondary">No subgroups.</p>
          ) : (
            <ul aria-label="Subgroups below">
              {subgroups.map((sg) => {
                const n = sg.custom_direct_count ?? 0;
                return (
                  <li key={sg.id} className="flex flex-wrap items-center gap-2 px-3 py-2.5 border-b border-line last:border-b-0">
                    <svg viewBox="0 0 16 16" className="h-4 w-4 shrink-0 text-fg-tertiary" aria-hidden="true" focusable="false">
                      <path d="M1.5 4.5a1 1 0 0 1 1-1h3.2l1.3 1.5h6.5a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
                    </svg>
                    <Link to={`/groups/${sg.id}`} className="flex-1 min-w-[8ch] break-words text-sm text-fg hover:underline rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis max-sm:min-h-11 max-sm:inline-flex max-sm:items-center"><span className="min-w-0 break-words">{sg.name}</span></Link>
                    {!sg.navigation_only && (n > 0
                      ? <AccessBadge variant="direct" label={`Custom +${n} direct`} />
                      : <AccessBadge variant="inherited" label="Inherits" />)}
                  </li>
                );
              })}
            </ul>
          )}
          <p className="px-3 py-3 text-xs text-fg-secondary">Custom here means someone has a direct role in that subgroup that is higher than the role they inherit.</p>
        </section>
      </div>
    </div>
  );
}
