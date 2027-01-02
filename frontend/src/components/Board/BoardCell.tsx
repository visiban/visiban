import { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback, memo } from "react";
import { COMPACT_CARD_MIN, COMPACT_GRID } from "./compactGrid";
import { useInlineEditEscape } from "../../hooks/useInlineEditEscape";
import { useDroppable } from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy, rectSortingStrategy } from "@dnd-kit/sortable";
import type { Card, CardDensity, Column, CustomFieldDefinition, Swimlane } from "../../types";
import BoardCardItem from "../Card/BoardCardItem";
import { canEditCardContent } from "../../utils/cardContentAccess";
import { createCard } from "../../api/cards";
import LaneTeamAssignee from "./LaneTeamAssignee";
import { laneCaption, type LaneDefault } from "../../utils/swimlaneDefaultTeam";
import { limitBlockedMessage } from "./moveBlockedMessages";
import GridOverlayLayer from "./GridOverlay/GridOverlayLayer";
import type { GridOverlayCellState } from "../../gridOverlays/slot";
import { trippedLimitLabel, type TrippedLimit } from "../../utils/placementLimits";
import { forecastChipLabel, forecastFullLabel } from "../../utils/dropForecast";
import type { CardMenuAnchor } from "../Card/CardContextMenu";
import { isImeComposing } from "../../utils/imeComposition";
import { ADD_CARD_EVENT } from "../../utils/addCardEvent";
import { getTrackStates, splitCellBySubColumn, stageSubColumns, cardSubColumnIndex, type CardTrackState } from "../../utils/stages";
import { LimitMark } from "../Common/StatusIcons";

/**
 * The drag in progress, as BoardView sees it (#2945). The cell takes this as a prop instead of
 * reading dnd-kit's context: the context changes on every pointer move, so a cell that reads it
 * re-renders on every move however well it is memoized. `cardId` is null for a column or lane
 * drag; `height` is the picked-up card's height, for the drop placeholder.
 */
export interface CellDrag {
  cardId: number | null;
  height: number;
  /**
   * #3174: the viewer may override a Block refusal for the card in hand
   * (`canOverride(overrideEligibility(...))`). Absent means no: the chips never offer an override
   * this viewer does not have.
   */
  canOverride?: boolean;
}

interface Props {
  column: Column;
  swimlane: Swimlane;
  /** #2211: who a new card in this lane is pre-assigned from its default team; null when nobody. */
  laneDefault?: LaneDefault | null;
  cards: Card[];
  boardId: number;
  canEdit: boolean;
  /** May change others' card content (#3089); absent means only the creator may. */
  canModifyOthers?: boolean;
  closeEditorOnEnter: boolean;
  filteredCardIds: Set<number> | null;
  selectedCardIds: Set<number>;
  highlightedCardId?: number | null;
  /** The card open in the card detail sheet, if any (#1914). */
  currentCardId?: number | null;
  onToggleCardSelection: (cardId: number) => void;
  onCardClick: (card: Card, opts?: { peek?: boolean }) => void;
  onCardAdded: (card: Card) => void;
  density?: CardDensity;
  userTimezone?: string;
  /** #445: the viewer, for the checklist mine suffix on the card face. */
  currentUserId?: number;
  userDateFormat?: string;
  width?: number;
  compact?: boolean;
  staleness_threshold_days?: number;
  stale_warning_pct?: number;
  /** #3194: forwarded to CardItem; board admins see the stale threshold and source. */
  canConfigureColumns?: boolean;
  customFieldDefinitions?: CustomFieldDefinition[];
  onCardUpdated?: (card: Card) => void;
  /**
   * This cell's grid-overlay shading (#1147), or undefined/null when no overlay is
   * active or this cell has no value. Optional so every existing call site — and the
   * component's own tests — keep working untouched, which is also what makes the
   * default "None" overlay provably identical to the pre-#1147 board.
   */
  overlayCell?: GridOverlayCellState | null;
  /** The active overlay's label, for the cell's screen-reader text. */
  overlayLabel?: string;
  /**
   * The strictest limit dropping the card in hand here would trip, from the
   * board's drop forecast (#2930, computed once per drag start), or undefined
   * when the drop is open or no card is in hand. One source for the ambient
   * mark and the hover verdict (#1150): the cell never computes a verdict.
   */
  forecast?: TrippedLimit;
  /** Entry criteria a dragged card would meet in this column (#1101); empty for none. */
  getEntryCriteria?: (cardId: number, column: Column) => string[];
  /** #2656: unmet entry-requirement count per card id, for its own column and lane. */
  entryUnmetByCard?: ReadonlyMap<number, number>;
  /** #3174: cards this viewer may not drag (`moveRefusedCardIds`). */
  moveRefusedIds?: ReadonlySet<number>;
  /** #970: uids of the board's example cards. */
  exampleCardUids?: ReadonlySet<string>;
  /** Opens the card context menu (#2059); passed through to every CardItem. */
  onOpenCardMenu?: (card: Card, anchor: CardMenuAnchor) => void;
  /** The card the context menu targets alone (outside the selection), for its transient outline. */
  contextTargetCardId?: number | null;
  /**
   * View menu "Show sub-columns" (#2278). On (the default), a gated stage's
   * cell is one well split into one drop target per sub-column; off, it is a
   * single well and each card shows a segmented gate progress bar (#1102).
   */
  showSubColumns?: boolean;
  /** The drag in progress, or null/undefined when none (#2945). Stable for the whole drag. */
  drag?: CellDrag | null;
  /**
   * The droppable id the pointer is over when it is this cell or one of its sub-columns, else
   * null (#2945). Only the cell entering and the cell leaving the over state receive a new value.
   */
  dragOverId?: string | null;
}

