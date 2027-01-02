import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useBoardRelations } from "../../hooks/useBoardRelations";
import { useLiveAnnouncer } from "../../hooks/useLiveAnnouncer";
import type { BoardFull } from "../../types";
import { LIVE_PILL_THROTTLE_MS } from "../../utils/childrenMode";
import { arrangeRelations, relationNeighbors, relationsInMatchingGroups, type RelationLayout } from "../../utils/relationGraph";
import ActiveMark from "../Common/ActiveMark";
import { InfoIcon, LoopIcon } from "../Common/StatusIcons";
import { segmentPadding } from "../Common/segmentPadding";
import { buttonClasses } from "../Page/buttonClasses";
import RelationsList from "./RelationsList";
import RelationsMap from "./RelationsMap";
import { relationsCount, relationsMatched, relationsTruncated } from "./relationsText";

interface Props {
  board: Pick<BoardFull, "id" | "cards" | "columns">;
  /** The person may add relations here: the empty state says how. */
  canAddRelations: boolean;
  /** The cards the board's filters match, or null with no filter on (#3550). */
  matchIds: ReadonlySet<number> | null;
  onClearFilters: () => void;
  /** "Filters not applied in Relations view: …", or null with none on. */
  ignoredNote: string | null;
  /** Changes when the board's relations may have changed. */
  refreshKey: number;
  /** From a card's "Show in Relations view". While it is set, that card's group is drawn even if no filter matches it. */
  focusRequest: RelationsFocusRequest | null;
  phone: boolean;
  onOpenCard: (cardId: number) => void;
  onBackToCards: () => void;
}

/** A card to put in focus (#3551). A new `nonce` is a new request, even for the same card. */
export interface RelationsFocusRequest { cardId: number; nonce: number }

const ANNOUNCE_CLEAR_MS = 3000;
const NONE_HEADING = "No relations on this board";
const NO_MATCH_HEADING = "No related cards match your filters";

/** Where focus was, so a live refresh that takes the element away can put it back. */
interface HeldFocus { cardId: number | null; row: string | null; title: string }

/**
 * Relations view (#1387): a board's `blocks` and `relates_to` links as a map or a list. The server sends the links
 * only; titles, columns and blocked state come from the board store, so a rename or a move shows at once and never
 * shifts the map.
 */
