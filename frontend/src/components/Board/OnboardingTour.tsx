import { useState, useEffect, useLayoutEffect, useCallback, useRef, useMemo } from "react";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { useIsPhoneViewport } from "../../hooks/useIsPhoneViewport";
import { PHONE_LANDSCAPE_QUERY } from "../../hooks/usePhoneLandscape";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { completeTour } from "../../api/auth";
import { markOnboardingTourRunning } from "../../utils/onboardingTourRunning";
import { readSafeAreaInsets } from "../../utils/safeAreaInsets";
import { buildTourSteps, placeTooltip, CARD_SELECTOR, COMPOSER_SELECTOR, COMPOSER_WAIT_MS, CUTOUT_PADDING, SLOW_OPEN_MS, type TourBoardMode, type TourStep } from "./onboardingTourSteps";
import { useSingleKeyShortcuts } from "../../utils/singleKeyShortcuts";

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
  if (step.selector === CARD_SELECTOR) return cardTarget();
  const el = visibleTarget(step.selector);
  // #3561: on a phone in landscape the comment box ends the scrolling body instead of sticking to its foot, so bring
  // it on screen before it is measured. Only there: elsewhere the box is pinned. jsdom has no scrollIntoView.
  if (el && step.selector === COMPOSER_SELECTOR && window.matchMedia?.(PHONE_LANDSCAPE_QUERY).matches && typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "nearest" });
  return el;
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
  let cap: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.allSettled(animations.map((a) => a.finished)),
      new Promise((resolve) => { cap = setTimeout(resolve, 400); }),
    ]);
  } finally {
    clearTimeout(cap);
  }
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
  /** A board admin: the Column menu step says what the admin menu does (#975). */
  canManageColumns?: boolean;
  /** How the board is shown: Children and Matrix mode leave out the steps they draw no target for (#975). */
  mode?: TourBoardMode;
  /** The board draws a cell to add a card to (`hasEmptyAddableCell`); false leaves the Add a card step out (#975). */
  hasAddTarget?: boolean;
  /** An example card is on the board: leaves the Open a card and Add a comment steps out (#970). */
  hasExampleCards?: boolean;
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

  const pos = placeTooltip(targetRect, height ?? 180, { width: window.innerWidth, height: window.innerHeight }, sheet, readSafeAreaInsets());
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
      className="absolute bg-surface border border-line rounded-lg shadow-xl p-4 z-50 overflow-y-auto max-h-[calc(100dvh-32px-env(safe-area-inset-top)-env(safe-area-inset-bottom))]"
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

function TourOverlay({ onComplete, canComment = false, canMoveCards = false, hasOpenCard = false, onOpenTourCard, onCloseTourCard, canManageColumns = false, mode = "cards", hasAddTarget = true, hasExampleCards = false }: Props) {
  const singleKeys = useSingleKeyShortcuts();
  // #3253: the board scope (below 600px), the width at which BoardView draws the phone board, so the steps describe
  // the board on screen (at 600-639px that is the desktop grid: Swimlanes step, drag, column header menus).
  const phone = useIsPhoneViewport("board");
  // Built once: the step list (and so "Step N of M") does not change under the user mid-tour.
  const [steps] = useState(() => buildTourSteps({
    canComment: canComment && onOpenTourCard !== undefined,
    canMoveCards,
    canManageColumns,
    mode,
    hasAddTarget,
    hasExampleCards,
    phone,
    singleKeys,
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

/**
 * #3676: a first visit that lands on a card (a link, or one opened before the tour started) waits until it is closed,
 * so the tour never covers it or describes the toolbar behind it. Held back, the tour is not mounted: nothing marks it
 * as seen, Escape stays the card's, and first-meet tips are not held. Once started it stays, whatever opens over it.
 */
export default function OnboardingTour({ waitForCard = false, ...props }: Props & { waitForCard?: boolean }) {
  const [started, setStarted] = useState(!waitForCard);
  if (!started && !waitForCard) setStarted(true);
  return started ? <TourOverlay {...props} /> : null;
}
