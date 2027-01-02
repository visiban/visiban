import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import type { Group, User, GroupHistoryEntry } from "../types";
import Navbar from "../components/Layout/Navbar";
import { Button, FilterPill, PageHeading } from "../components/Page";
import GroupTree, { GroupTreeHeader } from "../components/Group/Browser/GroupTree";
import useInlineGroupAdd from "../hooks/useInlineGroupAdd";
import GroupDetailPanel from "../components/Group/Browser/GroupDetailPanel";
import { OrganizeDnd, OrganizeDropSlot, OrganizeGrip } from "../components/Group/Browser/GroupOrganize";
import { organizeHint } from "../utils/groupOrganize";
import MoveGroupDialog from "../components/Group/MoveGroupDialog";
import { useUndoMoveToast } from "../components/Group/useUndoMoveToast";
import { canMoveGroup } from "../utils/groupParents";
import GroupsPhoneDrillDown from "../components/Group/Browser/GroupsPhoneDrillDown";
import NonAdminBanner from "../components/Group/Browser/NonAdminBanner";
import { GroupTreeSkeleton, GroupsEmptyState, GroupsLoadError, GroupsNoResults } from "../components/Group/Browser/GroupsBrowserStatus";
import { useIsPhoneViewport } from "../hooks/useIsPhoneViewport";
import CreateGroupModal from "../components/Group/CreateGroupModal";
import ImportDialogs from "../components/Board/ImportDialogs";
import { useInstanceFlags } from "../contexts/InstanceFlagsContext";
import { DEMO_IMPORT_REASON } from "../constants/demoCopy";
import { explainDemoRefusal } from "../utils/demoRefusal";
import { publishPageActions } from "../utils/pageActions";
import { useShellNavData } from "../contexts/ShellNavContext";
import { useDropUnreadableGroup } from "../hooks/useDropUnreadableGroup";
import { useGroupTreeCollapse } from "../hooks/useGroupTreeCollapse";
import { useEscapeStack } from "../hooks/useEscapeStack";
import { shouldIgnoreShortcut } from "../utils/keyboard";
import { getGroup, starGroup, unstarGroup } from "../api/groups";
import { useGroupSocket } from "../hooks/useGroupSocket";
import type { BoardEvent } from "../hooks/useBoardSocket";
import {
  GROUP_CHIPS, buildBrowserTree, chipCounts, deepestLevel, groupPath, resolveUrlPosition, visibleRows, type GroupChip,
} from "../utils/groupsBrowser";
import { singleKeyShortcutBlocked, useSingleKeyShortcuts } from "../utils/singleKeyShortcuts";
import SingleKeyHint from "../components/Common/SingleKeyHint";

/** Escape in the search box clears the query (registry in hooks/useEscapeStack.ts). */
export const GROUPS_SEARCH_ESCAPE_PRIORITY = 22;

/**
 * The Groups browser (#3029): every group the viewer can see as one tree,
 * with search, filter chips and a detail panel. Reads the shell's full group
 * list (`listAllGroups` in `useLoadShellNavData`) instead of fetching again.
 */