export default function RelationsView({ board, canAddRelations, matchIds, onClearFilters, ignoredNote, refreshKey, focusRequest, phone, onOpenCard, onBackToCards }: Props) {
  const { data, failed, retrying, retry } = useBoardRelations(board.id, refreshKey);
  const [form, setForm] = useState<"map" | "list">("map");
  const list = phone || form === "list";
  const rootRef = useRef<HTMLDivElement>(null);

  const cardsById = useMemo(() => new Map(board.cards.map((c) => [c.id, c])), [board.cards]);
  const columnNames = useMemo(() => new Map(board.columns.map((c) => [c.id, c.name])), [board.columns]);
  const columnName = useCallback((id: number) => columnNames.get(id) ?? "", [columnNames]);

  // A relation whose card is not on this board view (just archived, or not here yet) is not drawn or counted. The
  // layout is rebuilt only when the set of relations drawn changes, not when a card does.
  const loaded = useMemo(() => (data?.results ?? []).filter((r) => cardsById.has(r.from_card) && cardsById.has(r.to_card)), [data, cardsById]);
  const keep = focusRequest?.cardId ?? null;
  const relations = useMemo(() => (matchIds ? relationsInMatchingGroups(loaded, matchIds, keep) : loaded), [loaded, matchIds, keep]);
  const matched = useMemo(() => {
    if (!matchIds) return null;
    const related = new Set(loaded.flatMap((r) => [r.from_card, r.to_card]));
    return relationsMatched([...related].filter((id) => matchIds.has(id)).length, related.size);
  }, [loaded, matchIds]);
  const [held, setHeld] = useState<{ key: string; layout: RelationLayout }>(() => ({ key: "", layout: arrangeRelations([]) }));
  const key = relations.map((r) => `${r.id}:${r.relation_type}:${r.from_card}:${r.to_card}`).join();
  let layout = held.layout;
  if (key !== held.key) {
    layout = arrangeRelations(relations);
    setHeld({ key, layout });
  }
  const shown = layout.edges.length;
  const cards = layout.nodes.length;
  const landed = data !== null;
  const empty = landed && shown === 0;
  // Nothing drawn, for one of two reasons: the board has no relations, or the filters match none of their cards.
  const emptyHeading = loaded.length > 0 ? NO_MATCH_HEADING : NONE_HEADING;
  const hasLoop = layout.nodes.some((n) => n.loop);

  const { message, announce } = useLiveAnnouncer();
  const clearTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const say = useCallback((text: string) => {
    announce(text);
    clearTimeout(clearTimer.current);
    clearTimer.current = setTimeout(() => announce(""), ANNOUNCE_CLEAR_MS);
  }, [announce]);
  useEffect(() => () => clearTimeout(clearTimer.current), []);
  useEffect(() => { say("Loading relations"); }, [say]);

  const truncated = data?.truncated ? relationsTruncated(loaded.length, data.total, empty ? "none" : list ? "list" : "map", matchIds !== null) : null;
  const counts = `${relationsCount(shown, cards)}.${matched ? ` ${matched}.` : ""}`;
  const summary = [empty ? `${emptyHeading}.` : truncated && !matched ? null : counts, truncated].filter(Boolean).join(" ");
  // A later refresh says only a changed count, at most once per LIVE_PILL_THROTTLE_MS, the latest one winning.
  const counted = useRef<{ text: string | null; at: number; timer: ReturnType<typeof setTimeout> | undefined }>({ text: null, at: 0, timer: undefined });
  const count = empty ? emptyHeading : counts;
  const covers = matchIds ? truncated : null;
  const latest = useRef({ count, summary, ignoredNote, covers });
  useEffect(() => { latest.current = { count, summary, ignoredNote, covers }; });
  // What the filters cover past the limit (#3550) is said once each time they come on, not with every count.
  const coversSaid = useRef(false);
  useEffect(() => { if (!matchIds) coversSaid.current = false; }, [matchIds]);
  const sayCovers = useCallback(() => {
    const text = coversSaid.current ? null : latest.current.covers;
    if (text) coversSaid.current = true;
    return text;
  }, []);
  // The card that had focus and is gone, set by the layout effect below, which runs before this effect.
  const leftTitle = useRef<string | null>(null);
  // #3551: the requested card takes focus once the relations are in, once per request. Before the effect below, which
  // adds `missed` to the first count it reads out.
  const missed = useRef("");
  const [miss, setMiss] = useState<{ cardId: number; nonce: number; text: string } | null>(null);
  // The same words on screen, until the request goes, another one comes, or the card turns up.
  const missNote = miss && miss.nonce === focusRequest?.nonce && !layout.byId.has(miss.cardId) ? miss.text : null;
  const focusedFor = useRef<number | null>(null);
  const acted = useRef(false);
  const request = focusRequest?.nonce ?? null;
  useEffect(() => {
    acted.current = false;
    if (request === null) return;
    const act = () => { acted.current = true; };
    window.addEventListener("pointerdown", act, true);
    window.addEventListener("keydown", act, true);
    return () => {
      window.removeEventListener("pointerdown", act, true);
      window.removeEventListener("keydown", act, true);
    };
  }, [request]);
  useEffect(() => {
    if (!landed || !focusRequest || focusedFor.current === focusRequest.nonce) return;
    focusedFor.current = focusRequest.nonce;
    const region = rootRef.current?.closest<HTMLElement>("[data-board-mode-region]") ?? null;
    const at = document.activeElement;
    // The closing card sheet may put focus back on a card; only the person's own move counts as having left.
    if (acted.current && at && at !== document.body && at !== region) return;
    const target = rootRef.current?.querySelector<HTMLElement>(`[data-relation-card="${focusRequest.cardId}"]`);
    if (target) {
      target.focus({ preventScroll: true });
      target.scrollIntoView?.({ block: "center", inline: "center" });
      return;
    }
    region?.focus({ preventScroll: true });
    const title = cardsById.get(focusRequest.cardId)?.title;
    const text = title ? `${title} is not among the relations shown.` : "That card is no longer on this board.";
    setMiss({ ...focusRequest, text });
    if (counted.current.text === null) missed.current = text;
    else say(text);
  }, [landed, focusRequest, cardsById, say]);
  useEffect(() => {
    if (!landed) return;
    const state = counted.current;
    const left = leftTitle.current === null ? "" : `${leftTitle.current} left this view.`;
    leftTitle.current = null;
    if (state.text === null) {
      state.text = count;
      coversSaid.current = latest.current.covers !== null;
      say([missed.current, latest.current.summary, latest.current.ignoredNote].filter(Boolean).join(" "));
      return;
    }
    clearTimeout(state.timer);
    if (state.text === count) { if (left) say(left); return; }
    if (empty) {
      state.text = count;
      say([left, `${count}.`, sayCovers()].filter(Boolean).join(" "));
      return;
    }
    const tell = (lead = "") => {
      state.text = latest.current.count;
      state.at = Date.now();
      say([`${lead}Now ${latest.current.count}`, sayCovers()].filter(Boolean).join(" "));
    };
    const wait = state.at + LIVE_PILL_THROTTLE_MS - Date.now();
    if (wait <= 0) { tell(left && `${left} `); return; }
    if (left) say(left);
    state.timer = setTimeout(() => tell(), wait);
  }, [landed, count, layout, empty, say, sayCovers]);
  useEffect(() => { const state = counted.current; return () => clearTimeout(state.timer); }, []);

  // Live refresh and focus. React sends no blur for an element it removes, so `focusHeld` outlives one; a blur the
  // person causes clears it, and then a refresh never pulls focus back.
  const focusHeld = useRef<HeldFocus | null>(null);
  const drawn = useRef(layout);
  useLayoutEffect(() => {
    const before = drawn.current;
    drawn.current = layout;
    const was = focusHeld.current;
    if (!was || (document.activeElement && document.activeElement !== document.body)) return;
    focusHeld.current = null;
    const root = rootRef.current;
    const find = (selector: string) => root?.querySelector<HTMLElement>(selector) ?? null;
    const cardAt = (id: number) => find(`[data-relation-card="${id}"]`);
    let target: HTMLElement | null = null;
    if (was.cardId !== null) {
      target = (was.row ? find(`[data-relation-row="${was.row}"]`) : null) ?? cardAt(was.cardId);
      if (!target && !layout.byId.has(was.cardId)) {
        leftTitle.current = was.title;
        const next = relationNeighbors(before, was.cardId).filter((id) => layout.byId.has(id));
        target = layout.nodes.filter((n) => next.includes(n.id)).map((n) => cardAt(n.id)).find(Boolean) ?? null;
      }
    }
    target ??= root?.closest<HTMLElement>("[data-board-mode-region]") ?? null;
    target?.focus({ preventScroll: true });
    if (target?.closest("[data-relation-card],[data-relation-row]")) target.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  });
  // Held here so the map's Tab stop outlives a switch to List and back.
  const [lastFocused, setLastFocused] = useState<number | null>(null);
  const onFocus = (e: React.FocusEvent) => {
    const el = e.target.closest<HTMLElement>("[data-relation-card],[data-relation-row]");
    const row = el?.dataset.relationRow ?? null;
    const cardId = el ? Number(row ? row.split(":")[0] : el.dataset.relationCard) : null;
    focusHeld.current = { cardId, row, title: cardId === null ? "" : cardsById.get(cardId)?.title ?? "" };
    if (cardId !== null) setLastFocused(cardId);
  };

  const retryButton = (
    <button
      type="button"
      aria-disabled={retrying || undefined}
      onClick={() => { if (!retrying) retry(); }}
      className={buttonClasses("secondary", { className: "aria-disabled:opacity-40 aria-disabled:cursor-not-allowed" })}
    >
      {retrying ? "Retrying…" : "Retry"}
    </button>
  );
  const body = { layout, cardsById, columnName, onOpenCard, matchIds };

  return (
    <div
      ref={rootRef}
      data-testid="relations-view"
      className="relative flex-1 min-h-0 flex flex-col bg-canvas"
      onFocus={onFocus}
      onBlur={() => { focusHeld.current = null; }}
    >
      <h2 className="sr-only">Relations</h2>
      <p role="status" aria-live="polite" aria-atomic="true" className="sr-only" data-testid="relations-announcement">{message}</p>
      {landed && !empty && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 max-[599px]:px-4 py-2 border-b border-line bg-surface">
          {!phone && (
            <div role="group" aria-label="Show relations as" className="flex border border-line-strong rounded overflow-hidden">
              {(["map", "list"] as const).map((value, i) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={form === value}
                  onClick={() => setForm(value)}
                  className={`flex-auto min-w-0 inline-flex items-center justify-center gap-1 text-sm ${segmentPadding(form === value, "px-2")} py-1.5 [@media(pointer:coarse)]:min-h-11 transition ${i === 0 ? "" : "border-l border-line-strong"} ${
                    form === value ? "bg-primary text-on-primary font-medium" : "text-fg-secondary hover:text-fg hover:bg-surface-hover"
                  } focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis`}
                >
                  {form === value && <ActiveMark active />}
                  {value === "map" ? "Map" : "List"}
                </button>
              ))}
            </div>
          )}
          {(!truncated || matched) && <p data-testid="relations-count" className="text-sm text-fg-secondary">{relationsCount(shown, cards)}</p>}
          {matched && <p data-testid="relations-matched" className="text-sm text-fg-secondary">{matched}</p>}
          {truncated && <p data-testid="relations-truncated" className="text-xs text-fg-secondary">{truncated}</p>}
          {(!list || hasLoop) && <RelationsKey lines={!list} loop={hasLoop} />}
        </div>
      )}
      {missNote && (
        <p role="note" data-testid="relations-missed-card" className="px-3 max-[599px]:px-4 py-1 text-xs text-fg-secondary border-b border-line bg-surface break-words">
          <span aria-hidden="true" className="inline-flex align-text-bottom mr-1"><InfoIcon size={12} /></span>
          {missNote}
        </p>
      )}
      {ignoredNote && (
        <p role="note" data-testid="relations-ignored-filters" className="px-3 max-[599px]:px-4 py-1 text-xs text-fg-secondary border-b border-line bg-surface break-words">
          <span aria-hidden="true" className="inline-flex align-text-bottom mr-1"><InfoIcon size={12} /></span>
          {ignoredNote}
        </p>
      )}
      <div role="alert" className={(landed && failed) ? "flex flex-wrap items-center gap-x-3 gap-y-1 px-3 max-[599px]:px-4 py-1 text-xs text-fg border-b border-line bg-surface" : "sr-only"}>
        {(landed && failed) ? (
          <>
            Couldn't refresh relations. This may be out of date.
            {retryButton}
          </>
        ) : null}
      </div>
      {!landed ? (failed ? (
        <div role="alert" className="flex flex-col items-center gap-2 p-8 text-center">
          <p className="text-sm font-semibold text-fg">Couldn't load relations</p>
          <div className="flex flex-wrap justify-center gap-2">
            {retryButton}
            <button type="button" onClick={onBackToCards} className={buttonClasses("quiet")}>Back to Cards view</button>
          </div>
        </div>
      ) : (
        <p aria-hidden="true" className="p-4 text-sm text-fg-secondary">Loading relations…</p>
      )) : empty && loaded.length > 0 ? (
        <div data-testid="relations-no-match" className="mx-3 mt-3 rounded-lg border border-line bg-surface px-4 py-8 text-center">
          <p className="text-sm font-medium text-fg">{NO_MATCH_HEADING}</p>
          {truncated && <p className="mt-1 text-sm text-fg-secondary">{truncated}</p>}
          <button type="button" onClick={onClearFilters} className={buttonClasses("secondary", { className: "mt-3" })}>Clear filters</button>
        </div>
      ) : empty ? (
        <div data-testid="relations-empty" className="mx-3 mt-3 rounded-lg border border-line bg-surface px-4 py-8 text-center">
          <p className="text-sm font-medium text-fg">{NONE_HEADING}</p>
          <p className="mt-1 text-sm text-fg-secondary">
            {canAddRelations
              ? "Open a card. On its Card tab, press Related card under Add to this card, or + Add relation under Connected. Cards that block or relate to each other then show here."
              : "Members and admins can link cards that block or relate to each other. Linked cards show here."}
          </p>
          <button type="button" onClick={onBackToCards} className={buttonClasses("secondary", { className: "mt-3" })}>Back to Cards view</button>
        </div>
      ) : list ? <RelationsList {...body} /> : <RelationsMap {...body} lastFocused={lastFocused} />}
    </div>
  );
}

/** Always on screen with the map: the two kinds of line differ by dash and arrowhead, never by color alone. */
function RelationsKey({ lines, loop }: { lines: boolean; loop: boolean }) {
  const item = "inline-flex items-center gap-1.5";
  return (
    <ul aria-label="Key" data-testid="relations-key" className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-fg-secondary">
      {lines && (
        <li className={item}>
          <svg aria-hidden="true" width="28" height="12" className="shrink-0">
            <path d="M0 6H18" fill="none" strokeWidth="1.5" className="stroke-line-boundary" />
            <path d="M26 6l-8 -4v8z" className="fill-line-boundary" />
          </svg>
          Blocks: points to the blocked card
        </li>
      )}
      {lines && (
        <li className={item}>
          <svg aria-hidden="true" width="28" height="12" className="shrink-0">
            <path d="M0 6H28" fill="none" strokeWidth="1.5" strokeDasharray="6 4" className="stroke-line-boundary" />
          </svg>
          Relates to
        </li>
      )}
      {loop && <li className={item}><LoopIcon size={12} />Loop: these cards block each other in a circle</li>}
    </ul>
  );
}
