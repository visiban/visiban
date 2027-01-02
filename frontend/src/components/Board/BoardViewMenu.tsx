import { useEffect, useId, useRef, useState } from "react";
import { SECTION_LABEL as SHARED_SECTION_LABEL } from "../shared/sectionLabel";
import { createPortal } from "react-dom";
import { useDropdownEscape } from "../../hooks/useDropdownEscape";
import { POPOVER_VIEWPORT_MARGIN, visibleMaxHeight } from "../../hooks/useAnchoredPlacement";
import { formatShortcut } from "../../utils/platform";
import ActiveMark from "../Common/ActiveMark";
import Tooltip from "../Common/Tooltip";
import { segmentPadding } from "../Common/segmentPadding";
import { MENU_ITEM_FOCUS_RING } from "../Common/menuItemFocusRing";
import { useLiveAnnouncer, columnStateMessage } from "../../hooks/useLiveAnnouncer";
import type { CardDensity } from "../../types";
import { childBoardPhrase, childrenDefinition, laneWayInLine, viewTriggerTooltip, type BoardShowMode, type ChildBoardHint } from "../../utils/childrenMode";
import { isCompensatingScroll } from "../../utils/compensatingScroll";
import { refocusOpener } from "../../utils/refocusOpener";
import { SHOW_AS_LABEL } from "./movedHereText";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import PhoneSheetHeader, { PHONE_SHEET_PANEL, PHONE_SHEET_SCRIM } from "../shared/PhoneSheetHeader";
import { useSingleKeyShortcuts } from "../../utils/singleKeyShortcuts";
import SingleKeyHint from "../Common/SingleKeyHint";

/** What each view shows, under Show as. Children's names its boards, so it is built where it is drawn. */
const SHOW_AS_DEFINITION: Record<Exclude<BoardShowMode, "children">, string> = {
  cards: "This board's own cards.",
  matrix: "Every card against every check, as a grid.",
  relations: "Which cards block or relate to each other.",
};
/** The 2×2 Show as grid's lines, by cell in reading order. */
const GRID_DIVIDER = ["", "border-l border-line-strong", "border-t border-line-strong", "border-l border-t border-line-strong"];

interface Props {
  /** Icon shown before the "View" label. */
  icon?: React.ReactNode;
  /** The Preset picker (a SingleSelectDropdown; the caller owns its apply/undo wiring). */
  /**
   * #3174 — View › Show column rules, the person's own switch (`User.show_column_rules`). The first item, so
   * View, Enter, Space toggles it and Escape closes. Omitted for board admins, who always see the rules, and in Children and Matrix view (#3534).
   * `locked`: the board's "Always show column rules" lock is on, so the switch shows on and cannot change.
   */
  columnRules?: { checked: boolean; locked: boolean; onChange: (show: boolean) => void };
  presetPicker: React.ReactNode;
  /** #1358 — the "Needs attention" strip switch. Passed only where the strip can show: the Board tab in Cards mode. */
  attention?: { checked: boolean; onChange: (show: boolean) => void };
  // Card density
  density: CardDensity;
  onDensityChange: (d: CardDensity) => void;
  // Card layout
  cardLayout: "compact" | "expanded";
  onCardLayoutChange: (l: "compact" | "expanded") => void;
  /** The Overlay picker (a SingleSelectDropdown). */
  overlayPicker: React.ReactNode;
  // Columns. Collapse all / Expand all for lanes moved to the Lanes menu (#3124), its one home.
  allColumnsCollapsed: boolean;
  allColumnsExpanded: boolean;
  /** Total column count, for the "Hid all N columns" announcement (#2338). */
  columnCount?: number;
  onCollapseColumns: () => void;
  onExpandColumns: () => void;
  // Archived cards
  showArchived: boolean;
  onToggleArchived: () => void;
  /**
   * "Show sub-columns" (#2278). Rendered only when the board has a gated stage
   * (omit the handler otherwise): on, a split stage takes one column's width
   * per sub-column; off, normal width with a progress bar per card.
   */
  showSubColumns?: boolean;
  onShowSubColumnsChange?: (show: boolean) => void;
  /**
   * #2388 — names of the custom fields pinned to the card face, for the footer line
   * "On the card: <fields> Change". Omit `onChangeCardFields` (viewers who cannot
   * edit the board's fields) and the line shows without the action.
   */
  cardFieldNames?: string[];
  onChangeCardFields?: () => void;
  /**
   * #3126 — below 600px View is its own labeled button (no icon, the child-board badge kept) and the panel is a bottom
   * sheet: grab handle, "View" title, Close, 44px rows, no shortcut hints. Supersedes the Filters handoff on the board.
   */
  phone?: boolean;
  /** #3127: the one-time "Moved here" note, drawn attached under the trigger. Opening the menu counts as seen (`onOpened`). */
  movedHereNote?: React.ReactNode;
  onOpened?: () => void;
  /**
   * Children mode's options (#2370): Lanes, Show done cards, Blocked only, Planned. Passed only while Children is
   * shown, and drawn first, so they live in the View menu (and, on phones, behind Filters through the handoff).
   */
  childrenOptions?: React.ReactNode;
  /**
   * View › Show as (#3125), the first section: Cards / Children / Matrix / Relations. Passed only where the board offers more
   * than one mode, on the Board tab.
   */
  showAs?: {
    modes: BoardShowMode[]; current: BoardShowMode; onChange: (mode: BoardShowMode) => void;
    /** #3495: the active filters each view will not apply, in their short names. */
    ignored?: Partial<Record<BoardShowMode, string[]>>;
  };
  /** The view shown has no options of its own (Relations, #1387): nothing follows Show as. */
  showAsOnly?: boolean;
  /** The child-board hint on the trigger (#3125); `null` or absent on a board with no child boards. */
  childBoards?: ChildBoardHint | null;
  /** Give-way step 2 (#3123): the hint shortens to the badge (glyph and count). Phones always show the badge. */
  childBoardsBadge?: boolean;
  /** A lane's in-progress count to quote under Show as ("Children 12 in progress"); null quotes no number. */
  laneExampleCount?: number | null;
}


