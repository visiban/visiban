// Plain data and helpers shared by the app shell's pieces (#2473): the drawer,
// the board switcher and the shortcuts help. Kept out of the component files
// so those export components only.
import type { Board, BoardFlowLink, Group } from "../../types";
import type { ShellNavData } from "../../contexts/ShellNavContext";

/** A board's status as the drawer and switcher show it: the effective status, or none. */
export function boardTone(board: Pick<Board, "effective_health_status"> | undefined) {
  return board?.effective_health_status ?? "none";
}

/** Any surface (the account menu, the palette) asks for the help with this window event. */
export const OPEN_SHORTCUTS_EVENT = "visiban:open-shortcuts";
/** #3126: opens the navigation drawer with focus on its account section (G then U on a phone board page). */
export const OPEN_DRAWER_ACCOUNT_EVENT = "visiban:open-drawer-account";
/**
 * Cancelable; the host dispatches it first. A mounted BoardView claims it
 * (preventDefault) and shows the full board list, so the off-board help never
 * opens on top of it. With no board mounted the host shows its own help.
 */
export const SHOW_BOARD_SHORTCUTS_EVENT = "visiban:show-board-shortcuts";

/** Open the keyboard shortcuts help from anywhere. */
export function openShortcutsHelp(): void {
  window.dispatchEvent(new CustomEvent(OPEN_SHORTCUTS_EVENT));
}

export interface SwitcherOption {
  id: number;
  name: string;
  tone: ReturnType<typeof boardTone>;
  /** "<N> ago" for a Recent row; absent elsewhere or when the entry has no openedAt. */
  ago?: string;
  /** Right-hand meta text (#2643): a flow row's home group, or a search row's relation and group. */
  meta?: string;
  /** Accessible name when it says more than `name` (#2643): the relation and home group. */
  label?: string;
  /** True when `meta` is the board's home group, so the name reads "Name, in Group, <label>". */
  metaIsGroup?: boolean;
}

export interface SwitcherSection {
  title: string;
  options: SwitcherOption[];
  /** The listbox group's name when it differs from the visible title (#2643). */
  ariaLabel?: string;
  /** Icon shown in a flow section's label (#2643). */
  icon?: "downstream" | "upstream";
}

/** Downstream rows shown before "Show all N" (#2643). */
export const DOWNSTREAM_PREVIEW = 5;

/**
 * Upstream -> downstream maps for the drawer and switcher (#2643), each list
 * sorted by name. Only boards in `boards` (the viewer's board list) are used:
 * the server already drops pairs with a hidden end, and this keeps a board
 * that left the list since (deleted, access revoked) out too. A board is
 * never its own downstream board, and a pair listed twice counts once.
 */
const NAME_COLLATOR = new Intl.Collator();

export function buildFlowIndex(flows: BoardFlowLink[] | undefined, boards: Board[]) {
  const byId = new Map(boards.map((b) => [b.id, b]));
  const down = new Map<number, Board[]>();
  const up = new Map<number, Board[]>();
  const seen = new Set<string>();
  for (const { upstream, downstream } of flows ?? []) {
    const key = `${upstream}:${downstream}`;
    const u = byId.get(upstream);
    const d = byId.get(downstream);
    if (!u || !d || upstream === downstream || seen.has(key)) continue;
    seen.add(key);
    if (!down.has(upstream)) down.set(upstream, []);
    if (!up.has(downstream)) up.set(downstream, []);
    down.get(upstream)!.push(d);
    up.get(downstream)!.push(u);
  }
  const byName = (a: Board, b: Board) => NAME_COLLATOR.compare(a.name, b.name) || a.id - b.id;
  for (const list of [...down.values(), ...up.values()]) list.sort(byName);
  return { down, up };
}

/** A board's home group as the drawer shows it: its group's name, or "Personal" (also for a group the viewer cannot see). */
export function homeGroupName(board: Pick<Board, "group">, groups: Pick<Group, "id" | "name">[]): string {
  if (board.group === null) return "Personal";
  return groups.find((g) => g.id === board.group)?.name ?? "Personal";
}

/** Drawer indent (#2643): 16px per group level for levels 1 to 3, then 8px, in rem. */
export function stepIndentRem(depth: number): number {
  return Math.min(depth, 3) + Math.max(0, depth - 3) * 0.5;
}

/** The current board's flow neighbors, for {@link buildSwitcherSections}. */
export interface SwitcherFlows {
  currentName: string;
  downstream: Board[];
  upstream: Board[];
  homeGroup: (board: Board) => string;
}

