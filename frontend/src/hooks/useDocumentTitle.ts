import { useEffect } from "react";

/**
 * Names the browser tab for the current page (#3382, WCAG 2.4.2):
 * "<title> – Visiban", restored when the page goes away.
 *
 * `null` leaves the title alone, for a parent whose child page (the
 * unavailable page) owns it: the parent's effect runs after the child's and
 * would otherwise overwrite it. Pass a private name (board, group) only once
 * the viewer's own request has loaded it.
 */
export function useDocumentTitle(title: string | null) {
  useEffect(() => {
    if (title === null) return;
    const previous = document.title;
    document.title = `${title} – Visiban`;
    return () => {
      document.title = previous;
    };
  }, [title]);
}
