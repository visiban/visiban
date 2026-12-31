import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { POPOVER_VIEWPORT_MARGIN, useAnchoredPlacement, visibleMaxHeight, clampLeftToVisible, getVisibleViewport } from "../../hooks/useAnchoredPlacement";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { useTypeahead, type TypeaheadItem } from "../../hooks/useTypeahead";
import { MENU_ITEM_FOCUS_RING, MENU_ITEM_FOCUS_RING_DANGER } from "../Common/menuItemFocusRing";
import type { BoardFull, Column } from "../../types";
import { forecastChipLabel, forecastFullLabel } from "../../utils/dropForecast";
import type { TrippedLimit } from "../../utils/placementLimits";
import { CARD_MENU_GROUPS, assignChoices, moveChoices, parseMoveChoice, priorityChoices, type CardActionEntry, type CardActionId, type CardChoice } from "../../utils/cardActions";
import { LimitMark } from "../Common/StatusIcons";
import { ChevronDownIcon } from "../Layout/shellIcons";

/**
 * Escape priority of the card context menu (#2059). The 1.3 UI spec proposed
 * 43 (menu) / 44 (submenu); both are taken in the card-panel list (#2036).
 * 59 sits above every board-page surface that can be open beside the menu
 * (dropdowns 25, the card-face quick-edit popover 32) and below the command
 * palette (60). The menu is never open over the card sheet, so nothing in the
 * card-panel tiers (30-44) is open beside it.  One entry serves both levels: an open submenu closes first, the
 * same way the palette backs out of its drill-in levels from its single 60.
 * Recorded in frontend/CLAUDE.md (modal Escape list, § Card context menu).
 */
export const CARD_MENU_ESCAPE_PRIORITY = 59;

/** Viewport point (pointer) or the card's rect (keyboard, `⋯` button). */
export type CardMenuAnchor = { top: number; bottom: number; left: number };

/**
 * Pointer grace (#2106): when the pointer leaves a submenu's trigger row for
 * another row, the open submenu stays for this long so a diagonal move toward
 * it does not close it. Entering the submenu (or the trigger again) cancels
 * the close. A timer rather than a safe-triangle: far simpler, and 200 ms is
 * short enough that a deliberate move to another row still feels immediate.
 */
export const SUBMENU_CLOSE_GRACE_MS = 200;

/** "layout": a resize or an outside scroll closed a menu that held focus, so focus returns to the card (#3630). */
export type CardMenuCloseReason = "escape" | "tab" | "outside" | "action" | "layout";

type Submenu = "move" | "assign" | "priority";
const SUBMENU_IDS = new Set<CardActionId>(["move", "assign", "priority"]);
/** #3236: a can't-move card's Move to… opens, and its submenu holds the who-to-ask sentence instead of columns. */
const asksInstead = (entry: CardActionEntry) => entry.id === "move" && !entry.enabled && entry.askInstead === true && !!entry.reason;

// A card face's own scroll never moves the menu's trigger (#2397). At coarse pointer
// the 44px ⋯ button overflows the face (a follow-up, #2402, stops the overhang), so focusing
// it scrolls the face a pixel or two;
// when focus moves into the menu the button hides and the face scrolls back, which
// would otherwise read as an outside scroll and close the menu the moment it opened.
// Stable at module scope, so the placement hook does not re-subscribe every render.
const isCardFace = (target: Element) => target.matches("[data-card-id]");