function ago(openedAt: number, now: number): string {
  const mins = Math.max(0, Math.floor((now - openedAt) / 60000));
  if (mins < 60) return `${Math.max(1, mins)}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

/**
 * The switcher's sections (#2473): Starred, then Recent on this device, then
 * the rest of the current board's group ("Personal boards" on a personal
 * board). Each board appears once, in the first section that has it, and a
 * section left empty (after the query) is dropped.
 */
export function buildSwitcherSections(
  current: Pick<Board, "id" | "group"> & { group_name?: string | null },
  data: Pick<ShellNavData, "boards" | "starredBoards" | "recentBoards">,
  query: string,
  now: number = Date.now(),
  flows?: SwitcherFlows,
): SwitcherSection[] {
  const q = query.trim().toLowerCase();
  const byId = new Map(data.boards.map((b) => [b.id, b]));
  const seen = new Set<number>();
  const take = (o: SwitcherOption) => {
    if (seen.has(o.id) || (q && !o.name.toLowerCase().includes(q))) return false;
    seen.add(o.id);
    return true;
  };
  const fromBoard = (b: Board): SwitcherOption => ({ id: b.id, name: b.name, tone: boardTone(byId.get(b.id) ?? b) });

  const flowOpts = (list: Board[] | undefined, relation: "downstream of" | "feeds") =>
    (list ?? []).map((b): SwitcherOption => {
      const home = flows!.homeGroup(b);
      return { ...fromBoard(b), meta: home, metaIsGroup: true, label: `${relation} ${flows!.currentName}` };
    }).filter((element) => take(element));
  const downstream = flows ? flowOpts(flows.downstream, "downstream of") : [];
  const upstream = flows ? flowOpts(flows.upstream, "feeds") : [];
  const starred = data.starredBoards.map((element) => fromBoard(element)).filter((element) => take(element));
  // #2474 adds `openedAt` to each recents entry. Until an entry carries it,
  // the row simply omits the "<N> ago" text.
  const recent = data.recentBoards
    .map((e): SwitcherOption => ({
      id: e.id,
      name: byId.get(e.id)?.name ?? e.name,
      tone: boardTone(byId.get(e.id)),
      ago: typeof e.openedAt === "number" ? ago(e.openedAt, now) : undefined,
    }))
    .filter((element) => take(element));
  const personal = current.group === null;
  const rest = data.boards
    .filter((b) => (personal ? b.group === null : b.group === current.group))
    .map((element) => fromBoard(element))
    .filter((element) => take(element));
  // Flow sections (#2643): the current board only, first, and absent when
  // the board has no visible neighbors, so a workspace with no links lists
  // exactly as before. Built before the sections below take their boards,
  // so a board in a flow section is left out of them ("each board once").
  if (flows && (flows.downstream.length > 0 || flows.upstream.length > 0)) {
    return flowSections(current, flows, { downstream, upstream, starred, recent, rest }, q, personal ? "Personal boards" : current.group_name || "This group",
      (id) => { const b = byId.get(id); return b ? flows.homeGroup(b) : "Personal"; });
  }
  return [
    { title: "Starred", options: starred },
    { title: "Recent on this device", options: recent },
    { title: personal ? "Personal boards" : current.group_name || "This group", options: rest },
  ].filter((s) => s.options.length > 0);
}


function flowSections(
  current: Pick<Board, "id">,
  flows: SwitcherFlows,
  s: Record<"downstream" | "upstream" | "starred" | "recent" | "rest", SwitcherOption[]>,
  q: string,
  restTitle: string,
  groupOfId: (id: number) => string,
): SwitcherSection[] {
  // Every other option is named with its group, and the current board says so.
  const withGroup = (opts: SwitcherOption[]) =>
    opts.map((o) => ({ ...o, label: `in ${groupOfId(o.id)}` }));
  if (q) {
    // Search flattens into one list, each board once, with the relation in the meta.
    const rel = (o: SwitcherOption, kind: string) => ({ ...o, metaIsGroup: false, meta: `${kind} · ${o.meta}` });
    const options = [
      ...s.downstream.map((o) => rel(o, "Downstream")),
      ...s.upstream.map((o) => rel(o, "Feeds this")),
      ...withGroup([...s.starred, ...s.recent, ...s.rest]).map((o) => (o.id === current.id ? { ...o, meta: "Current" } : o)),
    ];
    return options.length > 0 ? [{ title: "Matching boards", options }] : [];
  }
  const sections: SwitcherSection[] = [
    { title: "Downstream of this board", ariaLabel: `Downstream of ${flows.currentName}`, icon: "downstream", options: s.downstream },
    { title: "Feeds this board", ariaLabel: `Upstream of ${flows.currentName}`, icon: "upstream", options: s.upstream },
    { title: "Starred", options: withGroup(s.starred) },
    { title: "Recent on this device", options: withGroup(s.recent) },
    { title: restTitle, ariaLabel: `Rest of ${restTitle}`, options: withGroup(s.rest) },
  ];
  return sections.filter((section) => section.options.length > 0);
}
