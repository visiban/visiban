import { useCallback, useEffect, useRef, useState } from "react";
import { useLateFailure } from "../../hooks/useLateFailure";
import { removalRefusalReason, type ReportActionFailure } from "../../utils/fieldSaveFailure";
import { addCardRelation, deleteCardRelation, getCardRelations } from "../../api/cards";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import type {
  BoardFull,
  Card,
  CardRelation,
  CardRelationDirection,
} from "../../types";
import RelationCardPicker from "./RelationCardPicker";
import SectionLoadFailure from "./SectionLoadFailure";
import { namesSummary } from "./cardSectionSummary";
import { DEMO_ADD_RELATION_REASON } from "../../constants/demoCopy";

interface Props {
  board: BoardFull;
  card: Card;
  /**
   * Member and above — deliberately `canEdit`, not `canComment`. A relation
   * changes how a *different* card reads for the whole board, so it sits on
   * the card-state side of the line rather than the annotation side that
   * collaborators get. This must stay in step with the backend allow-list on
   * the relations endpoints; the two are asserted separately, so a change to
   * one without the other shows up as a control the API then refuses.
   */
  canEdit: boolean;
  /**
   * Called with +1 / -1 when an incoming, non-archived `blocks` relation is
   * added or removed, so the open panel's card face tracks the change without
   * waiting for the WebSocket round trip.
   */
  onBlockerCountChange: (delta: number) => void;
  /**
   * Hosted demo (#1193): neither POST nor DELETE on the relations endpoints
   * is on DEMO_ALLOWED_WRITES, so a visitor's "+ Add relation" would always
   * 403 and fall through to DemoWriteBlockedToast. So "+ Add relation" is
   * disabled up front for the demo visitor, and "Remove relation" is hidden
   * outright, same as card delete (ux-review, #1193). The seeded demo boards
   * carry example relations (#1363), so the remove control is reachable and
   * this gate is what keeps a visitor off a refused DELETE.
   */
  demoMode?: boolean;
  /**
   * Bumped by the card's "Add to this card" row (#3305): opens the picker. An empty Connected
   * section has no heading or button of its own until then.
   */
  addRequest?: number;
  /**
   * Bumped by CardDetail on a `card.updated` WebSocket event for the open
   * card (#1310) — adding/removing a relation broadcasts `card.updated` for
   * both ends of the relation the same way checklist/comment/attachment
   * mutations do, so relations added or removed by another session need the
   * same refetch nudge.
   */
  refreshSignal?: number;
  /** The relation count once loaded, null before (#2905 section chip). */
  onCountChange?: (count: number | null) => void;
  /** #3210: the first related card titles, in the panel's group order, for the collapsed heading; null while unknown or empty. */
  onSummaryChange?: (summary: string | null) => void;
  /**
   * Whether a failure is on screen (a failed read, or a failed add or remove),
   * so CardDetail shows Connected and holds it open (#3175 Rule A).
   */
  onErrorChange?: (hasError: boolean) => void;
  /** Retry was pressed on a failed read (#2905): the list may come back empty and take this panel away, focus with it. */
  onRetryLoad?: () => void;
  /** Opens Relations view with this card in focus (#3551). Omitted where the host has no such view: then no link. */
  onShowRelations?: () => void;
  /** An add or removal refused after this section unmounted (#3528). */
  onLateFailure?: ReportActionFailure;
}

/** Rendered top to bottom: what blocks me, what I block, loose associations. */
const GROUPS: { direction: CardRelationDirection; label: string }[] = [
  { direction: "blocked_by", label: "Blocked by" },
  { direction: "blocks", label: "Blocks" },
  { direction: "relates_to", label: "Relates to" },
];

// Machine-checkable `code` slugs from the backend mapped to copy. The frontend
// must not string-match `detail` — the code is the contract, the sentence is
// not.
const ERROR_COPY: Record<string, string> = {
  self_relation: "A card cannot be related to itself.",
  cross_board: "That card is on another board. Relations can only link cards on this board.",
  archived_card: "That card is archived and cannot be linked.",
  relation_exists: "That relation already exists.",
  relation_cycle: "Those two cards would block each other. Remove the existing relation first.",
};
const GENERIC_ADD_ERROR = "Could not add the relation. Try again.";

function errorCopy(err: unknown): string {
  // `code` is always a plain string (the 1.1 error shape, #1660).
  const code = (err as { response?: { data?: { code?: unknown } } })?.response?.data?.code;
  return (typeof code === "string" && ERROR_COPY[code]) || GENERIC_ADD_ERROR;
}

/**
 * The Relations sub-section of the card detail panel (#449).
 *
 * Owns its own fetch rather than being fed by CardDetail, so the panel's diff
 * stays at one JSX block and the retry path lives next to the thing that
 * failed.
 */
