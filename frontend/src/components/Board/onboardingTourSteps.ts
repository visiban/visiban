/**
 * The onboarding tour's step list and tooltip placement (#3183), apart from the component so both can be unit
 * tested and the component file only exports components (fast refresh).
 */

import type { Card, Column } from "../../types";
import { NO_SAFE_AREA_INSETS, type SafeAreaInsets } from "../../utils/safeAreaInsets";

export interface TourStep {
  id: string;
  selector: string;
  title: string;
  body: string;
  /** Step 3 for someone who can comment (#3183): the primary button opens the spotlit card. */
  opensCard?: true;
  /** Step 4 (#3183): leaving it any way closes the card the tour opened. */
  closesCard?: true;
  /**
   * The spotlit control is inert (#3183): a transparent shield over the cutout runs the step's primary button
   * instead, so a click cannot open a card behind the tour's back or post a comment.
   */
  shield?: true;
}

/** The card faces the "Open a card" step can spotlight; the drag overlay's copy has no `data-card-id`. */
export const CARD_SELECTOR = '[data-tour-step="card"][data-card-id]';
export const COMPOSER_SELECTOR = '[data-tour-step="comment-composer"]';
/** How long step 3 waits for the opened card's comment box before carrying on without step 4. */
export const COMPOSER_WAIT_MS = 1000;
/** Below this the "Open card" label never changes, so a fast open does not flash "Opening…". */
export const SLOW_OPEN_MS = 200;

export const TOUR_MOVE_MOUSE = "drag it to another column or choose Move to… from its ⋯ menu";
export const TOUR_MOVE_TOUCH = "press and hold it, then drag it to another column, or choose Move to… from its ⋯ menu";
export const TOUR_MOVE_PHONE = "choose Move to… from its ⋯ menu";

/** #975: what "Stale" means, in the words a first-time user needs (the Stale quick filter is on by default). */
export const TOUR_STALE_MEANING = "Stale marks cards that have sat in one column too long.";

export type TourBoardMode = "cards" | "children" | "matrix" | "relations";

/** The toolbar step's View sentence: Cards and Matrix mode's View sets card density; Children mode's does not (#975). */
export const TOUR_VIEW_DENSITY = "Further along, View sets how much each card shows: Comfortable, Standard, or Dense.";
export const TOUR_VIEW_CHILDREN = "Further along, View picks which lanes this board shows, and whether it shows done cards or only blocked ones.";
/** Relations view has no options of its own in View (#1387). */
export const TOUR_VIEW_RELATIONS = "Further along, View switches between this board's views.";

export interface TourStepOptions {
  canComment: boolean;
  canMoveCards: boolean;
  coarsePointer?: boolean;
  phone?: boolean;
  /** Off (#3615), no step names a letter key; Enter still works. */
  singleKeys?: boolean;
  /** A board admin: the column menu renames, changes settings and deletes; anyone else's shows the details. */
  canManageColumns?: boolean;
  /**
   * How the board is shown (#975). Children and Matrix mode draw no lanes, columns or cards, so the lane, column menu,
   * add-card, open-card and comment steps are left out there and "Step N of M" stays true. Children mode also has no
   * Filters button and no quick filters, so its Filters step is left out; Matrix draws Filters but not the quick
   * filters, so its Filters step names Filters only. Children mode's View holds only that mode's options, so its
   * toolbar step does not name card density. Relations view (#1387) draws no lanes, columns or cards either, and its Filters
   * step is Matrix's (#3550).
   */
  mode?: TourBoardMode;
  /**
   * The board draws a cell the user can add a card to (#975): on a desktop an empty cell that takes cards (BoardCell's
   * `isEmptyAddable`, see `hasEmptyAddableCell`), on a phone a lane's + Add card in the column it opens on. False leaves
   * the Add a card step out, so the tour never counts a step it cannot spotlight.
   */
  hasAddTarget?: boolean;
  /**
   * The board still has an example card (#970). Those cards teach opening, moving and archiving themselves, so the
   * open-card step and the comment step that depends on it are left out.
   */
  hasExampleCards?: boolean;
}

/**
 * The steps a user sees (#3183, refreshed for 1.3 by #975). At most 8: an editor who can comment gets all of them on
 * a desktop; someone who cannot add cards, or whose board draws no cell to add one to, has no "Add a card" step; a
 * phone has no "Swimlanes" step, and someone who cannot comment (a viewer, the hosted demo)
 * has no "Add a comment" step and a copy-only card step. Collaborators comment but do not move cards, so their card
 * step leaves moving out.
 *
 * The tour covers only what a first-time user sees with no setup (#975, #3274 audit): the toolbar row and View,
 * lanes, columns and their menu, adding and opening cards, the quick filters (Stale is the one 1.3 concept on by
 * default) and the history. Concepts a board admin has to turn on are not toured.
 *
 * #3261: on a touch screen or a phone there is no keyboard to press, so no step names a key there.
 */
