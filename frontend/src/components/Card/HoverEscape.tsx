import { useEscapeStack } from "../../hooks/useEscapeStack";

/** Above the focused toast (61), under the shared Tooltip (62): hover content dismisses first (#3155). */
const HOVER_ESCAPE_PRIORITY = 61.5;

/**
 * Mounted while any hover or focus content shows (a card's peek or aging tooltip, a name or info tooltip). Without an entry in
 * the Escape stack the key reaches the page-level handler and leaves the board (WCAG 1.4.13).
 */
export default function HoverEscape({ onDismiss }: { onDismiss: () => void }) {
  useEscapeStack(onDismiss, HOVER_ESCAPE_PRIORITY);
  return null;
}
