import type { BoardShowMode } from "../../utils/childrenMode";
import { listNames } from "../../hooks/useFirstMeetMessage";

/** Show as's mode names, shared by the View menu and its "Moved here" note (#3127). */
export const SHOW_AS_LABEL: Record<BoardShowMode, string> = { cards: "Cards", children: "Children", matrix: "Matrix" };

/** The Board actions items the note names, in menu order (#3127). Keyboard shortcuts was never on the old toolbar. */
const MOVED_ITEM_IDS = ["rename-board", "board-settings", "export-board", "full-history"];

/**
 * The Board actions note's sentence, built from the items this person's menu really holds (#3127): a member is not
 * told that Rename board and Board settings moved, because their menu says those are for board admins. Board
 * settings carries its shortcut as the menu row renders it (`formatShortcut`, so ⌘, on a Mac and Ctrl+, elsewhere),
 * and no shortcut on a phone. Null when none of the items apply, so the caller draws no note.
 */
export function boardActionsMovedText(items: { id: string; label: string; shortcut?: string }[], phone: boolean): string | null {
  const names = MOVED_ITEM_IDS.flatMap((id) => {
    const item = items.find((i) => i.id === id);
    if (!item) return [];
    return [id === "board-settings" && item.shortcut && !phone ? `${item.label} (${item.shortcut})` : item.label];
  });
  if (names.length === 0) return null;
  return `${listNames(names)} ${names.length === 1 ? "is" : "are"} in Board actions now. Shows once.`;
}

/** The View note's sentence, naming the Show as modes this board really has; no key hint on a phone (#3127). */
export function viewMovedText(modes: BoardShowMode[], phone: boolean): string {
  return `${listNames(modes.map((m) => SHOW_AS_LABEL[m]))} are under Show as in View now.${phone ? "" : " Press M to switch."} Visiban remembers your choice for each board. Shows once.`;
}
