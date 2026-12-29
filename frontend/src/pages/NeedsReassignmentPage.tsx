import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDocumentTitle } from "../hooks/useDocumentTitle";
import { useSearchParams } from "react-router-dom";
import axios from "axios";
import Navbar from "../components/Layout/Navbar";
import Avatar from "../components/Common/Avatar";
import ModalWrapper from "../components/shared/ModalWrapper";
import Spinner from "../components/Common/Spinner";
import { InfoIcon, LockIcon } from "../components/Common/StatusIcons";
import { Button, EmptyState, FilterPill, ListWell, PageHeading } from "../components/Page";
import { bulkAssignNeedsReassignment, listNeedsReassignment, NEEDS_REASSIGNMENT_PAGE_SIZE } from "../api/reassignment";
import { getBoardFull } from "../api/boards";
import { isAssignableMember } from "../utils/assignableMembers";
import { memberName } from "../utils/swimlaneDefaultTeam";
import type {
  BoardUser, NeedsReassignmentAssignResult, NeedsReassignmentPage, NeedsReassignmentRow,
  NeedsReassignmentSkipCode, User,
} from "../types";

interface Props {
  user: User;
  onLogout: () => void;
  onUserUpdated: (user: User) => void;
}

/** Why the server skipped a card, shown on that card's row (#3033, § Bulk operations). */
const SKIP_MESSAGES: Record<NeedsReassignmentSkipCode, string> = {
  not_found: "Not changed: this card was closed or you can no longer see its board.",
  forbidden: "Not changed: you are no longer an admin on this board.",
  not_assignable: "Not changed: that person can't be assigned on this board.",
  not_flagged: "Not changed: someone already reassigned this card.",
};

/** Columns, defined once (ux-design note: 190 / 250 / 150 beside a flexible Card column). */
const GRID = "lg:grid lg:grid-cols-[40px_minmax(0,1fr)_190px_250px_150px] lg:items-center";

/** A 16px native checkbox in a 44px hit area on phones, tablets and coarse pointers (#3024). */
const CHECK_HIT = "inline-flex items-center justify-center cursor-pointer max-lg:w-11 max-lg:h-11 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:h-11";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Far past any real queue. A longer hand-typed `?page=` would make an offset like `5e+21`, which
 * the server reads as 0; capped, it is past the end and steps back to the last page. */
const MAX_PAGE = 1_000_000;

function parseId(v: string | null): number | null {
  if (!v || !/^\d+$/.test(v)) return null;
  return Number(v);
}

/** The "No access" / "View only" chip: neutral, never dashed (dashed means inherited in this design). */
function ReasonChip({ reason }: { reason: NeedsReassignmentRow["reason"] }) {
  const noAccess = reason === "no_access";
  return (
    <span
      title={noAccess ? "Assignee no longer has access" : "Assignee can view this board but can no longer be assigned"}
      className="inline-flex items-center gap-1 shrink-0 rounded px-1.5 py-0.5 text-xs font-semibold bg-fg-muted/20 text-muted-on-tint"
    >
      {noAccess && <LockIcon size={12} />}
      {noAccess ? "No access" : "View only"}
    </span>
  );
}

interface PickerTarget {
  /** Dialog title. */
  title: string;
  cardIds: number[];
  /** Boards of those cards: the people offered are assignable on every one of them. */
  boardIds: number[];
  /** Offer "Unassign" (single card and selection; "Assign all to…" names a person). */
  allowUnassign: boolean;
  returnFocus: HTMLElement | null;
}

/**
 * The "Needs reassignment" queue (#3033, artboard 10): open cards whose assignee is no
 * longer assignable on the card's board, for every board the viewer administers. The flag is
 * derived on the server at read time, so this page never decides who is flagged; it lists,
 * filters per board (`?board=`, also the digest and bell link), and reassigns through the
 * bulk endpoint, which re-checks each card under its row lock (compare-and-set) and answers
 * per card. A single row uses the same endpoint with one card so a stale row can never
 * overwrite a reassignment someone else already made.
 */
