import { useState, useEffect, useLayoutEffect, useCallback, useRef, useMemo } from "react";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { completeTour } from "../../api/auth";
import { markOnboardingTourRunning } from "../../utils/onboardingTourRunning";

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
const CARD_SELECTOR = '[data-tour-step="card"][data-card-id]';
const COMPOSER_SELECTOR = '[data-tour-step="comment-composer"]';
/** How long step 3 waits for the opened card's comment box before carrying on without step 4. */
export const COMPOSER_WAIT_MS = 1000;
/** Below this the "Open card" label never changes, so a fast open does not flash "Opening…". */
export const SLOW_OPEN_MS = 200;

/**
 * The steps a user sees (#3183). Someone who can comment gets 8: the card step opens a card and the next one shows
 * its comment box. A viewer, or anyone on the hosted demo (which refuses comments), gets 7: the card step only
 * says how to open a card. Collaborators comment but do not move cards, so their card step leaves moving out.
 */
export function buildTourSteps({ canComment, canMoveCards, coarsePointer = false }: { canComment: boolean; canMoveCards: boolean; coarsePointer?: boolean }): TourStep[] {
  const click = coarsePointer ? "Tap" : "Click";
  const steps: TourStep[] = [
    {
      // #3123: the tabs start the toolbar row; while the #2927 scroll rule folds them, Board ▾ in the same spot carries
      // the same marker.
      id: "view-tabs",
      selector: '[data-tour-step="view-tabs"]',
      title: "Switch between views",
      body: "Board, Summary, and Analytics, at the start of the toolbar, give you different lenses on the same data. When you scroll down the board, they fold into Board ▾ in the same spot.",
    },
    {
      // #3183: the former "Collapse lanes" step folded in here; the chevron sits inside the lane label.
      id: "swimlane",
      selector: '[data-tour-step="swimlane"]',
      title: "Swimlanes group your work",
      // A coarse pointer has no hover or keyboard (frontend/CLAUDE.md), so the C hint is for a mouse only.
      body: `Each row is a client or workstream, and its cards move across the columns as work progresses. ${click} a lane's chevron to collapse it${coarsePointer ? "" : ", or press C while hovering it"}.`,
    },
    canComment
      ? {
          id: "open-card",
          selector: CARD_SELECTOR,
          title: "Open a card",
          body: `Open a card to see its details, comments, and history. Opening a card changes nothing.${canMoveCards ? " To change its status, drag it to another column or choose Move to… from its ⋯ menu." : ""}`,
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
      body: "Overdue, Stale, and Due soon narrow the board in one click. Next to them, the Filters button opens the filter panel for assignee, label, priority, or due date; press F to toggle the filter bar.",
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
const CUTOUT_PADDING = 8;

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
): TooltipPlacement {
  const { width: vw, height: vh } = viewport;
  const width = Math.min(TOOLTIP_WIDTH, vw - EDGE * 2);
  const clampTop = (t: number) => Math.max(EDGE, Math.min(t, vh - height - EDGE));
  const clampLeft = (l: number) => Math.max(EDGE, Math.min(l, vw - width - EDGE));
  const centered = clampLeft(target.left + target.width / 2 - width / 2);

  if (sheet) {
    if (sheet.mode !== "fullscreen") {
      const roomLeft = sheet.rect.left - GAP - EDGE;
      const roomRight = vw - sheet.rect.right - GAP - EDGE;
      const useLeft = roomLeft >= roomRight;
      if ((useLeft ? roomLeft : roomRight) >= width) {
        return { top: clampTop(target.bottom - height), left: useLeft ? sheet.rect.left - GAP - width : sheet.rect.right + GAP, width };
      }
    }
    const above = target.top - GAP - height;
    if (above >= EDGE) return { top: above, left: centered, width };
    return { top: EDGE, left: centered, width, maxHeight: Math.max(0, target.top - GAP - EDGE) };
  }

  const below = target.bottom + GAP;
  if (below + height <= vh - EDGE) return { top: below, left: centered, width };
  const above = target.top - GAP - height;
  if (above >= EDGE) return { top: above, left: centered, width };
  const roomBelow = vh - target.bottom;
  return { top: clampTop(roomBelow >= target.top ? below : above), left: centered, width };
}

/** A step's element, or null when it is missing or hidden at this breakpoint (display: none, #2348). */
function visibleTarget(selector: string): HTMLElement | null {
  const el = document.querySelector<HTMLElement>(selector);
  return el && getComputedStyle(el).display !== "none" ? el : null;
}

/** The first card face fully inside the board's scroll area, else the first one, scrolled into view. */
function cardTarget(): HTMLElement | null {
  const cards = Array.from(document.querySelectorAll<HTMLElement>(CARD_SELECTOR)).filter((el) => getComputedStyle(el).display !== "none");
  if (cards.length === 0) return null;
  const scroller = document.querySelector("[data-board-scroll]")?.getBoundingClientRect();
  if (scroller) {
    const inside = cards.find((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.top >= scroller.top && r.bottom <= scroller.bottom && r.left >= scroller.left && r.right <= scroller.right;
    });
    if (inside) return inside;
  }
  cards[0].scrollIntoView?.({ block: "nearest", inline: "nearest" });
  return cards[0];
}

function stepTarget(step: TourStep): HTMLElement | null {
  return step.selector === CARD_SELECTOR ? cardTarget() : visibleTarget(step.selector);
}

/** The open card sheet around the comment box, for placing the "Add a comment" tooltip beside it. */
function sheetOf(el: Element | null): { rect: DOMRect; mode: string | null } | null {
  const sheet = el?.closest<HTMLElement>('[data-testid="card-detail-dialog"]');
  return sheet ? { rect: sheet.getBoundingClientRect(), mode: sheet.getAttribute("data-sheet-mode") } : null;
}

/** Resolves once the sheet's open animation is over (it moves the sheet 12px), so the cutout lands where it stays. */
async function settled(el: Element | null): Promise<void> {
  const sheet = el?.closest('[data-testid="card-detail-dialog"]') as (Element & { getAnimations?: (o?: { subtree: boolean }) => Animation[] }) | null;
  const animations = sheet?.getAnimations?.({ subtree: true }) ?? [];
  if (animations.length === 0) return;
  await Promise.race([
    Promise.allSettled(animations.map((a) => a.finished)),
    new Promise((resolve) => setTimeout(resolve, 400)),
  ]);
}

function clampRect(r: DOMRect): { top: number; left: number; right: number; bottom: number } {
  return {
    top: Math.max(0, r.top - CUTOUT_PADDING),
    left: Math.max(0, r.left - CUTOUT_PADDING),
    right: Math.min(window.innerWidth, r.right + CUTOUT_PADDING),
    bottom: Math.min(window.innerHeight, r.bottom + CUTOUT_PADDING),
  };
}

interface Props {
  onComplete: () => void;
  /** Whether this user may comment on this board (and the instance is not the demo, which refuses comments). */
  canComment?: boolean;
  /** Whether this user may move cards; collaborators may not, so the card step does not tell them how. */
  canMoveCards?: boolean;
  /** A card the user opened themselves is on screen: the card step reuses it and its button reads Next. */
  hasOpenCard?: boolean;
  /**
   * Opens a card on Comments and history for the "Add a comment" step, or switches a card the user already has open
   * to that tab. False when it could not. Without it the tour teaches the card step as copy only.
   */
  onOpenTourCard?: (cardId: number) => boolean;
  /** Closes the card the tour opened, if it is still the open one. Never closes a card the user opened. */
  onCloseTourCard?: () => void;
}

// Centered card layout for full-screen steps (no specific DOM target to spotlight)
function FullScreenStep({
  step,
  total,
  currentStep,
  skip,
  finish,
}: {
  step: number;
  total: number;
  currentStep: TourStep;
  skip: () => void;
  finish: () => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  useFocusTrap(panelRef, true);
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={currentStep.title}
      // This step says to hold Space: useBoardPan and the board's F and C let it through (#2710).
      data-tour-keys
      data-tour-pan
      // A click here is the tour's, not a click outside an open card sheet (#3183).
      data-keeps-card-sheet-open
      className="fixed inset-0 z-50 bg-backdrop/60 flex items-center justify-center p-4"
      data-testid="onboarding-tour"
    >
      <div ref={panelRef} className="bg-surface border border-line rounded-lg shadow-xl w-full max-w-sm p-6 flex flex-col gap-4">
        <div className="flex items-center justify-between">
          <span className="text-xs text-fg-tertiary">Step {step + 1} of {total}</span>
          <button onClick={skip} className="max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 px-2 -mr-2 text-xs text-fg-tertiary hover:text-fg transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded">Skip tour</button>
        </div>
        <div className="w-full h-28 bg-canvas rounded-lg flex items-center justify-center border border-line">
          <span className="text-4xl select-none" aria-hidden="true">✋</span>
        </div>
        <div>
          <h3 className="text-sm font-medium text-fg mb-1">{currentStep.title}</h3>
          <p className="text-sm text-fg-muted">{currentStep.body}</p>
        </div>
        <div className="flex items-center gap-2 text-xs text-fg-muted">
          <kbd className="inline-block bg-surface-hover text-fg font-mono px-1.5 py-0.5 rounded border border-line text-xs">Space</kbd>
          <span>+</span>
          <span>drag</span>
        </div>
        <div className="flex justify-end">
          <button autoFocus onClick={finish} className="max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 bg-button-primary hover:bg-button-primary-hover text-on-primary text-sm font-medium px-3 py-1.5 rounded transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis">Got it</button>
        </div>
      </div>
    </div>
  );
}

/**
 * The tooltip for one spotlight step, keyed by step so its focus trap is pushed when the step starts (#3183): the
 * "Add a comment" step starts after the card sheet's own trap, and only the top of the trap stack handles Tab.
 */
function TourTooltip({
  index,
  total,
  step,
  targetRect,
  sheet,
  primaryLabel,
  busy,
  onPrimary,
  onSkip,
}: {
  index: number;
  total: number;
  step: TourStep;
  targetRect: DOMRect;
  sheet: { rect: DOMRect; mode: string | null } | null;
  primaryLabel: string;
  busy: boolean;
  onPrimary: () => void;
  onSkip: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const [height, setHeight] = useState<number | null>(null);
  useFocusTrap(ref, true);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setHeight(el.offsetHeight || 180);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Focus the primary button once the tooltip is placed (a hidden element cannot take focus). On the "Add a comment"
  // step this takes focus back from the card sheet, which focuses its own Close button when it opens.
  const placed = height !== null;
  useEffect(() => {
    if (placed) primaryRef.current?.focus();
  }, [placed]);

  const pos = placeTooltip(targetRect, height ?? 180, { width: window.innerWidth, height: window.innerHeight }, sheet);
  const titleId = `tour-title-${step.id}`;
  const countId = `tour-count-${step.id}`;
  const bodyId = `tour-body-${step.id}`;

  return (
    <div
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={`${countId} ${bodyId}`}
      // The tour copy says to press F and C, so the board does not hold them back (#2710).
      data-tour-keys
      className="absolute bg-surface border border-line rounded-lg shadow-xl p-4 z-50 overflow-y-auto max-h-[calc(100dvh-32px)]"
      style={{ top: pos.top, left: pos.left, width: pos.width, maxHeight: pos.maxHeight, visibility: placed ? undefined : "hidden" }}
      data-testid="tour-tooltip"
    >
      <div className="flex items-center justify-between mb-2">
        <span id={countId} className="text-xs text-fg-tertiary">
          Step {index + 1} of {total}
        </span>
        <button
          onClick={onSkip}
          className="max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 px-2 -mr-2 text-xs text-fg-tertiary hover:text-fg transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded"
        >
          Skip tour
        </button>
      </div>
      <h3 id={titleId} className="text-sm font-medium text-fg mb-1">{step.title}</h3>
      <p id={bodyId} className="text-sm text-fg-muted mb-4">{step.body}</p>
      <div className="flex justify-end">
        <button
          ref={primaryRef}
          onClick={busy ? undefined : onPrimary}
          aria-disabled={busy ? true : undefined}
          aria-busy={busy ? true : undefined}
          className={`max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 bg-button-primary text-on-primary font-medium text-sm px-3 py-1.5 rounded transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${
            busy ? "opacity-40 cursor-not-allowed" : "hover:bg-button-primary-hover"
          }`}
        >
          {busy ? "Opening…" : primaryLabel}
        </button>
      </div>
      {/* A changed label on a focused button is often not announced: say it once here. */}
      <p role="status" aria-live="polite" className="sr-only">{busy ? "Opening card" : ""}</p>
    </div>
  );
}

export default function OnboardingTour({ onComplete, canComment = false, canMoveCards = false, hasOpenCard = false, onOpenTourCard, onCloseTourCard }: Props) {
  // Built once: the step list (and so "Step N of M") does not change under the user mid-tour.
  const [steps] = useState(() => buildTourSteps({
    canComment: canComment && onOpenTourCard !== undefined,
    canMoveCards,
    coarsePointer: typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches,
  }));
  const [step, setStep] = useState(0);
  const [targetRect, setTargetRect] = useState<DOMRect | null>(null);
  const [sheet, setSheet] = useState<{ rect: DOMRect; mode: string | null } | null>(null);
  // Step 3's "Open card" was pressed: waiting for the opened card's comment box before showing step 4.
  const [waiting, setWaiting] = useState(false);
  const [slowOpen, setSlowOpen] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const completingRef = useRef(false);

  // The tour's card cleanup, through a ref so unmount and finish() always reach the latest callback.
  const closeCardRef = useRef(onCloseTourCard);
  closeCardRef.current = onCloseTourCard;
  const closeTourCard = useCallback(() => closeCardRef.current?.(), []);
  // Also a ref: BoardView passes a new onComplete each render, and the step effects must not re-run (and re-scroll
  // the spotlit card into view) on every board update.
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  // First-meet tips wait while this is set (#3183, utils/onboardingTourRunning.ts). A layout effect, so a tip that
  // mounts in the same commit re-renders before paint and never flashes under the tour.
  useLayoutEffect(() => (dismissed ? undefined : markOnboardingTourRunning()), [dismissed]);

  // Switching to Summary or Analytics mid-tour unmounts the tour without finishing: the card it opened goes too.
  useEffect(() => () => closeTourCard(), [closeTourCard]);

  const finish = useCallback(async () => {
    // Guard against double-fire (Escape + click racing)
    if (completingRef.current) return;
    completingRef.current = true;
    // Synchronous, before the network: one Escape closes the card the tour opened and hides the tour at once.
    closeTourCard();
    setDismissed(true);
    try {
      await completeTour();
    } catch {
      // Best-effort — tour still dismisses locally even if the API call fails.
      // The user will see the tour again on next page load, which is acceptable.
    }
    onCompleteRef.current();
  }, [closeTourCard]);

  // skip is an alias for finish — both call the API and dismiss
  const skip = finish;

  /** Moves past `from`; leaving the "Add a comment" step closes the card the tour opened. */
  const advanceFrom = useCallback((from: number) => {
    if (steps[from]?.closesCard) closeTourCard();
    if (from < steps.length - 1) {
      setTargetRect(null);
      setSheet(null);
      setStep(from + 1);
    } else {
      void finish(); // finish() is best-effort (see its own comment) and never rejects
    }
  }, [steps, closeTourCard, finish]);

  // Locate the target element for the current step
  useEffect(() => {
    if (dismissed || waiting) return;
    const currentStepDef = steps[step];

    // Full-screen steps bypass DOM target lookup
    if (currentStepDef.fullScreen) {
      setTargetRect(null);
      return;
    }

    const el = stepTarget(currentStepDef);
    if (!el) {
      // If target not found (e.g. board has no cards yet, or the opened card went away), skip to the next step,
      // or finish if this was the last step.
      advanceFrom(step);
      return;
    }
    setTargetRect(el.getBoundingClientRect());
    setSheet(currentStepDef.closesCard ? sheetOf(el) : null);

    // Recalculate position on scroll, resize, or the target (or its card sheet) changing size.
    const recalc = () => {
      const now = document.contains(el) ? el : stepTarget(currentStepDef);
      if (!now) return;
      setTargetRect(now.getBoundingClientRect());
      if (currentStepDef.closesCard) setSheet(sheetOf(now));
    };
    // The card sheet re-places itself 150 ms after a resize.
    let late: ReturnType<typeof setTimeout> | undefined;
    const onResize = () => { recalc(); clearTimeout(late); late = setTimeout(recalc, 200); };
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", recalc, true);
    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(recalc);
      observer.observe(el);
      const sheetEl = el.closest('[data-testid="card-detail-dialog"]');
      if (sheetEl) observer.observe(sheetEl);
    }
    return () => {
      clearTimeout(late);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", recalc, true);
      observer?.disconnect();
    };
  }, [step, steps, dismissed, waiting, advanceFrom]);

  // After "Open card": wait (up to COMPOSER_WAIT_MS) for the opened card's comment box, then show "Add a comment". A
  // box that never comes (a load failure, a held tab switch) carries on to the step after, as a missing target does.
  useEffect(() => {
    if (!waiting) return;
    const next = step + 1;
    const nextDef = steps[next];
    let cancelled = false;
    let frame = 0;
    const started = Date.now();
    const slow = setTimeout(() => setSlowOpen(true), SLOW_OPEN_MS);
    const done = () => { clearTimeout(slow); setSlowOpen(false); setWaiting(false); };
    const tick = () => {
      if (cancelled) return;
      const el = nextDef ? visibleTarget(nextDef.selector) : null;
      const rect = el?.getBoundingClientRect();
      if (el && rect && (rect.width > 0 || rect.height > 0)) {
        void settled(el).then(() => {
          if (cancelled) return;
          done();
          setStep(next);
        });
        return;
      }
      if (Date.now() - started >= COMPOSER_WAIT_MS) {
        done();
        advanceFrom(next);
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      clearTimeout(slow);
    };
  }, [waiting, step, steps, advanceFrom]);

  // Escape dismisses the tour — priority 40 (modal level), above the card sheet's close (30)
  useEscapeStack(() => {
    void finish(); // finish() is best-effort (see its own comment) and never rejects
  }, 40);

  const currentStep = steps[step];

  const handlePrimary = () => {
    if (waiting) return;
    if (currentStep.opensCard && onOpenTourCard) {
      const id = Number(stepTarget(currentStep)?.getAttribute("data-card-id"));
      if (id && onOpenTourCard(id)) {
        // The spotlight drops while the card opens; the tooltip stays until the comment box is measured.
        setWaiting(true);
        return;
      }
      // The card could not be opened (it went away, or a changed description held the swap): skip "Add a comment".
      advanceFrom(step + 1);
      return;
    }
    advanceFrom(step);
  };

  const primaryLabel = useMemo(() => {
    if (currentStep.opensCard) return hasOpenCard ? "Next" : "Open card";
    return step < steps.length - 1 ? "Next" : "Done";
  }, [currentStep, hasOpenCard, step, steps.length]);

  if (dismissed) return null;

  // Render centered card layout for full-screen steps
  if (currentStep.fullScreen) {
    return (
      <FullScreenStep
        step={step}
        total={steps.length}
        currentStep={currentStep}
        skip={skip}
        finish={finish}
      />
    );
  }

  if (!targetRect) return null;

  const cut = clampRect(targetRect);
  const showCutout = !waiting;

  return (
    // data-keeps-card-sheet-open: a click on the backdrop or shield is the tour's, not a click outside the card
    // sheet, which would otherwise close the card under the "Add a comment" step (#3183).
    <div className="fixed inset-0 z-50" data-testid="onboarding-tour" data-keeps-card-sheet-open>
      {/* Backdrop with cutout — uses CSS clip-path to create a spotlight effect */}
      <div
        className="absolute inset-0 bg-backdrop/60"
        style={showCutout ? {
          clipPath: `polygon(
            0% 0%, 0% 100%, 100% 100%, 100% 0%,
            ${cut.left}px 0%,
            ${cut.left}px ${cut.top}px,
            ${cut.right}px ${cut.top}px,
            ${cut.right}px ${cut.bottom}px,
            ${cut.left}px ${cut.bottom}px,
            ${cut.left}px 0%
          )`,
        } : undefined}
        aria-hidden="true"
        // A stray click on the dimmed board never opens a card: on "Open a card" only the button or the card does.
        onClick={currentStep.opensCard ? undefined : handlePrimary}
      />

      {showCutout && (
        <>
          {/* Spotlight border around the target element */}
          <div
            data-testid="tour-spotlight"
            className="absolute border-2 border-info rounded-lg pointer-events-none"
            style={{ top: cut.top, left: cut.left, width: cut.right - cut.left, height: cut.bottom - cut.top }}
          />
          {currentStep.shield && (
            <div
              data-testid="tour-shield"
              aria-hidden="true"
              className="absolute bg-transparent cursor-pointer"
              style={{ top: cut.top, left: cut.left, width: cut.right - cut.left, height: cut.bottom - cut.top }}
              onClick={handlePrimary}
            />
          )}
        </>
      )}

      <TourTooltip
        key={step}
        index={step}
        total={steps.length}
        step={currentStep}
        targetRect={targetRect}
        sheet={sheet}
        primaryLabel={primaryLabel}
        busy={waiting && slowOpen}
        onPrimary={handlePrimary}
        onSkip={() => void skip()}
      />
    </div>
  );
}
