import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Swimlane } from "../types";

/**
 * Keep lanes sorted as the board changes, without moving them under the
 * viewer (#2700, canvas screen 10 "Live changes").
 *
 * The lane sort (#2698) recomputes `ordered` on every render, so a teammate's
 * card or field change can move a lane the instant it lands. This hook sits
 * between that wanted order and the order on screen:
 *
 * - An own change (sorting, pinning, a drag) applies at once: nothing is
 *   held and nothing is announced, because the viewer caused it.
 * - A change that arrives over the socket is held while the viewer is busy
 *   (dragging, typing, a card or menu open) or has moved the pointer or
 *   pressed a key in the last {@link LIVE_HOLD_MS}. Values on the lane band
 *   update at once (the lane objects are always the fresh ones); only the
 *   positions wait. Then the lanes glide for {@link LIVE_GLIDE_MS} (no motion
 *   under `prefers-reduced-motion`), the lane under the pointer or focus keeps
 *   its place on screen, and one polite message says what moved.
 * - With "Keep sorted as things change" off, the order is frozen at the time
 *   it was turned off; lanes that would move say so, and "Sort again" applies.
 *
 * Every wait is a timer, never a sleep, so tests drive it with fake timers.
 */

export const LIVE_HOLD_MS = 2000;
/** How long moved tags, the outline and the re-sorted message stay. */
export const LIVE_TAG_MS = 6000;
export const LIVE_GLIDE_MS = 200;
/** While held by a busy state (a drag, an open card), how often to look again. */
export const LIVE_POLL_MS = 500;

export interface LiveNoticeAction {
  label: string;
  run: () => void;
}

export interface LiveNotice {
  text: string;
  actions: LiveNoticeAction[];
  /** Offers Dismiss. */
  dismissible: boolean;
}

export interface LiveLaneOrder {
  /** The lanes in the order on screen, as the current (fresh) lane objects. */
  displayed: Swimlane[];
  /** Text tag per lane: "Moved up 3", "Changed", "Would move down 1". */
  tags: ReadonlyMap<number, string>;
  /** Lanes that carry the moved outline. */
  outlined: ReadonlySet<number>;
  keepSorted: boolean;
  setKeepSorted: (on: boolean) => void;
  /** When the order was frozen (toggle off); null while keeping sorted. */
  frozenAt: Date | null;
  /** The held / re-sorted / frozen message, or null. */
  notice: LiveNotice | null;
  /** "[Name] changed the board order. Your sort is still on." until dismissed. */
  orderNotice: LiveNotice | null;
  /** The latest polite announcement (one per batch) for an always-mounted live region. */
  announcement: string;
  /**
   * Call for every socket frame, before it is applied and `noteFrameApplied`: the change it makes to the wanted order
   * came from someone else. `subject` names what the frame is about (`laneFrameSubject`), so that the viewer's own write of it
   * can release the hold if the frame turns out to be its echo (`noteOwnChange`).
   */
  noteRemote: (subject?: string) => void;
  /**
   * Call once that frame has been applied, in the same tick: the render this causes is the frame's, and only that
   * one. Many frames change nothing else that renders (a `card.updated` older than the copy on screen, an ids-only
   * ping, an unknown event), and must not hold the viewer's own next sort as a teammate's (#3474).
   */
  noteFrameApplied: () => void;
  /**
   * The viewer's own write whose echo frame may have applied it first, so its response changes nothing: release a held
   * re-sort. With `subject`, only one that a frame about the same thing caused, or a values read that answers no frame
   * but the viewer's (#3508): an autosave in the open card must not let a teammate's held re-sort through.
   */
  noteOwnChange: (subject?: string) => void;
  /**
   * Call when a board refetch starts that no socket frame asked for (tab focus, reconnect resync),
   * with its promise: until it settles, the changes it brings are someone else's, so they are held
   * and never apply over a frozen order. A non-promise (no way to tell when it ends) is ignored.
   */
  noteReload: (done: unknown) => void;
  /** Call when a teammate's board-order change arrives; `author` null when unknown. */
  noteBoardOrderChange: (author: string | null) => void;
  /** The message is hovered or focused: it waits. */
  setNoticeHeld: (held: boolean) => void;
}

