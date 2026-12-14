import { EDITOR_FOCUSABLE } from "./FilterRowEditor";

/**
 * The control an opened editor focuses: the first focusable one, skipping the Label editor's All / Any switch (#3048),
 * which sits above the list so checking a second label never shifts it; focus still lands on the search or first label.
 */
export function firstEditorFocusable(root: ParentNode | null | undefined): HTMLElement | null {
  if (!root) return null;
  const all = Array.from(root.querySelectorAll<HTMLElement>(EDITOR_FOCUSABLE));
  return all.find((el) => !el.closest("[data-fp-label-join]")) ?? all[0] ?? null;
}
