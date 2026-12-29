import { forwardRef, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import OverflowMenu, { type OverflowItem } from "../Layout/OverflowMenu";
import { formatShortcut } from "../../utils/platform";
import { useSingleKeyShortcuts } from "../../utils/singleKeyShortcuts";

/** sessionStorage key: the first-collapse hint shows once per browser session, never saved to the account (#2927). */
export const CHROME_HINT_SEEN_KEY = "visiban:board-chrome-hint-seen";
export const CHROME_HINT_TEXT = "Board tabs moved here";

type TabName = "board" | "summary" | "analytics" | "lens";

/**
 * The Live dot and line. `● Board ▾` is only ever drawn while the socket is connected and fresh: BoardView forces the
 * tabs row open for every other state (connecting, reconnecting, offline, stale), so there is no second color to
 * tell apart and the dot never carries meaning by color alone (WCAG 1.4.1). The words are in the menu footer and
 * in the trigger's description.
 */
const LIVE = { dot: "bg-success-emphasis", text: "Live: connected" };

function readHintSeen(): boolean {
  try {
    return window.sessionStorage.getItem(CHROME_HINT_SEEN_KEY) === "true";
  } catch {
    return true; // Storage blocked: never nag on every collapse.
  }
}

function writeHintSeen() {
  try {
    window.sessionStorage.setItem(CHROME_HINT_SEEN_KEY, "true");
  } catch {
    // Private mode or blocked storage: the hint simply shows again next session.
  }
}

export interface BoardChromeMenuProps {
  /** #3127: hold the "Board tabs moved here" hint (unseen) while the onboarding tour or a first-meet message is up. */
  holdHint?: boolean;
  view: TabName | "history";
  showLens: boolean;
  canExport: boolean;
  isAdmin: boolean;
  onView: (v: TabName | "history") => void;
  /**
   * #3122: the board-wide actions. Omitted, as BoardView does once they live in the board header row (which never
   * collapses), the menu holds only the tabs and "Show board tabs" (#3123). Passed: the pre-#3122 items.
   */
  onActivity?: () => void;
  onExport?: () => void;
  onSettings?: () => void;
  onShortcuts?: () => void;
  onShowTabs: () => void;
  /** Controlled open state, so BoardView can freeze the collapse while the menu is open. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Called when this menu unmounts while focus is on its trigger or inside its open (portaled) panel, so the caller
   * can put focus somewhere real instead of letting it fall to `<body>`. The row expands for reasons with no user
   * action on the menu (a scroll back to the top, a dropped connection), so the unmount itself is the signal.
   */
  onUnmountWithFocus?: () => void;
}

/**
 * #2927, #3123 — `● Board ▾`, drawn in the tabs' own spot at the start of the toolbar row while the tabs are folded.
 * It holds the tabs and Show board tabs; the board-wide actions are in the header's Board actions (#3122).
 */
export default function BoardChromeMenu(props: BoardChromeMenuProps) {
  const singleKeys = useSingleKeyShortcuts();
  const { view, showLens, canExport, isAdmin, onView, open, onOpenChange } = props;
  const hintId = useId();
  const liveId = useId();
  // Read once on mount: this component mounts on each collapse, so the first mount of the session shows it.
  const [hint, setHint] = useState(() => !readHintSeen());
  const rootRef = useRef<HTMLDivElement>(null);
  const onUnmountWithFocusRef = useRef(props.onUnmountWithFocus);
  onUnmountWithFocusRef.current = props.onUnmountWithFocus;
  // A layout-effect cleanup runs before React removes this subtree's DOM, so focus is still where the user left it.
  // The panel is portaled to <body>, outside the root, so it is found through the trigger's aria-controls.
  useLayoutEffect(() => {
    const root = rootRef.current;
    return () => {
      const active = document.activeElement;
      if (!root || !active || active === document.body) return;
      const panelId = root.querySelector('[aria-haspopup="menu"]')?.getAttribute("aria-controls");
      const panel = panelId ? document.getElementById(panelId) : null;
      if (root.contains(active) || panel?.contains(active)) onUnmountWithFocusRef.current?.();
    };
  }, []);
  // #3127: the hint is a first-encounter note like the first-meet messages, so it waits while the tour or a first-meet
  // message is on screen (`holdHint`) and is only marked seen once it has actually shown.
  const hintShown = hint && !props.holdHint;
  useEffect(() => {
    if (hintShown) writeHintSeen();
  }, [hintShown]);
  useEffect(() => {
    if (open) setHint(false);
  }, [open]);

  const live = LIVE;
  const tab = (id: TabName, label: string, key: string): OverflowItem => ({
    id: `tab-${id}`, label, shortcut: singleKeys ? key : undefined, checked: view === id, onSelect: () => onView(id),
  });
  const items: OverflowItem[] = [
    tab("board", "Board", "B"),
    ...(showLens ? [tab("lens", "Lens", "L")] : []),
    tab("summary", "Summary", "S"),
    tab("analytics", "Analytics", "A"),
    ...(props.onActivity ? [{ id: "activity", label: "Activity", shortcut: formatShortcut({ mod: true, key: "\\" }), separatorBefore: true, onSelect: props.onActivity }] : []),
    ...(canExport && props.onExport ? [{ id: "export", label: "Export", onSelect: props.onExport }] : []),
    ...(isAdmin && props.onSettings ? [{ id: "settings", label: "Settings", onSelect: props.onSettings }] : []),
    ...(props.onActivity ? [{ id: "full-history", label: "Full history", shortcut: singleKeys ? "H" : undefined, onSelect: () => onView("history") }] : []),
    ...(props.onShortcuts ? [{ id: "shortcuts", label: "Keyboard shortcuts", shortcut: singleKeys ? "?" : undefined, onSelect: props.onShortcuts }] : []),
    { id: "show-tabs", label: "Show board tabs", separatorBefore: true, onSelect: props.onShowTabs },
  ];

  return (
    <div ref={rootRef} className="relative" data-testid="board-chrome-menu">
      <OverflowMenu
        items={items}
        ariaLabel="Board"
        triggerAriaLabel="Board menu"
        triggerTitle="Board tabs and actions"
        triggerTestId="board-chrome-menu-trigger"
        // The live state is the trigger's description, never its name, so the name stays "Board menu" in every state.
        triggerDescribedBy={hintShown ? `${liveId} ${hintId}` : liveId}
        externalOpen={open}
        onExternalOpenChange={onOpenChange}
        footer={
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className={`w-1.5 h-1.5 rounded-full ${live.dot}`} />
            {live.text}
          </span>
        }
        triggerClassName={`inline-flex items-center gap-1.5 h-9 px-3 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 rounded border border-line-strong text-sm text-fg hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${hint ? "ring-[3px] ring-primary-emphasis" : ""}`}
        triggerIcon={
          <>
            <span aria-hidden="true" data-testid="board-chrome-live-dot" className={`w-2 h-2 rounded-full shrink-0 ${live.dot}`} />
            <span>Board</span>
            <svg aria-hidden="true" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 6l4 4 4-4" />
            </svg>
          </>
        }
      />
      <span id={liveId} className="sr-only">{live.text}</span>
      {hintShown && (
        <div
          id={hintId}
          role="note"
          data-testid="board-chrome-hint"
          className="absolute left-0 top-full mt-2 z-30 whitespace-nowrap rounded bg-sunken text-fg text-xs px-2 py-1 shadow-lg pointer-events-none"
        >
          {CHROME_HINT_TEXT}
        </div>
      )}
    </div>
  );
}

/** The reveal's duration plus a frame: after it the row is at rest and no longer clipped. */
const REVEAL_SETTLE_MS = 170;
/**
 * If the height transition never reports its end (a browser that does not animate `grid-template-rows` fires no
 * `transitionend`), the row is treated as settled after this long, so `onSettled` always comes.
 */
const REVEAL_SETTLE_FALLBACK_MS = 600;

/** True when the element's computed style runs a transition: false under `motion-reduce:transition-none`. */
function hasTransition(el: Element): boolean {
  return getComputedStyle(el).transitionDuration.split(",").some((d) => parseFloat(d) > 0);
}

/**
 * #2927 — tier 1's 150ms height animation (the `FilterBarReveal` grid-rows pattern), kept mounted so the Activity
 * button and the `⋯` menu keep their refs. While collapsed the row is `inert` and `aria-hidden`: focus can never
 * land on a hidden control. It is clipped while collapsed or moving, never at rest, so a focus ring is never cut.
 *
 * `onSettled` fires a frame after the height transition has really ended (`transitionend`, or at once under reduced
 * motion), not after a fixed delay: on a large board the commit that starts the transition can take longer than
 * the transition itself, and the scrollTop compensation keeps scrolling the board until it ends.
 */
export const BoardTabsRowReveal = forwardRef<
  HTMLDivElement,
  { collapsed: boolean; onSettled?: (collapsed: boolean) => void; children: ReactNode }
>(function BoardTabsRowReveal({ collapsed, onSettled, children }, ref) {
  const [moving, setMoving] = useState(false);
  const first = useRef(true);
  const rowRef = useRef<HTMLDivElement | null>(null);
  const onSettledRef = useRef(onSettled);
  onSettledRef.current = onSettled;
  // Stable, so the forwarded callback ref (BoardView's state setter) is not called again on every render.
  const setRow = useCallback((node: HTMLDivElement | null) => {
    rowRef.current = node;
    if (typeof ref === "function") ref(node);
    else if (ref) ref.current = node;
  }, [ref]);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    setMoving(true);
    const t = window.setTimeout(() => setMoving(false), REVEAL_SETTLE_MS);
    const el = rowRef.current;
    let frame = 0;
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(fallback);
      // A frame later: the last compensating scroll is dispatched at the start of the next frame.
      frame = window.requestAnimationFrame(() => onSettledRef.current?.(collapsed));
    };
    const onEnd = (e: TransitionEvent) => {
      if (e.target === el && e.propertyName === "grid-template-rows") settle();
    };
    const fallback = window.setTimeout(settle, REVEAL_SETTLE_FALLBACK_MS);
    // Never `transitioncancel`: reversing a row that is still moving cancels the old transition just as the new one
    // starts, so a cancel means "replaced", not "at rest". A transition that is cancelled outright gets the fallback.
    el?.addEventListener("transitionend", onEnd);
    if (!el || !hasTransition(el)) settle(); // reduced motion: no transition, so no transitionend
    return () => {
      window.clearTimeout(t);
      window.clearTimeout(fallback);
      window.cancelAnimationFrame(frame);
      el?.removeEventListener("transitionend", onEnd);
    };
  }, [collapsed]);
  return (
    <div
      ref={setRow}
      data-testid="board-tabs-row"
      data-collapsed={collapsed || undefined}
      aria-hidden={collapsed || undefined}
      inert={collapsed}
      className={`grid grid-cols-[minmax(0,1fr)] transition-[grid-template-rows] duration-150 motion-reduce:transition-none ${collapsed ? "grid-rows-[0fr]" : "grid-rows-[1fr]"}`}
    >
      <div className={`min-w-0 ${collapsed || moving ? "min-h-0 overflow-clip" : ""}`}>{children}</div>
    </div>
  );
});