interface Args {
  /** The order the sort (or, with no sort on, the board order) wants now. */
  ordered: readonly Swimlane[];
  sortOn: boolean;
  /** Extra busy states the board knows about (a card drag, an open card). */
  isBusy?: () => boolean;
  /** My view is on (#2705): a teammate's board order is not this viewer's sort, so "Your sort is still on." stays unsaid. */
  quietBoardOrder?: boolean;
  /** "Reset to board order" on the teammate notice. */
  resetToBoardOrder?: () => void;
  /** The shared board order (lane ids), to tell when a teammate's board-order change landed. */
  boardOrderIds: readonly number[];
  /** `readAt` of the server values the sort reads (#3225); null while there are none. */
  valuesReadAt?: number | null;
  /** A new value whenever the data those server values are read from changes. */
  dataKey?: unknown;
  /** Time source, injected for tests. */
  now?: () => number;
}

const idsOf = (lanes: readonly Swimlane[]) => lanes.map((l) => l.id);
const sameIds = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((id, i) => id === b[i]);

/**
 * The lanes that moved between two orders of the same lanes: everything not
 * in a longest run that kept its relative order. When one lane jumps three
 * places, the three it passed shift by one each, but only the one that jumped
 * "moved", which is how the canvas words it ("Partner API moved up 2").
 */
export function movedLanes(before: readonly number[], after: readonly number[]): Map<number, number> {
  const was = new Map(before.map((id, i) => [id, i]));
  const common = after.filter((id) => was.has(id));
  const seq = common.map((id) => was.get(id)!);
  // Longest increasing subsequence (patience sorting with back-pointers).
  const tails: number[] = [];
  const prev: number[] = new Array(seq.length).fill(-1);
  for (let i = 0; i < seq.length; i++) {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (seq[tails[mid]] < seq[i]) lo = mid + 1; else hi = mid; }
    if (lo > 0) prev[i] = tails[lo - 1];
    tails[lo] = i;
  }
  const kept = new Set<number>();
  for (let k = tails.length ? tails[tails.length - 1] : -1; k >= 0; k = prev[k]) kept.add(common[k]);
  const out = new Map<number, number>();
  const now = new Map(after.map((id, i) => [id, i]));
  for (const id of common) if (!kept.has(id)) out.set(id, was.get(id)! - now.get(id)!);
  return out;
}

/**
 * Whose change a socket frame is, for the live lane order. The echo of the
 * viewer's own board-order write (Save, Undo, restore, a manual move) is an own
 * change: it is neither held nor announced. It can arrive before the POST
 * resolves, and marking it remote would hold the viewer's own order and say
 * "Lanes re-sorted" about it. Compared by id, never by display name, which two
 * members can share; a frame with no `actor_id` is someone else's.
 *
 * `boardOrderAuthor` is set (a name, or null when unnamed) only for a
 * teammate's `swimlane.reordered`.
 */
export function laneFrameOrigin(
  event: { event: string; data?: unknown },
  viewerId: number | undefined,
): { remote: boolean; boardOrderAuthor?: string | null } {
  if (event.event !== "swimlane.reordered") return { remote: true };
  const bo = (event.data as { board_order?: { actor_name?: string; actor_id?: number | null } } | undefined)?.board_order;
  if (bo?.actor_id != null && viewerId != null && bo.actor_id === viewerId) return { remote: false };
  return { remote: true, boardOrderAuthor: bo?.actor_name || null };
}

/**
 * One write of a card ("card:12@3"). Every field write bumps the version, and its frame and its response are the same
 * payload, so the version tells the viewer's own echo from a teammate's change to the same card (#3508).
 */
export const cardWriteSubject = (card: { id: number; version?: number }): string =>
  typeof card.version === "number" ? `card:${card.id}@${card.version}` : `card:${card.id}`;

/**
 * What a card, swimlane or column frame is about, or undefined. A move carries its card inside (#3508).
 *
 * Known limit: a swimlane or column has no version, and its frame names no author, so its subject is the id alone. A
 * teammate's held change to a lane is released by the viewer's own write to that same lane.
 *
 * A frame that removes or restores something is named by its event: no write of the viewer's claims it by name (an own
 * delete, archive or restore releases any hold), so a values read that also answers a teammate's delete stays held.
 */