/** The child-board glyph: a board with a smaller board under it. Decorative; the trigger's name carries the count. */
function ChildBoardGlyph() {
  return (
    <svg aria-hidden="true" data-testid="child-board-glyph" className="w-3 h-3 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
      <rect x="1.75" y="1.75" width="8.5" height="6.5" rx="1" />
      <path d="M6 8.25v3.5a1 1 0 0 0 1 1h6.25a1 1 0 0 0 1-1v-4a1 1 0 0 0-1-1h-3" />
    </svg>
  );
}

const PANEL_WIDTH = 320

const DENSITIES: { value: CardDensity; label: string }[] = [
  { value: "comfortable", label: "Comfortable" },
  { value: "standard", label: "Standard" },
  { value: "dense", label: "Dense" },
];

const SECTION_LABEL = `block mb-1 ${SHARED_SECTION_LABEL}`;
// #3099: "Dense" and "Compact" read as synonyms, so each group says what it changes.
const SECTION_HINT = "mt-1 text-xs text-fg-secondary";
const BUTTON_CLASS = `flex-1 text-sm text-fg border border-line-strong rounded px-2 py-1.5 hover:bg-surface-hover transition disabled:opacity-40 disabled:cursor-not-allowed ${MENU_ITEM_FOCUS_RING}`;

/**
 * The board toolbar's View button and panel (#2269): Preset, card density,
 * card layout, overlay, and the collapse/expand actions that used to be
 * separate toolbar controls. Everything is a native control, so Tab, arrows
 * and Space work with no custom key handling; Escape closes and returns focus
 * to the trigger. The panel is portaled so the toolbar never clips it, and it
 * closes on resize or an outside scroll like the other anchored menus.
 */