interface Props {
  anchor: CardMenuAnchor;
  /** Accessible name, e.g. `Card actions: Fix payout rounding` or `Actions for 3 cards`. */
  label: string;
  /** Shown as the header row for a multi-card target ("3 cards"). */
  header?: string;
  entries: CardActionEntry[];
  columns: Column[];
  members: BoardFull["members"];
  /**
   * Steps within the card's own cell (#2327, `reorderChoices`), listed in the
   * Move submenu before the columns. Empty or omitted: columns only.
   */
  reorder?: CardChoice[];
  /**
   * The destinations the drop forecast says would refuse the card in hand (#2946), by column id,
   * for a single card. The Move submenu marks each in text (warning tokens) and still lets it be
   * picked: the server decides. Omitted or empty: nothing is marked.
   */
  moveRefusals?: ReadonlyMap<number, TrippedLimit>;
  /**
   * #3174: the viewer may override a Block refusal for this card (`canOverride(overrideEligibility(...))`).
   * Absent means no, so the submenu never reads "unless overridden" to someone who cannot.
   */
  moveCanOverride?: boolean;
  /** #3198: each column's rules in one short line (`columnRulesById`), shown under its name in Move to…. */
  columnRules?: ReadonlyMap<number, string>;
  /**
   * Open with this submenu already showing (#3139: V on a focused board card opens Move to…).
   * When its entry is disabled, focus lands on that entry instead and its reason is announced,
   * exactly as activating it would. Omitted: focus on the first item.
   */
  initialSubmenu?: "move";
  onAction: (action: CardActionId, value?: number | string | null) => void;
  /** Called on every close; `escape`/`tab` mean focus should return to the target card. */
  onClose: (reason: CardMenuCloseReason) => void;
}

/**
 * Card context menu (#2059, 1.3 UI spec Part 9 § 2): opened by right-click,
 * `Menu` / `Shift+F10` on a focused card, or the `⋯ More actions` button at
 * coarse pointer. Portaled and placed from a measurement (§ Modals and
 * dialogs, anchored `fixed` popovers): hidden until placed, closed on resize,
 * on a scroll outside it, on Tab and on an outside press.
 *
 * Disabled items stay in the roving order with their reason on a visible
 * second line (never hidden), so a keyboard user can read why; activating one
 * does nothing and re-announces the reason.
 */
