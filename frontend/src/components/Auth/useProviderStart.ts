import { useCallback, useEffect, useRef, useState } from "react";
import { isAxiosError } from "axios";
import { startProviderLogin } from "../../utils/oauth";
import { providerLabel } from "../Common/ProviderIcons";
import type { ProviderId } from "./providers";

/** What to tell the person when a provider sign-in didn't start. */
function startErrorMessage(err: unknown, provider: string): string {
  const response = (err as { response?: { status?: number; data?: { code?: string; detail?: string } } } | null)?.response;
  if (!response && isAxiosError(err)) return "Couldn't reach Visiban. Check your connection and try again.";
  switch (response?.status) {
    case 403:
      // A demo says why in its own words. Any other 403 is the CSRF check, whose text is for developers.
      if (response.data?.code === "demo_read_only" && response.data.detail) return response.data.detail;
      return "Your browser's request couldn't be verified. Reload this page and try again. If it keeps happening, allow cookies for this site.";
    case 404:
      return `Sign-in with ${provider} isn't available on this site right now. Choose another way to sign in, or ask an admin.`;
    case 429:
      return "Too many sign-in attempts. Wait a minute, then try again.";
    case 502:
      return `Couldn't reach ${provider}. Try again in a few minutes, or choose another way to sign in.`;
    default:
      return `Couldn't start sign-in with ${provider}. Please try again.`;
  }
}

/**
 * Starting a provider sign-in from the login and invite pages (#3655).
 *
 * `start` asks the backend for the provider's URL and leaves the page for it.
 * `pendingId` names the provider being opened; it stays set after a success,
 * until the page unloads. `cancel` is for when the person does something else
 * meanwhile: a late answer then neither navigates nor shows an error.
 */
export function useProviderStart(oidcName: string | null | undefined) {
  const [pendingId, setPendingId] = useState<ProviderId | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Refs, not state: the second click of a double click comes before a render.
  const pendingRef = useRef(false);
  const attemptRef = useRef(0);

  const cancel = useCallback(() => {
    attemptRef.current += 1;
    pendingRef.current = false;
    setPendingId(null);
    setError(null);
  }, []);

  useEffect(() => {
    // Back from the provider through the browser cache: the page is as it was
    // left, so the buttons have to be re-armed.
    const restore = (e: PageTransitionEvent) => {
      if (e.persisted) cancel();
    };
    window.addEventListener("pageshow", restore);
    return () => {
      window.removeEventListener("pageshow", restore);
      attemptRef.current += 1; // the page is gone: a late answer must not navigate
    };
  }, [cancel]);

  const start = (id: ProviderId, inviteToken?: string) => {
    if (pendingRef.current) return; // aria-disabled needs its own guard
    pendingRef.current = true;
    const attempt = ++attemptRef.current;
    const stillWanted = () => attemptRef.current === attempt;
    setError(null);
    setPendingId(id);
    startProviderLogin(id, inviteToken, stillWanted).catch((err: unknown) => {
      if (!stillWanted()) return;
      pendingRef.current = false;
      setPendingId(null);
      setError(startErrorMessage(err, providerLabel(id, oidcName)));
    });
  };

  return { pendingId, error, start, cancel };
}