export default function BoardViewMenu(props: Props) {
  const singleKeys = useSingleKeyShortcuts();
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<{ top: number; right: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  // Where focus returns on close: the View button, or the Filter button on phones (#2340).
  const returnFocusRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  // The panel stays open after Hide all / Show all, so say what happened (#2323);
  // same wording as the Lanes menu (laneStateMessage). Rendered outside the panel so it survives closing.
  const { message: laneAnnouncement, announce } = useLiveAnnouncer();
  const hideColumns = () => { announce(columnStateMessage(true, props.columnCount)); props.onCollapseColumns(); };
  const showColumns = () => { announce(columnStateMessage(false, props.columnCount)); props.onExpandColumns(); };
  const id = useId();
  const panelId = `${id}-panel`;

  const onOpenedRef = useRef(props.onOpened);
  onOpenedRef.current = props.onOpened;
  useEffect(() => { if (open) onOpenedRef.current?.(); }, [open]);

  const close = () => {
    setOpen(false);
    setAnchor(null);
  };
  // Popover tier 25; the pickers inside pass escapePriority={26} so Escape closes
  // an open picker menu first.
  useDropdownEscape(open, close, returnFocusRef, 25);
  // #3126: a phone sheet dims the page, so it is modal: Tab stays inside, and focus goes back to the trigger.
  const phone = props.phone === true;
  // Phone copy: no M or Y hint and no aria-keyshortcuts (no keyboard), and a phone layout hint (#3331).
  const phoneCopy = phone;
  useFocusTrap(panelRef, open && phone, () => returnFocusRef.current);

  useEffect(() => {
    // The phone sheet closes from its scrim, Close and Escape; a scroll inside the page under it must not close it.
    if (!open || phone) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (panelRef.current?.contains(t) || triggerRef.current?.contains(t)) return;
      // A picker inside the panel portals its own menu to <body>; that is still "inside".
      if (t instanceof Element && t.closest('[role="menu"]')) return;
      close();
    };
    const onResize = () => { refocusOpener(panelRef.current, returnFocusRef.current); close(); };
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && panelRef.current?.contains(e.target)) return;
      if (e.target instanceof Element && e.target.closest('[role="menu"]')) return;
      // A board scrollTop compensation while the tabs row folds moves nothing on screen (#3122).
      if (isCompensatingScroll(e.target)) return;
      refocusOpener(panelRef.current, returnFocusRef.current);
      close();
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open, phone]);

  const FOCUSABLE = 'button:not([disabled]),select:not([disabled]),input:not([disabled]),[tabindex]:not([tabindex="-1"])'
  const focusablesInPanel = () => Array.from(panelRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])

  // The panel is portaled to <body>, so move focus into it on open; otherwise
  // Tab from the View button would skip it entirely (keyboard parity, #2269).
  useEffect(() => {
    if (open && (anchor || phone)) focusablesInPanel()[0]?.focus()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- focus once per open, not per render
  }, [open, anchor !== null || phone])

  // A button that disables itself on press (Collapse all) would drop focus to <body>;
  // hand it to the enabled sibling of the pair instead.
  const hideRef = useRef<HTMLButtonElement>(null)
  const showRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    ;[[hideRef, showRef], [showRef, hideRef]].forEach(([from, to]) => {
      const active = document.activeElement
      if ((active === document.body || active === from.current) && from.current?.disabled && !to.current?.disabled && lastFocusRef.current === from.current) to.current?.focus()
    })
  })
  const lastFocusRef = useRef<Element | null>(null)

  // Tab off either end of the panel closes it and hands focus back to the trigger,
  // so the order stays trigger -> panel -> next toolbar control.
  const onPanelKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (phone || e.key !== "Tab") return
    const items = focusablesInPanel()
    const edge = e.shiftKey ? items[0] : items[items.length - 1]
    if (items.length > 0 && document.activeElement !== edge) return
    close()
    returnFocusRef.current?.focus()
    if (e.shiftKey) e.preventDefault()
  }
  const onTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (open && e.key === "Tab" && !e.shiftKey) {
      e.preventDefault()
      focusablesInPanel()[0]?.focus()
    }
  }

  const openAt = (el: HTMLButtonElement | null) => {
    returnFocusRef.current = el;
    const rect = phone ? undefined : el?.getBoundingClientRect();
    if (rect) setAnchor({ top: rect.bottom + 4, right: Math.max(POPOVER_VIEWPORT_MARGIN, Math.min(window.innerWidth - rect.right, window.innerWidth - PANEL_WIDTH - POPOVER_VIEWPORT_MARGIN)) });
    setOpen(true);
  };
  const toggle = () => {
    if (open) return close();
    openAt(triggerRef.current);
  };

  const { density, onDensityChange, cardLayout, onCardLayoutChange } = props;
  const cardFieldNames = props.cardFieldNames ?? [];

  // `flex-auto`, not `flex-1`: the three densities do not fit equal thirds with the check, so
  // widths follow the labels, and the padding swap keeps them still on toggle (#2877).
  const segment = (label: string, active: boolean, onClick: () => void, first: boolean, describedBy?: string, divider = "border-l border-line-strong") => (
    <button
      key={label}
      type="button"
      aria-pressed={active}
      aria-describedby={describedBy}
      onClick={onClick}
      className={`flex-auto min-w-0 inline-flex items-center justify-center gap-1 text-sm ${segmentPadding(active, "px-2")} py-1.5 transition ${first ? "" : divider} ${
        active ? "bg-primary text-on-primary font-medium" : "text-fg-secondary hover:text-fg hover:bg-surface-hover"
      } focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis`}
    >
      {active && <ActiveMark active />}
      {label}
    </button>
  );

  const panel = open && (anchor || phone) ? (
    <>
    {phone && <div aria-hidden="true" data-testid="view-menu-scrim" className={PHONE_SHEET_SCRIM} onClick={() => { close(); returnFocusRef.current?.focus(); }} />}
    <div
      ref={panelRef}
      id={panelId}
      role="dialog"
      aria-label={phone ? undefined : "View options"}
      aria-labelledby={phone ? `${panelId}-title` : undefined}
      aria-modal={phone || undefined}
      data-testid="view-menu-panel"
      data-variant={phone ? "sheet" : "popover"}
      data-shortcut-scope="popover"
      onKeyDown={onPanelKeyDown}
      onFocusCapture={(e) => { lastFocusRef.current = e.target }}
      style={phone || !anchor ? undefined : { position: "fixed", top: anchor.top, right: anchor.right, width: PANEL_WIDTH, maxWidth: `calc(100vw - ${2 * POPOVER_VIEWPORT_MARGIN}px)`, maxHeight: visibleMaxHeight(2 * POPOVER_VIEWPORT_MARGIN) }}
      className={phone
        ? `${PHONE_SHEET_PANEL} space-y-3 text-sm [&_button]:min-h-11 [&_label]:min-h-11`
        : "z-50 bg-surface border border-line-strong rounded-lg shadow-lg p-3 space-y-3 overflow-y-auto max-[599px]:[&_button]:min-h-11"}
    >
      {phone
        ? <PhoneSheetHeader titleId={`${panelId}-title`} title="View" onClose={() => { close(); returnFocusRef.current?.focus(); }} />
        : <h2 className="text-sm font-semibold text-fg">View</h2>}

      {props.columnRules && (
        <div data-testid="view-menu-column-rules">
          <label className={`flex items-center justify-between gap-2 text-sm text-fg max-[599px]:min-h-11 ${props.columnRules.locked ? "" : "cursor-pointer"}`}>
            Show column rules
            {/* aria-disabled, not disabled, when the board's lock decides: the box stays in the tab order so a
                keyboard user reaches it and hears the hint saying why it cannot change. */}
            <input
              type="checkbox"
              checked={props.columnRules.locked || props.columnRules.checked}
              aria-disabled={props.columnRules.locked || undefined}
              aria-describedby={`${panelId}-rules-hint`}
              onChange={(e) => { if (!props.columnRules?.locked) props.columnRules?.onChange(e.target.checked); }}
              data-testid="view-menu-show-column-rules"
              className="h-4 w-4 rounded accent-primary focus:outline-none focus:ring-2 focus:ring-primary-emphasis aria-disabled:opacity-60 aria-disabled:cursor-not-allowed"
            />
          </label>
          <p id={`${panelId}-rules-hint`} className="text-xs text-fg-secondary">
            {props.columnRules.locked ? "This board always shows column rules." : "Stale thresholds and entry requirements on every column header."}
          </p>
        </div>
      )}

      {props.showAs && (
        // #3125: Show as leads View. The group is named by its visible label; M is a desktop shortcut only.
        <div role="group" aria-label="Show as" aria-keyshortcuts={phoneCopy || !singleKeys ? undefined : "M"} data-testid="show-mode">
          <span className={SECTION_LABEL}>Show as{!phoneCopy && <SingleKeyHint aria-hidden="true" className="ml-1 text-fg-secondary">M</SingleKeyHint>}</span>
          {/* #1387: four labels do not fit one row at 320px, so four options take a 2×2 grid; two or three keep the row. */}
          <div className={props.showAs.modes.length > 3
            ? "grid grid-cols-2 border border-line-strong rounded overflow-hidden [@media(pointer:coarse)]:[&_button]:min-h-11"
            : "flex border border-line-strong rounded overflow-hidden"}>
            {props.showAs.modes.map((m, i) => segment(
              SHOW_AS_LABEL[m], props.showAs!.current === m, () => props.showAs!.onChange(m), i === 0,
              props.showAs!.ignored?.[m]?.length ? `${panelId}-ignored-${m}` : undefined,
              props.showAs!.modes.length > 3 ? GRID_DIVIDER[i] : undefined,
            ))}
          </div>
          <dl data-testid="show-as-definitions" className="mt-1 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-xs">
            {props.showAs.modes.map((m) => (
              <div key={m} className="contents">
                <dt className="font-semibold text-fg-secondary">{SHOW_AS_LABEL[m]}</dt>
                <dd className="m-0 min-w-0 text-fg-secondary">
                  {m === "children" ? childrenDefinition(props.childBoards ?? null) : SHOW_AS_DEFINITION[m]}
                  {!!props.showAs!.ignored?.[m]?.length && (
                    <span id={`${panelId}-ignored-${m}`} data-testid={`show-as-ignored-${m}`} className="block text-fg break-words">Won't apply: {props.showAs!.ignored[m]!.join(", ")}.</span>
                  )}
                </dd>
              </div>
            ))}
          </dl>
          {props.showAs.modes.includes("children") && <p className={SECTION_HINT}>{laneWayInLine(props.laneExampleCount ?? null)}</p>}
        </div>
      )}

      {/* Children mode: only the options it honors; the Cards-only controls are absent (#2370). */}
      {props.showAsOnly ? null : props.childrenOptions ?? (<>

      <div>
        <span className={SECTION_LABEL}>Preset</span>
        {props.presetPicker}
      </div>

      <div role="group" aria-label="Card density" aria-describedby={`${id}-density-hint`}>
        <span className={SECTION_LABEL}>Card density</span>
        <div className="flex border border-line-strong rounded overflow-hidden">
          {DENSITIES.map((d, i) => segment(d.label, density === d.value, () => onDensityChange(d.value), i === 0))}
        </div>
        {/* #3317: in Compact, density sets the row height and the minimum card width (so how many sit across). On a phone
            (#3331) Compact is one card across in 46px rows, so density barely changes it and the usual hint applies. */}
        <p id={`${id}-density-hint`} className={SECTION_HINT}>
          {cardLayout === "compact" && !phoneCopy ? "Row height and width of each one-line card." : "How much each card shows."}
        </p>
      </div>

      <div role="group" aria-label="Card layout" aria-describedby={`${id}-layout-hint`}>
        <span className={SECTION_LABEL}>Card layout <kbd className="ml-1 text-fg-secondary">{formatShortcut({ mod: true, shift: true, key: "L" })}</kbd></span>
        <div className="flex border border-line-strong rounded overflow-hidden">
          {segment("Expanded", cardLayout === "expanded", () => onCardLayoutChange("expanded"), true)}
          {segment("Compact", cardLayout === "compact", () => onCardLayoutChange("compact"), false)}
        </div>
        <p id={`${id}-layout-hint`} className={SECTION_HINT}>
          {phoneCopy ? "Compact: one-line cards, one across." : "Expanded: the full card, one per row. Compact: one-line cards, as many across as the column fits."}
        </p>
      </div>

      <div>
        <span className={SECTION_LABEL}>Overlay</span>
        {props.overlayPicker}
      </div>

      {props.attention && (
        <div>
          <label className="flex items-center justify-between gap-2 cursor-pointer text-sm text-fg max-[599px]:min-h-11">
            Show what needs attention
            <input
              type="checkbox"
              checked={props.attention.checked}
              aria-describedby={`${panelId}-attention-hint`}
              onChange={(e) => props.attention?.onChange(e.target.checked)}
              data-testid="view-menu-attention"
              className="h-4 w-4 rounded accent-primary focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
            />
          </label>
          <p id={`${panelId}-attention-hint`} className={SECTION_HINT}>A line under the toolbar. Only you see it.</p>
        </div>
      )}

      <div role="group" aria-label="Columns">
        <span className={SECTION_LABEL}>Columns <SingleKeyHint className="ml-1 text-fg-secondary">E</SingleKeyHint></span>
        <div className="flex gap-2">
          <button type="button" ref={hideRef} className={BUTTON_CLASS} disabled={props.allColumnsCollapsed} onClick={hideColumns}>Hide all</button>
          <button type="button" ref={showRef} className={BUTTON_CLASS} disabled={props.allColumnsExpanded} onClick={showColumns}>Show all</button>
        </div>
      </div>

      {props.onShowSubColumnsChange && (
        // A checkbox, as the reference menu draws it (#2388). The whole row is the target
        // (44px on phone): the label forwards its click to the box.
        <label className="flex items-center justify-between gap-2 cursor-pointer text-sm text-fg max-[599px]:min-h-11">
          Show sub-columns
          <input
            type="checkbox"
            checked={props.showSubColumns !== false}
            onChange={(e) => props.onShowSubColumnsChange?.(e.target.checked)}
            data-testid="view-menu-sub-columns"
            className="h-4 w-4 rounded accent-primary focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          />
        </label>
      )}

      {/* Canvas order (#3125): Show archived before the On the card line. */}
      <div className="border-t border-line pt-2">
        <button
          type="button"
          aria-pressed={props.showArchived}
          aria-keyshortcuts={phoneCopy || !singleKeys ? undefined : "Y"}
          onClick={props.onToggleArchived}
          className={`w-full flex items-center gap-2 text-sm text-fg-secondary hover:text-fg hover:bg-surface-hover rounded px-1 py-1.5 ${MENU_ITEM_FOCUS_RING}`}
        >
          <ActiveMark active={props.showArchived} />
          <span className="flex-1 text-left">{props.showArchived ? "Hide archived cards" : "Show archived cards"}</span>
          <SingleKeyHint aria-hidden="true" className="text-xs text-fg-secondary">Y</SingleKeyHint>
        </button>
      </div>
      <div className="flex items-start justify-between gap-2 border-t border-line pt-2">
        <p className="min-w-0 text-xs text-fg-secondary break-words" data-testid="view-menu-card-fields">
          On the card:{" "}
          <span className="text-fg">{cardFieldNames.length > 0 ? cardFieldNames.join(", ") : "No pinned fields"}</span>
        </p>
        {props.onChangeCardFields && (
          <button
            type="button"
            onClick={() => { close(); props.onChangeCardFields?.(); }}
            className="shrink-0 inline-flex items-center px-1 text-xs text-info underline hover:no-underline rounded max-[599px]:min-w-11 max-[599px]:justify-center focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          >
            Change
          </button>
        )}
      </div>

      </>)}
    </div>
    </>
  ) : null;

  const hint = props.childBoards ?? null;
  return (
    <>
      {/* #3127: the wrapper is always there, so the trigger is not remounted (and does not lose focus) when the note goes. */}
      <span className={`relative ${phone ? "flex flex-auto" : "inline-flex shrink-0"}`}>
      {/* #3041: the label is sr-only on phones, so the shared Tooltip names the icon (focus and hover); no native title. */}
      <Tooltip content={viewTriggerTooltip(hint, singleKeys)} disabled={open}>
      <button
        ref={triggerRef}
        type="button"
        onClick={toggle}
        onKeyDown={onTriggerKeyDown}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        // #3252: no aria-label. The name is the button's content, so it always contains the visible label (WCAG 2.5.3):
        // "View · Children on 4 boards" in the full form, "View 4 boards with children" in the badge form (sr-only words after the count).
        data-testid="view-menu-trigger"
        data-focus-key="view"
        className={`${phone ? "flex-auto h-11 px-2 " : `h-9 px-3 max-[599px]:h-11 max-[599px]:min-w-11 max-[599px]:px-0 `}inline-flex items-center justify-center gap-1.5 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 text-sm rounded border transition shrink-0 focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${
          open ? "text-info-on-tint bg-info/10 border-info/40" : "text-fg border-line-strong hover:bg-surface-hover"
        }`}
      >
        {/* #3126: on phones a labeled button with no icon; before, icon-only (#2333). */}
        {!phone && props.icon}
        <span className={phone ? undefined : "max-[599px]:sr-only"}>View</span>
        {hint && (
          // Full form "View · Children on 4 boards"; at give-way step 2 and on phones, the badge (a count, not a state, so
          // never the active-filter tint).
          <>
            <span data-testid="view-child-boards-hint" className={`${props.childBoardsBadge ? "hidden" : "max-[599px]:hidden"} whitespace-nowrap text-fg-secondary`}>· {childBoardPhrase(hint)}</span>
            <span data-testid="view-child-boards-badge" className={`${props.childBoardsBadge ? "inline-flex" : "hidden max-[599px]:inline-flex"} items-center gap-0.5 rounded px-1 bg-surface-hover text-fg text-xs`}>
              <ChildBoardGlyph />
              {hint.count != null && hint.count}
              <span className="sr-only">{hint.count == null ? "Children on other boards" : ` ${hint.count === 1 ? "board with children" : "boards with children"}`}</span>
            </span>
          </>
        )}
        {!phone && <svg className="w-3 h-3 max-[599px]:hidden" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M4 6l4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>}
      </button>
      </Tooltip>
      {!open && props.movedHereNote}
      </span>
      <span className="sr-only" role="status" aria-live="polite" aria-atomic="true" data-testid="view-menu-lanes-status">{laneAnnouncement}</span>
      {panel && createPortal(panel, document.body)}
    </>
  );
}
