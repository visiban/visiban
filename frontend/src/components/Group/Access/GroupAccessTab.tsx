import { useMemo, useRef, useState, type Ref } from "react";
import { Link } from "react-router-dom";
import type { BoardRole, Group, GroupMembership } from "../../../types";
import Avatar from "../../Common/Avatar";
import { FilterPill, ListWell, PageHeading, SectionLabel, Button } from "../../Page/parts";
import AccessBadge from "../Browser/AccessBadge";
import AccessRuleCards from "./AccessRuleCards";
import { directRoleChange } from "./accessRoles";

const ROLES: BoardRole[] = ["admin", "member", "collaborator", "viewer"];
const label = (role: string) => role.charAt(0).toUpperCase() + role.slice(1);

type Filter = "all" | "direct" | "inherited";

/**
 * The group page's Access tab (#3034, artboard 8): everyone with access, the
 * role in effect and where it comes from. Group admins only; the page decides.
 * `canAdminister` answers whether the viewer administers a granting ancestor,
 * so an inherited row links there ("Change on X") or says "Ask an X admin".
 */
export default function GroupAccessTab({
  group, members, subgroups, canAdminister, viewerIsSiteAdmin, onChangeRole, headingRef,
}: {
  group: Group;
  members: GroupMembership[];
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
  const changeRole = async (userId: number, role: BoardRole) => {
    setError(null);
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
          : <AccessBadge variant="inherited" label="Inherits access" />}
      />
      <AccessRuleCards subgroupCount={subgroups.length} />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
        <section aria-labelledby="access-people-heading" className="min-w-0 bg-surface border border-line rounded-lg flex flex-col">
          <h3 id="access-people-heading" className="sr-only">People with access</h3>
          <div className="flex flex-wrap items-center gap-2 p-4 border-b border-line">
            <div className="flex flex-wrap gap-2" role="group" aria-label="Filter people by source">
              <FilterPill label="All" count={members.length} selected={filter === "all"} onClick={() => setFilter("all")} />
              <FilterPill label="Direct" count={directCount} selected={filter === "direct"} onClick={() => setFilter("direct")} />
              <FilterPill label="Inherited" count={inheritedCount} selected={filter === "inherited"} onClick={() => setFilter("inherited")} />
            </div>
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search people"
              aria-label="Search people"
              className="ml-auto h-8 max-sm:h-11 w-60 max-sm:w-full rounded-md border border-line-strong bg-surface px-3 text-sm text-fg placeholder:text-fg-tertiary focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
            />
          </div>
          <p role="status" className="sr-only">{`Showing ${rows.length} of ${members.length} people`}</p>
          {error && <p role="alert" className="mx-4 mt-3 text-sm text-danger">{error}</p>}
          <table role="table" className="w-full text-sm max-sm:block" data-testid="access-people-table">
            <caption className="sr-only">People with access to this group</caption>
            <thead role="rowgroup" className="max-sm:sr-only">
              <tr role="row" className="border-b border-line text-left">
                <th role="columnheader" scope="col" className="px-4 py-2 text-xs font-semibold uppercase tracking-wide text-fg-secondary">Person</th>
                <th role="columnheader" scope="col" className="px-4 py-2 text-xs font-semibold uppercase tracking-wide text-fg-secondary">Effective role</th>
                <th role="columnheader" scope="col" className="px-4 py-2 text-xs font-semibold uppercase tracking-wide text-fg-secondary">Source</th>
                <th role="columnheader" scope="col" className="px-4 py-2"><span className="sr-only">Action</span></th>
              </tr>
            </thead>
            <tbody role="rowgroup" className="max-sm:block">
              {rows.map((m) => {
                const change = directRoleChange(m);
                const source = m.inherited_from_group ?? null;
                const name = m.user.display_name || m.user.username;
                const locked = m.is_site_admin === true && !viewerIsSiteAdmin;
                return (
                  <tr role="row" key={`${m.is_inherited ? "i" : "d"}-${m.user.id}`} className="border-b border-line max-sm:flex max-sm:flex-wrap max-sm:gap-x-3 max-sm:gap-y-1 max-sm:py-3 max-sm:px-4">
                    <td role="cell" className="px-4 py-2.5 max-sm:p-0 max-sm:block max-sm:w-full">
                      <span className="flex items-center gap-2 min-w-0">
                        <Avatar user={m.user} size="sm" />
                        <span className="text-fg break-words min-w-0">{name}</span>
                      </span>
                    </td>
                    <td role="cell" className="px-4 py-2.5 max-sm:p-0 max-sm:block">
                      <span className="text-fg">{m.has_all_content_access ? "Full access" : label(m.role)}</span>
                      {change && m.inherited_role && (
                        <span className="block text-xs text-fg-tertiary">
                          {change === "raised" ? "Raised" : "Lowered"} here from {label(m.inherited_role)}
                        </span>
                      )}
                    </td>
                    <td role="cell" className="px-4 py-2.5 max-sm:p-0 max-sm:block">
                      {m.is_inherited
                        ? <AccessBadge variant="inherited" label={`Inherited from ${m.inherited_from ?? "a parent group"}`} />
                        : <AccessBadge variant="direct" label={change ? `Direct · ${change === "raised" ? "raises" : "lowers"} inherited role` : "Direct"} />}
                    </td>
                    <td role="cell" className="px-4 py-2.5 max-sm:p-0 max-sm:block max-sm:w-full text-right max-sm:text-left">
                      {!m.is_inherited ? (
                        locked ? null : editing === m.user.id ? (
                          <select
                            autoFocus
                            aria-label={`Role for ${name}`}
                            defaultValue={m.role}
                            onChange={(e) => void changeRole(m.user.id, e.target.value as BoardRole)}
                            onKeyDown={(e) => { if (e.key === "Escape") { restoreFocus.current = m.user.id; setEditing(null); } }}
                            onBlur={() => setEditing(null)}
                            className="h-8 max-sm:h-11 rounded-md border border-line-strong bg-surface px-2 text-sm text-fg focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
                          >
                            {ROLES.map((r) => <option key={r} value={r}>{label(r)}</option>)}
                          </select>
                        ) : (
                          <Button
                            buttonRef={(el) => { if (el && restoreFocus.current === m.user.id) { restoreFocus.current = null; el.focus(); } }}
                            onClick={() => setEditing(m.user.id)} aria-label={`Change role for ${name}`}>Change role</Button>
                        )
                      ) : source && canAdminister(source.id) ? (
                        <Link to={`/groups/${source.id}?tab=access`} className="text-info underline rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">Change on {source.name}</Link>
                      ) : (
                        <span className="text-fg-secondary">Ask an {m.inherited_from ?? "parent group"} admin</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {rows.length === 0 && <p className="px-4 py-6 text-sm text-fg-secondary">No people match.</p>}
          <p className="mt-auto px-4 py-3 text-xs text-fg-secondary">Inherited rows can&apos;t be edited here. The link goes to the group that grants the role.</p>
        </section>
        <section aria-labelledby="access-subgroups-heading" className="min-w-0 bg-surface border border-line rounded-lg flex flex-col">
          <div className="px-3 py-2.5 border-b border-line"><SectionLabel id="access-subgroups-heading">Subgroups below</SectionLabel></div>
          {subgroups.length === 0 ? (
            <p className="px-3 py-4 text-sm text-fg-secondary">No subgroups.</p>
          ) : (
            <ListWell as="ul" label="Subgroups below">
              {subgroups.map((sg) => {
                const n = sg.custom_direct_count ?? 0;
                return (
                  <li key={sg.id} className="flex items-center gap-2 px-3 py-2.5 border-b border-line last:border-b-0">
                    <Link to={`/groups/${sg.id}`} className="flex-1 min-w-0 break-words text-fg hover:underline rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis max-sm:min-h-11 max-sm:inline-flex max-sm:items-center">{sg.name}</Link>
                    {!sg.navigation_only && (n > 0
                      ? <AccessBadge variant="direct" label={`Custom +${n} direct`} />
                      : <AccessBadge variant="inherited" label="Inherits" />)}
                  </li>
                );
              })}
            </ListWell>
          )}
          <p className="px-3 py-3 text-xs text-fg-secondary">Custom here means someone has a direct role in that subgroup, on top of everything it inherits.</p>
        </section>
      </div>
    </div>
  );
}
