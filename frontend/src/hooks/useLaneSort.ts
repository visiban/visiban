import type { PeopleDirectory } from "../utils/people";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SetURLSearchParams } from "react-router-dom";
import { useLiveAnnouncer } from "./useLiveAnnouncer";
import type { LaneViewApi } from "./useLaneView";
import { laneSortFromView, laneSortToView, laneOrderDiffers, laneViewBody, lanesInMyOrder, withUsableSort } from "../utils/laneView";
import type { Card, Column, CustomFieldDefinition, LaneView, LaneViewWrite, Swimlane, SwimlaneCustomFieldDefinition } from "../types";
import {
  laneSortOptions,
  parseLaneSortParams,
  sortLanes,
  writeLaneSortParams,
  type LaneSort,
  type LaneSortContext,
  type LaneSortOption,
} from "../utils/laneSort";

/** A fallback the Lanes control says out loud (#2698 empty and error states). */
export type LaneSortNotice =
  | { kind: "deleted"; field: string }
  | { kind: "then_deleted"; field: string }
  /** `mine`: My view named the field, not a link (#2705). */
  | { kind: "cant_use"; mine?: boolean };

interface Args {
  /** #1392 — names a person field sorts by. */
  people?: PeopleDirectory;
  /** Every lane, in board order. */
  swimlanes: readonly Swimlane[];
  laneFieldDefs: readonly SwimlaneCustomFieldDefinition[];
  cardFieldDefs: readonly CustomFieldDefinition[];
  isAdmin: boolean;
  cards: readonly Card[];
  columns: readonly Column[];
  /** The cards the board shows; null when no card filter is on. */
  shownCardIds: ReadonlySet<number> | null;
  /** The server numbers the band draws, by sort key (#3225); undefined while they load or when the read failed. */
  serverValues?: LaneSortContext["serverValues"];
  /** Sort keys whose server number is a whole-lane value (no "shown" wording under a filter). */
  serverWholeLane?: LaneSortContext["serverWholeLane"];
  /** The board page's own `useSearchParams()` pair (one router subscription per page). */
  searchParams: URLSearchParams;
  setSearchParams: SetURLSearchParams;
  /** My view (#2705); null or absent where it is not offered (the demo account, Preview as…). */
  personal?: LaneViewApi | null;
}

const NONE: ReadonlySet<number> = new Set();

/** What the Lanes control needs to offer My view (#2705). `shown` is the lane ids on screen, top to bottom. */
export interface MyViewControls extends Pick<LaneViewApi, "status" | "loadFailures" | "retrying" | "saveFailures" | "retryLoad" | "lateView" | "applyLate" | "boardOrderChange" | "boardOrderSeen"> {
  /** The board order change moved no lane in My view, as far as this tab can know. */
  viewUnchanged: boolean;
  /** Turns My view on: the saved one if there is one, else what is on screen. */
  justForMe: (shown: number[]) => void;
  /** Back to the order made by hand; with none yet, it starts as what is on screen. */
  myOrder: (shown: number[]) => void;
  /** Saves an order made by hand, sorted or not before it. The board order is not touched. */
  reorder: (laneIds: number[]) => void;
  /** The whole record as it is, for `restore` to put back (Undo of a move, which may have replaced a sort). */
  saved: LaneViewWrite;
  restore: (body: LaneViewWrite) => void;
  retrySave: () => void;
  reset: () => void;
}

export interface LaneSortState {
  /** The sort in effect, resolved against this board; null = no sort: the board order, or My order when `mine` says so. */
  sort: LaneSort | null;
  /** `sort` when it is the unsaved one in the URL, null when it is My view's (#2705). */
  urlSort: LaneSort | null;
  /** My view is what orders the lanes, and as what; null under the board order or a sort in the URL (#2705). */
  mine: LaneView["kind"] | null;
  /** Null where My view is not offered. */
  myView: MyViewControls | null;
  /** Whether My view draws its lanes in another order over this board order; undefined while it is not what is shown. */
  movesWith: (boardIds: readonly number[]) => boolean | undefined;
  /** Lanes tagged "New lane": someone else added them since My order was made. Empty unless My order is on. */
  newLaneIds: ReadonlySet<number>;
  options: LaneSortOption[];
  /** Option keys no lane has a value for ("No values yet"). */
  emptyKeys: ReadonlySet<string>;
  /** Every lane in this viewer's order. Equals `swimlanes` when no sort is on. */
  ordered: Swimlane[];
  noValueIds: ReadonlySet<number>;
  noValuesYet: boolean;
  /** A sort changes My view while it is on, else the URL. Null shows the board order, and keeps My view for later. */
  setSort: (next: LaneSort | null) => void;
  notice: LaneSortNotice | null;
  dismissNotice: () => void;
  ctx: LaneSortContext;
  /** Pin or unpin a lane (from the popover or the band) and announce it. */
  togglePin: (lane: Swimlane) => void;
  /** The polite announcement text for the Lanes control's live region. */
  message: string;
  announce: (text: string) => void;
}

