import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { exportBoardMovementsCsv, getBoardMovements } from "../../api/boards";
import type { BoardFull, CardMovement, User } from "../../types";
import { userDisplayName } from "../../types";
import SingleSelectDropdown from "../Common/SingleSelectDropdown";
import { formatDateTimeUser } from "../../utils/date";
import { shouldIgnoreShortcut } from "../../utils/keyboard";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { useIsPhoneViewport } from "../../hooks/useIsPhoneViewport";
import { movementGateNote } from "../../utils/stages";
import { movementKind, movementWording } from "../../utils/movementText";
import { movementEntryNote } from "../../utils/cardTimelineLabels";
import { importedNote } from "../../utils/importedHistory";
import type { UserDatePrefs } from "../../utils/date";
import ActiveMark from "../Common/ActiveMark";
import FilterChip from "./FilterChip";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface HistoryFilters {
  swimlaneId: number | null;
  columnId: number | null;
  userId: number | null;
  since: string;
  until: string;
  /** Parent filter (#2209, #2499): movements of one parent card's children; `parent` in the URL. */
  parentId: number | null;
}

/** 44px below `sm` and on any coarse pointer, as in All activity (#3558). */
const TOUCH = "max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11";

const EMPTY_FILTERS: HistoryFilters = {
  parentId: null,
  swimlaneId: null,
  columnId: null,
  userId: null,
  since: "",
  until: "",
};

function filtersToParams(f: HistoryFilters, page: number): Record<string, string> {
  const p: Record<string, string> = { offset: String((page - 1) * PAGE_SIZE) };
  if (f.swimlaneId !== null) p.swimlane_id = String(f.swimlaneId);
  if (f.columnId !== null) p.to_column_id = String(f.columnId);
  if (f.userId !== null) p.moved_by_id = String(f.userId);
  if (f.since) p.moved_after = f.since;
  if (f.until) p.moved_before = f.until;
  if (f.parentId !== null) p.parent_id = String(f.parentId);
  return p;
}

function hasFilters(f: HistoryFilters): boolean {
  return (
    f.swimlaneId !== null ||
    f.columnId !== null ||
    f.userId !== null ||
    f.since !== "" ||
    f.until !== "" ||
    f.parentId !== null
  );
}

// FileReader rather than Blob.text(), which older Safari (and jsdom) lack.
const readBlob = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });

// A refused blob request carries its JSON error body as a Blob too.
async function exportErrorMessage(err: unknown): Promise<string> {
  const fallback = "Couldn't export the movement history. Try again.";
  const body = (err as { response?: { data?: unknown } } | null)?.response?.data;
  if (!(body instanceof Blob)) return fallback;
  try {
    const detail = (JSON.parse(await readBlob(body)) as { detail?: unknown }).detail;
    return typeof detail === "string" ? detail : fallback;
  } catch {
    return fallback;
  }
}

// ---------------------------------------------------------------------------
// Slide-in detail panel
// ---------------------------------------------------------------------------

interface SlideInPanelProps {
  movement: CardMovement;
  /** All movements for the same card visible on the current page — for context. */
  relatedMovements: CardMovement[];
  onClose: () => void;
  user?: UserDatePrefs | null;
}

// "imported, originally alice" under or after the mover's name on a row created
// by a board import with history (#1675); nothing for any other row. The full
// note is in `title` because the table cell truncates.
function ImportedNoteText({ importedFrom, className, prefix = "" }: {
  importedFrom: string | null | undefined;
  className: string;
  prefix?: string;
}) {
  const note = importedNote(importedFrom);
  if (!note) return null;
  return <span className={className} title={note}>{prefix}{note}</span>;
}