export function buildTourSteps({ canComment, canMoveCards, coarsePointer = false, phone = false, singleKeys = true, canManageColumns = false, mode = "cards", hasAddTarget = true, hasExampleCards = false }: TourStepOptions): TourStep[] {
  const click = coarsePointer ? "Tap" : "Click";
  const keys = !coarsePointer && !phone;
  const letterKeys = keys && singleKeys;
  const showsGrid = mode === "cards";
  const steps: TourStep[] = [
    {
      // #975: the whole toolbar row (#2926), the tabs at its start (folded into Board ▾ on scroll, #2927) and View.
      id: "toolbar",
      selector: '[data-tour-step="toolbar"]',
      title: "Your toolbar",
      // Children mode's View holds only its own options (lanes, planned, done and blocked cards), no density.
      body: `Board, Summary, and Analytics start this row: each is a different view of the same work. ${phone ? "" : "When you scroll down, they fold into Board ▾. "}${mode === "children" ? TOUR_VIEW_CHILDREN : mode === "relations" ? TOUR_VIEW_RELATIONS : TOUR_VIEW_DENSITY}`,
    },
    // A phone draws one column with its lanes as bands and no lane header to spotlight, so the step is left out there.
    ...(showsGrid && !phone ? [{
      // #3183: the former "Collapse lanes" step folded in here; the chevron sits inside the lane label. #3124: Collapse
      // all, lane sort and Go to lane have one home, the toolbar's Lanes menu, so the step names it.
      id: "swimlane",
      selector: '[data-tour-step="swimlane"]',
      title: "Swimlanes group your work",
      // A coarse pointer has no hover or keyboard (frontend/CLAUDE.md), so the C hint is for a mouse only.
      body: `Each row is a client or workstream, and its cards move across the columns as work progresses. ${click} a lane's chevron to collapse it${letterKeys ? ", or press C while hovering it" : ""}. Open Lanes in the toolbar to collapse every lane, sort lanes, or go to one.`,
    }] satisfies TourStep[] : []),
    ...(showsGrid ? [{
      // #975 (#965): the column menu. On a desktop with a mouse its ⋮ shows on hover, so the step spotlights the header.
      id: "column-menu",
      selector: '[data-tour-step="column-menu"]',
      title: "Column menu",
      // The tour shield catches every pointer event, so the copy says what to do after the tour (#975).
      body: `${phone ? `After the tour, tap ${canManageColumns ? "Column actions" : "Column details"} at the top of a column. It` : coarsePointer ? "After the tour, tap the ⋮ next to a column's name. It" : "After the tour, point at a column's name to show its ⋮ menu. It"} ${canManageColumns ? "lets you rename the column, change its settings, or delete it." : "opens the column's details."}`,
    }] satisfies TourStep[] : []),
    ...(showsGrid && canMoveCards && hasAddTarget
      ? [{
          // #975 (#962): the empty-cell affordance; on a phone, a lane's + Add card.
          id: "add-card",
          selector: '[data-tour-step="add-card"]',
          title: "Add a card",
          body: phone
            ? "After the tour, tap + Add card under a lane to add a card there."
            : `After the tour, ${click.toLowerCase()} any empty cell to add a card there.${keys ? " With the keyboard, Tab to the cell and press Enter to start typing." : ""}`,
        } satisfies TourStep]
      : []),
    ...(!showsGrid || hasExampleCards ? [] : [canComment
      ? {
          id: "open-card",
          selector: CARD_SELECTOR,
          title: "Open a card",
          body: `Open a card to see its details, comments, and history. Opening a card changes nothing.${canMoveCards ? ` To change its status, ${phone ? TOUR_MOVE_PHONE : coarsePointer ? TOUR_MOVE_TOUCH : TOUR_MOVE_MOUSE}.` : ""}`,
          opensCard: true,
          shield: true,
        } satisfies TourStep
      : {
          id: "open-card",
          selector: CARD_SELECTOR,
          title: "Open a card",
          // The spotlit card is inert during the tour, so the copy says what to do after it, not a bare "Click".
          body: `After the tour, ${click.toLowerCase()} any card to see its details, comments, and history. Opening a card changes nothing, so look around freely.`,
          shield: true,
        } satisfies TourStep]),
    ...(showsGrid && canComment && !hasExampleCards
      ? [{
          id: "comment-composer",
          selector: COMPOSER_SELECTOR,
          // The UI's own word: the box is "Add a comment" and its button is Comment.
          title: "Add a comment",
          // #3261: Enter is a keyboard key; on touch the Comment button sends.
          body: `After the tour, type here and ${keys ? "press Enter" : "tap Comment"} to leave a comment for your team. Type @ to mention someone. Above it, History lists every change made to this card.`,
          closesCard: true,
          shield: true,
        } satisfies TourStep]
      : []),
    ...(mode === "children"
      ? []
      : [{
          // #3123: the quick filters come first in the toolbar, Filters right after. querySelector takes the first match
          // in document order, so the quick filters win; Matrix and Relations draw only Filters, and the copy names only that.
          id: "filters",
          selector: '[data-tour-step="quick-filters"], [data-tour-step="filter"]',
          title: "Filter to focus",
          body: mode === "matrix" || mode === "relations"
            ? `Filters narrows the board by assignee, label, or due date${letterKeys ? "; press F to show or hide the filter bar" : ""}.`
            : `Overdue, Stale, and Due soon narrow the board in one ${click.toLowerCase()}. ${TOUR_STALE_MEANING} Next to them, Filters narrows by assignee, label, or due date${letterKeys ? "; press F to show or hide the filter bar" : ""}.`,
        } satisfies TourStep]),
    {
      // #975: Live folded in here (it sits next to Activity in the header; on a phone, in the toolbar row).
      id: "history",
      selector: '[data-tour-step="history"]',
      title: "Every move is recorded",
      body: `Activity shows the latest moves, and its Full history button opens every card move on this board.${phone ? "" : " While the board shows Live, changes from your teammates appear as they happen."}`,
    },
  ];
  return steps;
}

