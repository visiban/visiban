import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useDocumentTitle } from "../hooks/useDocumentTitle";
import { useParams } from "react-router-dom";
import { getPublicBoard } from "../api/boards";
import type { BoardPublic, CardSections, PublicCard, PublicColumn, PublicComputedValue, PublicSwimlane, Label } from "../types";
import { colorForPriority } from "../constants/colors";
import ShareBoardHeader from "../components/Board/ShareBoardHeader";
import { useIsPhoneViewport } from "../hooks/useIsPhoneViewport";
import { EmptyState, buttonClasses } from "../components/Page";
import { colorChipStyle } from "../utils/colorContrast";
import { focusSurvivor } from "../utils/focusSurvivor";
import { cardSubColumnIndex, splitCellBySubColumn, stageSubColumns } from "../utils/stages";
import { resolveCardSections } from "../components/Board/cardSections";
import { CheckIcon } from "../components/Common/StatusIcons";
import SelectDropdown from "../components/Common/SelectDropdown";
import { SwimlaneValuesBand } from "../components/Board/SwimlaneValues";
import type { BandValue } from "../utils/computedValues";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// StaticCardItem — read-only card tile (no DnD, no onClick)
// ---------------------------------------------------------------------------

interface StaticCardItemProps {
  card: PublicCard;
  labels: Label[];
  /** The board's card section switches (#2891): a section that is off is not drawn. */
  sections: CardSections;
}