function SlideInPanel({ movement, relatedMovements, onClose, user }: SlideInPanelProps) {
  const closeRef = useRef<HTMLButtonElement>(null);

  // Focus the close button on open so keyboard users can immediately dismiss.
  useEffect(() => {
    closeRef.current?.focus();
  }, []);

  const formatTs = (iso: string) => formatDateTimeUser(iso, user);

  // #3384: below `sm` a column beside the table leaves neither readable, so the
  // detail covers the screen as a modal sheet; from `sm` up it stays a column.
  const isPhone = useIsPhoneViewport();
  const panelRef = useRef<HTMLDivElement>(null);
  useFocusTrap(panelRef, isPhone);

  const { kind, from, to, text } = movementWording(movement);

  return (
    <div
      ref={panelRef}
      className={`bg-surface flex flex-col ${
        isPhone
          ? "fixed inset-0 z-40 overflow-y-auto pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]"
          : "w-80 shrink-0 border-l border-line overflow-hidden"
      }`}
      role={isPhone ? "dialog" : "complementary"}
      aria-modal={isPhone || undefined}
      tabIndex={isPhone ? -1 : undefined}
      aria-label="Movement detail"
    >
      {/* Header */}
      <div className="flex items-start justify-between px-4 py-3 border-b border-line">
        <h2 className="min-w-[8ch] text-sm font-medium text-fg pr-2 leading-snug break-words">
          {movement.card_title}
        </h2>
        <button type="button"
          ref={closeRef}
          onClick={onClose}
          className="text-fg-tertiary hover:text-fg hover:bg-surface-hover rounded p-0.5 max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 max-sm:min-w-11 [@media(pointer:coarse)]:min-w-11 inline-flex items-center justify-center shrink-0 focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          aria-label="Close panel"
        >
          <svg className="w-4 h-4" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </div>

      {/* Selected movement */}
      <div className="px-4 py-3 border-b border-line space-y-1.5">
        <p className="text-xs text-fg-muted uppercase tracking-wide font-medium">This movement</p>
        <p className="text-xs text-fg-secondary">
          <span className="text-fg-muted">When </span>
          {formatTs(movement.moved_at)}
        </p>
        <p className="text-xs text-fg-secondary">
          <span className="text-fg-muted">By </span>
          {movement.moved_by ? userDisplayName(movement.moved_by) : <span className="text-fg-muted italic">Unknown</span>}
          <ImportedNoteText importedFrom={movement.imported_from_username} className="text-fg-muted" prefix=" · " />
        </p>
        {/* #3674: an archive or restore row names one column at both ends, so it gets the
            table's wording instead of a From and To pair. */}
        {kind === "archived" || kind === "restored" ? (
          <p className={`text-xs ${kind === "archived" ? "text-fg-tertiary italic" : "text-accent-violet"}`}>{text}</p>
        ) : (
          <div className="text-xs text-fg-secondary space-y-0.5">
            <p>
              <span className="text-fg-muted">From </span>
              <span className="text-fg">{kind === "created" ? "—" : from}</span>
              {movement.from_swimlane_name && (
                <span className="text-fg-muted"> · {movement.from_swimlane_name}</span>
              )}
            </p>
            <p>
              <span className="text-fg-muted">To </span>
              <span className="text-fg">{to}</span>
              {movement.to_swimlane_name && (
                <span className="text-fg-muted"> · {movement.to_swimlane_name}</span>
              )}
            </p>
          </div>
        )}
        {movement.notes && (
          <p className="text-xs text-fg-tertiary italic mt-1">{movement.notes}</p>
        )}
      </div>

      {/* Other movements for the same card on this page */}
      {relatedMovements.length > 1 && (
        <div className={isPhone ? "px-4 py-3" : "px-4 py-3 flex-1 relative overflow-y-auto"}>
          <p className="text-xs text-fg-muted uppercase tracking-wide font-medium mb-2">
            Other movements on this page
          </p>
          <ol className="space-y-2">
            {relatedMovements
              .filter((m) => m.id !== movement.id)
              .map((m) => (
                <li key={m.id} className="text-xs text-fg-tertiary space-y-0.5">
                  <p className="text-fg-muted tabular-nums">{formatTs(m.moved_at)}</p>
                  <p>
                    {movementKind(m) === "archived" ? (
                      <span className="italic">{movementWording(m).text}</span>
                    ) : movementKind(m) === "restored" ? (
                      <span className="text-accent-violet">{movementWording(m).text}</span>
                    ) : (
                      <span className="text-fg">{movementWording(m).to}</span>
                    )}
                    {m.to_swimlane_name && (
                      <span className="text-fg-muted"> · {m.to_swimlane_name}</span>
                    )}
                  </p>
                </li>
              ))}
          </ol>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

interface Props {
  board: BoardFull;
  /** Current authenticated user — used for date/time formatting preferences. */
  currentUser?: User | null;
}

const PAGE_SIZE = 50;

/**
 * Board-level movement history view — filterable, paginated feed of card
 * movements with a slide-in detail panel on row selection.
 *
 * Keyboard navigation:
 *   ArrowDown / ArrowUp — move row focus
 *   Enter               — open slide-in for the focused row
 *   Escape              — close slide-in panel
 */
export default function MovementHistoryView({ board, currentUser }: Props) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [filters, setFilters] = useState<HistoryFilters>(() => {
    const columnId = searchParams.get('column_id');
    const parentId = Number(searchParams.get('parent')) || null;
    return { ...EMPTY_FILTERS, columnId: columnId ? Number(columnId) : null, parentId };
  });
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ results: CardMovement[]; count: number } | null>(null);
  const [seenMovers, setSeenMovers] = useState<Map<number, NonNullable<CardMovement["moved_by"]>>>(() => new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const viewRef = useRef<HTMLDivElement>(null);
  const [selectedMovement, setSelectedMovement] = useState<CardMovement | null>(null);
  const [focusedIndex, setFocusedIndex] = useState<number | null>(null);

  const parentTitle = (() => {
    if (filters.parentId === null) return null;
    const p = board.cards.find((c) => c.parent && !c.parent.hidden && c.parent.id === filters.parentId)?.parent;
    return p && !p.hidden ? p.title : null;
  })();
  const totalPages = data ? Math.max(1, Math.ceil(data.count / PAGE_SIZE)) : 1;

  // Fetch on filters or page change; cancel in-flight request on re-render.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(false);
    getBoardMovements(board.id, filtersToParams(filters, page))
      .then((d) => { if (!cancelled) { setData(d); setFocusedIndex(null); } })
      .catch(() => { if (!cancelled) setError(true); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [board.id, filters, page, attempt]);

  useEffect(() => {
    if (!retrying || loading) return;
    setRetrying(false);
    if (!error) viewRef.current?.focus();
  }, [retrying, loading, error]);

  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");

  const runExport = async () => {
    if (exporting) return;
    setExporting(true);
    setExportError("");
    try {
      // Every filtered row, not just the page on screen.
      const params = filtersToParams(filters, 1);
      delete params.offset;
      const { blob, filename } = await exportBoardMovementsCsv(board.id, params);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setExportError(await exportErrorMessage(err));
    } finally {
      setExporting(false);
    }
  };

  // Reset to page 1 and clear selection when filters change.
  const applyFilters = useCallback((next: HistoryFilters) => {
    setFilters(next);
    setPage(1);
    setExportError("");
    setSelectedMovement(null);
    // A dismissed Parent filter must leave the URL too (rule R-G): BoardView's setView keeps existing
    // params, so a stale `parent` would bring the removed filter back on reload or History -> Board -> History.
    if (next.parentId === null) {
      setSearchParams((prev) => {
        if (!prev.has("parent")) return prev;
        const out = new URLSearchParams(prev);
        out.delete("parent");
        return out;
      }, { replace: true });
    }
  }, [setSearchParams]);

  // Escape closes the slide-in through the shared stack at priority 18: above
  // BoardView's history-to-board handler (15), so one keypress closes only the
  // slide-in, and below every open menu or dropdown (25) so a menu that is open
  // at the same time (filter dropdown, user menu) takes Escape first. The panel
  // is a column with no backdrop from `sm` up, so it must not outrank them; the phone
  // sheet covers their triggers, so none can be open over it.
  // Returning false when nothing is open lets Escape fall through.
  useEscapeStack(() => {
    if (selectedMovement === null) return false;
    setSelectedMovement(null);
  }, 18);

  const tbodyRef = useRef<HTMLTableSectionElement>(null);

  // The table owns the arrow/Enter keys only while focus is on body or inside
  // the rows. Arrows from any other control (filter triggers, the slide-in's
  // Close/Next buttons, an open menu) belong to that control.
  const focusIsInTable = (target: EventTarget | null) =>
    target === document.body || (target instanceof Node && !!tbodyRef.current?.contains(target));

  // Keyboard navigation. shouldIgnoreShortcut stays as an explicit typing
  // guard; Enter additionally requires a focused history row.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!data?.results.length) return;
      if (shouldIgnoreShortcut(e.target)) return;
      if (!focusIsInTable(e.target)) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setFocusedIndex((i) => Math.min((i ?? -1) + 1, data.results.length - 1));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setFocusedIndex((i) => Math.max((i ?? 1) - 1, 0));
      } else if (e.key === "Enter" && focusedIndex !== null) {
        if (!target?.closest('[data-testid="history-row"]')) return;
        setSelectedMovement(data.results[focusedIndex]);
      }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  // focusIsInTable is recreated every render but only reads refs and document.body, so omitting it from deps cannot go stale
  }, [data, focusedIndex]);

  // Scroll the focused row into view and give it real DOM focus when focus
  // moves, so Enter (which only acts on a focused row) works after arrows.
  // Skipped while a filter control owns focus so a pointer-set index never
  // steals it.
  useEffect(() => {
    if (focusedIndex === null || !tbodyRef.current) return;
    const row = tbodyRef.current.children[focusedIndex] as HTMLElement | undefined;
    row?.scrollIntoView?.({ block: "nearest" });
    if (row && document.activeElement !== row && focusIsInTable(document.activeElement)) {
      row.focus?.();
    }
  // Re-runs only when focusedIndex changes; focusIsInTable only reads refs and document.body
  }, [focusedIndex]);

  // The slide-in takes focus on open and unmounts on close, which drops focus
  // to body. Give it back to the row that opened it, but only when focus was
  // actually lost (a filter change that closes the panel leaves focus alone).
  const openedIdRef = useRef<number | null>(null);
  useEffect(() => {
    if (selectedMovement) {
      openedIdRef.current = selectedMovement.id;
      return;
    }
    const id = openedIdRef.current;
    openedIdRef.current = null;
    if (id === null || document.activeElement !== document.body) return;
    const row = tbodyRef.current?.querySelector<HTMLElement>(`[data-movement-id="${id}"]`);
    row?.focus();
  }, [selectedMovement]);

  // Dropdown options derived from board metadata.
  const swimlaneOptions = board.swimlanes
    .slice().sort((a, b) => a.position - b.position)
    .map((s) => ({ value: s.id, label: s.name }));

  const columnOptions = board.columns
    .slice().sort((a, b) => a.position - b.position)
    .map((c) => ({ value: c.id, label: c.name }));

  // The board's members, then anyone who moved a card on a loaded page but is
  // not in the member list (it omits users with all-content access for readers
  // who are not site admins, #1714). Users seen on earlier pages are kept so
  // the selected option still has a label after the results narrow.
  useEffect(() => {
    const movers = (data?.results ?? []).map((m) => m.moved_by).filter((u): u is NonNullable<typeof u> => u != null);
    if (movers.length === 0) return;
    setSeenMovers((prev) => {
      const unseen = movers.filter((u) => !prev.has(u.id));
      if (unseen.length === 0) return prev;
      const next = new Map(prev);
      for (const u of unseen) next.set(u.id, u);
      return next;
    });
  }, [data]);
  const memberIds = new Set(board.members.map((m) => m.user.id));
  const userOptions = [
    ...board.members.map((m) => ({ value: m.user.id, label: userDisplayName(m.user) })),
    ...[...seenMovers.values()]
      .filter((u) => !memberIds.has(u.id))
      .map((u) => ({ value: u.id, label: userDisplayName(u) })),
  ];

  // Collect all movements for the selected card on this page (for the panel).
  const relatedMovements = selectedMovement
    ? (data?.results ?? []).filter((m) => m.card_uid === selectedMovement.card_uid)
    : [];


  return (
    <div ref={viewRef} tabIndex={-1} className="flex flex-1 min-h-0 overflow-hidden focus:outline-none" data-testid="movement-history-view">
      {/* ── Main panel ── */}
      <div className="flex flex-col flex-1 min-w-0 overflow-hidden">

        {/* Filter row */}
        <div className="flex items-center gap-2 px-4 py-2 border-b border-line-subtle flex-wrap shrink-0">
          <SingleSelectDropdown
            label="Swimlane"
            portalMenu
            className="[@media(pointer:coarse)]:min-h-11"
            options={swimlaneOptions}
            selected={filters.swimlaneId}
            onChange={(v) => applyFilters({ ...filters, swimlaneId: v })}
          />
          <SingleSelectDropdown
            label="Column"
            portalMenu
            className="[@media(pointer:coarse)]:min-h-11"
            options={columnOptions}
            selected={filters.columnId}
            onChange={(v) => applyFilters({ ...filters, columnId: v })}
          />
          <SingleSelectDropdown
            label="User"
            portalMenu
            className="[@media(pointer:coarse)]:min-h-11"
            options={userOptions}
            selected={filters.userId}
            onChange={(v) => applyFilters({ ...filters, userId: v })}
          />
          <div className="flex items-center gap-1 shrink-0">
            <span className="text-xs text-fg-muted">From</span>
            <input
              type="date"
              value={filters.since}
              onChange={(e) => applyFilters({ ...filters, since: e.target.value })}
              className={`bg-surface border border-line rounded px-2 py-1 ${TOUCH} text-sm text-fg-secondary focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent w-36`}
              aria-label="Since date"
            />
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <span className="text-xs text-fg-muted">To</span>
            <input
              type="date"
              value={filters.until}
              onChange={(e) => applyFilters({ ...filters, until: e.target.value })}
              className={`bg-surface border border-line rounded px-2 py-1 ${TOUCH} text-sm text-fg-secondary focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent w-36`}
              aria-label="Until date"
            />
          </div>
          {filters.parentId !== null && (
            // Named only from a child on this board whose parent the viewer can open (the card
            // payload resolves it per viewer, #1104); otherwise a neutral name, never an id.
            <span data-testid="history-parent-chip" className="contents">
              <FilterChip tag="Parent" label={parentTitle ?? "one parent card"} onDismiss={() => applyFilters({ ...filters, parentId: null })} />
            </span>
          )}
          {hasFilters(filters) && (
            <button
              onClick={() => applyFilters(EMPTY_FILTERS)}
              className={`${TOUCH} text-xs text-fg-muted hover:text-fg-secondary underline shrink-0 transition rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis`}
            >
              Clear filters
            </button>
          )}
          {board.capabilities?.movement_export && (
            <button
              type="button"
              onClick={() => void runExport()}
              aria-disabled={exporting}
              className="ml-auto max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 px-3 py-1 text-xs rounded bg-surface border border-line-strong text-fg-secondary hover:text-fg hover:border-line-emphasis transition shrink-0 focus:outline-none focus:ring-2 focus:ring-primary-emphasis aria-disabled:opacity-40"
            >
              {exporting ? "Exporting…" : "Export CSV"}
            </button>
          )}
          {board.capabilities?.movement_export && (
            <p role="alert" className={exportError ? "w-full text-xs text-danger text-right" : "sr-only"}>{exportError}</p>
          )}
        </div>

        {/* Body */}
        {loading && !retrying ? (
          <div className="flex items-center justify-center flex-1 py-16">
            <span className="w-6 h-6 border-2 border-primary-emphasis border-t-transparent rounded-full animate-spin" aria-label="Loading" />
          </div>
        ) : error || retrying ? (
          <div className="flex flex-col items-center justify-center gap-3 flex-1 py-16">
            <p role="alert" className="text-sm text-fg-tertiary">Failed to load movement history.</p>
            <button
              type="button"
              aria-disabled={retrying}
              onClick={() => {
                if (retrying) return;
                // Set together so the button never unmounts between the click and the fetch.
                setRetrying(true);
                setLoading(true);
                setAttempt((n) => n + 1);
              }}
              className="px-3 py-1.5 max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 text-sm rounded bg-surface border border-line-strong text-fg hover:border-line-emphasis transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
            >
              Retry
            </button>
          </div>
        ) : !data || data.count === 0 ? (
          <div className="flex items-center justify-center flex-1 py-16">
            <p className="text-sm text-fg-tertiary">
              {hasFilters(filters)
                ? "No movements match the current filters."
                : "No card movements recorded yet."}
            </p>
          </div>
        ) : (
          <>
            {/* Scrollable table */}
            <div className="flex-1 relative overflow-y-auto">
              <table className="w-full text-sm border-collapse" aria-label="Movement history">
                <thead className="sticky top-0 bg-sunken z-10">
                  <tr>
                    <th className="text-left px-4 py-2 text-xs text-fg-muted font-medium uppercase tracking-wide w-36">Time</th>
                    <th className="text-left px-4 py-2 text-xs text-fg-muted font-medium uppercase tracking-wide w-28">User</th>
                    <th className="text-left px-4 py-2 text-xs text-fg-muted font-medium uppercase tracking-wide">Card</th>
                    <th className="text-left px-4 py-2 text-xs text-fg-muted font-medium uppercase tracking-wide">Movement</th>
                  </tr>
                </thead>
                <tbody ref={tbodyRef}>
                  {data.results.map((m, idx) => {
                    const isFocused = focusedIndex === idx;
                    const isSelected = selectedMovement?.id === m.id;
                    const { kind, from, to, text } = movementWording(m);
                    return (
                      <tr
                        key={m.id}
                        onClick={() => {
                          setSelectedMovement(isSelected ? null : m);
                          setFocusedIndex(idx);
                        }}
                        onFocus={() => setFocusedIndex(idx)}
                        tabIndex={isFocused || (focusedIndex === null && idx === 0) ? 0 : -1}
                        aria-current={isSelected ? "true" : undefined}
                        data-testid="history-row"
                        data-movement-id={m.id}
                        className={`border-b border-line-subtle cursor-pointer transition-colors focus:outline-none focus:ring-inset focus:ring-2 focus:ring-primary-emphasis ${
                          isSelected
                            ? "bg-primary-emphasis/10"
                            : isFocused
                            ? "bg-surface/60"
                            : "hover:bg-surface/40"
                        }`}
                      >
                        <td className="px-4 py-2 text-xs text-fg-muted tabular-nums whitespace-nowrap align-top">
                          <span className="inline-flex items-center gap-1.5">
                            <ActiveMark active={isSelected} testId="history-selected-mark" />
                            {formatDateTimeUser(m.moved_at, currentUser)}
                          </span>
                        </td>
                        <td className="px-4 py-2 text-xs text-fg-tertiary align-top break-words max-w-[7rem]">
                          {m.moved_by
                            ? userDisplayName(m.moved_by)
                            : <span className="text-fg-muted italic">Unknown</span>}
                          <ImportedNoteText importedFrom={m.imported_from_username} className="block break-all text-fg-muted" />
                        </td>
                        <td className="px-4 py-2 text-xs text-fg align-top">
                          {/* On a block, not the cell: CSS leaves a minimum width on a table cell undefined (#2883). */}
                          <div className="min-w-[5rem] sm:min-w-[9rem] [overflow-wrap:anywhere]">{m.card_title}</div>
                        </td>
                        <td className="px-4 py-2 text-xs text-fg-tertiary align-top">
                          <div className="min-w-[5rem] sm:min-w-[9rem] [overflow-wrap:anywhere]">
                          {kind === 'archived' ? (
                            <span className="text-fg-tertiary italic">{text}</span>
                          ) : kind === 'restored' ? (
                            <span className="text-accent-violet">{text}</span>
                          ) : (
                            <>
                              {kind === 'move' ? (
                                <>
                                  <span className="text-fg-muted">{from} → </span>
                                  <span className="text-fg">{to}</span>
                                </>
                              ) : (
                                <span className="text-fg">{text}</span>
                              )}
                              {kind !== 'lane' && m.to_swimlane_name && m.to_swimlane_name !== m.from_swimlane_name && (
                                <span className="text-fg-muted"> · {m.to_swimlane_name}</span>
                              )}
                              {/* #1102: the gate position recorded on the move (warn and record only). */}
                              {movementGateNote(m, board.columns) && (
                                <span data-testid="history-gate-note" className="text-xs text-fg-tertiary ml-1">· {movementGateNote(m, board.columns)}</span>
                              )}
                              {/* #2655: the Warn record, a move into a warn column with unmet entry requirements. */}
                              {movementEntryNote(m) && (
                                <span data-testid="history-entry-note" className="text-xs text-fg-tertiary ml-1">· {movementEntryNote(m)}</span>
                              )}
                            </>
                          )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            <div className="flex items-center justify-between px-4 py-2 border-t border-line-subtle shrink-0">
              <span className="text-xs text-fg-muted">
                {data.count} events found
              </span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={page === 1}
                  className={`px-3 py-1 ${TOUCH} text-xs rounded bg-surface border border-line-strong text-fg-secondary hover:text-fg hover:border-line-emphasis disabled:opacity-40 disabled:cursor-not-allowed transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis`}
                >
                  ← Prev
                </button>
                <span className="text-xs text-fg-muted tabular-nums">{page} / {totalPages}</span>
                <button
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={page === totalPages}
                  className={`px-3 py-1 ${TOUCH} text-xs rounded bg-surface border border-line-strong text-fg-secondary hover:text-fg hover:border-line-emphasis disabled:opacity-40 disabled:cursor-not-allowed transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis`}
                >
                  Next →
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      {/* ── Slide-in detail panel ── */}
      {selectedMovement && (
        <SlideInPanel
          movement={selectedMovement}
          relatedMovements={relatedMovements}
          onClose={() => setSelectedMovement(null)}
          user={currentUser}
        />
      )}
    </div>
  );
}
