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
  // Draft and serial-create bookkeeping live here, not in the row: the row sits after the
  // parent's last visible descendant, so each create can move (remount) it.
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const valueRef = useRef("");
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const pending = useRef(0);
  const createdHere = useRef(0);
  // Bumped by every reset (start, Esc, indent): a Tab waiting on an in-flight create checks it,
  // so finishing the session cancels the pending indent instead of reopening the row.
  const session = useRef(0);
  const draft = useCallback((v: string) => { valueRef.current = v; setValue(v); }, []);
  // Stable: only refs and state setters inside, so the callbacks below list it honestly.
  const reset = useCallback(() => { session.current += 1; last.current = null; createdHere.current = 0; pending.current = 0; chain.current = Promise.resolve(); draft(""); setError(null); }, [draft]);

  const canAdd = useCallback(
    (g: Group) => !g.navigation_only && g.can_place_boards && groupLevel(g, byId) < MAX_GROUP_LEVEL,
    [byId],
  );

  const start = useCallback((g: Group) => {
    if (!canAdd(g)) return false;
    reset();
    expand(g.id);
    setParentId(g.id);
    return true;
  }, [canAdd, expand, reset]);

  const parentRef = useRef<number | null>(null);
  parentRef.current = parentId;
  const done = useCallback(() => {
    const from = parentRef.current;
    reset();
    setParentId(null);
    // Focus goes back to the row the session started under, so the tree keeps its place.
    if (from !== null) setTimeout(() => document.querySelector<HTMLElement>(`[data-group-row="${from}"]`)?.focus(), 0);
  }, [reset]);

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
        value={value}
        error={error}
        onChange={(v) => { draft(v); setError(null); }}
        onSubmit={() => {
          const name = valueRef.current.trim();
          if (!name) return;
          draft("");
          setError(null);
          pending.current += 1;
          // A create that settles after Esc or a new session belongs to a session that is gone:
          // only the global tree state (the group and its Created tag) outlives it.
          const sessionAtStart = session.current;
          chain.current = chain.current.then(async () => {
            try {
              const g = await createGroup({ name, parent: parent.id });
              if (sessionAtStart === session.current) {
                last.current = g;
                createdHere.current += 1;
              }
              setCreatedIds((prev) => new Set(prev).add(g.id));
              addGroup(g);
            } catch (err) {
              if (sessionAtStart === session.current) {
                // Keep what was typed (unless a new name was started) and say why.
                if (!valueRef.current) draft(name);
                setError(createError(err));
              }
            } finally {
              if (sessionAtStart === session.current) pending.current -= 1;
            }
          });
        }}
        onTab={() => {
          if (createdHere.current === 0 && pending.current === 0) return false;
          // Wait for the creates in flight, so the indent has the new group's id.
          const sessionAtStart = session.current;
          void chain.current.then(() => {
            const g = last.current;
            if (!g || sessionAtStart !== session.current) return;
            // Text typed but not submitted stays in the box: Tab indents, it does not create or clear.
            const typed = valueRef.current;
            reset();
            draft(typed);
            setParentId(g.id);
          });
          return true;
        }}
        onDone={done}
      />
    );
  };

  return { start, canAdd, rowAfter, createdIds, active: parentId !== null };
}
