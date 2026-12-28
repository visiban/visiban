import { useSyncExternalStore } from "react";

/**
 * A phone held sideways (#3561): at least `sm` wide, so no `max-sm:` rule or `useIsPhoneViewport()` applies, yet
 * only about 375 to 430px tall. The coarse pointer keeps a short desktop window out, and 480px of height keeps
 * tablets out. The `phone-land:` Tailwind variant (tailwind.config.js) must stay the same string; a test pins it.
 * Structure follows this hook, pure sizing the variant.
 */
export const PHONE_LANDSCAPE_QUERY = "(min-width: 640px) and (max-width: 1023px) and (max-height: 480px) and (pointer: coarse)";

function query(): MediaQueryList | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return null;
  return window.matchMedia(PHONE_LANDSCAPE_QUERY);
}

function subscribe(listener: () => void): () => void {
  const mq = query();
  mq?.addEventListener("change", listener);
  return () => mq?.removeEventListener("change", listener);
}

const getSnapshot = (): boolean => query()?.matches ?? false;
const getServerSnapshot = (): boolean => false;

/** True on a phone in landscape; false where matchMedia is absent (jsdom). */
export function usePhoneLandscape(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