/** "1 group", "3 groups": the counts on this page can be 1. */
function countOf(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
export default function GroupsPage({ user, onLogout, onUserUpdated }: {
  user: User;
  onLogout: () => void;
  onUserUpdated: (user: User) => void;
}) {
  const singleKeys = useSingleKeyShortcuts();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { groups, loading, loadFailed, reloadNav, addGroup, removeGroup } = useShellNavData();
  const phone = useIsPhoneViewport();
  const { collapsed, toggle } = useGroupTreeCollapse(user.id);
  const [query, setQuery] = useState("");
  const [chip, setChip] = useState<GroupChip>("all");
  const [selectedId, setSelectedIdRaw] = useState<number | null>(null);
  // True once the user (click or keyboard) chose the selection; the automatic first-row
  // selection leaves it false, so "New group" does not claim a parent nobody picked.
  const [userSelected, setUserSelected] = useState(false);
  const setSelectedId = useCallback((id: number | null) => { setUserSelected(true); setSelectedIdRaw(id); }, []);
  const [creating, setCreating] = useState<{ parent?: Group } | null>(null);
  const [moving, setMovingState] = useState<{ group: Group; target?: number | null } | null>(null);
  const setMoving = useCallback((group: Group) => setMovingState({ group }), []);
  // Import (#3441): Home's dialog and Home's rule. Any signed-in user, except in demo mode.
  const demoMode = useInstanceFlags().demo_mode;
  const [importing, setImporting] = useState(false);
  const closeImport = useCallback(() => setImporting(false), []);
  // Organize mode (#3031, artboard 3): grips and drag and drop, for people who can move some group.
  const [organize, setOrganize] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  const byId = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups]);
  const tree = useMemo(() => buildBrowserTree(groups), [groups]);
  const counts = useMemo(() => chipCounts(groups), [groups]);
  const rows = useMemo(() => visibleRows(tree, { query, chip, collapsed }), [tree, query, chip, collapsed]);
  const manageable = counts.admin;
  // Read-only viewer: administers nothing. New group stays (any signed-in user may start a top-level group).
  const readOnly = !loading && !loadFailed && groups.length > 0 && manageable === 0 && !user.is_site_admin;
  // The I'm admin chip is absent for viewers who administer nothing.
  // While loading the counts are 0, so the chip is kept (its slot is reserved at the row's end): it
  // then drops out after load only for viewers who administer nothing, and nothing else shifts.
  const chips = GROUP_CHIPS.filter((c) => c.key !== "admin" || loading || manageable > 0);
  // The phone drill-down carries its own title row (level name, Back), in place of the page heading.
  const phoneDrill = phone && !loadFailed && (loading || groups.length > 0);
  const canCreate = manageable > 0 || !!user.is_site_admin;
  const filtering = query.trim() !== "" || chip !== "all";
  const matchCount = rows.filter((r) => !r.context).length;

  // The URL is the position on every width (`?group=` the open detail, else `?in=` the level), so a
  // shared link and a resize between phone and wide keep one source of truth.
  const urlCurrent = resolveUrlPosition(params, byId).current;
  const urlId = urlCurrent?.id ?? null;
  // Ids this component wrote to `?group=` that the router has not echoed back yet, oldest first. A
  // stale echo (fast arrowing: the URL still says an older pick) must not undo a newer pick.
  const pendingWrites = useRef<number[]>([]);
  useEffect(() => {
    if (phone || urlId === null) return;
    const at = pendingWrites.current.indexOf(urlId);
    if (at >= 0) {
      pendingWrites.current.splice(0, at + 1);
      return;
    }
    pendingWrites.current = [];
    setSelectedId(urlId);
  }, [phone, urlId, setSelectedId]);

  // Keep a selection on screen: the first row when nothing (or a hidden row) is selected.
  // Not on a phone: the wide tree is not rendered there, so its first row is invisible.
  useEffect(() => {
    if (phone || rows.length === 0) return;
    if (selectedId !== null && rows.some((r) => r.node.group.id === selectedId)) return;
    // The link's position wins over the first row (both effects run on the same render).
    const fromUrl = urlId !== null && rows.some((r) => r.node.group.id === urlId);
    setSelectedIdRaw(fromUrl ? urlId : rows[0].node.group.id);
    // The chosen row is gone (deleted or filtered out): the fallback is automatic again, so
    // "New group" does not claim a parent nobody picked (the URL's ?in= level is not a pick).
    setUserSelected(false);
  }, [phone, rows, selectedId, urlId]);

  // A pick in the wide tree is written to `?group=` (replace: browsing rows is not navigation).
  const selectWide = useCallback((id: number) => {
    setSelectedId(id);
    pendingWrites.current.push(id);
    // ?in is the picked group's parent level, as the phone drill-down writes it, so both layouts store one position.
    const parent = byId.get(id)?.parent ?? null;
    setParams((prev) => {
      const p = new URLSearchParams(prev);
      p.set("group", String(id));
      if (parent !== null && byId.has(parent)) p.set("in", String(parent));
      else p.delete("in");
      return p;
    }, { replace: true });
  }, [setParams, byId, setSelectedId]);

  // On a phone the drill-down owns the position: the same resolution it uses (an unresolvable
  // `?group` falls back to the level). The socket and n follow it, never the hidden wide tree.
  const selected = phone ? urlCurrent : selectedId !== null ? byId.get(selectedId) ?? null : null;
  // One predicate for the phone root's "+ New group" bar and n: the root has no level, and
  // top-level New group stays open to every signed-in user (owner decision).
  const phoneRootCreate = phoneDrill && !loading && urlCurrent === null;

  const onStar = useCallback((group: Group) => {
    const next = !group.is_starred;
    addGroup({ ...group, is_starred: next });
    (next ? starGroup(group.id) : unstarGroup(group.id)).catch(() => addGroup({ ...group, is_starred: !next }));
  }, [addGroup]);

  // Realtime (#3029): one socket, on the selected group's channel. One per
  // row would open 60+ sockets; the selected group is the one whose detail is
  // on screen, and its channel also carries its subgroups' create events.
  // Payloads omit the per-viewer fields (can_place_boards, current_user_role),
  // so a changed or new group is re-read over REST rather than merged.
  const onGroupEvent = useCallback((evt: BoardEvent) => {
    const id = typeof evt.data.id === "number" ? evt.data.id : null;
    if (id === null) return;
    if (evt.event === "group.updated" || evt.event === "group.created") {
      getGroup(id).then(addGroup).catch(() => { /* a group we can no longer read stays until the next load */ });
    } else if (evt.event === "group.deleted") {
      removeGroup(id);
    } else if (evt.event === "group.star_changed" && evt.data.user_id === user.id) {
      const listed = byId.get(id);
      if (listed) addGroup({ ...listed, is_starred: !!evt.data.is_starred });
    }
  }, [addGroup, removeGroup, byId, user.id]);
  useGroupSocket(selected && !selected.navigation_only ? selected.id : null, onGroupEvent);

  // Move to… (#3031) and its undo toast with ⌘Z / Ctrl+Z (#3032). After an
  // undo the group is re-read: its parent and per-viewer fields changed back.
  const { announceMove } = useUndoMoveToast(useCallback((entry: GroupHistoryEntry) => {
    if (entry.group.id === null) return;
    getGroup(entry.group.id).then(addGroup).catch(() => { /* converges on the next load */ });
  }, [addGroup]));
  const dropUnreadableGroup = useDropUnreadableGroup();
  const mayMove = useCallback((g: Group) => canMoveGroup(g, byId, user.can_access_all_content === true), [byId, user.can_access_all_content]);
  const canOrganize = useMemo(() => groups.some((g) => mayMove(g)), [groups, mayMove]);
  // Rights can change under an open page (socket, role change): Organize ends with them.
  useEffect(() => { if (!canOrganize) setOrganize(false); }, [canOrganize]);

  const inlineAdd = useInlineGroupAdd({ rows, byId, expand: (id) => toggle(id, false), addGroup });
  const startSubgroup = useCallback((group: Group) => setCreating({ parent: group }), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || singleKeyShortcutBlocked(e) || shouldIgnoreShortcut(e.target)) return;
      if (document.querySelector("[aria-modal='true']")) return;
      if (e.key === "/") {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (e.key === "n" && selected && selected.can_place_boards && !selected.navigation_only) {
        e.preventDefault();
        // The wide tree adds inline; the phone drill-down has no tree row, so it opens the modal.
        if (phone) startSubgroup(selected); else inlineAdd.start(selected);
      } else if ((e.key === "m" || e.key === "M") && !e.shiftKey && selected && mayMove(selected)) {
        e.preventDefault();
        setMoving(selected);
      } else if (e.key === "n" && phoneRootCreate) {
        // Phone root: the only visible add is a top-level group.
        e.preventDefault();
        setCreating({});
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [selected, inlineAdd, startSubgroup, phone, phoneRootCreate, mayMove, setMoving]);

  // The same ⌘K command as Home (#3024); disabled with the reason while one of the page's dialogs is open.
  const modalOpen = importing || creating !== null || moving !== null;
  useEffect(() => publishPageActions([{
    id: "import-board",
    label: "Import board",
    disabledReason: demoMode ? DEMO_IMPORT_REASON : modalOpen ? "Close the open dialog first" : undefined,
    run: () => { if (!demoMode && !modalOpen) setImporting(true); },
  }]), [demoMode, modalOpen]);

  useEscapeStack(() => {
    if (document.activeElement !== searchRef.current || query === "") return false;
    setQuery("");
    return true;
  }, GROUPS_SEARCH_ESCAPE_PRIORITY);

  const clearFilters = () => {
    setQuery("");
    setChip("all");
    searchRef.current?.focus();
  };

  const importButton = (
    <Button
      variant="secondary"
      className={`[@media(pointer:coarse)]:min-h-11 ${demoMode ? "opacity-40 cursor-not-allowed" : ""}`}
      onClick={() => { if (demoMode) explainDemoRefusal(DEMO_IMPORT_REASON); else setImporting(true); }}
      {...(demoMode ? { "aria-disabled": true, "aria-label": `Import. ${DEMO_IMPORT_REASON}`, title: DEMO_IMPORT_REASON } : {})}
    >
      Import
    </Button>
  );
  // The empty state carries its own Import, so it is not offered twice.
  const noGroups = !loading && !loadFailed && groups.length === 0;
  const headingActions = loading || noGroups ? undefined : (
    <div className="flex items-center gap-2">
      {importButton}
      {!phone && !loadFailed && <Button variant="primary" onClick={() => setCreating({ parent: userSelected ? selected ?? undefined : undefined })}>New group</Button>}
    </div>
  );

  return (
    <div className="h-full bg-page flex flex-col">
      <Navbar user={user} onLogout={onLogout} onUserUpdated={onUserUpdated} breadcrumb={[{ label: "Groups" }]} />
      <main className="flex-1 min-h-0 relative overflow-y-auto lg:overflow-hidden flex flex-col gap-4 px-6 max-sm:px-4 pt-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
        {phoneDrill ? <h1 className="sr-only">Groups</h1> : <PageHeading
          title="Groups"
          description={loading || loadFailed ? undefined : groups.length === 0 ? "You aren’t in any groups yet" : readOnly ? `${countOf(groups.length, "group")} you can see` : `${countOf(groups.length, "group")} you can see · ${manageable} you can manage`}
          actions={headingActions}
        />}
        {readOnly && <NonAdminBanner askGroupId={selected?.id ?? selectedId ?? groups[0]?.id ?? null} />}
        {loadFailed && !loading ? (
          <section aria-label="Group tree" className="flex-1 min-h-0 flex flex-col justify-center bg-surface border border-line rounded-lg">
            <GroupsLoadError onRetry={() => reloadNav?.()} onHome={() => void navigate("/")} />
          </section>
        ) : !loading && groups.length === 0 ? (
          <section aria-label="Group tree" className="flex-1 min-h-0 flex flex-col justify-center bg-surface border border-line rounded-lg">
            <GroupsEmptyState onCreate={() => setCreating({})} importAction={importButton} />
          </section>
        ) : phoneDrill ? (
          <GroupsPhoneDrillDown importAction={loading ? undefined : importButton} user={user} groups={groups} loading={loading} canCreateTop={canCreate} onStar={onStar} onCreate={(parent) => setCreating({ parent })} mayMove={mayMove} onMove={setMoving} />
        ) : (
          <>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-[340px] max-sm:w-full">
              <svg viewBox="0 0 16 16" className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-fg-tertiary" aria-hidden="true" focusable="false">
                <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
                <path d="m10.5 10.5 3 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
              <input
                ref={searchRef}
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search groups"
                aria-label="Search groups"
                aria-keyshortcuts={singleKeys ? "/" : undefined}
                className="w-full h-9 max-sm:h-11 pl-9 pr-11 bg-surface border border-line rounded-md text-sm text-fg placeholder:text-fg-muted focus:outline-none focus:ring-2 focus:ring-primary-emphasis [&::-webkit-search-cancel-button]:hidden"
              />
              {query ? (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => { setQuery(""); searchRef.current?.focus(); }}
                  className="absolute right-1 top-1/2 -translate-y-1/2 w-8 h-8 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:h-11 inline-flex items-center justify-center rounded text-fg-tertiary hover:text-fg focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
                >
                  <svg viewBox="0 0 12 12" className="w-3 h-3" aria-hidden="true" focusable="false"><path d="m3 3 6 6M9 3 3 9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
                </button>
              ) : (
                <SingleKeyHint aria-hidden="true" className="[@media(pointer:coarse)]:hidden absolute right-2 top-1/2 -translate-y-1/2 text-xs px-1.5 py-0.5 bg-sunken border border-line rounded text-fg-muted">/</SingleKeyHint>
              )}
            </div>
            {/* While loading the chips stay, without counts: "All 0" would read as "no groups". */}
            {chips.map((c) => (
              <FilterPill key={c.key} label={c.label} count={loading ? undefined : counts[c.key]} selected={chip === c.key} onClick={() => setChip(c.key)} />
            ))}
            {canOrganize && (
              <Button variant={organize ? "primary" : "secondary"} aria-pressed={organize} onClick={() => setOrganize((o) => !o)} className="ml-auto">
                Organize
              </Button>
            )}
            <span role="status" className="text-sm text-fg-secondary">
              {filtering && rows.length > 0 ? `${countOf(matchCount, "match", "matches")} in ${countOf(rows.length, "row")}` : ""}
            </span>
          </div>

          <div className="flex-1 min-h-0 flex gap-4 max-lg:flex-col">
            <section aria-label="Group tree" className="flex-1 min-w-0 lg:min-h-[320px] flex flex-col bg-surface border border-line rounded-lg">
              <GroupTreeHeader />
              <div className="lg:flex-1 lg:min-h-0 relative lg:overflow-y-auto">
                {loading ? (
                  <GroupTreeSkeleton />
                ) : rows.length === 0 && filtering ? (
                  <GroupsNoResults query={query} canCreate={canCreate} onClear={clearFilters} onCreate={() => setCreating({})} />
                ) : (
                  <OrganizeDnd
                    enabled={organize}
                    groups={groups}
                    rows={rows}
                    onToggle={(id, collapse) => { if (!filtering) toggle(id, collapse); }}
                    onDrop={(group, parent) => setMovingState({ group, target: parent })}
                  >
                  <GroupTree
                    label="Groups"
                    filtering={filtering}
                    rows={rows}
                    selectedId={selectedId}
                    onSelect={selectWide}
                    onToggle={(id, collapse) => { if (!filtering) toggle(id, collapse); }}
                    onOpen={(id) => { if (!byId.get(id)?.navigation_only) void navigate(`/groups/${id}`); }}
                    onStar={onStar}
                    createdIds={inlineAdd.createdIds}
                    rowAfter={inlineAdd.rowAfter}
                    rowLead={organize ? (row) => <OrganizeGrip group={row.node.group} enabled={mayMove(row.node.group)} /> : undefined}
                    rowActions={(row) => (<>
                      {organize && <OrganizeDropSlot group={row.node.group} />}
                      {inlineAdd.canAdd(row.node.group) && (
                      <button
                        type="button"
                        tabIndex={-1}
                        aria-label={`Add subgroup to ${row.node.group.name}`}
                        title="Add subgroup (n)"
                        onClick={(e) => { e.stopPropagation(); selectWide(row.node.group.id); inlineAdd.start(row.node.group); }}
                        className="ml-2 w-6 h-6 max-sm:w-11 max-sm:h-11 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:h-11 shrink-0 inline-flex items-center justify-center rounded border border-line bg-surface text-fg-secondary hover:text-fg hover:bg-surface-hover opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 focus:opacity-100 [@media(pointer:coarse)]:opacity-100 [@media(hover:none)]:opacity-100 focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
                      >
                        <svg viewBox="0 0 12 12" className="w-3 h-3" aria-hidden="true" focusable="false"><path d="M6 2v8M2 6h8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
                      </button>
                      )}
                    </>)}
                  />
                  </OrganizeDnd>
                )}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-t border-line text-xs text-fg-secondary">
                {loading ? <span aria-hidden="true">&nbsp;</span> : filtering ? (
                  <span>Ancestors stay visible, dimmed, so you can see where each match lives</span>
                ) : organize ? (
                  <span>{organizeHint(singleKeys)}</span>
                ) : (
                  <>
                    <span>{countOf(groups.length, "group")} · deepest branch is {countOf(deepestLevel(tree), "level")}</span>
                    <span>Hollow shape = health inherited from the parent</span>
                  </>
                )}
              </div>
            </section>
            {selected && (
              <GroupDetailPanel
                user={user}
                group={selected}
                path={groupPath(selected, byId)}
                subgroups={groups.filter((g) => g.parent === selected.id).sort((a, b) => a.name.localeCompare(b.name))}
                onStar={onStar}
                onStartSubgroup={startSubgroup}
                onSelect={selectWide}
                onMove={mayMove(selected) ? setMoving : undefined}
              />
            )}
          </div>
          </>
        )}
      </main>
      {moving && (
        <MoveGroupDialog
          group={moving.group}
          initialTarget={moving.target}
          groups={groups}
          placement={phone ? "bottom" : "center"}
          onClose={() => setMovingState(null)}
          onMoved={(result, parentName, canUndo) => {
            setMovingState(null);
            addGroup(result.group);
            void dropUnreadableGroup(result.group).then((dropped) => {
              if (!dropped) announceMove({ groupId: result.group.id, groupName: result.group.name, parentName, entryId: result.history_entry_id, canUndo });
            });
          }}
        />
      )}
      {importing && <ImportDialogs dateFormat={user.date_format} onClose={closeImport} />}
      {creating && (
        <CreateGroupModal
          parentGroup={creating.parent}
          onCreated={(g) => { addGroup(g); if (phone) setSelectedId(g.id); else selectWide(g.id); }}
          onClose={() => setCreating(null)}
        />
      )}
    </div>
  );
}
