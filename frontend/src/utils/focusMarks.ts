/**
 * The marks a layout switch follows to keep keyboard focus (#3593, #3630). A 600px switch draws the board's controls
 * anew, so an element that held focus is gone; its marks name what stands for it in the other layout.
 *
 * - `data-focus-key`: the same control (or card) in both layouts.
 * - `data-focus-fallback`: this element stands in for that key or group when the layout has no such control.
 * - `data-focus-group`: what a control belongs to (its lane, its column, the board). Set on the control or on any
 *   element around it; the nearest group is tried first.
 */
export interface FocusMark {
  /** The focused element, or the opener whose popover holds focus. */
  from: HTMLElement;
  key?: string;
  groups: string[];
}

/** The marks on and around an element. They are read from the element, so they survive its removal from the page. */
export function focusMarkOf(from: HTMLElement): FocusMark | null {
  const key = from.closest<HTMLElement>("[data-focus-key]")?.dataset.focusKey;
  const groups: string[] = [];
  for (let el = from.closest<HTMLElement>("[data-focus-group]"); el; el = el.parentElement?.closest<HTMLElement>("[data-focus-group]") ?? null) {
    groups.push(el.dataset.focusGroup!);
  }
  return key === undefined && groups.length === 0 ? null : { from, key, groups };
}

/** The element that now carries the mark's key, else the nearest stand-in; `same` is false for a stand-in. */
export function findFocusMark(mark: FocusMark): { el: HTMLElement; same: boolean } | null {
  // Compared as strings, not through a selector: a key can carry a column name.
  const marked = (attr: "data-focus-key" | "data-focus-fallback", value: string) =>
    Array.from(document.querySelectorAll<HTMLElement>(`[${attr}]`)).find((el) => el !== mark.from && el.getAttribute(attr) === value);
  if (mark.key !== undefined) {
    const same = marked("data-focus-key", mark.key);
    if (same) return { el: same, same: true };
  }
  for (const name of [...(mark.key === undefined ? [] : [mark.key]), ...mark.groups]) {
    const el = marked("data-focus-fallback", name) ?? marked("data-focus-key", name);
    if (el) return { el, same: false };
  }
  return null;
}
