/**
 * For a popover that a window resize closes (#3593): if the popover holds focus, move it to the control that opens
 * it, so closing does not drop focus to <body>. Focus anywhere else is left alone.
 *
 * Call it before the state change that hides or unmounts the panel. A menu that a control inside the panel portaled
 * elsewhere (named by that control's `aria-controls`) counts as inside the panel.
 */
export function refocusOpener(panel: HTMLElement | null, opener: HTMLElement | null | undefined): void {
  if (!panel) return;
  for (let el = document.activeElement; el && el !== document.body; el = el.parentElement) {
    if (el === panel || (el.id && panel.querySelector(`[aria-controls="${el.id}"]`))) {
      opener?.focus({ preventScroll: true });
      return;
    }
  }
}