export default function CardRelationsSection({
  board,
  card,
  canEdit,
  onBlockerCountChange,
  demoMode = false,
  refreshSignal = 0,
  onCountChange,
  onSummaryChange,
  onErrorChange,
  onRetryLoad,
  addRequest = 0,
  onShowRelations,
  onLateFailure,
}: Props) {
  // Looked up at call time, not at render: many tests mock the API module with only what they call.
  const addRelation = useLateFailure((...args: Parameters<typeof addCardRelation>) => addCardRelation(...args), onLateFailure && ((err) => onLateFailure("Relation not added", err, errorCopy(err))), () => onLateFailure?.succeeded?.("Relation not added"));
  const removeRelation = useLateFailure((...args: Parameters<typeof deleteCardRelation>) => deleteCardRelation(...args), onLateFailure && ((err) => onLateFailure("Relation not removed", err, removalRefusalReason(err))), () => onLateFailure?.succeeded?.("Relation not removed"));
  const [relations, setRelations] = useState<CardRelation[]>([]);
  const [loading, setLoading] = useState(true);
  // Failed reads in a row; back to 0 only on success, so a running retry keeps the failure shown (#2905).
  const [loadFailures, setLoadFailures] = useState(0);
  const loadError = loadFailures > 0;
  // True once a fetch has succeeded. A refetch keeps the last known count on
  // screen instead of flickering the label; a failed first fetch never shows 0.
  const [loaded, setLoaded] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // Seeded synchronously from `blocker_count`, which is already on the card
  // prop, so a blocked card paints expanded on the first frame instead of
  // reflowing when the fetch resolves. Re-set from the response below, which
  // also catches `relates_to`-only cards that the seed cannot see.
  const [open, setOpen] = useState(() => card.blocker_count > 0);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const selectInFlight = useRef(false);
  const removeInFlight = useRef(false);

  const load = useCallback(() => {
    setLoading(true);
    getCardRelations(board.id, card.id)
      .then((data) => {
        setRelations(data);
        setLoaded(true);
        setLoadFailures(0);
        setOpen(data.length > 0);
        setLoading(false);
      })
      .catch(() => {
        setLoadFailures((n) => n + 1);
        setLoading(false);
      });
  }, [board.id, card.id]);

  useEffect(load, [load]);

  // A refetch that fails after a success leaves the (possibly stale) list in
  // place, so the count stays known; only "never loaded" is unknown.
  const count = loaded ? relations.length : null;
  useEffect(() => { onCountChange?.(count); }, [onCountChange, count]);
  // Blocked by, then Blocks, then Related: the order the open section lists them.
  const summary = loaded ? namesSummary(GROUPS.flatMap(({ direction }) => relations.filter((r) => r.direction === direction).map((r) => r.card.title))) : null;
  useEffect(() => { onSummaryChange?.(summary); }, [onSummaryChange, summary]);
  // A failed read is shown to everyone, whether or not the rows are expanded (#2905).
  const errorShown = loadError || (canEdit && actionError !== null);
  useEffect(() => { onErrorChange?.(errorShown); }, [onErrorChange, errorShown]);

  // Refetch when another session adds/removes a relation on this card while
  // the panel is open (#1310). Keyed on whether the signal CHANGED rather than
  // a "skip first run" flag: StrictMode's dev mount/unmount/remount keeps refs,
  // so a boolean skip flag is already false on the second pass and would fire
  // an extra fetch on mount (#1479). The effect above covers the mount load.
  const lastSignalRef = useRef(refreshSignal);
  useEffect(() => {
    if (lastSignalRef.current === refreshSignal) return;
    lastSignalRef.current = refreshSignal;
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally re-fetches only in response to refreshSignal; `load` is already covered by the effect above
  }, [refreshSignal]);

  // Priority 37, NOT useDropdownEscape (25). The card detail panel's own close
  // handler sits at 30, so anything below it would let Escape dismiss the whole
  // panel instead of this picker. 35 is the confirm overlay and 36 the move
  // popover; 37 is the next free rung above them.
  useEscapeStack(() => {
    if (!addOpen) return false;
    setAddOpen(false);
    setActionError(null);
    addButtonRef.current?.focus();
  }, 37);

  // The Add row's Related card (#3305): open the picker, once per press.
  const lastAddRequest = useRef(addRequest);
  useEffect(() => {
    if (lastAddRequest.current === addRequest) return;
    lastAddRequest.current = addRequest;
    if (!canEdit || demoMode) return;
    setOpen(true);
    setAddOpen(true);
  }, [addRequest, canEdit, demoMode]);

  const columnName = (id: number) => board.columns.find((c) => c.id === id)?.name ?? "";

  /** Only an active card blocking this one moves the card-face indicator. */
  const countsAsBlocker = (rel: CardRelation) =>
    rel.direction === "blocked_by" && !rel.card.archived;

  const handleSelect = async (picked: Card, direction: CardRelationDirection) => {
    // Ref guard (#1498): flips synchronously, unlike the `submitting` state.
    if (selectInFlight.current) return;
    selectInFlight.current = true;
    setSubmitting(true);
    setActionError(null);
    try {
      const created = await addRelation(board.id, card.id, picked.id, direction);
      setRelations((prev) => [...prev, created]);
      // A card with no relations renders collapsed, so the first one added
      // would otherwise land in a hidden list and read as a silent failure.
      setOpen(true);
      if (countsAsBlocker(created)) onBlockerCountChange(1);
    } catch (err) {
      setActionError(errorCopy(err));
    } finally {
      selectInFlight.current = false;
      setSubmitting(false);
    }
  };

  const handleRemove = async (rel: CardRelation) => {
    if (removeInFlight.current) return;
    removeInFlight.current = true;
    setActionError(null);
    try {
      await removeRelation(board.id, card.id, rel.id);
      setRelations((prev) => prev.filter((r) => r.id !== rel.id));
      // An archived blocker was never counted, so removing it must not
      // decrement — see the archived filter in _active_blockers_prefetch().
      if (countsAsBlocker(rel)) onBlockerCountChange(-1);
    } catch {
      setActionError("Could not remove the relation. Try again.");
    } finally {
      removeInFlight.current = false;
    }
  };

  // A reader with nothing to read gets no section at all — not a header, not a
  // divider. Rendering a header while a fetch resolves and then removing it is
  // worse than a section that appears late. A failed read is not "nothing to
  // read": it says so, with Retry (#2905).
  if (!canEdit && !loadError && (loading || relations.length === 0)) return null;

  return (
    <>
      <div>
        <button
          ref={toggleRef}
          className="max-sm:min-h-11 flex items-center justify-between w-full mb-2 group/rel focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
        >
          <p className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
            Relations
            {count !== null && (
              <span className="ml-1.5 normal-case font-normal text-fg-muted" data-testid="card-section-count-relations">
                {count}
              </span>
            )}
          </p>
          <svg
            className={`w-3.5 h-3.5 text-fg-faint group-hover/rel:text-fg-tertiary transition-transform ${open ? "" : "-rotate-90"}`}
            viewBox="0 0 20 20"
            fill="currentColor"
          >
            <path
              fillRule="evenodd"
              d="M5.293 7.293a1 1 0 011.414 0L10 10.586l3.293-3.293a1 1 0 111.414 1.414l-4 4a1 1 0 01-1.414 0l-4-4a1 1 0 010-1.414z"
              clipRule="evenodd"
            />
          </svg>
        </button>

        <div className="flex flex-col gap-3">
          {/* Collapsing hides the rows, never the controls. An empty section
              collapses itself, and if the add button went with it the only way
              to create the first relation would be to expand an empty section
              first — the same reason the Checklist add row sits outside its own
              open gate. */}
          {loadError && (
            <SectionLoadFailure
              what="relations"
              attempt={loadFailures}
              // The reload can remove this button: the section toggle takes focus first (#2575).
              onRetry={() => { toggleRef.current?.focus(); onRetryLoad?.(); load(); }}
            />
          )}
          {open && (
            <>
              {loading && !loadError && <p className="text-sm text-fg-tertiary">Loading relations…</p>}

              {!loading && !loadError && (
                <>
                  {GROUPS.map(({ direction, label }) => {
                    const rows = relations.filter((r) => r.direction === direction);
                    if (rows.length === 0) return null;
                    return (
                      <div key={direction}>
                        <p className="text-xs text-fg-tertiary mb-1">{label}</p>
                        <div className="flex flex-col gap-0.5">
                          {rows.map((rel) => (
                            <RelationRow
                              key={rel.id}
                              rel={rel}
                              columnName={columnName(rel.card.column)}
                              // #1193: the demo fence refuses relation DELETE
                              // too, and the seeded demo boards have relations
                              // (#1363), so the control is hidden outright for
                              // the demo visitor, like card delete, instead of
                              // falling through to the fallback toast.
                              canEdit={canEdit && !demoMode}
                              onRemove={() => handleRemove(rel)}
                            />
                          ))}
                        </div>
                      </div>
                    );
                  })}
                  {/* #3551: for every role. Relations view draws no archived card, so the link needs one live card at each end. */}
                  {onShowRelations && !card.archived_at && relations.some((r) => !r.card.archived) && (
                    <button
                      type="button"
                      onClick={onShowRelations}
                      className="max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 self-start text-xs text-info underline underline-offset-2 rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
                    >
                      Show in Relations view
                    </button>
                  )}
                </>
              )}
            </>
          )}

          {/* Hidden while the list failed to load: the picker's duplicate and
              cycle exclusions are computed from the loaded relations, so
              offering an add flow that cannot dedupe would push those errors
              onto a server round trip for no reason. */}
          {canEdit && !loadError &&
            (demoMode ? (
              // #1193: refuse up front rather than opening the picker only to
              // have addCardRelation 403 once a card is chosen. Sub-pattern
              // (A) — the section has room for a visible reason line, same as
              // the comment composer and attachment upload in CardDetail.
              <>
                <button
                  ref={addButtonRef}
                  type="button"
                  aria-disabled="true"
                  aria-describedby="card-relation-demo-reason"
                  onClick={(e) => e.preventDefault()}
                  className="max-sm:min-h-11 text-xs text-fg-muted border border-dashed border-line-strong rounded px-2.5 py-1 opacity-40 cursor-not-allowed self-start focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
                >
                  + Add relation
                </button>
                <p id="card-relation-demo-reason" className="text-xs text-fg-muted">
                  {DEMO_ADD_RELATION_REASON}
                </p>
              </>
            ) : addOpen ? (
              <RelationCardPicker
                boardId={board.id}
                columns={board.columns}
                currentCardId={card.id}
                existing={relations}
                submitting={submitting}
                onSelect={handleSelect}
                onCancel={() => {
                  setAddOpen(false);
                  setActionError(null);
                  addButtonRef.current?.focus();
                }}
              />
            ) : (
              <button
                ref={addButtonRef}
                onClick={() => setAddOpen(true)}
                className="max-sm:min-h-11 text-xs text-fg-muted hover:text-fg-secondary border border-dashed border-line-strong hover:border-line-emphasis rounded px-2.5 py-1 transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis self-start"
              >
                + Add relation
              </button>
            ))}

          {/* Reserved status line — always present so a message appearing does
              not shift the sections below it. */}
          <p role="alert" className={(canEdit && !loadError) ? "text-xs h-4" : "sr-only"}>
            {(canEdit && !loadError) ? actionError && <span className="text-danger">{actionError}</span> : null}
          </p>
        </div>
      </div>
      <div className="border-t border-line" />
    </>
  );
}

