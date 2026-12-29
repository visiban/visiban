import { useCallback } from "react";
import axios from "axios";
import { getBoard } from "../api/boards";
import { useShellNavData } from "../contexts/ShellNavContext";
import { useToast } from "../contexts/useToast";
import type { Board } from "../types";

/**
 * After a board move, check whether the mover can still open the board (#3605).
 *
 * A move to Personal can end the viewer's own access: they administered its
 * group but are not on the board. The move response does not say so, so this
 * asks. When the board is no longer found it leaves the shell's lists (drawer,
 * switcher, Recent), a toast says so, and the result is true so the page can
 * drop its own row. A move into a group needs admin there, which keeps access.
 */
export function useDropUnreadableBoard(userId: number): (moved: Board) => Promise<boolean> {
  const { removeBoard } = useShellNavData();
  const { notify } = useToast();
  return useCallback(async (moved: Board) => {
    if (moved.group !== null || moved.owner.id === userId) return false;
    try {
      await getBoard(moved.id);
      return false;
    } catch (err) {
      if (!axios.isAxiosError(err) || err.response?.status !== 404) return false;
    }
    removeBoard(moved.id);
    notify({
      key: `board-out-of-reach:${moved.id}`,
      variant: "info",
      title: "Moved to Personal. You no longer have access to this board.",
    });
    return true;
  }, [userId, removeBoard, notify]);
}
