/**
 * The onboarding tour's step list and tooltip placement (#3183), apart from the component so both can be unit
 * tested and the component file only exports components (fast refresh).
 */

import { NO_SAFE_AREA_INSETS, type SafeAreaInsets } from "../../utils/safeAreaInsets";

export interface TourStep {
  id: string;
  selector: string;
  title: string;
  body: string;
  fullScreen?: true;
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

/**
 * The steps a user sees (#3183). Someone who can comment gets 8: the card step opens a card and the next one shows
 * its comment box. A viewer, or anyone on the hosted demo (which refuses comments), gets 7: the card step only
 * says how to open a card. Collaborators comment but do not move cards, so their card step leaves moving out.
 */
export function buildTourSteps({ canComment, canMoveCards, coarsePointer = false, phone = false }: { canComment: boolean; canMoveCards: boolean; coarsePointer?: boolean; phone?: boolean }): TourStep[] {
  const click = coarsePointer ? "Tap" : "Click";
  const steps: TourStep[] = [
    {
      // #3123: the tabs start the toolbar row; while the #2927 scroll rule folds them, Board ▾ in the same spot carries
      // the same marker.
      id: "view-tabs",
      selector: '[data-tour-step="view-tabs"]',
      title: "Switch between views",
      body: "Board, Summary, and Analytics, at the start of the toolbar, give you different lenses on the same data. When you scroll down the board, they fold into Board ▾ in the same spot. Where a board offers Cards, Children, or Matrix, View › Show as switches between them, or press M.",
    },
    {
      // #3183: the former "Collapse lanes" step folded in here; the chevron sits inside the lane label. #3124: Collapse
      // all, lane sort and Go to lane have one home, the toolbar's Lanes menu, so the step names it.
      id: "swimlane",
      selector: '[data-tour-step="swimlane"]',
      title: "Swimlanes group your work",
      // A coarse pointer has no hover or keyboard (frontend/CLAUDE.md), so the C hint is for a mouse only.
      body: `Each row is a client or workstream, and its cards move across the columns as work progresses. ${click} a lane's chevron to collapse it${coarsePointer ? "" : ", or press C while hovering it"}. Open Lanes in the toolbar to collapse every lane, sort lanes, or go to one.`,
    },
    canComment
      ? {
          id: "open-card",
          selector: CARD_SELECTOR,
          title: "Open a card",
          body: `Open a card to see its details, comments, and history. Opening a card changes nothing.${canMoveCards ? ` To change its status, ${phone ? TOUR_MOVE_PHONE : coarsePointer ? TOUR_MOVE_TOUCH : TOUR_MOVE_MOUSE}.` : ""}`,
          opensCard: true,
          shield: true,
        }
      : {
          id: "open-card",
          selector: CARD_SELECTOR,
          title: "Open a card",
          // The spotlit card is inert during the tour, so the copy says what to do after it, not a bare "Click".
          body: `After the tour, ${click.toLowerCase()} any card to see its details, comments, and history. Opening a card changes nothing, so look around freely.`,
          shield: true,
        },
    ...(canComment
      ? [{
          id: "comment-composer",
          selector: COMPOSER_SELECTOR,
          // The UI's own word: the box is "Add a comment" and its button is Comment.
          title: "Add a comment",
          body: "After the tour, type here and press Enter to leave a comment for your team. Type @ to mention someone. Above it, History lists every change made to this card.",
          closesCard: true,
          shield: true,
        } satisfies TourStep]
      : []),
    {
      id: "history",
      selector: '[data-tour-step="history"]',
      title: "Every move is recorded",
      body: "Activity shows the latest moves. Its Full history button opens the complete audit trail of every card movement across the board.",
    },
    {
      // #3123: the quick filters come first in the toolbar, Filters right after. querySelector takes the first match in
      // document order, so the quick filters win and Filters is the fallback where they are not drawn (children mode).
      id: "filters",
      selector: '[data-tour-step="quick-filters"], [data-tour-step="filter"]',
      title: "Filter to focus",
      body: "Overdue, Stale, and Due soon narrow the board in one click. Next to them, the Filters button opens the filter panel for assignee, label, or due date, with priority and more under Advanced; press F to toggle the filter bar.",
    },
    {
      id: "live-indicator",
      selector: '[data-tour-step="live-indicator"]',
      title: "Real-time updates",
      // #3122: Live sits in the board header, before Activity (on a phone it stays in the toolbar row).
      body: "Live, in the board header next to Activity, shows your connection to the board. Changes from teammates appear instantly without a page reload.",
    },
    {
      id: "pan",
      selector: "",
      fullScreen: true,
      title: "Pan the board",
      body: "Hold Space and drag to pan across a wide board. This works anywhere on the board surface — no scrollbars needed.",
    },
  ];
  return steps;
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

