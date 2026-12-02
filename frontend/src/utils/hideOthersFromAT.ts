/**
 * Hide everything outside `keep` from assistive technology while a non-modal sheet is open (#2725).
 *
 * The SelectDropdown phone sheet has no `aria-modal` and keeps focus on its trigger (#2642), so a
 * VoiceOver or TalkBack swipe could still walk into the page behind it. `inert` is not an option
 * (the trigger is part of the page and must stay focusable), and `aria-hidden` on the app root
 * would hide the trigger too. So this walks up from each kept element and marks the siblings of
 * every ancestor `aria-hidden="true"`, leaving the kept elements and their ancestors exposed.
 * A live region is left alone so an announcement made while the sheet is open is not silenced; a
 * sibling that merely CONTAINS one (the board's lane subtrees hold per-lane status regions) is not
 * skipped whole, but descended into so its live-region-free branches are still hidden. Hidden
 * nodes are reference-counted in a module-level map, so overlapping overlays that close out of
 * order still restore the original `aria-hidden` only when the last one releases. Nodes added
 * outside any hidden branch while the sheet is open stay exposed.
 */
const LIVE = '[aria-live], [role="status"], [role="alert"], [role="log"]';
const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "LINK", "TEMPLATE"]);

// Shared across calls: count of active holds per node and the aria-hidden it had before the first hold.
const held = new Map<Element, { count: number; original: string | null }>();

export function hideOthersFromAT(keep: Array<Element | null | undefined>): () => void {
  const kept = new Set<Element>();
  for (const el of keep) {
    for (let n: Element | null | undefined = el; n && n !== document.documentElement; n = n.parentElement) kept.add(n);
  }
  const mine = new Set<Element>();
  const hide = (node: Element) => {
    if (kept.has(node) || mine.has(node) || SKIP_TAGS.has(node.tagName) || node.matches(LIVE)) return;
    if (node.querySelector(LIVE)) {
      // Holds a live region: leave the node exposed and hide only its live-region-free branches.
      for (const child of Array.from(node.children)) hide(child);
      return;
    }
    mine.add(node);
    const entry = held.get(node);
    if (entry) entry.count += 1;
    else held.set(node, { count: 1, original: node.getAttribute("aria-hidden") });
    node.setAttribute("aria-hidden", "true");
  };
  for (const node of kept) {
    if (node === document.body) continue;
    const parent = node.parentElement;
    if (!parent) continue;
    for (const sib of Array.from(parent.children)) hide(sib);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const el of mine) {
      const entry = held.get(el);
      if (!entry) continue;
      entry.count -= 1;
      if (entry.count > 0) continue;
      held.delete(el);
      if (entry.original === null) el.removeAttribute("aria-hidden");
      else el.setAttribute("aria-hidden", entry.original);
    }
  };
}