const BoardCell = memo(function BoardCell({ column, swimlane, laneDefault = null, cards, boardId, canEdit, canModifyOthers = false, closeEditorOnEnter, filteredCardIds, selectedCardIds, highlightedCardId, currentCardId, onToggleCardSelection, onCardClick, onCardAdded, density, userTimezone, currentUserId, userDateFormat, width, compact, staleness_threshold_days, stale_warning_pct, canConfigureColumns, customFieldDefinitions, onCardUpdated, overlayCell, overlayLabel, forecast, getEntryCriteria, entryUnmetByCard, moveRefusedIds, exampleCardUids, onOpenCardMenu, contextTargetCardId, showSubColumns = true, drag = null, dragOverId = null }: Props) {
  const id = `cell:${column.id}:${swimlane.id}`;
  const subColumns = stageSubColumns(column);
  const split = subColumns.length >= 2 && showSubColumns;
  // A split cell's drop targets are its sub-columns (`cell:{col}:{lane}:{index}`),
  // so the cell itself registers no droppable: two nested targets under one
  // pointer would make closestCenter pick either.
  // The droppable lives in a leaf (DropRegistrar, #2955): useDroppable subscribes to dnd-kit's
  // context, which includes `over`, so calling it here would re-render every cell on every
  // target change. The leaf re-renders instead; this cell only reads dragOverId.
  // The leaf hands the cell its setNodeRef through `connectDrop`, and the cell's ref callback calls
  // it at commit, as main's inline ref did. Passing the node down as state instead would register
  // it a commit later, in a passive effect (a test fails on that; see boardGridRenderCount2955).
  const connectDrop = useRef<DropConnect>(null);
  const setCellRef = useCallback((el: HTMLDivElement | null) => { cellRef.current = el; connectDrop.current?.(el); }, []);
  // No useDndContext here (#2945): it would re-render every cell on every pointer move.
  const active = drag;
  const isOver = dragOverId != null;
  const isDraggingCard = drag != null && drag.cardId != null;
  // Drop verdict (#1150): the strictest limit this drop would trip, if any.
  // The ring and the label below predict the server's answer; the server
  // still decides, and its refusal still raises MoveBlockedToast. This cell
  // does not re-render on a drag move (#2945: the drag arrives as props), and it only reads the
  // forecast BoardView computed once at drag start (#2930). No forecast is
  // not a denial: the cell shows nothing and the server decides.
  const blockedBy = isOver && isDraggingCard ? forecast ?? null : null;
  // Ambient forecast (#2930): a refusing cell is marked from drag start, before any hover.
  const forecastAhead = !isOver && isDraggingCard ? forecast ?? null : null;
  // #3174: the override wording reads the viewer's own right for this card; absent is no.
  const viewerCanOverride = drag?.canOverride === true;
  // Entry criteria (#1101): the drop message lists them while a card from
  // another column is over this one. A limit block wins: a blocked cell shows
  // only its verdict, since the move will be refused before anyone checks them.
  const entryCriteria = isOver && isDraggingCard && !blockedBy && getEntryCriteria
    ? getEntryCriteria(drag?.cardId as number, column)
    : [];
  const [adding, setAdding] = useState(false);
  // Every exit of the add-card input (Escape, Cancel, commit) returns focus to the control that
  // opened it (#2087): the cell itself when empty, the "+ Add card" button when populated.
  const cellRef = useRef<HTMLDivElement | null>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const focusTriggerRef = useRef(false);
  useEffect(() => {
    if (!adding && focusTriggerRef.current) {
      focusTriggerRef.current = false;
      (addButtonRef.current ?? cellRef.current)?.focus();
    }
  }, [adding]);
  const [title, setTitle] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  // #2211: the draft starts with the lane team's member; Unassign drops it for this card only.
  const [unassigned, setUnassigned] = useState(false);
  const preAssignee = unassigned ? null : laneDefault?.assignee ?? null;

  const handleAdd = async () => {
    if (!title.trim()) return;
    setAddError(null);
    try {
      const card = await createCard(boardId, {
        column: column.id, swimlane: swimlane.id, title: title.trim(),
        // The lane team's pre-assigned member is notified like any assignment (#2211).
        ...(preAssignee && { assignee_id: preAssignee.id, notify_assignee: true }),
      });
      setUnassigned(false);
      onCardAdded(card);
      setTitle("");
      focusTriggerRef.current = true;
      setAdding(false);
    } catch (err) {
      // A WIP/weight-limit 409 (#1428) names the column and the numbers;
      // every other failure keeps the generic text.
      setAddError(limitBlockedMessage(err, customFieldDefinitions, true, !!canConfigureColumns) ?? "Failed to add card.");
    }
  };

  // The cell becomes the keyboard-reachable creation surface when it has nothing
  // in it (#962). Tab → empty cell → Enter / Space opens the new-card input. The
  // dashed border + centered "+ Add card" overlay gives Sam a discoverable click
  // target on day one. Populated cells keep the dense layout, but their "+ Add card"
  // button grows to fill the cell's remaining height (#2319), so blank well space below the
  // cards behaves like an empty cell: dashed edge and "Add card" label on hover, click adds.
  const isEmptyAddable = cards.length === 0 && !adding && column.allow_card_creation && canEdit;
  const isPopulatedAddable = cards.length > 0 && !adding && column.allow_card_creation && canEdit;
  const startAdding = () => setAdding(true);
  const canAdd = column.allow_card_creation && canEdit;
  useEffect(() => {
    const el = cellRef.current;
    if (!el || !canAdd) return;
    const open = () => setAdding(true);
    el.addEventListener(ADD_CARD_EVENT, open);
    return () => el.removeEventListener(ADD_CARD_EVENT, open);
  }, [canAdd]);

  // Escape cancels the add-card input through the stack so it does not also clear the selection (#1860).
  // Several cells can have the input open at once (it has no onBlur close), so the predicate is
  // scoped to focus inside this cell's editor; otherwise the first-registered cell would close.
  const addEditorRef = useRef<HTMLDivElement>(null);
  const cancelAdd = () => { focusTriggerRef.current = true; setAdding(false); setAddError(null); setUnassigned(false); };
  useInlineEditEscape(() => adding && !!addEditorRef.current?.contains(document.activeElement), cancelAdd);

  // Grid overlay (#1147). Suppressed on the cell being dragged over: drop feedback
  // already owns the cell's background channel (`bg-primary/20`, or `bg-warning/20`
  // for a blocked drop, #2326), and compositing a tint on top weakens it — the same
  // reason the centered "+ Add card" overlay hides during a drag.
  // The ambient forecast tint (#2930) owns it too, for the same reason.
  const overlay = overlayCell && overlayLabel && !(isOver && isDraggingCard) && !forecastAhead ? overlayCell : null;
  // An empty addable cell is `role="button"` with an `aria-label`, and an aria-label
  // overrides *all* descendant text — so an sr-only reading inside it is silently
  // discarded. Fold the overlay reading into the cell's own label instead.
  const addLabel = `Add card to ${column.name} in ${swimlane.name}`;
  const cellAriaLabel = overlay ? `${addLabel} — ${overlayLabel}: ${overlay.label}, ${overlay.encoding.levelLabel}` : addLabel;
  // Drop feedback (#2326, spec § Drag and drop): an open target takes the selection
  // treatment (dashed `border-info`, `bg-primary/20`) plus a placeholder where the card
  // lands; a blocked one takes the warning treatment and names the limit in text.
  const dropOpen = isOver && isDraggingCard && !blockedBy;
  // The placeholder is as tall as the lifted card, so the cell shows the space it needs.
  const visibleCards = filteredCardIds ? cards.filter((c) => filteredCardIds.has(c.id)) : cards;
  // Per-card derivations memoized so BoardCardItem's shallow memo keeps holding.
  const trackStatesById = useMemo(() => {
    const m = new Map<number, CardTrackState[]>();
    if ((column.tracks ?? []).length === 0) return m;
    for (const c of cards) m.set(c.id, getTrackStates(c, column, swimlane, customFieldDefinitions));
    return m;
  }, [cards, column, swimlane, customFieldDefinitions]);
  const gateProgressById = useMemo(() => {
    const m = new Map<number, { index: number; names: string[] }>();
    if (subColumns.length < 2 || showSubColumns) return m;
    const names = subColumns.map((s) => s.name);
    for (const c of cards) m.set(c.id, { index: cardSubColumnIndex(c, column), names });
    return m;
  }, [cards, column, subColumns, showSubColumns]);
  const bySub = useMemo(() => (split ? splitCellBySubColumn(visibleCards, column) : []), [split, visibleCards, column]);
  const placeholderHeight = Math.max(40, Math.round(drag?.height ?? 40));

  const renderCard = (card: Card) => (
      <BoardCardItem
        key={card.id}
        card={card}
        onCardClick={onCardClick}
        selected={selectedCardIds.has(card.id)}
        highlighted={highlightedCardId === card.id}
        current={currentCardId === card.id}
        // Hover peeks stand down while the card detail sheet is open (#1918).
        peekSuppressed={currentCardId != null}
        // No selection checkbox while the card detail sheet is open
        // (#1914): it would take focus out of the aria-modal sheet and
        // raise the bulk toolbar behind it. A click there swaps cards.
        onToggleSelection={canEdit && currentCardId == null ? onToggleCardSelection : undefined}
        density={density}
        userTimezone={userTimezone}
        currentUserId={currentUserId}
        userDateFormat={userDateFormat}
        compact={compact}
        staleness_threshold_days={staleness_threshold_days}
        stale_warning_pct={stale_warning_pct}
        canConfigureColumns={canConfigureColumns}
        staleColumn={column}
        inDoneColumn={column.is_done}
        customFieldDefinitions={customFieldDefinitions}
        boardId={boardId}
        onCardUpdated={canEdit && canEditCardContent(card, currentUserId, canModifyOthers) ? onCardUpdated : undefined}
        onOpenMenu={onOpenCardMenu}
        contextTarget={contextTargetCardId === card.id}
        trackStates={trackStatesById.get(card.id)}
        laneNotApplicableIds={swimlane.not_applicable_field_ids}
        gateProgress={subColumns.length >= 2 ? gateProgressById.get(card.id) ?? null : null}
        entryUnmet={entryUnmetByCard?.get(card.id) ?? 0}
        moveRefused={moveRefusedIds?.has(card.id) ?? false}
        isExample={exampleCardUids?.has(card.uid) ?? false}
      />
  );

  return (
    <div
      ref={setCellRef}
      // The card detail sheet anchors to this cell's column edges (#1914), or to the
      // card's sub-column edges when the cell is split into stages (#2540).
      data-board-cell
      data-column-id={column.id}
      data-swimlane-id={swimlane.id}
      role={isEmptyAddable ? "button" : undefined}
      // #975: the tour's Add a card step spotlights the first empty cell a card can be added to.
      data-tour-step={isEmptyAddable ? "add-card" : undefined}
      tabIndex={isEmptyAddable ? 0 : undefined}
      aria-label={isEmptyAddable ? cellAriaLabel : undefined}
      onClick={isEmptyAddable ? startAdding : undefined}
      onKeyDown={isEmptyAddable ? (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          startAdding();
        }
      } : undefined}
      // Double-click and right-click open the new-card input on any cell — empty
      // or populated. They're the long-standing power-user shortcuts; the cell-
      // as-button (#962) only adds the *empty-cell* keyboard path on top.
      onDoubleClick={() => { if (column.allow_card_creation && canEdit) setAdding(true); }}
      // A touch long-press fires `contextmenu` too, and that same long-press is
      // what starts a touch drag (#1287). While any drag is active, swallow it so
      // the new-card input doesn't open (and the native menu doesn't show) mid-drag.
      onContextMenu={(e) => {
        if (active != null) { e.preventDefault(); return; }
        // A right-click on a card belongs to the card's context menu (#2059);
        // only empty cell space keeps the add-card shortcut.
        if ((e.target as Element).closest?.("[data-card-id]")) return;
        if (column.allow_card_creation && canEdit) { e.preventDefault(); setAdding(true); }
      }}
      // Sized by the board's shared grid track (#2300); `width` only for isolated renders.
      style={width != null ? { width } : undefined}
      // A well (#2270): the deepest surface, 8px radius, 6px padding (5px + the 1px edge that
      // the dashed hover border reuses, so content never shifts); 56px tall when empty and
      // otherwise as tall as its cards. The empty cell shows a quiet plus and gains a dashed
      // edge and the "Add card" label on hover or focus.
      className={`group/cell relative min-w-0 min-h-14 p-[5px] rounded-lg border transition-colors motion-reduce:transition-none ${
        blockedBy ? "bg-warning/20 border-dashed border-warning"
          : dropOpen ? "bg-primary/20 border-dashed border-info"
          // Will refuse (#2930): a quiet static fill, never dimmed (dimming reads as disabled).
          : forecastAhead ? "bg-warning/10 border-transparent motion-reduce:transition-none"
          : "bg-canvas border-transparent"
      } ${isPopulatedAddable ? "flex flex-col" : ""
      } ${
        isEmptyAddable ? "cursor-pointer hover:border-dashed hover:border-line-strong focus:border-dashed focus:border-line-strong hover:bg-surface-active/50 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis" : ""
      }`}
    >
      {/* Renders nothing; registers this cell as a drop target (#2955). A split cell registers its sub-columns instead. */}
      <DropRegistrar id={id} connectRef={connectDrop} nodeRef={cellRef} disabled={split} />
      {/* Grid overlay shading (#1147) — FIRST child on purpose: it is absolutely
          positioned, so everything below it in this subtree paints on top of the tint
          and stays legible. See GridOverlayLayer for the full ordering rationale. */}
      {overlay && overlayLabel && (
        <GridOverlayLayer
          overlayLabel={overlayLabel}
          cell={overlay}
          valueAnnouncedByCell={isEmptyAddable}
          compact={compact}
          density={density ?? "comfortable"}
        />
      )}
      {/* Blocked drop target (#1150, warning treatment #2326): the tint is color
          only, so the limit is also written out (WCAG 1.4.1). aria-hidden: keyboard
          and screen-reader users get the same verdict from the drag live region. */}
      {blockedBy && (
        <span
          aria-hidden="true"
          data-testid="cell-drop-blocked"
          // #3174: an entry refusal reads the verdict and names the field when one fits ("Will refuse: needs
          // Design link"); a WIP or weight limit keeps the label that names its column or lane. The tooltip
          // lists every field.
          title={forecastFullLabel(blockedBy, viewerCanOverride)}
          // An opaque pill: the label sits over the first card or the empty
          // drop target, so it needs its own surface to stay legible.
          className="absolute left-2 top-1 z-[6] max-w-[calc(100%-1rem)] truncate rounded bg-canvas px-1.5 py-0.5 shadow text-xs font-medium text-warning-on-tint pointer-events-none"
        >
          <LimitMark hard={blockedBy.mode === "hard"} size={12} className="mr-1" />{blockedBy.kind === "entry" ? forecastChipLabel(blockedBy, viewerCanOverride) : trippedLimitLabel(blockedBy)}
        </span>
      )}
      {/* Ambient forecast chip (#2930, edge placement #2947): the hover label's pill, shorter text and
          no name (the hover label names it). aria-hidden: the pickup announcement counts the
          refusing cells and the drag live region reads each verdict on arrival. */}
      {forecastAhead && (
        <span
          aria-hidden="true"
          data-testid="cell-drop-blocked"
          data-forecast="ahead"
          // #3174: the chip may count ("2 unmet"); its tooltip names every field.
          title={forecastFullLabel(forecastAhead, viewerCanOverride)}
          // On the cell's bottom edge (#2947), straddling the 6px well padding and the gap below:
          // it never covers a card's corner. 16px tall (12px text, the informational floor) so only the padding and a sliver of the gap are crossed.
          className="absolute left-2 -bottom-2 z-[6] max-w-[calc(100%-1rem)] truncate rounded bg-canvas px-1.5 py-0 shadow text-xs leading-4 font-medium text-warning-on-tint pointer-events-none"
        >
          <LimitMark hard={forecastAhead.mode === "hard"} size={12} className="mr-1" />{forecastChipLabel(forecastAhead, viewerCanOverride)}
        </span>
      )}
      {/* Entry criteria drop message (#1101). aria-hidden for the same reason
          as the blocked label above: the drag live region reads the criteria
          aloud. Truncates to one line; the full list is in the Policy popover. */}
      {entryCriteria.length > 0 && (
        <span
          aria-hidden="true"
          data-testid="cell-drop-entry-criteria"
          title={entryCriteria.join(" · ")}
          className="absolute left-2 top-1 z-[6] max-w-[calc(100%-1rem)] truncate rounded bg-canvas px-1.5 py-0.5 shadow text-xs font-medium text-fg-secondary pointer-events-none"
        >
          Entry: {entryCriteria.join(" · ")}
        </span>
      )}
      {/* One scalar per corner: the built-in count stands down while an overlay owns
          the top-right slot, so the cell never shows two different numbers there. */}
      {!overlay && !blockedBy && entryCriteria.length === 0 && cards.length >= 2 && (
        // z-[5]: CardItem's root is `relative z-0`, so a z-auto badge paints under the
        // first card (#1162). Same value and reasoning as the overlay badge; see
        // frontend/CLAUDE.md (grid overlay stacking).
        <span data-testid="cell-card-count" className="absolute top-1.5 right-2 z-[5] text-xs font-medium text-fg-muted select-none pointer-events-none">
          {cards.length}
        </span>
      )}
      <SortableContext items={cards.map((c) => c.id)} strategy={compact ? rectSortingStrategy : verticalListSortingStrategy}>
        {/* `relative` so the card stack paints above the overlay tint layer, which is
            absolutely positioned and would otherwise cover in-flow siblings. */}
        <div data-compact-grid={compact ? "" : undefined} className={`relative ${compact ? `${COMPACT_GRID} ${COMPACT_CARD_MIN[density ?? "comfortable"]}` : "flex flex-col gap-1.5"}`}>
          {!split && visibleCards.map((card) => renderCard(card))}
          {split && (
            // One well, a dashed vertical divider between sub-columns (spec § Cells).
            <div data-testid="cell-sub-columns" className={`grid gap-0 ${compact ? "col-span-full" : ""}`} style={{ gridTemplateColumns: `repeat(${subColumns.length}, minmax(0, 1fr))` }}>
              {subColumns.map((sub, i) => (
                <SubColumnDrop
                  key={sub.id}
                  id={`${id}:${i}`}
                  label={`${column.name}: ${sub.name}`}
                  name={sub.name}
                  first={i === 0}
                  dragging={isDraggingCard}
                  over={dragOverId === `${id}:${i}`}
                  namePill={!blockedBy && entryCriteria.length === 0}
                  compact={compact}
                >
                  {(bySub[i] ?? []).map((card) => renderCard(card))}
                  {/* A quiet marker so an empty sub-column reads as empty, not missing, and names itself (#2531). aria-hidden: the group's aria-label already names it. */}
                  {(bySub[i]?.length ?? 0) === 0 && cards.length > 0 && <p data-testid="sub-column-empty" title={sub.name} aria-hidden="true" className={`px-1 py-2 text-xs text-fg-muted truncate ${compact ? "col-span-full" : ""}`}>{sub.name}</p>}
                </SubColumnDrop>
              ))}
            </div>
          )}
          {/* Drop placeholder (#2326): where the card lands. A drop always appends
              (handleDragEnd sends one past the cell's highest position, #3360), so it sits after the last card. */}
          {dropOpen && cards.length > 0 && (
            <div
              aria-hidden="true"
              data-testid="cell-drop-placeholder"
              style={{ height: placeholderHeight }}
              className="rounded-md border border-dashed border-info bg-primary/40"
            />
          )}
        </div>
        {cards.length === 0 && active && (
          // An empty cell's slot doubles as the placeholder while it is the open target.
          <div
            aria-hidden="true"
            data-testid={dropOpen ? "cell-drop-placeholder" : undefined}
            className={`h-10 rounded-md border border-dashed transition-colors motion-reduce:transition-none ${
              blockedBy ? "border-warning" : dropOpen ? "border-info bg-primary/40" : "border-line-boundary"
            }`}
          />
        )}
      </SortableContext>

      {column.allow_card_creation && canEdit && adding && (
        <div ref={addEditorRef} className="relative mt-1.5">
          <p className="text-xs text-fg-secondary mb-1" data-testid="cell-add-tag">{swimlane.name} · {column.name}</p>
          <input
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !isImeComposing(e) && !e.shiftKey) {
                if (closeEditorOnEnter) { e.preventDefault(); void handleAdd(); } // handleAdd manages its own error state (addError) and never rejects
                // else: fall through so the browser inserts a newline (default textarea behavior)
              }
            }}
            placeholder="Card title…"
            className="w-full text-xs border border-primary-emphasis rounded px-2 py-1.5 outline-none bg-surface text-fg placeholder-fg-muted"
          />
          {laneDefault?.assignee && (
            <LaneTeamAssignee
              assignee={laneDefault.assignee}
              assigned={preAssignee != null}
              others={laneDefault.others}
              caption={laneCaption(swimlane.name)}
              sourceLabel="Pre-assigned from lane team"
              onUnassign={() => setUnassigned(true)}
              onReassign={() => setUnassigned(false)}
            />
          )}
          <div className="flex gap-1.5 mt-1.5">
            <button onClick={handleAdd} className="text-xs bg-button-primary text-on-primary px-2.5 py-1 rounded hover:bg-button-primary-hover transition font-medium focus:outline-none focus:ring-2 focus:ring-primary-emphasis">Add card</button>
            <button onClick={cancelAdd} className="text-xs text-fg-secondary hover:text-fg hover:bg-surface-hover px-1 transition rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis">Cancel</button>
          </div>
          <p className="text-xs min-h-4" role="status" aria-live="polite" aria-atomic="true"><span className="text-danger">{addError}</span></p>
        </div>
      )}

      {/* Empty-cell centered affordance — overlay-positioned and decorative; the
          cell wrapper itself is the focusable role="button" surface. Hidden during
          a card drag so the drop indicator owns the visual frame. */}
      {isEmptyAddable && !active && (
        <div
          className="absolute inset-0 flex items-center justify-center pointer-events-none text-xs text-fg-muted group-hover/cell:text-fg group-focus/cell:text-fg transition motion-reduce:transition-none"
          aria-hidden="true"
          data-testid="empty-cell-add-affordance"
        >
          {/* Inner pill gains a soft wash on hover/focus (#200) so the affordance reads as a
              button without ever being a second tab stop; the cell wrapper owns the action. */}
          <span className="inline-flex items-center rounded px-2 py-1 transition-colors motion-reduce:transition-none">
            <span className="text-base leading-none">+</span>
            <span className="hidden group-hover/cell:inline group-focus/cell:inline ml-1.5">Add card</span>
          </span>
        </div>
      )}

      {/* Populated-cell affordance (#2319) — a real button that fills the cell's remaining
          height (the swimlane row stretches cells to the tallest neighbor), so the blank space
          below the cards offers the same dashed hover edge and "+ Add card" label as an empty
          cell. Still ONE tab stop, named like the empty cell (#2320). At least 44px tall so it
          stays a touch target when cards fill the cell. During a drag it stays in layout but is
          transparent and inert so the drop indicator owns the cell; opacity, not `invisible`,
          because a hidden element drops keyboard focus and the focus would not come back (#2320). */}
      {isPopulatedAddable && (
        <button
          ref={addButtonRef}
          type="button"
          aria-label={addLabel}
          onClick={() => setAdding(true)}
          // On an overlay tint fg-faint sinks out of sight, and this button sits on the
          // tint rather than on a card (#459). fg-secondary keeps at least 6:1 at /40.
          // The wash is `surface-active/50`: `surface-hover` equals `canvas` in light mode, so
          // the old wash was invisible there (#2320).
          className={`group/addbtn flex-1 min-h-11 mt-1 w-full flex items-center justify-center text-xs rounded border border-transparent transition motion-reduce:transition-none ${overlay && overlay.encoding.level > 0 ? "text-fg-secondary" : "text-fg-muted"} hover:text-fg hover:border-dashed hover:border-line-strong hover:bg-surface-active/50 focus:text-fg focus:border-dashed focus:border-line-strong focus:bg-surface-active/50 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis ${active ? "opacity-0 pointer-events-none" : ""}`}
        >
          <span aria-hidden="true" className="text-base leading-none">+</span>
          <span aria-hidden="true" className="hidden group-hover/addbtn:inline group-focus/addbtn:inline ml-1.5">Add card</span>
        </button>
      )}
    </div>
  );
});

