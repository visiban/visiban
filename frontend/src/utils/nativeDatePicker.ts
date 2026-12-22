/**
 * Opens the browser's native date picker for a transparent overlay input.
 * Safari ignores clicks on opacity-0 inputs, so showPicker() / focus() is the
 * fallback; the handler lives on the input itself (not a wrapper div) so the
 * focusable element owns both pointer and keyboard activation (#1376).
 */
export function openNativeDatePicker(el: HTMLInputElement | null) {
  if (!el) return;
  // showPicker() is supported in Chrome 99+, Firefox 101+, Safari 16+
  if (typeof (el as HTMLInputElement & { showPicker?: () => void }).showPicker === "function") {
    try { (el as HTMLInputElement & { showPicker: () => void }).showPicker(); return; } catch { /* ignore */ }
  }
  // Focus opens the picker on older Safari and acts as a no-op elsewhere
  el.focus();
}
