import { useEffect } from "react";
import type { DemoWriteBlockedDetail } from "../../api/client";
import { DEMO_LEAD } from "../../constants/demoCopy";
import { useToast } from "../../contexts/useToast";

/**
 * How long the toast stays up before clearing itself: 8 s, the `warning`
 * default (owner decision on #2109, 1.3 UI spec Part 9), kept explicit so the
 * test pins it.
 */
export const DEMO_TOAST_MS = 8_000;

export const DEMO_TOAST_KEY = "demo-write-blocked";

/**
 * Fallback explanation for a hosted-demo refusal (#1179).
 *
 * Two sources feed it through `auth:demoWriteBlocked`: (1) api/client.ts, on a
 * refused write (a 403 carrying `code: "demo_read_only"`), the safety net for
 * whatever still sends one (a background preference save, a surface added
 * later); and (2) `explainDemoRefusal` (utils/demoRefusal.ts, #3660), when a
 * visitor taps a control that is aria-disabled up front: the handler refuses,
 * sends nothing, then calls explainDemoRefusal so the reason is shown.
 *
 * A `warning` toast in the shared region (frontend/CLAUDE.md § Toasts): fixed
 * title, server `detail` as the body, amber warning icon like the move refusal, polite
 * (the visitor needs to know, but it must not interrupt). Renders nothing.
 */
export default function DemoWriteBlockedToast() {
  const { notify } = useToast();

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<DemoWriteBlockedDetail>).detail;
      const raw = detail?.message ?? "";
      // DEMO_LEAD is "This is a shared demo — "; the title is its clause,
      // and a server detail that already carries the lead is not doubled.
      const title = DEMO_LEAD.replace(/ — $/, "");
      const message = raw ? (raw.startsWith(DEMO_LEAD) ? raw.slice(DEMO_LEAD.length) : raw) : undefined;
      notify({
        key: DEMO_TOAST_KEY,
        variant: "warning",
        title,
        message,
        // One sentence, as it reads on screen.
        announceText: message ? `${title} — ${message}` : `${title}.`,
        durationMs: DEMO_TOAST_MS,
        testId: "demo-write-blocked-toast",
      });
    };
    window.addEventListener("auth:demoWriteBlocked", handler);
    return () => window.removeEventListener("auth:demoWriteBlocked", handler);
  }, [notify]);

  return null;
}
