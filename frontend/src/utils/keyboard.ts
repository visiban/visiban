// Shared guard for global keyboard shortcuts. Returns true when the event's
// target is a typing surface (input, textarea, select, contenteditable) and
// the shortcut should therefore be suppressed. A `role="slider"` counts: its arrow
// keys are the control's own (the color picker's square and hue, #2095). Co-located here because the
// same check is consumed by the shell-level GlobalCommandPalette and the
// board-scoped handler in BoardView — any future drift between the two would
// reintroduce the class of bug that #868 set out to kill.

export function shouldIgnoreShortcut(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.getAttribute("role") === "slider") return true;
  if (target.isContentEditable) return true;
  if (target.closest?.('[contenteditable="true"]')) return true;
  return false;
}

/**
 * Guard for the shell's global shortcuts (`?`, `g u`): ignore them while typing,
 * inside a popover that owns its own keys (`data-shortcut-scope="popover"`, #2301),
 * or while any modal/dialog (`aria-modal`, which includes the open nav drawer)
 * is on screen, so a shortcut never opens a surface behind or over another.
 * Absent target counts as "not inside a popover"; the modal check is global.
 */
export function shouldIgnoreGlobalShortcut(target: EventTarget | null): boolean {
  if (shouldIgnoreShortcut(target)) return true;
  if (target instanceof HTMLElement && target.closest?.('[data-shortcut-scope="popover"]')) return true;
  return document.querySelector('[aria-modal="true"]') !== null;
}

// Keys pressed anywhere in the card sheet's or peek's React tree (#2767). The DOM
// attribute alone misses layers they portal to <body> (the field set Maximize
// layer, dropdown menus), so the sheet root also marks the native event in its
// capture phase, which runs before the board's document listener.
const cardSheetKeys = new WeakSet<Event>();

export function markCardSheetKey(e: { nativeEvent: Event }): void {
  cardSheetKeys.add(e.nativeEvent);
}

/** True when a keydown came from inside a card sheet: the board's single-key shortcuts must not run. */
export function isCardSheetKey(e: KeyboardEvent): boolean {
  if (cardSheetKeys.has(e)) return true;
  return e.target instanceof HTMLElement && !!e.target.closest('[data-shortcut-scope="card-sheet"]');
}
