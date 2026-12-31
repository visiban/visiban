import { useEffect, useState } from "react";
import { getGroupDescendantBoardsPaged } from "../../api/groups";

interface Props {
  groupId: number;
  /** Subgroups at every depth, which are deleted too. `null` when the group has some but the count is not known. */
  subgroupCount: number | null;
}

/**
 * What "Delete group" does (#3669, docs/features/groups.md): subgroups are deleted, boards are not.
 * Every board in the subtree becomes a personal board, so access that came only from a deleted group
 * ends. Whoever may delete the group is an admin of the whole subtree, so the descendant-boards count
 * is all of its boards. While it loads, or if the read fails, no number is stated.
 */
export default function GroupDeleteImpact({ groupId, subgroupCount }: Props) {
  const [boardCount, setBoardCount] = useState<number | null>(null);

  useEffect(() => {
    let live = true;
    setBoardCount(null);
    // One row is enough: only `count` is read.
    getGroupDescendantBoardsPaged(groupId, 0, 1)
      .then((page) => { if (live) setBoardCount(page.count); })
      .catch(() => { if (live) setBoardCount(null); });
    return () => { live = false; };
  }, [groupId]);

  const hasSubgroups = subgroupCount !== 0;
  const subgroups = subgroupCount === null ? "subgroups" : subgroupCount === 1 ? "1 subgroup" : `${subgroupCount} subgroups`;
  const where = hasSubgroups ? "the group and its subgroups" : "the group";
  const through = hasSubgroups ? "these groups" : "the group";

  return (
    <div className="mb-4 flex flex-col gap-2 text-sm text-fg-tertiary">
      <p>This permanently deletes the group{hasSubgroups ? ` and its ${subgroups}` : ""}. This cannot be undone.</p>
      {/* Mounted before the count arrives, so the change is announced. */}
      <p role="status" aria-live="polite" aria-atomic="true">
        {boardCount === null
          ? `No boards are deleted. Any board in ${where} becomes a personal board, and people who had access to it through ${through} lose that access.`
          : boardCount === 0
            ? `There are no boards in ${where}.`
            : boardCount === 1
              ? `The 1 board in ${where} is not deleted. It becomes a personal board, and people who had access to it through ${through} lose that access.`
              : `The ${boardCount} boards in ${where} are not deleted. They become personal boards, and people who had access to them through ${through} lose that access.`}
      </p>
    </div>
  );
}
