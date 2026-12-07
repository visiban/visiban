import { forwardRef, useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import OverflowMenu, { type OverflowItem } from "../Layout/OverflowMenu";
import { formatShortcut } from "../../utils/platform";

/** sessionStorage key: the first-collapse hint shows once per browser session, never saved to the account (#2927). */
export const CHROME_HINT_SEEN_KEY = "visiban:board-chrome-hint-seen";
export const CHROME_HINT_TEXT = "Tabs and board actions moved here";

type TabName = "board" | "summary" | "analytics" | "lens";

/** Live dot and line copy per socket state, the same tokens as `ConnectionStatus`. */
const LIVE: Record<string, { dot: string; text: string }> = {
  connected: { dot: "bg-success-emphasis", text: "Live: connected" },
  connecting: { dot: "bg-warning-emphasis", text: "Live: connecting" },
  reconnecting: { dot: "bg-warning-emphasis", text: "Live: reconnecting" },
  failed: { dot: "bg-danger-emphasis", text: "Live: offline" },
};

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
  view: TabName | "history";
  showLens: boolean;
  socketStatus: string;
  canExport: boolean;
  isAdmin: boolean;
  onView: (v: TabName | "history") => void;
  onActivity: () => void;
  onExport: () => void;
  onSettings: () => void;
  onShortcuts: () => void;
  onShowTabs: () => void;
  /** Controlled open state, so BoardView can freeze the collapse while the menu is open. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * #2927 — `● Board ▾`, drawn in tier 2's reserved end slot while the tabs row is collapsed. It holds everything the
 * hidden row held: the tabs, the board-wide actions and a way to bring the row back.
 */
export default function BoardChromeMenu(props: BoardChromeMenuProps) {
  const { view, showLens, socketStatus, canExport, isAdmin, onView, open, onOpenChange } = props;
  const hintId = useId();
  const liveId = useId();
  // Read once on mount: this component mounts on each collapse, so the first mount of the session shows it.
  const [hint, setHint] = useState(() => !readHintSeen());
  useEffect(() => {
    if (hint) writeHintSeen();
  }, [hint]);
  useEffect(() => {
    if (open) setHint(false);
  }, [open]);

  const live = LIVE[socketStatus] ?? LIVE.connecting;
  const tab = (id: TabName, label: string, key: string): OverflowItem => ({
    id: `tab-${id}`, label, shortcut: key, checked: view === id, onSelect: () => onView(id),
  });
  const items: OverflowItem[] = [
    tab("board", "Board", "B"),
    ...(showLens ? [tab("lens", "Lens", "L")] : []),
    tab("summary", "Summary", "S"),
    tab("analytics", "Analytics", "A"),
    { id: "activity", label: "Activity", shortcut: formatShortcut({ mod: true, key: "\\" }), separatorBefore: true, onSelect: props.onActivity },
    ...(canExport ? [{ id: "export", label: "Export", onSelect: props.onExport }] : []),
    ...(isAdmin ? [{ id: "settings", label: "Settings", onSelect: props.onSettings }] : []),
    { id: "full-history", label: "Full history", shortcut: "H", onSelect: () => onView("history") },
    { id: "shortcuts", label: "Keyboard shortcuts", shortcut: "?", onSelect: props.onShortcuts },
    { id: "show-tabs", label: "Show board tabs", separatorBefore: true, onSelect: props.onShowTabs },
  ];

  return (
    <div className="relative" data-testid="board-chrome-menu">
      <OverflowMenu
        items={items}
        ariaLabel="Board"
        triggerAriaLabel="Board menu"
        triggerTitle="Board tabs and actions"
        triggerTestId="board-chrome-menu-trigger"
        // The live state is the trigger's description, never its name, so the name stays "Board menu" in every state.
        triggerDescribedBy={hint ? `${liveId} ${hintId}` : liveId}
        externalOpen={open}
        onExternalOpenChange={onOpenChange}
        footer={
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className={`w-1.5 h-1.5 rounded-full ${live.dot}`} />
            {live.text}
          </span>
        }
        triggerClassName={`inline-flex items-center gap-1.5 h-9 px-3 rounded border border-line-strong text-sm text-fg hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-emphasis ${hint ? "ring-[3px] ring-primary-emphasis" : ""}`}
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
      {hint && (
        <div
          id={hintId}
          role="note"
          data-testid="board-chrome-hint"
          className="absolute right-0 top-full mt-2 z-30 whitespace-nowrap rounded bg-sunken text-fg text-xs px-2 py-1 shadow-lg pointer-events-none"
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
 * #2927 — tier 1's 150ms height animation (the `FilterBarReveal` grid-rows pattern), kept mounted so the Activity
 * button and the `⋯` menu keep their refs. While collapsed the row is `inert` and `aria-hidden`: focus can never
 * land on a hidden control. It is clipped while collapsed or moving, never at rest, so a focus ring is never cut.
 */
export const BoardTabsRowReveal = forwardRef<HTMLDivElement, { collapsed: boolean; children: ReactNode }>(
  function BoardTabsRowReveal({ collapsed, children }, ref) {
    const [moving, setMoving] = useState(false);
    const first = useRef(true);
    useEffect(() => {
      if (first.current) { first.current = false; return; }
      setMoving(true);
      const t = window.setTimeout(() => setMoving(false), REVEAL_SETTLE_MS);
      return () => window.clearTimeout(t);
    }, [collapsed]);
    return (
      <div
        ref={ref}
        data-testid="board-tabs-row"
        data-collapsed={collapsed || undefined}
        aria-hidden={collapsed || undefined}
        inert={collapsed}
        className={`grid grid-cols-[minmax(0,1fr)] transition-[grid-template-rows] duration-150 motion-reduce:transition-none ${collapsed ? "grid-rows-[0fr]" : "grid-rows-[1fr]"}`}
      >
        <div className={`min-w-0 ${collapsed || moving ? "min-h-0 overflow-clip" : ""}`}>{children}</div>
      </div>
    );
  },
);
