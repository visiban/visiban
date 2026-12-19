/**
 * The safe-area insets as numbers (#3255). CSS can pad with `env(safe-area-inset-*)`, but a surface placed in
 * JavaScript (a tooltip given a pixel top and left) has to clamp to the insets itself, so it reads them here from a
 * hidden probe. Every inset is 0 without a notch, without `viewport-fit=cover`, and in jsdom.
 */
export interface SafeAreaInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export const NO_SAFE_AREA_INSETS: SafeAreaInsets = { top: 0, right: 0, bottom: 0, left: 0 };

// The probe forces a style read, and callers place on every scroll, resize and animation frame, so the result is cached
// and dropped only when the insets can change: a resize, a rotation, or a visual viewport change (#3254).
let cached: SafeAreaInsets | null = null;
let listening = false;

/** Drop the cached insets so the next read probes again. Also exported for tests that change the insets. */
export function invalidateSafeAreaInsets(): void {
  cached = null;
}

function listenForInsetChanges(): void {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.addEventListener("resize", invalidateSafeAreaInsets);
  window.addEventListener("orientationchange", invalidateSafeAreaInsets);
  window.visualViewport?.addEventListener("resize", invalidateSafeAreaInsets);
}

export function readSafeAreaInsets(): SafeAreaInsets {
  if (typeof document === "undefined" || !document.body) return NO_SAFE_AREA_INSETS;
  listenForInsetChanges();
  if (cached) return cached;
  const probe = document.createElement("div");
  probe.setAttribute("aria-hidden", "true");
  probe.style.cssText =
    "position:fixed;top:0;left:0;visibility:hidden;pointer-events:none;" +
    "padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)";
  document.body.appendChild(probe);
  const style = getComputedStyle(probe);
  const px = (v: string) => parseFloat(v) || 0;
  const insets = { top: px(style.paddingTop), right: px(style.paddingRight), bottom: px(style.paddingBottom), left: px(style.paddingLeft) };
  probe.remove();
  cached = insets;
  return insets;
}
