/**
 * Explain a demo refusal on activation (#3660).
 *
 * A control the hosted demo fences stays `aria-disabled` with its reason in the label and title, which a sighted
 * touch user never sees. Activating it dispatches the event `DemoWriteBlockedToast` (mounted app-wide in demo
 * mode) already listens for, so the reason shows in the same toast a refused write gets. A repeat tap replaces it
 * (the toast is keyed), never stacks.
 */
export function explainDemoRefusal(reason: string): void {
  window.dispatchEvent(new CustomEvent("auth:demoWriteBlocked", { detail: { message: reason } }));
}