/**
 * The per-viewer lane sort (#2698), carried in the board URL.
 *
 * A sort is a view: it never writes `Swimlane.position` or browser storage. The
 * URL's sort comes first, then My view (#2705) if it is on, then the board
 * order. A sort in the URL is temporary and never overwrites My view. The URL is
 * replaced, not pushed, and defaults are never written (#2318 conventions),
 * so a reload or a copied link opens the same sort and Back still leaves the
 * board. A key this board cannot resolve falls back to the board order and
 * says why, once.
 */
export function useLaneSort({ swimlanes, laneFieldDefs, cardFieldDefs, isAdmin, cards, columns, shownCardIds, serverValues, serverWholeLane, searchParams, setSearchParams, personal = null, people }: Args): LaneSortState {
  const fromUrl = useMemo(() => parseLaneSortParams(searchParams), [searchParams]);
  const view = personal?.view ?? null;
  const viewOn = !fromUrl && !!view?.is_active;
  const viewSort = viewOn && view.kind === "sort" ? view.sort : null;
  const requested = useMemo(() => fromUrl ?? (viewSort && laneSortFromView(viewSort)), [fromUrl, viewSort]);
  const options = useMemo(() => laneSortOptions(laneFieldDefs, cardFieldDefs, isAdmin), [laneFieldDefs, cardFieldDefs, isAdmin]);
  const [notice, setNotice] = useState<LaneSortNotice | null>(null);

  // Last label seen per key, so a field deleted while the viewer is looking can be named.
  const labels = useRef(new Map<string, string>());
  for (const o of options) labels.current.set(o.key, o.label);

  const writeSort = useCallback((next: LaneSort | null) => {
    setSearchParams((prev) => writeLaneSortParams(new URLSearchParams(prev), next), { replace: true });
  }, [setSearchParams]);

  // Read when a save happens, so that new options never re-run the fallback effect below.
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const writeView = personal?.write;
  const usableBody = useCallback((body: LaneViewWrite) => withUsableSort(body, (key) => optionsRef.current.some((o) => o.key === key)), []);
  const saveView = useCallback((body: LaneViewWrite) => { writeView?.(usableBody(body)); }, [writeView, usableBody]);

  // A viewer applying a sort retires any "turned off" / "can't use" notice: it
  // described the old sort. The fallback effect below uses `writeSort` so it
  // does not clear the notice it just raised.
  const setSort = useCallback((next: LaneSort | null) => {
    setNotice(null);
    if (next && viewOn) { saveView({ ...laneViewBody(view), kind: "sort", sort: laneSortToView(next) }); return; }
    // Also under a sort in the URL: "the board order" must not turn out to be the My view beneath it.
    if (!next && view?.is_active) saveView({ ...laneViewBody(view), is_active: false });
    writeSort(next);
  }, [writeSort, saveView, view, viewOn]);

  const mainOk = requested ? options.some((o) => o.key === requested.key) : true;
  const thenOk = requested?.thenBy ? options.some((o) => o.key === requested.thenBy) : true;

  useEffect(() => {
    if (!requested) return;
    if (!mainOk) {
      // My view also carries the name the field had, for one deleted while its owner was away (#2705).
      const label = labels.current.get(requested.key) ?? viewSort?.label;
      // A known field that vanished was deleted; a key this viewer never had
      // (admin-only for a member, or unknown to this board) "can't be used".
      setNotice(label ? { kind: "deleted", field: label } : { kind: "cant_use", mine: !!viewSort });
      if (viewSort) saveView({ ...laneViewBody(view), is_active: false });
      else writeSort(null);
    } else if (!thenOk && requested.thenBy) {
      const label = labels.current.get(requested.thenBy) ?? viewSort?.then_by_label;
      if (label) setNotice({ kind: "then_deleted", field: label });
      const next = { ...requested, thenBy: null };
      if (viewSort) saveView({ ...laneViewBody(view), sort: laneSortToView(next) });
      else writeSort(next);
    }
  }, [requested, mainOk, thenOk, writeSort, saveView, view, viewSort]);

  const sort = useMemo<LaneSort | null>(() => {
    if (!requested || !mainOk) return null;
    const laneIds = new Set(swimlanes.map((l) => l.id));
    return { ...requested, thenBy: thenOk ? requested.thenBy : null, pins: requested.pins.filter((id) => laneIds.has(id)) };
  }, [requested, mainOk, thenOk, swimlanes]);

  const ctx = useMemo<LaneSortContext>(() => ({ cards, columns, shownCardIds, serverValues, serverWholeLane, people }), [cards, columns, shownCardIds, serverValues, serverWholeLane, people]);

  const result = useMemo(() => (sort ? sortLanes(swimlanes, sort, options, ctx) : null), [sort, swimlanes, options, ctx]);

  const mine: LaneSortState["mine"] = !viewOn ? null : !viewSort ? "manual" : sort ? "sort" : null;
  const ordered = useMemo(
    () => result?.ordered ?? (mine === "manual" && view ? lanesInMyOrder(swimlanes, view.lane_ids) : [...swimlanes]),
    [result, mine, view, swimlanes],
  );

  // Tied and pinned lanes follow the board order, so a new one can move them. An order made by hand never moves.
  const movesWith = useCallback((boardIds: readonly number[]) => {
    if (mine !== "sort" || !sort) return mine === "manual" ? false : undefined;
    return laneOrderDiffers(ordered.map((l) => l.id), sortLanes(lanesInMyOrder(swimlanes, boardIds), sort, options, ctx).ordered.map((l) => l.id));
  }, [mine, sort, ordered, swimlanes, options, ctx]);
  const orderChange = personal?.boardOrderChange ?? null;
  // Of a change made while away only its author is known. Then the view is unchanged for certain only if no board
  // order moves it, which the reverse of this one shows: it swaps every tie and every pair of pins.
  const viewUnchanged = useMemo(
    () => !!orderChange && !(orderChange.viewMoved ?? movesWith(swimlanes.map((l) => l.id).reverse()) ?? true),
    [orderChange, movesWith, swimlanes],
  );

  const myView = useMemo<MyViewControls | null>(() => {
    if (!personal) return null;
    const show = (body: LaneViewWrite) => {
      if (personal.status !== "ready") return;
      setNotice(null);
      saveView({ ...body, is_active: true });
      if (fromUrl) writeSort(null);
    };
    const saved = laneViewBody(personal.view);
    return {
      status: personal.status,
      loadFailures: personal.loadFailures,
      retrying: personal.retrying,
      saveFailures: personal.saveFailures,
      retryLoad: personal.retryLoad,
      lateView: personal.lateView,
      // A sort in the URL comes before My view, so it has to go or Apply would change nothing on screen.
      applyLate: () => { setNotice(null); if (fromUrl) writeSort(null); personal.applyLate(); },
      retrySave: () => saveView(saved),
      reset: () => { setNotice(null); void personal.reset(usableBody); },
      justForMe: (shown) => show(personal.view ? saved
        : sort ? { ...saved, kind: "sort", sort: laneSortToView(sort) }
        : { ...saved, lane_ids: shown }),
      myOrder: (shown) => show({ ...saved, kind: "manual", lane_ids: saved.lane_ids.length ? saved.lane_ids : shown }),
      reorder: (laneIds) => show({ ...saved, kind: "manual", lane_ids: laneIds }),
      saved,
      restore: show,
      boardOrderChange: personal.boardOrderChange,
      boardOrderSeen: personal.boardOrderSeen,
      viewUnchanged,
    };
  }, [personal, saveView, usableBody, fromUrl, writeSort, sort, viewUnchanged]);

  // A lane My order does not list was added since. The view takes it in, or it would be "new" at every visit.
  const noticeLanes = personal?.noticeLanes;
  useEffect(() => {
    if (mine !== "manual" || !view?.lane_ids.length) return;
    const listed = new Set(view.lane_ids);
    const added = swimlanes.filter((l) => !listed.has(l.id)).map((l) => l.id);
    if (added.length > 0) noticeLanes?.(added);
  }, [mine, view, swimlanes, noticeLanes]);

  const emptyKeys = useMemo(() => {
    const out = new Set<string>();
    for (const o of options) {
      if (o.alwaysHasValue) continue;
      if (sortLanes(swimlanes, { key: o.key, reverse: false, thenBy: null, emptyFirst: false, pins: [], keepSorted: true }, [o], ctx).noValuesYet) out.add(o.key);
    }
    return out;
  }, [options, swimlanes, ctx]);

  const { message, announce } = useLiveAnnouncer();
  const togglePin = useCallback((lane: Swimlane) => {
    if (!sort) return;
    const pinned = sort.pins.includes(lane.id);
    setSort({ ...sort, pins: pinned ? sort.pins.filter((id) => id !== lane.id) : [...sort.pins, lane.id] });
    announce(pinned ? `${lane.name} unpinned.` : `${lane.name} pinned to the top.`);
  }, [sort, setSort, announce]);

  // A notice about a sort that no longer applies goes away once a new sort is chosen.
  const dismissNotice = useCallback(() => setNotice(null), []);

  return {
    sort,
    urlSort: viewSort ? null : sort,
    mine,
    myView,
    movesWith,
    newLaneIds: (mine === "manual" && personal?.newLanes) || NONE,
    options,
    emptyKeys,
    ordered,
    noValueIds: result?.noValueIds ?? new Set(),
    noValuesYet: result?.noValuesYet ?? false,
    setSort,
    notice,
    dismissNotice,
    ctx,
    togglePin,
    message,
    announce,
  };
}