function StaticCardItem({ card, labels, sections }: StaticCardItemProps) {
  const cardLabels = labels.filter((l) => card.labels.some((cl) => cl.id === l.id));
  const color = colorForPriority(card.priority);
  const showChecklist = sections.checklist && card.checklist_total > 0;
  const showDue = sections.due_date && !!card.due_date;
  const showWeight = sections.weight && card.weight > 1;

  return (
    <div
      className={`bg-surface rounded-lg border border-line ${sections.priority ? "border-l-4" : ""} shadow-sm relative cursor-default select-none`}
      // The priority stripe on the left edge (#2480); its color is data, so it stays inline.
      style={sections.priority ? { borderLeftColor: color } : undefined}
      data-testid="share-card"
    >
      <div className="px-2.5 py-2">
        {sections.priority && <span className="sr-only">{`Priority: ${card.priority}. `}</span>}
        <p className="text-sm text-fg leading-snug break-words">{card.title}</p>
        {/* Metadata row */}
        {(cardLabels.length > 0 || showDue || card.assignee || showChecklist || showWeight) && (
          <div className="flex items-center gap-1 mt-1.5 overflow-hidden flex-wrap">
            {cardLabels.slice(0, 3).map((label) => {
              return (
                <span
                  key={label.id}
                  className="cf-choice-badge border text-xs font-semibold px-1 py-0.5 rounded leading-none min-w-0 break-words"
                  style={colorChipStyle(label.color)}
                >
                  {label.name}
                </span>
              );
            })}
            {showChecklist && (
              <span
                className={`text-xs font-medium shrink-0 ${
                  card.checklist_done === card.checklist_total ? "text-success" : "text-fg-tertiary"
                }`}
              >
                <span className="sr-only">Checklist </span><CheckIcon size={12} />{card.checklist_done}/{card.checklist_total}
              </span>
            )}
            {showDue && (
              <span className="text-xs text-fg-tertiary shrink-0">
                {card.due_date}
              </span>
            )}
            {showWeight && (
              <span className="text-xs text-fg-secondary font-medium shrink-0" title={`Weight: ${card.weight}`}>
                {card.weight}
              </span>
            )}
            {card.assignee && (
              <span className="text-xs text-fg-tertiary min-w-0 break-words max-w-[5rem]" title={card.assignee.display_name}>
                {card.assignee.display_name}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Static swimlane label panel
// ---------------------------------------------------------------------------

function StaticSwimlaneSidebar({ swimlane, values }: { swimlane: PublicSwimlane; values?: PublicComputedValue[] }) {
  return (
    <div
      className="bg-surface flex flex-col justify-center items-start gap-1.5 px-3 py-2 min-w-0"
      style={{ borderLeft: `4px solid ${swimlane.color}` }}
    >
      <span className="min-w-0 max-w-full text-sm text-fg-secondary break-words">{swimlane.name}</span>
      <PublicLaneValues lane={swimlane} values={values} />
    </div>
  );
}

/**
 * A share lane's swimlane values (#3224): the values a board admin opted into the
 * link, whole lane, from the share payload only. The page never calls the
 * authenticated computed-values endpoint, so a signed-in visitor sees no more.
 * A value with no entry for this lane is left out (it would otherwise read as
 * loading forever: nothing re-reads); a lane with none renders nothing.
 */
function PublicLaneValues({ lane, values, phone = false }: {
  lane: PublicSwimlane;
  values: PublicComputedValue[] | undefined;
  phone?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const bandValues: BandValue[] = [];
  for (const value of values ?? []) {
    const entry = value.lanes.find((l) => l.swimlane_id === lane.id);
    if (!entry) continue;
    bandValues.push({
      key: value.uid,
      label: value.label,
      aggregate: value.aggregate,
      format: value.number_format,
      hasField: value.number_format !== null,
      lane: entry,
      // The share has no filter: no "of shown" text, ever.
      suffix: null,
      spokenScope: null,
      changed: false,
    });
  }
  if (bandValues.length === 0) return null;
  const band = (
    <SwimlaneValuesBand
      laneName={lane.name}
      values={bandValues}
      open={open}
      onToggle={() => setOpen((o) => !o)}
      phone={phone}
      variant="panel"
    />
  );
  return phone ? <div className="mt-1">{band}</div> : band;
}

// ---------------------------------------------------------------------------
// Static column header
// ---------------------------------------------------------------------------

/** Sub-columns with counts and track names for a split stage; shared by the grid header and the phone view. */
function StageDetail({ column, cards }: { column: PublicColumn; cards: PublicCard[] }) {
  const subs = stageSubColumns(column);
  const tracks = [...(column.tracks ?? [])].sort((a, b) => a.position - b.position);
  return (
    <>
      {subs.length > 0 && (
        <ul
          data-testid="share-sub-columns"
          role="list"
          aria-label={`${column.name} sub-columns`}
          className="flex border-t border-line-subtle"
        >
          {subs.map((sub, i) => {
            const count = cards.filter((c) => cardSubColumnIndex(c, column) === i).length;
            return (
              <li
                key={sub.id}
                data-testid="share-sub-column-header"
                className={`flex-1 min-w-0 px-2 py-1 flex items-center gap-1 text-xs text-fg-tertiary ${i > 0 ? "border-l border-dashed border-line-boundary" : ""}`}
              >
                <span className="min-w-0 break-words flex-1" title={sub.name}>{sub.name}</span>
                <span className="shrink-0" aria-hidden="true">{count}</span>
                <span className="sr-only">{`, ${count} ${count === 1 ? "card" : "cards"}`}</span>
              </li>
            );
          })}
        </ul>
      )}
      {tracks.length > 0 && (
        <ul data-testid="share-track-chips" role="list" aria-label={`${column.name} checks`} className="px-2 pb-2 flex flex-wrap gap-1">
          {tracks.map((t) => (
            <li key={t.id} className="inline-flex max-w-full items-center rounded border border-line-strong px-1.5 py-px text-xs font-semibold leading-4 text-fg-secondary">
              <span className="min-w-0 break-words">{t.name}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/**
 * A split stage (#1102) shows its sub-columns under the name, each with its
 * own count, and its tracks (#1921) by name. The anonymous payload carries the
 * track definitions but no per-card track state (that would widen the public
 * serializer), so the chips here name the tracks a card on this stage carries
 * and never claim a state. Read-only: nothing here is interactive.
 */
function StaticColumnHeader({ column, cardCount, cards }: { column: PublicColumn; cardCount: number; cards: PublicCard[] }) {
  return (
    <div className="bg-surface min-w-0">
      <div className="px-2 py-2 flex items-center gap-1.5 min-w-0">
        <span className="color-dot w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: column.color }} />
        <span className="text-sm font-medium text-fg min-w-0 break-words flex-1" title={column.name}>{column.name}</span>
        <span className="text-xs text-fg-muted shrink-0">{cardCount}</span>
      </div>
      <StageDetail column={column} cards={cards} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Static board grid — no DndContext needed
// ---------------------------------------------------------------------------

// #3455: the document no longer scrolls, so each board pane takes focus to scroll from the keyboard.
const SCROLL_FOCUS = "focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis";

function StaticBoardGrid({ board }: { board: BoardPublic }) {
  const sections = resolveCardSections(board.card_sections);
  const columns = [...board.columns].sort((a, b) => a.position - b.position);
  const swimlanes = [...board.swimlanes].sort((a, b) => a.position - b.position);

  const cardsAt = (colId: number, laneId: number): PublicCard[] =>
    board.cards
      .filter((c) => c.column === colId && c.swimlane === laneId)
      .sort((a, b) => a.position - b.position);

  const colCardCount = (colId: number) => board.cards.filter((c) => c.column === colId).length;

  // A split stage takes one column width per sub-column (#1102), like the board's N-sub-column grid track.
  const colW = 220;
  const colWidth = (col: PublicColumn) => colW * Math.max(1, stageSubColumns(col).length);
  const labelW = 160;

  return (
    <div role="region" aria-label="Board" tabIndex={0} className={`relative overflow-auto flex-1 bg-page ${SCROLL_FOCUS}`}>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: `${labelW}px ${columns.map((c) => `${colWidth(c)}px`).join(" ")}`,
          gridTemplateRows: `auto repeat(${swimlanes.length}, auto)`,
        }}
      >
        {/* Top-left corner */}
        <div className="bg-surface border-b border-r border-line-subtle px-2 py-1 text-xs text-fg-tertiary">Lanes</div>

        {/* Column headers */}
        {columns.map((col) => (
          <div key={col.id} className="border-b border-r border-line-subtle">
            <StaticColumnHeader column={col} cardCount={colCardCount(col.id)} cards={board.cards.filter((c) => c.column === col.id)} />
          </div>
        ))}

        {/* Swimlane rows */}
        {swimlanes.map((lane) => (
          <Fragment key={lane.id}>
            {/* Swimlane label */}
            <div className="border-b border-r border-line-subtle">
              <StaticSwimlaneSidebar swimlane={lane} values={board.computed_values} />
            </div>

            {/* Cells */}
            {columns.map((col) => {
              const cellCards = cardsAt(col.id, lane.id);
              if (stageSubColumns(col).length > 0) {
                // One well, a dashed divider between sub-columns, cards in position order (#1102).
                return (
                  <div
                    key={`cell-${col.id}-${lane.id}`}
                    data-testid="share-split-cell"
                    className="bg-canvas border-b border-r border-line-subtle flex min-h-[80px]"
                  >
                    {splitCellBySubColumn(cellCards, col).map((list, i) => (
                      <div
                        key={i}
                        role="group"
                        aria-label={`${col.name}: ${stageSubColumns(col)[i]?.name ?? ""}`}
                        data-testid="share-sub-column-cell"
                        className={`flex-1 min-w-0 p-1.5 flex flex-col gap-1.5 ${i > 0 ? "border-l border-dashed border-line-boundary" : ""}`}
                      >
                        {list.map((card) => (
                          <StaticCardItem key={card.uid} card={card} labels={board.labels} sections={sections} />
                        ))}
                      </div>
                    ))}
                  </div>
                );
              }
              return (
                <div
                  key={`cell-${col.id}-${lane.id}`}
                  className="bg-canvas border-b border-r border-line-subtle p-1.5 flex flex-col gap-1.5 min-h-[80px]"
                >
                  {cellCards.map((card) => (
                    <StaticCardItem key={card.uid} card={card} labels={board.labels} sections={sections} />
                  ))}
                </div>
              );
            })}
          </Fragment>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// ShareBoardPage
// ---------------------------------------------------------------------------

/**
 * Public read-only board view served at /share/:token.
 * No authentication required. Uses getPublicBoard() which hits GET /api/share/<token>/.
 */
export default function ShareBoardPage() {
  const { token } = useParams<{ token: string }>();
  const [board, setBoard] = useState<BoardPublic | null>(null);
  const [loading, setLoading] = useState(true);
  const [expired, setExpired] = useState(false);
  // Only a 404/410 means the link is gone; any other failure is retryable (#2480 ux-review).
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // A retry keeps the error view (and its focused button) up until the answer, because the loading skeleton
  // would take the button with it and shares nothing that could hold focus (#2575).
  const [retrying, setRetrying] = useState(false);
  useDocumentTitle(!expired && !loadFailed && board ? board.name : "Shared board");
  const retried = useRef(false);
  const isPhone = useIsPhoneViewport();

  useEffect(() => {
    if (!token) return;
    getPublicBoard(token)
      .then((b) => { setBoard(b); setLoadFailed(false); })
      .catch((err) => {
        const status = (err as { response?: { status?: number } }).response?.status;
        if (status === 404 || status === 410) { setExpired(true); setLoadFailed(false); }
        else setLoadFailed(true);
      })
      .finally(() => { setLoading(false); setRetrying(false); });
  }, [token, attempt]);

  // After a retry replaces the error view, the new view's landmark takes the focus the button had.
  useLayoutEffect(() => {
    if (loading || loadFailed || !retried.current) return;
    retried.current = false;
    focusSurvivor(document.querySelector("main"));
  }, [loading, loadFailed]);

  if (loading) {
    return <ShareBoardSkeleton />;
  }

  if (loadFailed) {
    return (
      <div className="min-h-screen bg-page flex flex-col" data-testid="share-load-error">
        <main className="flex-1 flex items-center justify-center">
          {/* The view stays through a retry, so a repeat failure needs saying. */}
          <p className="sr-only" role="status">{retrying ? "Retrying…" : attempt > 0 ? "The board still didn't load." : ""}</p>
          <EmptyState
            headingLevel="h1"
            title="The board didn't load"
            description="Check your connection and try again."
            action={(
              <button
                type="button"
                aria-disabled={retrying || undefined}
                onClick={() => {
                  if (retrying) return;
                  retried.current = true;
                  setRetrying(true);
                  setAttempt((a) => a + 1);
                }}
                className={`${buttonClasses("primary")} aria-disabled:opacity-40 aria-disabled:cursor-not-allowed`}
              >
                {retrying ? "Retrying…" : "Try again"}
              </button>
            )}
          />
        </main>
      </div>
    );
  }

  if (expired || !board) {
    return <ShareExpiredPage />;
  }

  const laneCount = board.swimlanes.length;
  const cardCount = board.cards.length;
  const summary = (
    <p data-testid="share-board-summary" className={`${isPhone ? "-mx-4 -mt-4 " : ""}px-4 py-2 text-sm text-fg-secondary border-b border-line`}>
      {laneCount} lane{laneCount !== 1 ? "s" : ""} · {cardCount} card{cardCount !== 1 ? "s" : ""}. A read-only snapshot of this board. Cards
      can&apos;t be opened or moved here. Reload to see the latest.
    </p>
  );
  // #3455: the board area is the scroller, so the header stays on screen; print keeps every row.
  return (
    <div className="flex flex-col h-dvh print:h-auto bg-page" data-testid="share-board-page">
      <ShareBoardHeader boardName={board.name} />
      {/* On a phone the summary scrolls with the cards, so only the header is pinned (#3455). */}
      {!isPhone && summary}
      <main className="flex-1 flex flex-col min-h-0">
        {isPhone ? <PhoneBoard board={board} summary={summary} /> : <StaticBoardGrid board={board} />}
      </main>
    </div>
  );
}

/**
 * Phones (#2480): one column at a time, chosen with a select ("Lead (3)"), lanes stacked with
 * their counts, full-width cards — the board redesign's phone pattern (#2277).
 */
function PhoneBoard({ board, summary }: { board: BoardPublic; summary: ReactNode }) {
  const sections = resolveCardSections(board.card_sections);
  const columns = [...board.columns].sort((a, b) => a.position - b.position);
  const swimlanes = [...board.swimlanes].sort((a, b) => a.position - b.position);
  const [columnId, setColumnId] = useState<number | undefined>(columns[0]?.id);
  const column = columns.find((c) => c.id === columnId) ?? columns[0];
  // The padding the summary's phone negative margins cancel (#3455).
  if (!column) return <div className="p-4">{summary}</div>;
  const inColumn = board.cards.filter((c) => c.column === column.id);
  return (
    <div role="region" aria-label="Board" tabIndex={0} className={`flex-1 min-h-0 relative overflow-y-auto p-4 pb-[max(1rem,env(safe-area-inset-bottom))] flex flex-col gap-4 ${SCROLL_FOCUS}`} data-testid="share-phone-board">
      {summary}
      <div>
        <label htmlFor="share-phone-column" className="mb-1 block text-sm font-medium text-fg-secondary">Column</label>
        <SelectDropdown<string>
          id="share-phone-column"
          value={String(column.id)}
          onChange={(v) => setColumnId(Number(v))}
          options={columns.map((c) => ({ value: String(c.id), label: `${c.name} (${board.cards.filter((card) => card.column === c.id).length})` }))}
          phoneSheet
          sheetLabel="Column"
          className="w-full [&>button]:w-full [&>button]:min-h-11"
        />
      </div>
      {(stageSubColumns(column).length > 0 || (column.tracks ?? []).length > 0) && (
        <div className="rounded-lg bg-surface" data-testid="share-phone-stage">
          <StageDetail column={column} cards={inColumn} />
        </div>
      )}
      {swimlanes.map((lane) => {
        const cards = inColumn.filter((c) => c.swimlane === lane.id).sort((a, b) => a.position - b.position);
        return (
          <section key={lane.id} aria-label={lane.name} className="flex flex-col gap-2">
            <div className="rounded-lg bg-surface px-3 py-2" style={{ borderLeft: `4px solid ${lane.color}` }}>
              <div className="flex items-center gap-2">
                <h2 className="flex-1 min-w-0 break-words text-sm font-semibold text-fg">{lane.name}</h2>
                <span className="text-xs text-fg-secondary">{cards.length}</span>
              </div>
              {/* Lane-wide values (#3224): the column select does not filter them. */}
              <PublicLaneValues lane={lane} values={board.computed_values} phone />
            </div>
            <div className="flex flex-col gap-2 rounded-lg bg-canvas p-2">
              {cards.length === 0 ? (
                <p className="text-xs text-fg-muted">No cards here</p>
              ) : (
                cards.map((card) => <StaticCardItem key={card.uid} card={card} labels={board.labels} sections={sections} />)
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}

/** Loading (#2480): a skeleton of the grid, never a spinner (§ Empty states, board states). */
function ShareBoardSkeleton() {
  return (
    <div className="flex flex-col min-h-screen bg-page" role="status" aria-busy="true" data-testid="share-board-skeleton">
      <div aria-hidden="true" className="h-[calc(3.5rem+env(safe-area-inset-top))] pt-[env(safe-area-inset-top)] bg-sunken border-b border-line" />
      <main className="flex flex-col gap-3 p-4 overflow-hidden">
        <h1 className="sr-only">Loading board</h1>
        <div aria-hidden="true" className="flex gap-3">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="w-[220px] shrink-0 flex flex-col gap-2">
            <div className="h-9 rounded-lg bg-surface-active animate-pulse motion-reduce:animate-none" />
            <div className="h-24 rounded-lg bg-surface-active animate-pulse motion-reduce:animate-none" />
            <div className="h-16 rounded-lg bg-surface-active animate-pulse motion-reduce:animate-none" />
          </div>
        ))}
        </div>
      </main>
    </div>
  );
}

// ---------------------------------------------------------------------------
// ShareExpiredPage — inline (can be split to its own file later)
// ---------------------------------------------------------------------------

/**
 * Shown when the share token is revoked, missing, or the board is deleted.
 * Follows the JoinPage invalid-state layout: centered message, primary CTA.
 */
function ShareExpiredPage() {
  return (
    <div className="min-h-screen bg-page flex flex-col" data-testid="share-expired-page">
      <main className="flex-1 flex items-center justify-center">
        <EmptyState
          headingLevel="h1"
          title="This board is no longer shared"
          description="The share link has been revoked or the board has been deleted."
          action={<a href="/" className={buttonClasses("primary")}>Sign in to Visiban</a>}
          icon={
            <svg className="w-12 h-12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 10.5V6.75a4.5 4.5 0 119 0v3.75M3.75 21.75h16.5a.75.75 0 00.75-.75V10.5a.75.75 0 00-.75-.75H3.75a.75.75 0 00-.75.75v10.5c0 .414.336.75.75.75z" />
            </svg>
          }
        />
      </main>
    </div>
  );
}

export { ShareExpiredPage };