function RelationRow({
  rel,
  columnName,
  canEdit,
  onRemove,
}: {
  rel: CardRelation;
  columnName: string;
  canEdit: boolean;
  onRemove: () => void;
}) {
  const remove = canEdit ? (
    <button type="button"
      onClick={onRemove}
      className="max-sm:min-h-11 max-sm:min-w-11 opacity-0 group-hover:opacity-100 focus:opacity-100 [@media(hover:none)]:opacity-100 text-fg-muted hover:text-danger transition text-xs shrink-0 focus:outline-none focus:ring-2 focus:ring-danger-emphasis rounded"
      title="Remove relation"
      aria-label={`Remove relation to ${rel.card.title}`}
    >
      ✕
    </button>
  ) : null;

  if (rel.card.archived) {
    // No navigation affordance: `visiban:open-card` resolves against the
    // board's active cards, so a click would be a silent no-op. The ✕ stays —
    // removing the relation is the expected action on an archived row.
    return (
      <div
        className="flex items-center gap-2 group px-1 py-0.5 rounded hover:bg-surface-hover transition-colors motion-reduce:transition-none"
        title="Archived — this relation no longer counts toward the blocked indicator"
      >
        <span className="text-sm flex-1 min-w-0 break-words line-through text-fg-muted group-hover:text-fg-secondary">
          {rel.card.title}
        </span>
        <span className="text-xs text-fg-muted group-hover:text-fg-secondary shrink-0">Archived</span>
        {remove}
      </div>
    );
  }

  return (
    <div className="flex items-center gap-2 group px-1 py-0.5 rounded hover:bg-surface-hover transition-colors motion-reduce:transition-none">
      <button
        type="button"
        // BoardView owns the listener; panels replace rather than stack.
        onClick={() =>
          window.dispatchEvent(
            new CustomEvent("visiban:open-card", { detail: { cardId: rel.card.id } }),
          )
        }
        className="max-sm:min-h-11 text-sm text-fg-secondary hover:text-fg flex-1 min-w-0 truncate text-left transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded"
        title={rel.card.title}
      >
        {rel.card.title}
      </button>
      <span className="text-xs text-fg-muted group-hover:text-fg-secondary shrink-0 max-w-[8rem] truncate" title={columnName}>
        {columnName}
      </span>
      {remove}
    </div>
  );
}