/**
 * Whether the board draws a cell the tour's Add a card step can spotlight (#975), from the same predicate the cells use.
 * On a desktop that is BoardCell's `isEmptyAddable`: a cell with no cards, in a column that takes new cards, in a lane
 * drawn expanded and a column drawn neither hidden nor collapsed. On a phone it is PhoneBoard's `canAdd`: the column
 * the phone opens on (the first by position) takes new cards and at least one lane is drawn, so its + Add card shows.
 */
export function hasEmptyAddableCell({ canEdit, phone, columns, laneIds, cards, hiddenColumnIds, collapsedColumnIds, collapsedLaneIds }: {
  canEdit: boolean;
  phone: boolean;
  /** The board's columns; hidden ones are skipped here. */
  columns: readonly Pick<Column, "id" | "position" | "allow_card_creation">[];
  /** The lanes the board draws, in any order. */
  laneIds: readonly number[];
  cards: readonly Pick<Card, "column" | "swimlane">[];
  hiddenColumnIds: ReadonlySet<number>;
  collapsedColumnIds: ReadonlySet<number>;
  collapsedLaneIds: ReadonlySet<number>;
}): boolean {
  if (!canEdit || laneIds.length === 0) return false;
  const shown = columns.filter((c) => !hiddenColumnIds.has(c.id));
  if (phone) {
    const first = [...shown].sort((a, b) => a.position - b.position)[0];
    return !!first?.allow_card_creation;
  }
  const filled = new Set(cards.map((c) => `${c.column}:${c.swimlane}`));
  return shown.some((col) => col.allow_card_creation && !collapsedColumnIds.has(col.id)
    && laneIds.some((lane) => !collapsedLaneIds.has(lane) && !filled.has(`${col.id}:${lane}`)));
}

const TOOLTIP_WIDTH = 320;
const GAP = 12;
const EDGE = 16;
export const CUTOUT_PADDING = 8;

export interface TooltipPlacement {
  top: number;
  left: number;
  width: number;
  maxHeight?: number;
}

/**
 * Where the tooltip goes (#3183). With an open card sheet (the "Add a comment" step) it sits beside the sheet, on the
 * side with more room and bottom-aligned with the comment box; where neither side fits (a narrow docked sheet, the
 * phone's full-screen sheet) it sits above the comment box and never covers it. Every other step goes below its
 * target, else above, else on the side with more room, clamped to the viewport.
 */
export function placeTooltip(
  target: DOMRect,
  height: number,
  viewport: { width: number; height: number },
  sheet: { rect: DOMRect; mode: string | null } | null = null,
  insets: SafeAreaInsets = NO_SAFE_AREA_INSETS,
): TooltipPlacement {
  const { width: vw, height: vh } = viewport;
  // The usable box: the viewport less the 16px edge and, under viewport-fit=cover, the notch and home indicator (#3255).
  const minLeft = EDGE + insets.left;
  const maxRight = vw - EDGE - insets.right;
  const minTop = EDGE + insets.top;
  const maxBottom = vh - EDGE - insets.bottom;
  const width = Math.min(TOOLTIP_WIDTH, maxRight - minLeft);
  const clampTop = (t: number) => Math.max(minTop, Math.min(t, maxBottom - height));
  const clampLeft = (l: number) => Math.max(minLeft, Math.min(l, maxRight - width));
  const centered = clampLeft(target.left + target.width / 2 - width / 2);

  if (sheet) {
    if (sheet.mode !== "fullscreen") {
      const roomLeft = sheet.rect.left - GAP - minLeft;
      const roomRight = maxRight - sheet.rect.right - GAP;
      const useLeft = roomLeft >= roomRight;
      if ((useLeft ? roomLeft : roomRight) >= width) {
        return { top: clampTop(target.bottom - height), left: useLeft ? sheet.rect.left - GAP - width : sheet.rect.right + GAP, width };
      }
    }
    const above = target.top - GAP - height;
    if (above >= minTop) return { top: above, left: centered, width };
    return { top: minTop, left: centered, width, maxHeight: Math.max(0, target.top - GAP - minTop) };
  }

  const below = target.bottom + GAP;
  if (below + height <= maxBottom) return { top: below, left: centered, width };
  const above = target.top - GAP - height;
  if (above >= minTop) return { top: above, left: centered, width };
  const roomBelow = vh - target.bottom;
  return { top: clampTop(roomBelow >= target.top ? below : above), left: centered, width };
}

