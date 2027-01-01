import { useEffect, useState } from "react";
import { getGroupDescendantBoardsPaged, listAllGroups } from "../../api/groups";
import type { Group } from "../../types";

interface Props {
  groupId: number;
  /** Deleting a subgroup also ends access to its boards that came from a group above it. */
  isSubgroup: boolean;
  /** The page already knows of a subgroup. Used only until the count is read, or if that fails. */
  hasSubgroups: boolean;
  /** False for an all-content account, which keeps every board whatever is deleted. */
  mayLoseAccess: boolean;
}

/** Subgroups of `rootId` at every depth. */
function countDescendants(groups: Group[], rootId: number): number {
  const found = new Set<number>([rootId]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const g of groups) {
      if (g.parent != null && found.has(g.parent) && !found.has(g.id)) {
        found.add(g.id);
        grew = true;
      }
    }
  }
  return found.size - 1;
}

/**
 * What "Delete group" does (#3669, docs/features/groups.md): subgroups are deleted, boards are not.
 * Every board in the subtree becomes a personal board, so access that came from any group ends,
 * including a role inherited from a group above the deleted one. Whoever may delete the group is an
 * admin of the whole subtree, so both counts are complete. They are read each time the dialog opens
 * (the shell's group list can be stale), and no number is stated while a read is pending or failed.
 */
export default function GroupDeleteImpact({ groupId, isSubgroup, hasSubgroups, mayLoseAccess }: Props) {
  const [boardCount, setBoardCount] = useState<number | null>(null);
  const [subgroupCount, setSubgroupCount] = useState<number | null>(null);

  useEffect(() => {
    let live = true;
    setBoardCount(null);
    setSubgroupCount(null);
    // One row is enough: only `count` is read. A failed read leaves its count unknown.
    getGroupDescendantBoardsPaged(groupId, 0, 1)
      .then((page) => { if (live) setBoardCount(page.count); })
      .catch(() => {});
    listAllGroups()
      .then((groups) => { if (live) setSubgroupCount(countDescendants(groups, groupId)); })
      .catch(() => {});
    return () => { live = false; };
  }, [groupId]);

  const deletesSubgroups = subgroupCount === null ? hasSubgroups : subgroupCount > 0;
  const subgroups = subgroupCount === null ? "subgroups" : subgroupCount === 1 ? "1 subgroup" : `${subgroupCount} subgroups`;
  const where = deletesSubgroups ? "the group and its subgroups" : "the group";
  const source = isSubgroup
    ? "a group, including a group above this one,"
    : deletesSubgroups ? "these groups" : "the group";
  const lose = (them: string) =>
    `people whose access to ${them} came only through ${source} lose it.${mayLoseAccess ? " That may include you." : ""}`;

  return (
    <div className="mb-4 flex flex-col gap-2 text-sm">
      <p className="text-fg-tertiary">This permanently deletes the group{deletesSubgroups ? ` and its ${subgroups}` : ""}.</p>
      {/* Mounted before the count arrives, so the change is announced. */}
      <p role="status" aria-live="polite" aria-atomic="true" className="text-fg-tertiary">
        {boardCount === null
          ? `Boards are not deleted. Any board in ${where} becomes a personal board, and ${lose("it")}`
          : boardCount === 0
            ? `There are no boards in ${where}.`
            : boardCount === 1
              ? `The board in ${where} is not deleted. It becomes a personal board, and ${lose("it")}`
              : `The ${boardCount} boards in ${where} are not deleted. They become personal boards, and ${lose("them")}`}
      </p>
      <p className="text-danger">This cannot be undone.</p>
    </div>
  );
}