type DropConnect = ((el: HTMLElement | null) => void) | null;

/**
 * Registers its parent's node as the droppable `id` and renders nothing (#2955). dnd-kit's
 * useDroppable reads a context that carries `over`, so whoever calls it re-renders on every target
 * change; confining it to this leaf keeps that cost off the cell and its cards. The cell and the
 * sub-column read their over state from the `dragOverId` / `over` props instead, so they re-render
 * only when they enter or leave it.
 *
 * The node reaches dnd-kit during the commit, matching the timing of main's inline ref when the
 * parent called useDroppable itself: this layout effect publishes setNodeRef into `connectRef`
 * before the parent's ref callback runs (a child's layout effects run before its parent's ref
 * attaches), and the parent's ref callback forwards its node through `connectRef`. `nodeRef`
 * covers the case where the node is already attached (setNodeRef changes identity). The layout
 * effect is a design choice, not a tested requirement: swapping it for a plain effect keeps every
 * test green. What the tests do prove is that the node is not passed down as state (that
 * registers one commit later, in a passive effect, and fails "measures a cell that mounts mid-drag").
 */
const DropRegistrar = memo(function DropRegistrar({ id, connectRef, nodeRef, disabled = false }: {
  id: string;
  connectRef: React.MutableRefObject<DropConnect>;
  nodeRef: React.RefObject<HTMLElement | null>;
  disabled?: boolean;
}) {
  const { setNodeRef } = useDroppable({ id, disabled });
  useLayoutEffect(() => {
    connectRef.current = setNodeRef;
    setNodeRef(nodeRef.current);
    return () => {
      if (connectRef.current === setNodeRef) connectRef.current = null;
      setNodeRef(null);
    };
  }, [connectRef, nodeRef, setNodeRef]);
  return null;
});

