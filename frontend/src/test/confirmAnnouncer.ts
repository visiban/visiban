import { expect } from 'vitest'

/** Text currently held by useConfirmAnnouncement's live region(s) (#1435). */
export function announced(): string {
  return Array.from(document.querySelectorAll('[data-confirm-announcer]'))
    .map((el) => el.textContent ?? '')
    .join('')
}

/** The announcer is the only live region for a prompt's question (#2232): nothing above `el` is one. */
export function expectNoLiveRegionAncestor(el: Element): void {
  expect(el.closest('[aria-live], [role="status"], [role="alert"], [role="log"], [role="alertdialog"]')).toBeNull()
}
