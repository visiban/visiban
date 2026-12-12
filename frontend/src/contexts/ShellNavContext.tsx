import { createContext, useContext } from "react";
import type { MutableRefObject } from "react";
import type { Board, BoardFlowLink, Group } from "../types";
import type { RecentBoardEntry } from "../hooks/useRecentBoardsPref";

/**
 * The app shell's navigation state (#2473). Replaces MobileNavContext (#2344).
 *
 * The shell owns the navigation drawer; the page's header (Navbar) carries the
 * menu button that opens it, so the header attaches `menuButtonRef` and the
 * drawer returns focus there on close. `registerHeader` lets the shell show a
 * bare fallback bar only while no header is mounted (a route still loading),
 * so there is always a way into the drawer.
 */
export interface NavDrawerValue {
  open: boolean;
  setOpen: (open: boolean) => void;
  toggle: () => void;
  menuButtonRef: MutableRefObject<HTMLButtonElement | null>;
  /** Called by a mounted header; returns its unregister function. Stable identity. */
  registerHeader: () => () => void;
}

export const NavDrawerContext = createContext<NavDrawerValue | null>(null);

export function useNavDrawer(): NavDrawerValue | null {
  return useContext(NavDrawerContext);
}

/**
 * The boards and groups the shell loads once for the drawer and the board
 * switcher, plus this device's recent boards. One fetch serves both surfaces.
 */
export interface ShellNavData {
  loading: boolean;
  /** The groups and boards load failed; `groups` is then stale or empty, not "no groups". */
  loadFailed?: boolean;
  /** Re-run the groups and boards load (the Groups page's Retry). */
  reloadNav?: () => void;
  groups: Group[];
  boards: Board[];
  starredBoards: Board[];
  recentBoards: RecentBoardEntry[];
  /**
   * Mutation API for pages that create, import or delete boards, so the drawer,
   * switcher and Recent list reflect it without a reload. `addBoard` also
   * records the visit for the new board (the old sidebar did the same).
   */
  addBoard: (board: Board) => void;
  removeBoard: (boardId: number) => void;
  /** Adds the group, or merges it over the listed one (a rename). */
  addGroup: (group: Group) => void;
  removeGroup: (groupId: number) => void;
  /**
   * Upstream -> downstream board pairs (#2643), loaded separately from the
   * board list so a slow or failed load never holds the drawer up. Both ends
   * are boards the viewer can open. Optional: a surface with no flows (or a
   * test fixture) renders exactly as before.
   */
  flows?: BoardFlowLink[];
  flowsStatus?: "loading" | "loaded" | "failed";
  /** True when `flows` came from the open drawer's poll (#2853). */
  flowsFromPoll?: boolean;
  /**
   * Refetch the pairs: on drawer open (links change on other boards), from Retry
   * (`true`) and every 30s while the drawer is open (`"poll"`, quiet).
   * `"closed"` reads nothing: it records that the drawer closed (#2871).
   */
  reloadFlows?: (mode?: boolean | "poll" | "closed") => void;
}

export const EMPTY_SHELL_NAV_DATA: ShellNavData = {
  loading: false,
  groups: [],
  boards: [],
  starredBoards: [],
  recentBoards: [],
  addBoard: () => {},
  removeBoard: () => {},
  addGroup: () => {},
  removeGroup: () => {},
};

export const ShellNavDataContext = createContext<ShellNavData>(EMPTY_SHELL_NAV_DATA);

export function useShellNavData(): ShellNavData {
  return useContext(ShellNavDataContext);
}
