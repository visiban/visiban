/**
 * Hide everything outside `keep` from assistive technology while a non-modal sheet is open (#2725).
 *
 * The SelectDropdown phone sheet has no `aria-modal` and keeps focus on its trigger (#2642), so a
 * VoiceOver or TalkBack swipe could still walk into the page behind it. `inert` is not an option
 * (the trigger is part of the page and must stay focusable), and `aria-hidden` on the app root
 * would hide the trigger too. So this walks up from each kept element and marks the siblings of
 * every ancestor `aria-hidden="true"`, leaving the kept elements and their ancestors exposed.
 * A live region (or a node holding one, such as the toast region) is skipped so an announcement
 * made while the sheet is open is not silenced. The returned function restores each node's prior
 * `aria-hidden`, so the cleanup is exact on close and on unmount.
 */
const LIVE = '[aria-live], [role="status"], [role="alert"], [role="log"]';

export function hideOthersFromAT(keep: Array<Element | null | undefined>): () => void {
  const kept = new Set<Element>();
  for (const el of keep) {
    for (let n: Element | null | undefined = el; n && n !== document.documentElement; n = n.parentElement) kept.add(n);
  }
  const touched: Array<[Element, string | null]> = [];
  for (const node of kept) {
    if (node === document.body) continue;
    const parent = node.parentElement;
    if (!parent) continue;
    for (const sib of Array.from(parent.children)) {
      if (kept.has(sib) || touched.some(([t]) => t === sib)) continue;
      if (["SCRIPT", "STYLE", "LINK", "TEMPLATE"].includes(sib.tagName)) continue;
      if (sib.matches(LIVE) || sib.querySelector(LIVE)) continue;
      touched.push([sib, sib.getAttribute("aria-hidden")]);
      sib.setAttribute("aria-hidden", "true");
    }
  }
  return () => {
    for (const [el, prior] of touched) {
      if (prior === null) el.removeAttribute("aria-hidden");
      else el.setAttribute("aria-hidden", prior);
    }
  };
}