/**
 * One sub-column of a split cell (#2278): its own drop target, so a drop
 * here sends `gates_passed` = its index through the one Move path. The
 * dashed left edge is the spec's divider between sub-columns.
 */
function SubColumnDrop({ id, label, name, first, dragging, over, namePill, compact, children }: { id: string; label: string; name: string; first: boolean; dragging: boolean; over: boolean; namePill: boolean; compact?: boolean; children: React.ReactNode }) {
  const nodeRef = useRef<HTMLDivElement | null>(null);
  const connectDrop = useRef<DropConnect>(null);
  const setRef = useCallback((el: HTMLDivElement | null) => { nodeRef.current = el; connectDrop.current?.(el); }, []);
  const isOver = over;
  return (
    <div
      ref={setRef}
      role="group"
      aria-label={label}
      // The card detail and peek sheets anchor to this sub-column's edges on a split cell (#2540); renaming breaks placement.
      data-sub-column-drop={id}
      // #3317: a sub-column applies the Compact rule to its own width (the minimum card width is inherited from the cell).
      data-compact-grid={compact ? "" : undefined}
      className={`relative min-w-0 min-h-10 rounded-md ${compact ? COMPACT_GRID : "flex flex-col gap-1.5"} ${first ? "pr-1" : "border-l border-dashed border-line-boundary pl-1"} ${
        dragging && isOver ? "bg-primary/20 outline-dashed outline-1 outline-info" : ""
      }`}
    >
      <DropRegistrar id={id} connectRef={connectDrop} nodeRef={nodeRef} />
      {children}
      {/* Drag pill (#2531): names the sub-column the card would land in. Bottom-anchored so it never covers the entry-criteria or WIP-blocked pills; aria-hidden so keyboard moves do not announce it. */}
      {/* The cell's own drop message (limit verdict or entry criteria) wins: only one pill shows at a time. */}
      {dragging && isOver && namePill && (
        <span
          data-testid="sub-column-drag-name"
          aria-hidden="true"
          className="absolute bottom-1 left-1 z-[6] max-w-[calc(100%-0.5rem)] truncate rounded bg-canvas px-1.5 py-0.5 shadow text-xs font-medium text-fg-secondary pointer-events-none"
        >
          {name}
        </span>
      )}
    </div>
  );
}

export default BoardCell;
