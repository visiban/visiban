import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import type { Group } from "../types";
import { createGroup } from "../api/groups";
import type { VisibleRow } from "../utils/groupsBrowser";
import { MAX_GROUP_LEVEL, groupLevel } from "../utils/groupParents";
import InlineGroupAddRow from "../components/Group/Browser/InlineGroupAddRow";

/** The server's reason for a refused create (`parent`, `name` or `detail`), or a plain fallback. */
function createError(err: unknown): string {
  const data = (err as { response?: { data?: { detail?: string; parent?: string[]; name?: string[] } } })?.response?.data;
  return data?.detail ?? data?.parent?.[0] ?? data?.name?.[0] ?? "Failed to create group.";
}

/**
 * In-place group creation for the Groups tree (#3030). One session at a time:
 * `parentId` is where the next group lands, and Tab moves it under the group
 * just created. The row renders after the last visible row of the parent's
 * subtree. Whether a viewer may add under a group is the same rule the New
 * group dialog's parent picker uses (admin on it, and room below level 6);
 * the server re-validates both.
 */
export default function useInlineGroupAdd({ rows, byId, expand, addGroup }: {
  rows: VisibleRow[];
  byId: ReadonlyMap<number, Group>;
  expand: (id: number) => void;
  addGroup: (g: Group) => void;
}) {
  const [parentId, setParentId] = useState<number | null>(null);
  const [createdIds, setCreatedIds] = useState<ReadonlySet<number>>(new Set());
  const last = useRef<Group | null>(null);

  const canAdd = useCallback(
    (g: Group) => !g.navigation_only && g.can_place_boards && groupLevel(g, byId) < MAX_GROUP_LEVEL,
    [byId],
  );

  const start = useCallback((g: Group) => {
    if (!canAdd(g)) return false;
    last.current = null;
    expand(g.id);
    setParentId(g.id);
    return true;
  }, [canAdd, expand]);

  const parentRef = useRef<number | null>(null);
  parentRef.current = parentId;
  const done = useCallback(() => {
    const from = parentRef.current;
    last.current = null;
    setParentId(null);
    // Focus goes back to the row the session started under, so the tree keeps its place.
    if (from !== null) setTimeout(() => document.querySelector<HTMLElement>(`[data-group-row="${from}"]`)?.focus(), 0);
  }, []);

  // The row sits after the parent's last visible descendant, so created siblings stay above it.
  const anchorId = useMemo(() => {
    if (parentId === null) return null;
    const p = rows.findIndex((r) => r.node.group.id === parentId);
    if (p < 0) return null;
    let i = p + 1;
    while (i < rows.length && rows[i].node.depth > rows[p].node.depth) i++;
    return rows[i - 1].node.group.id;
  }, [rows, parentId]);

  const rowAfter = (row: VisibleRow): ReactNode => {
    const parent = parentId !== null ? byId.get(parentId) : undefined;
    if (!parent || row.node.group.id !== anchorId) return null;
    const parentDepth = groupLevel(parent, byId) - 1;
    return (
      <InlineGroupAddRow
        key={`add-${parent.id}`}
        depth={parentDepth + 1}
        level={parentDepth + 2}
        parentName={parent.name}
        onCreate={async (name) => {
          try {
            const g = await createGroup({ name, parent: parent.id });
            addGroup(g);
            last.current = g;
            setCreatedIds((prev) => new Set(prev).add(g.id));
            return null;
          } catch (err) {
            return createError(err);
          }
        }}
        onIndent={() => {
          const g = last.current;
          if (!g) return false;
          last.current = null;
          setParentId(g.id);
          return true;
        }}
        onDone={done}
      />
    );
  };

  return { start, canAdd, rowAfter, createdIds, active: parentId !== null };
}