export default function NeedsReassignmentPage({ user, onLogout, onUserUpdated }: Props) {
  const [params, setParams] = useSearchParams();
  const board = parseId(params.get("board"));
  const group = parseId(params.get("group"));
  // The address bar keeps a 1-based page; the API pages by row offset.
  const page = Math.min(MAX_PAGE, Math.max(1, parseId(params.get("page")) ?? 1));

  const [data, setData] = useState<NeedsReassignmentPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [skipped, setSkipped] = useState<Record<number, NeedsReassignmentSkipCode>>({});
  const [status, setStatus] = useState("");
  const [picker, setPicker] = useState<PickerTarget | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // Set when a save closes the picker: the changed rows (and maybe the opener) unmount on
  // the reload, so focus moves to the heading once it lands (and the dialog falls back to
  // the heading if its opener is already gone at close).
  const savedRef = useRef(false);

  useDocumentTitle("Needs reassignment");

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError(null);
    listNeedsReassignment({ board, group, offset: (page - 1) * NEEDS_REASSIGNMENT_PAGE_SIZE })
      .then((d) => {
        if (!live) return;
        // The page we were on no longer exists (its last cards were just reassigned):
        // go back to the last page that does, rather than an empty state next to a
        // non-zero count.
        const lastPage = Math.max(1, Math.ceil(d.count / d.page_size));
        if (d.results.length === 0 && page > 1 && lastPage < page) {
          setParams((prev) => {
            const p = new URLSearchParams(prev);
            if (lastPage <= 1) p.delete("page"); else p.set("page", String(lastPage));
            return p;
          }, { replace: true });
          return;
        }
        setData(d);
        // After a save the dialog returned focus to its opener, which may be a row this
        // reload removes: hand focus to the heading, a survivor, so it never drops to body.
        if (savedRef.current) {
          savedRef.current = false;
          headingRef.current?.focus();
        }
      })
      .catch((e: unknown) => {
        if (!live) return;
        const code = axios.isAxiosError(e) ? e.response?.status : undefined;
        setData(null);
        setError(
          code === 404 ? "This board doesn't exist, or you can't see it."
            : code === 403 ? "Only board admins can see the cards that need reassignment on this board."
              : "Couldn't load the cards that need reassignment.",
        );
      })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- setParams changes identity with the URL; refetching on it would loop
  }, [board, group, page, reload]);

  const rows = useMemo(() => data?.results ?? [], [data]);
  const total = data ? data.boards.reduce((n, b) => n + b.count, 0) : 0;
  const pageCount = data ? Math.max(1, Math.ceil(data.count / data.page_size)) : 1;

  // A row that left the list can't stay selected.
  useEffect(() => {
    const ids = new Set(rows.map((r) => r.card.id));
    setSelected((prev) => {
      const next = new Set([...prev].filter((id) => ids.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [rows]);

  const setFilter = (next: { board?: number | null; page?: number }) => {
    const p = new URLSearchParams(params);
    if ("board" in next) {
      if (next.board == null) p.delete("board"); else p.set("board", String(next.board));
      p.delete("page");
    }
    if (next.page !== undefined) {
      if (next.page <= 1) p.delete("page"); else p.set("page", String(next.page));
    }
    setSkipped({});
    setParams(p);
  };

  const toggle = (id: number) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.card.id));
  const someSelected = !allSelected && rows.some((r) => selected.has(r.card.id));

  const openPicker = (target: Omit<PickerTarget, "returnFocus">, from: HTMLElement | null) => {
    savedRef.current = false;
    setPicker({ ...target, returnFocus: from });
  };

  const boardsOf = (subset: NeedsReassignmentRow[]) => [...new Set(subset.map((r) => r.board.id))];

  const apply = useCallback(async (target: PickerTarget, assigneeId: number | null) => {
    const results: NeedsReassignmentAssignResult[] = await bulkAssignNeedsReassignment(target.cardIds, assigneeId);
    const failed = results.filter((r) => r.status === "skipped");
    const done = results.length - failed.length;
    setSkipped(Object.fromEntries(failed.map((r) => [r.card_id, (r.code ?? "not_found") as NeedsReassignmentSkipCode])));
    // § Bulk operations: keep the cards that were not changed selected.
    setSelected(new Set(failed.map((r) => r.card_id)));
    const verb = assigneeId === null ? "Unassigned" : "Reassigned";
    setStatus(
      failed.length === 0
        ? `${verb} ${plural(done, "card", "cards")}.`
        : `${verb} ${done} of ${plural(results.length, "card", "cards")}. ${plural(failed.length, "card was", "cards were")} not changed; the reason is on each row.`,
    );
    // The changed rows leave the list: the dialog restores focus to the heading, not the
    // opener (which may be one of those rows).
    savedRef.current = true;
    setPicker(null);
    setReload((n) => n + 1);
  }, []);

  const selectedRows = rows.filter((r) => selected.has(r.card.id));
  const noSelectionReasonId = "needs-reassignment-no-selection";

  const actions = (
    <>
      <Button
        variant="secondary"
        disabled={rows.length === 0}
        className="max-sm:flex-1"
        onClick={(e) => openPicker({
          title: `Assign ${plural(rows.length, "card", "cards")} to…`,
          cardIds: rows.map((r) => r.card.id),
          boardIds: boardsOf(rows),
          allowUnassign: false,
        }, e.currentTarget)}
      >
        Assign all to…
      </Button>
      <Button
        variant="primary"
        className="max-sm:flex-1 aria-disabled:opacity-40 aria-disabled:cursor-not-allowed"
        aria-disabled={selectedRows.length === 0 || undefined}
        aria-describedby={selectedRows.length === 0 ? noSelectionReasonId : undefined}
        onClick={(e) => {
          if (selectedRows.length === 0) {
            setStatus("Select one or more cards first.");
            return;
          }
          openPicker({
            title: `Reassign ${plural(selectedRows.length, "selected card", "selected cards")}`,
            cardIds: selectedRows.map((r) => r.card.id),
            boardIds: boardsOf(selectedRows),
            allowUnassign: true,
          }, e.currentTarget);
        }}
      >
        Reassign selected
      </Button>
      <span id={noSelectionReasonId} className="sr-only">Select one or more cards first.</span>
    </>
  );

  return (
    <div className="h-full bg-page flex flex-col">
      <Navbar user={user} onLogout={onLogout} onUserUpdated={onUserUpdated} breadcrumb={[{ label: "Needs reassignment" }]} />
      <main className="flex-1 min-h-0 relative overflow-y-auto">
        <div className="mx-auto w-full flex flex-col gap-4 px-4 pt-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:px-6">
          {/* The actions take their own full-width line on phones instead of squeezing the title. */}
          <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
            <div className="min-w-0 flex-1 max-sm:basis-full">
              <PageHeading
                title="Needs reassignment"
                headingRef={headingRef}
                accessory={data && (
                  <span data-testid="needs-reassignment-count" className="rounded-full px-2 py-0.5 text-xs font-semibold bg-warning/20 text-warning-on-tint">
                    {plural(total, "card", "cards")}
                  </span>
                )}
              />
            </div>
            <div className="flex items-center gap-2 max-sm:w-full">{actions}</div>
          </div>

          <div role="note" className="flex items-start gap-2 rounded-lg px-4 py-2.5 text-sm text-fg bg-primary/15 border border-primary-emphasis/40">
            <InfoIcon className="mt-0.5 text-info" />
            <span>
              These cards are assigned to people who can no longer be assigned on their board. Board admins get a daily
              digest and a bell notice until the list is empty.
            </span>
          </div>

          <p role="status" aria-live="polite" aria-atomic="true" className={status ? "text-sm text-fg-secondary break-words" : "sr-only"}>{status}</p>

          {data && (data.boards.length > 0 || board !== null) && (
            <div role="group" aria-label="Filter by board" className="flex flex-wrap gap-2">
              <FilterPill label="All" count={total} selected={board === null} onClick={() => setFilter({ board: null })} />
              {data.boards.map((b) => (
                <FilterPill key={b.id} label={b.name} count={b.count} selected={board === b.id} onClick={() => setFilter({ board: b.id })} />
              ))}
            </div>
          )}

          {error ? (
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface px-4 py-3 text-sm text-danger" role="alert">
              <span>{error}</span>
              <Button variant="secondary" onClick={() => { headingRef.current?.focus(); setReload((n) => n + 1); }}>Retry</Button>
            </div>
          ) : loading && !data ? (
            <div role="status" aria-busy="true" aria-label="Loading cards" className="flex flex-col gap-1 rounded-[10px] border border-line bg-canvas p-1">
              {[0, 1, 2, 3].map((i) => <div key={i} className="h-12 rounded-lg bg-surface-active animate-pulse motion-reduce:animate-none" />)}
            </div>
          ) : rows.length === 0 ? (
            <EmptyState
              testId="needs-reassignment-empty"
              title="No cards need reassignment"
              description="A card shows up here when its assignee loses access to the board or becomes a viewer."
            />
          ) : (
            <ListWell>
              <div role="table" aria-label="Cards that need reassignment" aria-busy={loading || undefined} className="flex flex-col">
                <div role="rowgroup" className="max-lg:sr-only">
                  <div role="row" className={`${GRID} min-h-12 px-4 py-1.5 border-b border-line-subtle text-xs font-medium uppercase tracking-wider text-fg-tertiary`}>
                    <span role="columnheader" className="flex items-center">
                      <label className={CHECK_HIT}>
                        <input
                          type="checkbox"
                          aria-label="Select all cards on this page"
                          className="accent-primary w-4 h-4"
                          checked={allSelected}
                          ref={(el) => { if (el) el.indeterminate = someSelected; }}
                          onChange={() => setSelected(allSelected ? new Set() : new Set(rows.map((r) => r.card.id)))}
                        />
                      </label>
                    </span>
                    <span role="columnheader">Card</span>
                    <span role="columnheader">Board</span>
                    <span role="columnheader">Was assigned to</span>
                    <span role="columnheader"><span className="sr-only">Actions</span></span>
                  </div>
                </div>
                <div role="rowgroup">
                  {rows.map((r) => (
                    <div
                      role="row"
                      key={r.card.id}
                      data-testid="needs-reassignment-row"
                      className={`${GRID} max-lg:grid max-lg:grid-cols-[44px_minmax(0,1fr)] max-lg:gap-x-2 max-lg:gap-y-1 min-h-12 max-lg:min-h-14 px-4 max-lg:px-2 py-1.5 max-lg:py-3 border-b border-line-subtle last:border-b-0 text-sm text-fg`}
                    >
                      <span role="cell" className="flex items-center max-lg:row-span-4 max-lg:items-start max-lg:justify-center">
                        <label className={CHECK_HIT} data-testid="needs-reassignment-select">
                          <input
                            type="checkbox"
                            aria-label={`Select ${r.card.title}`}
                            className="accent-primary w-4 h-4"
                            checked={selected.has(r.card.id)}
                            onChange={() => toggle(r.card.id)}
                          />
                        </label>
                      </span>
                      <span role="cell" className="min-w-0 break-words font-medium lg:font-normal">
                        {r.card.title}
                        {skipped[r.card.id] && (
                          <span className="block text-xs text-danger mt-0.5" data-testid="needs-reassignment-skip">{SKIP_MESSAGES[skipped[r.card.id]]}</span>
                        )}
                      </span>
                      <span role="cell" className="min-w-0 break-words text-fg-secondary lg:text-fg">
                        <span className="lg:hidden text-fg-tertiary">Board: </span>{r.board.name}
                      </span>
                      <span role="cell" className="min-w-0 flex flex-wrap items-center gap-2">
                        <span className="lg:hidden text-fg-tertiary">Was assigned to</span>
                        <Avatar user={r.assignee} size="sm" />
                        <span className="min-w-0 break-words">{memberName(r.assignee)}</span>
                        <ReasonChip reason={r.reason} />
                      </span>
                      <span role="cell" className="lg:flex lg:justify-end max-lg:col-start-2 max-lg:mt-1">
                        <Button
                          variant="secondary"
                          className="max-lg:w-full max-lg:min-h-11"
                          aria-label={`Reassign ${r.card.title}`}
                          onClick={(e) => openPicker({
                            title: `Reassign “${r.card.title}”`,
                            cardIds: [r.card.id],
                            boardIds: [r.board.id],
                            allowUnassign: true,
                          }, e.currentTarget)}
                        >
                          Reassign
                        </Button>
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </ListWell>
          )}

          {data && pageCount > 1 && (
            <nav aria-label="Pages" className="flex items-center justify-between gap-3 text-sm text-fg-secondary">
              <Button variant="secondary" disabled={page <= 1} onClick={() => setFilter({ page: page - 1 })}>Previous</Button>
              <span>Page {page} of {pageCount}</span>
              <Button variant="secondary" disabled={page >= pageCount} onClick={() => setFilter({ page: page + 1 })}>Next</Button>
            </nav>
          )}
        </div>
      </main>
      {picker && (
        <AssigneePickerDialog
          target={picker}
          restoreFocusTo={() => (savedRef.current ? headingRef.current : picker.returnFocus)}
          onClose={() => setPicker(null)}
          onPick={(id) => apply(picker, id)}
        />
      )}
    </div>
  );
}

/**
 * The people a card set may go to: members assignable on every board in the set, from each
 * board's roster (`/boards/:id/full/` `members`, filtered with `isAssignableMember`, which
 * mirrors the server's `_get_assignable_member_ids`, #1905). The server re-checks each card.
 */
export function AssigneePickerDialog({ target, restoreFocusTo, onClose, onPick }: {
  target: PickerTarget;
  /** Where focus goes on close: the opener, or the heading after a save removed rows. */
  restoreFocusTo: () => HTMLElement | null;
  onClose: () => void;
  onPick: (assigneeId: number | null) => Promise<void>;
}) {
  const [people, setPeople] = useState<BoardUser[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const boardKey = target.boardIds.join(",");

  useEffect(() => {
    let live = true;
    Promise.all(target.boardIds.map((id) => getBoardFull(id)))
      .then((boards) => {
        if (!live) return;
        const sets = boards.map((b) => new Map(b.members.filter(isAssignableMember).map((m) => [m.user.id, m.user])));
        const [first, ...rest] = sets;
        const both = [...(first?.values() ?? [])].filter((u) => rest.every((s) => s.has(u.id)));
        both.sort((a, b) => memberName(a).localeCompare(memberName(b)));
        setPeople(both);
      })
      .catch(() => { if (live) setLoadError(true); });
    return () => { live = false; };
    // boardKey stands for target.boardIds, which is a fresh array on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the joined board ids
  }, [boardKey]);

  const pick = async (id: number | null) => {
    if (busy) return;
    setBusy(true);
    setSaveError(false);
    try {
      await onPick(id);
    } catch {
      setSaveError(true);
      setBusy(false);
    }
  };

  return (
    <ModalWrapper
      open
      onClose={onClose}
      title={target.title}
      subtitle={target.boardIds.length > 1 ? "Only people who can be assigned on every one of these boards are listed." : undefined}
      maxWidth="max-w-md"
      restoreFocusTo={restoreFocusTo}
    >
      {loadError ? (
        <p role="alert" className="text-sm text-danger">Couldn&apos;t load the people on this board. Close and try again.</p>
      ) : people === null ? (
        <div role="status" className="flex items-center gap-2 text-sm text-fg-secondary"><Spinner size="sm" /> Loading people…</div>
      ) : (
        <div className="flex flex-col gap-1">
          {people.length === 0 && (
            <p className="text-sm text-fg-secondary">
              {target.boardIds.length > 1
                ? "No one can be assigned on every one of these boards. Filter to one board, or reassign cards one at a time."
                : "No one else can be assigned on this board."}
            </p>
          )}
          <ul aria-label="People" className="flex flex-col max-h-80 relative overflow-y-auto">
            {people.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void pick(p.id)}
                  className="w-full flex items-center gap-2 rounded px-2 py-1.5 min-h-11 text-left text-sm text-fg hover:bg-surface-hover transition-colors motion-reduce:transition-none focus:outline-none focus:ring-2 focus:ring-primary-emphasis disabled:opacity-60"
                >
                  <Avatar user={p} size="sm" />
                  <span className="min-w-0 break-words">{memberName(p)}</span>
                </button>
              </li>
            ))}
          </ul>
          <p role="alert" className={saveError ? "text-sm text-danger" : "sr-only"}>{saveError ? <>Couldn&apos;t save. Try again.</> : null}</p>
          {target.allowUnassign && (
            <div className="mt-2 pt-3 border-t border-line-subtle flex justify-end">
              <Button variant="secondary" disabled={busy} onClick={() => void pick(null)}>Unassign</Button>
            </div>
          )}
        </div>
      )}
    </ModalWrapper>
  );
}