export default function CardContextMenu({ anchor, label, header, entries, columns, members, reorder = [], moveRefusals, moveCanOverride = false, columnRules, initialSubmenu, onAction, onClose }: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const subRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const subItemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [submenu, setSubmenu] = useState<{ id: Submenu; anchor: { top: number; bottom: number; left: number; right: number } } | null>(null);
  const [announce, setAnnounce] = useState("");
  const [left, setLeft] = useState(anchor.left);
  const [subLeft, setSubLeft] = useState<number | null>(null);
  const baseId = useId();
  const submenuId = `${baseId}-submenu`;
  // One buffer per level, so letters typed in the menu never carry into its submenu.
  const typeahead = useTypeahead({ wordsOnly: true });
  const subTypeahead = useTypeahead({ wordsOnly: true });
  const graceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelGrace = useCallback(() => {
    if (graceTimer.current !== null) { clearTimeout(graceTimer.current); graceTimer.current = null; }
  }, []);
  // A pending close must never fire after the menu is gone.
  useEffect(() => cancelGrace, [cancelGrace]);
  const flat = CARD_MENU_GROUPS.flat()
    .map((id) => entries.find((e) => e.id === id))
    .filter((e): e is CardActionEntry => !!e);

  // ignoreScrollFrom is kept deliberately: it also guards any future anchored popover in a clipped card face; remove
  // only after a wider e2e pass.
  const dismiss = useCallback(() => onClose(rootRef.current?.contains(document.activeElement) ? "layout" : "outside"), [onClose]);
  const top = useAnchoredPlacement(panelRef, { anchor, onResize: dismiss, onOutsideScroll: dismiss, ignoreScrollFrom: isCardFace });
  const subTop = useAnchoredPlacement(subRef, {
    anchor: submenu ? { top: submenu.anchor.top, bottom: submenu.anchor.bottom } : null,
    mode: "side",
  });

  // Clamp horizontally to the viewport once the width is known.
  useLayoutEffect(() => {
    const width = panelRef.current?.offsetWidth ?? 0;
    setLeft(clampLeftToVisible(anchor.left, width));
  }, [anchor.left]);
  // A submenu opens to the right of its item, or to the left when there is no room.
  useLayoutEffect(() => {
    if (!submenu) { setSubLeft(null); return; }
    const width = subRef.current?.offsetWidth ?? 0;
    const right = submenu.anchor.right + 2;
    const vv = getVisibleViewport();
    setSubLeft(right + width <= vv.left + vv.width - POPOVER_VIEWPORT_MARGIN ? right : Math.max(vv.left + POPOVER_VIEWPORT_MARGIN, submenu.anchor.left - 2 - width));
  }, [submenu]);

  // Focus only after placement: browsers ignore focus() on a hidden element.
  const initialSubmenuDone = useRef(false);
  useEffect(() => {
    if (top === null) return;
    if (initialSubmenu && !initialSubmenuDone.current) {
      // Once, at the first placement: a later re-placement must not reopen a submenu the user closed.
      initialSubmenuDone.current = true;
      const idx = flat.findIndex((e) => e.id === initialSubmenu);
      if (idx >= 0) {
        itemRefs.current[idx]?.focus();
        // A disabled entry speaks its reason through aria-describedby on focus; announcing it in
        // the live region as well would read it twice.
        if (flat[idx].enabled || asksInstead(flat[idx])) activate(flat[idx], idx);
        return;
      }
    }
    itemRefs.current[0]?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs on placement only; flat and activate are read at that moment
  }, [top]);
  useEffect(() => {
    if (subTop === null || subLeft === null) return;
    subItemRefs.current[0]?.focus();
  }, [subTop, subLeft]);

  // Outside press closes. Capture phase, so it runs before whatever was pressed.
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (e.target instanceof Node && rootRef.current?.contains(e.target)) return;
      // The ⋯ button that opened it re-targets the menu with its own click.
      if (e.target instanceof Element && e.target.closest("[data-testid='card-more-actions']")) return;
      onClose("outside");
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [onClose]);

  // Focus moving to something outside (the ⌘K palette opening, a click on a
  // focusable control) closes it too; moves between its own items do not.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const onFocusOut = (e: FocusEvent) => {
      const next = e.relatedTarget;
      if (next instanceof Node && !root.contains(next)) onClose("outside");
    };
    root.addEventListener("focusout", onFocusOut);
    return () => root.removeEventListener("focusout", onFocusOut);
  }, [onClose]);

  const parentIndex = (id: Submenu) => flat.findIndex((e) => e.id === id);
  // The submenu the menu opened with (V, #3139) until the user leaves it: Escape from there closes
  // the whole menu, one key out for the one key in. After ← the usual two steps apply.
  const openedAt = useRef<Submenu | null>(initialSubmenu ?? null);
  const closeSubmenu = () => {
    cancelGrace();
    openedAt.current = null;
    if (!submenu) return;
    const idx = parentIndex(submenu.id);
    setSubmenu(null);
    itemRefs.current[idx]?.focus();
  };

  // One entry for both levels: a submenu closes first, then the menu.
  useEscapeStack(() => {
    if (submenu && submenu.id === openedAt.current) { onClose("escape"); return; }
    if (submenu) { closeSubmenu(); return; }
    onClose("escape");
  }, CARD_MENU_ESCAPE_PRIORITY);

  const subItems = (id: Submenu): CardChoice[] =>
    id === "move" ? [...reorder, ...moveChoices(columns)] : id === "assign" ? assignChoices(members) : priorityChoices();
  // #3236: the who-to-ask sentence that replaces the column list, when Move to… is a can't-move card's.
  const moveEntry = flat.find((e) => e.id === "move");
  const askSentence = submenu?.id === "move" && moveEntry && asksInstead(moveEntry) ? moveEntry.reason ?? null : null;

  const openSubmenu = (id: Submenu, idx: number) => {
    cancelGrace(); // an open trigger replaces the submenu; a stale close must not hit the new one
    // Another submenu (by hover or keys) means the user has left the one the menu opened with.
    if (id !== openedAt.current) openedAt.current = null;
    const rect = itemRefs.current[idx]?.getBoundingClientRect();
    if (!rect) return;
    setSubmenu({ id, anchor: { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right } });
  };

  const activate = (entry: CardActionEntry, idx: number) => {
    if (asksInstead(entry)) { openSubmenu("move", idx); return; }
    if (!entry.enabled) {
      // Re-announce: a trailing no-break space makes the text differ each time.
      setAnnounce((prev) => (prev === entry.reason ? `${entry.reason}\u00a0` : entry.reason ?? ""));
      return;
    }
    if (SUBMENU_IDS.has(entry.id)) { openSubmenu(entry.id as Submenu, idx); return; }
    onAction(entry.id);
  };

  const roving = (refs: (HTMLButtonElement | null)[], match: ReturnType<typeof useTypeahead>, items: readonly TypeaheadItem[], idx: number, e: React.KeyboardEvent) => {
    const count = items.length;
    const go = (i: number) => { e.preventDefault(); refs[(i + count) % count]?.focus(); return true; };
    if (e.key === "ArrowDown") return go(idx + 1);
    if (e.key === "ArrowUp") return go(idx - 1);
    if (e.key === "Home") return go(0);
    if (e.key === "End") return go(count - 1);
    if (e.key === "Tab") { onClose("tab"); return true; }
    // Typeahead: letters act only while the menu has focus, never globally.
    const hit = match(e, items, idx);
    if (hit === null) return false;
    if (hit >= 0) refs[hit]?.focus();
    return true;
  };

  const onItemKeyDown = (e: React.KeyboardEvent, entry: CardActionEntry, idx: number) => {
    if (roving(itemRefs.current, typeahead, flat.map((f) => ({ label: f.label, disabled: !f.enabled })), idx, e)) return;
    if (e.key === "ArrowRight" && SUBMENU_IDS.has(entry.id)) {
      e.preventDefault();
      if (entry.enabled || asksInstead(entry)) openSubmenu(entry.id as Submenu, idx);
      else activate(entry, idx);
    }
  };

  // #3198: the destination column's rules, in Move to… only.
  const ruleText = (item: { value?: unknown }): string | undefined =>
    submenu?.id === "move" && typeof item.value !== "undefined" ? columnRules?.get(parseMoveChoice(item.value as number | string)?.columnId ?? -1) : undefined;
  const currentSubItems: readonly TypeaheadItem[] = askSentence !== null ? [{ label: askSentence, disabled: true }] : submenu ? subItems(submenu.id) : [];
  const onSubKeyDown = (e: React.KeyboardEvent, idx: number) => {
    if (e.key === "ArrowLeft") { e.preventDefault(); closeSubmenu(); return; }
    roving(subItemRefs.current, subTypeahead, currentSubItems, idx, e);
  };

  let rendered = 0;
  const groups = CARD_MENU_GROUPS
    .map((ids) => flat.filter((e) => ids.includes(e.id)))
    .filter((g) => g.length > 0);

  return createPortal(
    // Keys pressed inside the menu are the menu's: a typeahead "s" must not
    // also reach BoardView's document-level bare-letter shortcuts (Summary
    // view). Escape stays on the stack's document listener, and modifier
    // chords (⌘K) still reach their owners.
    <div ref={rootRef} onKeyDown={(e) => { if (e.key !== "Escape" && !e.metaKey && !e.ctrlKey) e.stopPropagation(); }}>
      <div
        ref={panelRef}
        role="menu"
        aria-label={label}
        data-testid="card-context-menu"
        className="fixed z-[45] min-w-[13rem] max-w-[18rem] bg-surface border border-line-strong rounded-lg shadow-lg py-1 overflow-y-auto"
        style={{
          top: top ?? 0, left,
          maxHeight: visibleMaxHeight(POPOVER_VIEWPORT_MARGIN * 2),
          visibility: top === null ? "hidden" : undefined,
        }}
        onContextMenu={(e) => e.preventDefault()}
      >
        {header && (
          <div role="presentation" className="px-3 pt-1 pb-1.5 text-xs font-medium text-fg-tertiary select-none">{header}</div>
        )}
        {groups.map((group, gi) => (
          <div key={group[0].id} role="group">
            {gi > 0 && (
              <div role="separator" className="mx-4 my-1">
                <div className="h-px bg-sunken" />
                <div className="h-px bg-surface-active/50" />
              </div>
            )}
            {group.map((entry) => {
              const idx = rendered++;
              const danger = entry.id === "delete";
              // #3174: a disabled Move to… opens nothing, so it carries no arrow or popup state. #3236: a can't-move
              // card's Move to… does open, onto the who-to-ask sentence, so it reads as an ordinary submenu item.
              const asks = asksInstead(entry);
              const live = entry.enabled || asks;
              const hasSub = SUBMENU_IDS.has(entry.id) && live;
              const reasonId = `${baseId}-reason-${entry.id}`;
              return (
                <button
                  key={entry.id}
                  ref={(el) => { itemRefs.current[idx] = el; }}
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  aria-disabled={live ? undefined : true}
                  aria-describedby={live ? undefined : reasonId}
                  aria-haspopup={hasSub ? "menu" : undefined}
                  aria-expanded={hasSub ? submenu?.id === entry.id : undefined}
                  aria-controls={hasSub && submenu?.id === entry.id ? submenuId : undefined}
                  data-action={entry.id}
                  onClick={() => activate(entry, idx)}
                  onKeyDown={(e) => onItemKeyDown(e, entry, idx)}
                  onMouseEnter={() => {
                    // A pointer resting on another item closes an open submenu,
                    // after a short grace so a diagonal move toward it survives.
                    if (!submenu) return;
                    if (submenu.id === entry.id) { cancelGrace(); return; }
                    if (graceTimer.current === null) {
                      graceTimer.current = setTimeout(() => { graceTimer.current = null; setSubmenu(null); }, SUBMENU_CLOSE_GRACE_MS);
                    }
                  }}
                  className={`w-full text-left px-3 py-1.5 max-sm:min-h-11 max-sm:justify-center text-sm transition flex flex-col ${
                    live ? "hover:bg-surface-hover" : "cursor-not-allowed"
                  } ${danger ? MENU_ITEM_FOCUS_RING_DANGER : MENU_ITEM_FOCUS_RING}`}
                >
                  <span className={`flex items-center gap-3 ${live ? (danger ? "text-danger" : "text-fg-secondary") : "text-fg-tertiary"}`}>
                    <span className="flex-1 truncate">{entry.label}</span>
                    {entry.id === "open" && (
                      <kbd className="text-xs px-1.5 py-0.5 bg-sunken border border-line rounded text-fg-muted shrink-0">Enter</kbd>
                    )}
                    {entry.id === "summary" && (
                      <kbd className="text-xs px-1.5 py-0.5 bg-sunken border border-line rounded text-fg-muted shrink-0">Shift+Enter</kbd>
                    )}
                    {hasSub && <ChevronDownIcon className="w-4 h-4 -rotate-90 text-fg-tertiary" />}
                  </span>
                  {!live && entry.reason && (
                    // aria-hidden: read once, as the item's description, not also in its name.
                    <span id={reasonId} aria-hidden="true" className="text-xs text-fg-tertiary mt-0.5">{entry.reason}</span>
                  )}
                </button>
              );
            })}
          </div>
        ))}
      </div>

      {submenu && (
        <div
          ref={subRef}
          id={submenuId}
          onPointerEnter={cancelGrace}
          role="menu"
          aria-label={submenu.id === "move" ? (reorder.length > 0 ? "Move within this cell or to a column" : "Move to column") : submenu.id === "assign" ? "Assign to" : "Set priority"}
          data-testid="card-context-submenu"
          className="fixed z-[46] min-w-[10rem] max-w-[16rem] bg-surface border border-line-strong rounded-lg shadow-lg py-1 overflow-y-auto"
          style={{
            top: subTop ?? 0, left: subLeft ?? 0,
            maxHeight: visibleMaxHeight(POPOVER_VIEWPORT_MARGIN * 2),
            visibility: subTop === null || subLeft === null ? "hidden" : undefined,
          }}
        >
          {askSentence !== null ? (
            // #3236: in place of the columns, the one thing this viewer can do: who to ask. A disabled item, not
            // bare text, so the submenu's focus lands on it and a screen reader reads the sentence.
            <button
              ref={(el) => { subItemRefs.current[0] = el; }}
              type="button"
              role="menuitem"
              tabIndex={-1}
              aria-disabled="true"
              data-testid="move-ask-instead"
              onKeyDown={(e) => onSubKeyDown(e, 0)}
              className={`w-full text-left px-3 py-1.5 max-sm:min-h-11 text-sm text-fg-secondary whitespace-normal break-words cursor-default ${MENU_ITEM_FOCUS_RING}`}
            >
              {askSentence}
            </button>
          ) : (subItems(submenu.id)).map((item, i) => (
            <button
              key={item.key}
              ref={(el) => { subItemRefs.current[i] = el; }}
              type="button"
              role="menuitem"
              tabIndex={-1}
              aria-describedby={ruleText(item) ? `card-menu-rules-${item.key}` : undefined}
              onClick={() => onAction(submenu.id, item.value)}
              onKeyDown={(e) => onSubKeyDown(e, i)}
              className={`group w-full text-left px-3 py-1.5 max-sm:min-h-11 text-sm transition hover:bg-surface-hover flex items-center gap-2 ${
                item.italic ? "italic text-fg-tertiary hover:text-fg-secondary" : "text-fg-secondary"
              } ${MENU_ITEM_FOCUS_RING}`}
            >
              {/* With lines under it, the dot stays beside the name's first line, not the middle of the row (#3665). */}
              {item.dot && <span aria-hidden="true" className={`w-2 h-2 rounded-full shrink-0${ruleText(item) ? " self-start mt-1.5" : ""}`} style={{ backgroundColor: item.dot }} />}
              {/* Name, rules, then the warning, each on its own wrapped lines (#3665): beside the name, a long warning
                  squeezed the name to nothing. */}
              <span className="min-w-0">
                <span className="block break-words">{item.label}</span>
                {/* aria-hidden here, read once as the item's description (aria-describedby may point at a hidden node). */}
                {ruleText(item) && <span id={`card-menu-rules-${item.key}`} aria-hidden="true" data-testid="move-rules" className="block break-words text-xs text-fg-tertiary group-hover:text-fg-secondary">{ruleText(item)}</span>}
                {(() => {
                  // #2946: the same short reason as the drag chip (forecastChipLabel), in warning text, never danger.
                  const refused = submenu.id === "move" && typeof item.value !== "undefined" ? moveRefusals?.get(parseMoveChoice(item.value)?.columnId ?? -1) : undefined;
                  if (!refused) return null;
                  return (
                    <>
                      <span aria-hidden="true" data-testid="move-refusal" className="block break-words text-xs font-medium text-warning-on-tint"><LimitMark hard={refused.mode === "hard"} size={12} className="mr-1" />{forecastChipLabel(refused, moveCanOverride)}</span>
                      <span className="sr-only">{forecastFullLabel(refused, moveCanOverride)}</span>
                    </>
                  );
                })()}
              </span>
            </button>
          )).flatMap((el, i) => (
            // One divider between the in-cell steps and the columns.
            submenu.id === "move" && reorder.length > 0 && i === reorder.length
              ? [<div key="reorder-sep" role="separator" className="mx-4 my-1"><div className="h-px bg-sunken" /><div className="h-px bg-surface-active/50" /></div>, el]
              : [el]
          ))}
        </div>
      )}

      {/* Always mounted so a disabled item's re-announced reason is read. */}
      <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">{announce}</p>
    </div>,
    document.body,
  );
}