export function laneFrameSubject(event: { event: string; data?: unknown }): string | undefined {
  if (/^(card|swimlane|column)\.(deleted|archived|unarchived)$/.test(event.event)) return event.event;
  const kind = /^(card|swimlane|column)\.(created|updated|moved)$/.exec(event.event)?.[1];
  type Ref = { id?: unknown; version?: number };
  const data = event.data as (Ref & { card?: Ref }) | null | undefined;
  const about = data?.id === undefined ? data?.card : data;
  if (!kind || typeof about?.id !== "number") return undefined;
  return kind === "card" ? cardWriteSubject({ id: about.id, version: about.version }) : `${kind}:${about.id}`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const upDown = (shift: number) => (shift > 0 ? `up ${shift}` : `down ${-shift}`);
export const formatFrozenTime = (d: Date) => d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

function prefersReducedMotion(): boolean {
  try {
    return typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

/** True while typing, or while a menu, listbox or dialog is open. */
function domBusy(): boolean {
  if (typeof document === "undefined") return false;
  const a = document.activeElement as HTMLElement | null;
  if (a && (a.tagName === "INPUT" || a.tagName === "TEXTAREA" || a.tagName === "SELECT" || a.isContentEditable)) return true;
  // A closed panel kept mounted (`hidden`, e.g. the Lanes menu, #3124) is not open.
  return Array.from(document.querySelectorAll('[role="menu"], [role="listbox"], [role="dialog"]')).some((el) => !el.closest("[hidden]"));
}

const laneEl = (id: number) => document.querySelector<HTMLElement>(`[data-swimlane-id="${id}"]:not([data-board-cell])`);

function scrollParent(el: HTMLElement | null): HTMLElement | null {
  for (let p = el?.parentElement ?? null; p; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if ((oy === "auto" || oy === "scroll") && p.scrollHeight > p.clientHeight) return p;
  }
  return null;
}

export function useLiveLaneOrder({ ordered, sortOn, isBusy, quietBoardOrder = false, resetToBoardOrder, boardOrderIds, valuesReadAt = null, dataKey, now = Date.now }: Args): LiveLaneOrder {
  const target = useMemo(() => idsOf(ordered), [ordered]);
  const targetKey = target.join(",");
  const [shownIds, setShownIds] = useState<number[]>(target);
  const [keepSorted, setKeepSortedState] = useState(true);
  const [frozenAt, setFrozenAt] = useState<Date | null>(null);
  // "Keep sorted" is about a sort: with none on, the board order always applies, and turning it off
  // for one sort does not carry over to the next.
  const keep = keepSorted || !sortOn;
  useEffect(() => {
    if (!sortOn) { setKeepSortedState(true); setFrozenAt(null); }
  }, [sortOn]);
  const [held, setHeld] = useState(false);
  const [moved, setMoved] = useState<{ tags: Map<number, string>; text: string } | null>(null);
  const [orderNotice, setOrderNotice] = useState<{ author: string | null } | null>(null);
  const [announcement, setAnnouncement] = useState("");

  // Frames received, the newest one whose changes are in this render, and the newest one the effects have dealt with.
  // Counted, not a flag: a frame can land after a commit and before its effects, which then must not clear it (#3474).
  const frames = useRef(0);
  const [applied, setApplied] = useState(0);
  const handled = useRef(0);
  // Refetches in flight that no frame asked for; their changes count as remote until they settle.
  const reloads = useRef(0);
  const [reloadsSettled, setReloadsSettled] = useState(0);
  // The author named by the frame being handled now, and by the batch waiting to apply.
  const frameAuthor = useRef<{ author: string | null } | undefined>(undefined);
  const batchAuthor = useRef<{ author: string | null } | undefined>(undefined);
  // What the frames being handled now are about, and what the frames that made the held re-sort were about (#3508).
  const frameSubjects = useRef(new Set<string>());
  const heldSubjects = useRef(new Set<string>());
  // What the held values reads answer and the viewer has not claimed yet. One read covers several frames, so an own
  // write releases it only once nothing of anyone else's is left in it.
  const heldReadSubjects = useRef(new Set<string>());
  // The same for server values, which are read after the frame that changed them: when each frame about a subject came,
  // until a read asked for later lands, and the subjects behind the re-read in this render.
  const unreadSubjects = useRef(new Map<string, number>());
  const readSubjects = useRef<string[]>([]);
  // The viewer's writes noted since the effect below last ran; undefined releases any hold.
  const ownSubjects = useRef<(string | undefined)[]>([]);
  const lastInput = useRef(Number.NEGATIVE_INFINITY);
  const anchorLane = useRef<number | null>(null);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tagTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noticeHeld = useRef(false);
  const tagExpired = useRef(false);
  const flip = useRef<{ tops: Map<number, number>; anchor: { id: number; top: number } | null; animate: boolean } | null>(null);

  // The order on screen: shown ids that still exist, then lanes created since, as fresh objects.
  const byId = useMemo(() => new Map(ordered.map((l) => [l.id, l])), [ordered]);
  const displayed = useMemo(() => {
    const out: Swimlane[] = [];
    const seen = new Set<number>();
    for (const id of shownIds) { const l = byId.get(id); if (l) { out.push(l); seen.add(id); } }
    for (const l of ordered) if (!seen.has(l.id)) out.push(l);
    return out;
  }, [shownIds, byId, ordered]);
  const displayedIds = useMemo(() => idsOf(displayed), [displayed]);
  const pending = !sameIds(displayedIds, target);
  const diff = useMemo(() => (pending ? movedLanes(displayedIds, target) : new Map<number, number>()), [pending, displayedIds, target]);

  // Input in the last 2 seconds holds a change; the lane under the pointer or focus is the scroll anchor.
  useEffect(() => {
    const onInput = (e: Event) => {
      lastInput.current = now();
      const t = e.target as Element | null;
      const lane = t?.closest?.("[data-swimlane-id]")?.getAttribute("data-swimlane-id");
      if (lane) anchorLane.current = Number(lane);
    };
    const opts = { capture: true, passive: true } as const;
    for (const type of ["pointermove", "pointerdown", "keydown", "wheel", "focusin"]) window.addEventListener(type, onInput, opts);
    return () => { for (const type of ["pointermove", "pointerdown", "keydown", "wheel", "focusin"]) window.removeEventListener(type, onInput, opts); };
  }, [now]);

  const forgetHeld = () => { heldSubjects.current.clear(); heldReadSubjects.current.clear(); };
  /** Whether the viewer's own writes account for the held re-sort. Claims their part of the held reads. */
  const releasedBy = (own: Iterable<string>) => {
    let frame = false;
    let read = false;
    for (const s of own) {
      if (heldSubjects.current.has(s)) frame = true;
      if (heldReadSubjects.current.delete(s)) read = true;
    }
    return frame || (read && heldReadSubjects.current.size === 0);
  };
  const clearHold = () => { if (holdTimer.current) { clearTimeout(holdTimer.current); holdTimer.current = null; } };

  /** Move to `next`, gliding, with the moved tags and one message when `say` is set. */
  const applyOrder = useCallback((next: number[], say: boolean) => {
    clearHold();
    setHeld(false);
    forgetHeld();
    // Only a change from someone else glides and anchors; an own change is where the viewer put it.
    if (say && typeof document !== "undefined") {
      const tops = new Map<number, number>();
      for (const id of next) { const el = laneEl(id); if (el) tops.set(id, el.getBoundingClientRect().top); }
      const a = anchorLane.current;
      flip.current = { tops, anchor: a != null && tops.has(a) ? { id: a, top: tops.get(a)! } : null, animate: !prefersReducedMotion() };
    }
    const shifts = movedLanes(displayedIdsRef.current, next);
    setShownIds(next);
    const author = batchAuthor.current;
    batchAuthor.current = undefined;
    if (!say || shifts.size === 0) return;
    const tags = new Map<number, string>();
    for (const [id, s] of shifts) tags.set(id, `Moved ${upDown(s)}`);
    let text: string;
    if (author && !sortOnRef.current) {
      text = author.author ? `${author.author} changed the board order: ${plural(shifts.size, "lane", "lanes")} moved.` : "The board order was changed.";
    } else if (shifts.size === 1) {
      const [[id, s]] = [...shifts];
      text = `Lanes re-sorted: ${byIdRef.current.get(id)?.name ?? "A lane"} moved ${upDown(s)}.`;
    } else {
      text = `Lanes re-sorted: ${plural(shifts.size, "lane", "lanes")} moved.`;
    }
    setMoved({ tags, text });
    setAnnouncement(text);
    tagExpired.current = false;
    if (tagTimer.current) clearTimeout(tagTimer.current);
    tagTimer.current = setTimeout(() => {
      tagTimer.current = null;
      if (noticeHeld.current) { tagExpired.current = true; return; }
      setMoved(null);
    }, LIVE_TAG_MS);
  }, []);

  // Refs read by timers, so a timer always sees the latest render.
  const displayedIdsRef = useRef(displayedIds);
  displayedIdsRef.current = displayedIds;
  const targetRef = useRef(target);
  targetRef.current = target;
  const byIdRef = useRef(byId);
  byIdRef.current = byId;
  const sortOnRef = useRef(sortOn);
  sortOnRef.current = sortOn;
  const busyRef = useRef(isBusy);
  busyRef.current = isBusy;

  const tryApply = useCallback(() => {
    holdTimer.current = null;
    if (sameIds(displayedIdsRef.current, targetRef.current)) { setHeld(false); forgetHeld(); return; }
    const sinceInput = now() - lastInput.current;
    const busy = domBusy() || !!busyRef.current?.();
    if (busy || sinceInput < LIVE_HOLD_MS) {
      setHeld(true);
      holdTimer.current = setTimeout(tryApply, busy ? LIVE_POLL_MS : Math.max(LIVE_HOLD_MS - sinceInput, 1));
      return;
    }
    applyOrder(targetRef.current, true);
  }, [applyOrder, now]);

  // #3486: server values are re-read after the frame that caused them, when its mark has ended. So a
  // re-read is someone else's unless the viewer changed data since the previous one was requested.
  // The viewer's own sort change needs no rule: it changes the order without a new read.
  const ownChangeAt = useRef<number | null>(null);
  const lastReadAt = useRef<number | null>(null);
  const remoteRead = useRef(false);
  // The viewer's changes the next own read answers: named ones, and whether there was one without a name.
  const ownUnread = useRef(new Set<string>());
  const ownUnnamed = useRef(false);
  // A data change that no frame or refetch brought is the viewer's own.
  useEffect(() => {
    if (applied > handled.current || reloads.current > 0) return;
    ownChangeAt.current = now();
    // A write noted in this same render names the change.
    if (ownSubjects.current.length === 0) ownUnnamed.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs only when the data changes; `applied` changing is a frame, not a data change
  }, [dataKey]);
  useEffect(() => {
    // The first read for a filter is not a re-read: it answers the viewer's own filter or load.
    const reread = lastReadAt.current !== null;
    lastReadAt.current = valuesReadAt;
    if (valuesReadAt === null) return;
    const own = ownChangeAt.current !== null && valuesReadAt >= ownChangeAt.current;
    remoteRead.current = reread && !own;
    // A frame that came after the read was asked for may or may not be in it, so it stays for the next one too.
    readSubjects.current = [...unreadSubjects.current.keys()];
    for (const [s, at] of unreadSubjects.current) if (at <= valuesReadAt) unreadSubjects.current.delete(s);
    if (!own) return;
    ownChangeAt.current = null;
    const claimed = releasedBy(ownUnread.current);
    const release = ownUnnamed.current || claimed;
    ownUnnamed.current = false;
    ownUnread.current.clear();
    // The echo's own re-read, requested before the write was confirmed, may be held already. The read
    // that carries the viewer's change often has the same order, so no order change would release it.
    // A teammate's hold stays: an autosave from the open card asks for a read too (#3508).
    if (release && holdTimer.current) applyOrder(targetRef.current, false);
  }, [valuesReadAt, applyOrder]);

  // A new wanted order: apply an own change at once, hold a remote one.
  useEffect(() => {
    const fromRemote = applied > handled.current || reloads.current > 0 || remoteRead.current;
    if (sameIds(displayedIdsRef.current, target)) return;
    if (!fromRemote) {
      applyOrder(target, false);
      if (!keep) setFrozenAt(new Date(now()));
      return;
    }
    if (frameAuthor.current) batchAuthor.current = frameAuthor.current;
    for (const s of frameSubjects.current) heldSubjects.current.add(s);
    if (remoteRead.current) for (const s of readSubjects.current) heldReadSubjects.current.add(s);
    if (keep && !holdTimer.current) tryApply();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the order's ids, not the array identity
  }, [targetKey]);

  // The viewer turned the sort off while its order was frozen or held. The new order can have the very ids that were
  // waiting (a lane dragged there in My view, #2705), and then the effect above does not run.
  useEffect(() => {
    if (sortOn || applied > handled.current || reloads.current > 0) return;
    if (!sameIds(displayedIdsRef.current, targetRef.current)) applyOrder(targetRef.current, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs only when the sort goes on or off
  }, [sortOn]);

  // The viewer's own write, confirmed after its echo was already held (#3486). Only a held order moves: with
  // "Keep sorted" off there is no hold, and a write that changed no order must not thaw the frozen one.
  const [ownNoted, setOwnNoted] = useState(0);
  useEffect(() => {
    if (ownNoted === 0) return;
    ownChangeAt.current = now();
    const noted = ownSubjects.current;
    ownSubjects.current = [];
    for (const s of noted) { if (s === undefined) ownUnnamed.current = true; else ownUnread.current.add(s); }
    const claimed = releasedBy(noted.filter((s) => s !== undefined));
    if (holdTimer.current && (claimed || noted.includes(undefined))) applyOrder(targetRef.current, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per noted change
  }, [ownNoted]);

  // A teammate's new board order while a sort is on: the sort stays, and a notice says who.
  const boardOrderKey = boardOrderIds.join(",");
  useEffect(() => {
    if (frameAuthor.current && sortOnRef.current && !quietBoardOrder) setOrderNotice(frameAuthor.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs only when a board order lands
  }, [boardOrderKey]);

  // A settled refetch stops counting. Its state update and this one land in the same render, and
  // this effect is declared after the one above, so the refetch's own change is still remote.
  const seenSettled = useRef(0);
  useEffect(() => {
    reloads.current = Math.max(0, reloads.current - (reloadsSettled - seenSettled.current));
    seenSettled.current = reloadsSettled;
  }, [reloadsSettled]);

  // Declared last so it runs after the effects above: a frame that changed
  // nothing must not mark the next own change as remote, or name its author.
  // The author stays when a newer frame has arrived: it may be that frame's.
  useEffect(() => {
    handled.current = applied;
    remoteRead.current = false;
    if (applied === frames.current) { frameAuthor.current = undefined; frameSubjects.current.clear(); }
  });

  // Glide and scroll anchoring, after the new order is in the DOM and before paint.
  useLayoutEffect(() => {
    const f = flip.current;
    flip.current = null;
    if (!f) return;
    if (f.anchor) {
      const el = laneEl(f.anchor.id);
      const dy = el ? el.getBoundingClientRect().top - f.anchor.top : 0;
      if (dy) { const sp = scrollParent(el); if (sp) sp.scrollTop += dy; else window.scrollBy(0, dy); }
    }
    if (!f.animate) return;
    for (const [id, top] of f.tops) {
      const el = laneEl(id);
      if (!el || typeof el.animate !== "function") continue;
      const dy = top - el.getBoundingClientRect().top;
      if (dy) el.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: LIVE_GLIDE_MS, easing: "ease-out" });
    }
  }, [shownIds]);

  useEffect(() => () => { clearHold(); if (tagTimer.current) clearTimeout(tagTimer.current); }, []);

  const noteRemote = useCallback((subject?: string) => {
    frames.current += 1;
    if (subject !== undefined) { frameSubjects.current.add(subject); unreadSubjects.current.set(subject, now()); }
  }, [now]);
  // React batches this with the frame's own updates: one render, whose changes are the frame's, whether or not
  // it changed anything.
  const noteFrameApplied = useCallback(() => { setApplied(frames.current); }, []);
  const noteOwnChange = useCallback((subject?: string) => {
    ownSubjects.current.push(subject);
    setOwnNoted((n) => n + 1);
  }, []);
  const noteReload = useCallback((done: unknown) => {
    if (!done || typeof (done as PromiseLike<unknown>).then !== "function") return;
    reloads.current += 1;
    const settle = () => setReloadsSettled((n) => n + 1);
    (done as PromiseLike<unknown>).then(settle, settle);
  }, []);
  const noteBoardOrderChange = useCallback((author: string | null) => {
    frames.current += 1;
    frameAuthor.current = { author };
  }, []);
  const setNoticeHeld = useCallback((h: boolean) => {
    noticeHeld.current = h;
    if (!h && tagExpired.current) { tagExpired.current = false; setMoved(null); }
  }, []);
  const setKeepSorted = useCallback((on: boolean) => {
    setKeepSortedState(on);
    if (on) { setFrozenAt(null); applyOrder(targetRef.current, false); return; }
    // A re-sort already held is frozen with the rest: its timer would still apply it (#3508).
    clearHold();
    setHeld(false);
    forgetHeld();
    setFrozenAt(new Date(now()));
  }, [applyOrder, now]);
  // The pressed button unmounts with its message, so neither a mouse leave nor a blur may arrive:
  // an action on the message releases the hold itself, or the next message would never expire.
  const releaseNotice = useCallback(() => { noticeHeld.current = false; tagExpired.current = false; }, []);
  const resortNow = useCallback(() => { releaseNotice(); applyOrder(targetRef.current, true); }, [applyOrder, releaseNotice]);
  const sortAgain = useCallback(() => { applyOrder(targetRef.current, false); setFrozenAt(new Date(now())); }, [applyOrder, now]);

  // Tags: moved (after a re-sort), Changed (held), Would move (frozen).
  const tags = new Map<number, string>(moved?.tags ?? []);
  if (pending && !keep) for (const [id, s] of diff) tags.set(id, `Would move ${upDown(s)}`);
  else if (pending && held) for (const id of diff.keys()) tags.set(id, "Changed");

  let notice: LiveNotice | null = null;
  if (pending && held && keep) {
    const [first] = diff.keys();
    const text = diff.size === 1
      ? `${byId.get(first)?.name ?? "A lane"} changed. Lanes will re-sort when you pause.`
      : `${plural(diff.size, "lane", "lanes")} changed. Lanes will re-sort when you pause.`;
    notice = { text, actions: [{ label: "Re-sort now", run: resortNow }], dismissible: false };
  } else if (pending && !keep && frozenAt && diff.size > 0) {
    notice = {
      text: `${diff.size} ${diff.size === 1 ? "lane has" : "lanes have"} changed since ${formatFrozenTime(frozenAt)}.`,
      actions: [{ label: "Sort again", run: sortAgain }],
      dismissible: false,
    };
  } else if (moved) {
    notice = { text: moved.text, actions: [], dismissible: true };
  }

  // The held message is announced once when it appears, not on every render.
  const heldText = notice && pending && held ? notice.text : "";
  useEffect(() => { if (heldText) setAnnouncement(heldText); }, [heldText]);

  const dismissMoved = useCallback(() => {
    releaseNotice();
    if (tagTimer.current) clearTimeout(tagTimer.current);
    tagTimer.current = null;
    setMoved(null);
  }, [releaseNotice]);
  if (notice?.dismissible) notice = { ...notice, actions: [{ label: "Dismiss", run: dismissMoved }] };

  const order: LiveNotice | null = orderNotice && sortOn && !quietBoardOrder
    ? {
      text: orderNotice.author ? `${orderNotice.author} changed the board order. Your sort is still on.` : "The board order was changed.",
      actions: [
        ...(resetToBoardOrder ? [{ label: "Reset to board order", run: () => { setOrderNotice(null); resetToBoardOrder(); } }] : []),
        { label: "Dismiss", run: () => setOrderNotice(null) },
      ],
      dismissible: true,
    }
    : null;

  return {
    displayed,
    tags,
    outlined: new Set(moved?.tags.keys() ?? []),
    keepSorted: keep,
    setKeepSorted,
    frozenAt,
    notice,
    orderNotice: order,
    announcement,
    noteRemote,
    noteFrameApplied,
    noteOwnChange,
    noteReload,
    noteBoardOrderChange,
    setNoticeHeld,
  };
}
