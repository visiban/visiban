import { useCallback } from "react";
import axios from "axios";
import { getGroup } from "../api/groups";
import { useShellNavData } from "../contexts/ShellNavContext";
import { useToast } from "../contexts/useToast";
import type { Group } from "../types";

/**
 * After a group move, check whether the mover can still open the group (#3605).
 *
 * A move to Top level can end the viewer's own access: they administered a
 * group above it but hold no role on it. The move response does not say so, so
 * this asks. When the group is no longer found, it and its subgroups leave the
 * shell's group list, a toast says so, and the result is true so the page can
 * leave it. A move under another group needs admin there, which keeps access.
 */
export function useDropUnreadableGroup(): (moved: Group) => Promise<boolean> {
  const { groups, removeGroup } = useShellNavData();
  const { notify } = useToast();
  return useCallback(async (moved: Group) => {
    if (moved.parent !== null) return false;
    try {
      await getGroup(moved.id);
      return false;
    } catch (err) {
      if (!axios.isAxiosError(err) || err.response?.status !== 404) return false;
    }
    const gone = new Set([moved.id]);
    let size = 0;
    while (size !== gone.size) {
      size = gone.size;
      for (const g of groups) if (g.parent !== null && gone.has(g.parent)) gone.add(g.id);
    }
    for (const id of gone) removeGroup(id);
    notify({
      key: `group-out-of-reach:${moved.id}`,
      variant: "info",
      title: "Moved to Top level. You no longer have access to this group.",
    });
    return true;
  }, [groups, removeGroup, notify]);
}
