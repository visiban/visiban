import { useCallback, useEffect, useRef, useState } from "react";
import { useEscapeStack } from "./useEscapeStack";

/**
 * The close guard for a dialog that holds an unsaved draft, pulled out of Board settings' stale-threshold guard
 * (#863, #3056) so Column settings (#3115) asks the same way.
 *
 * `request(next)` runs `next` (default `onDiscard`) at once when nothing is dirty and returns false; with a dirty
 * draft it opens the prompt instead, remembers `next`, and returns true. `confirm` runs the remembered continuation,
 * `cancel` closes the prompt. WHY a remembered continuation: the same prompt guards Close, Escape, the backdrop and
 * links that leave the dialog (Column settings' Board settings link), and confirming must finish the action that
 * asked, not always a plain close.
 *
 * Escape at `escapeLevel` (above ModalWrapper's 40) dismisses only the prompt, so Escape cancels the prompt instead
 * of closing the dialog under it. The prompt closes itself when the draft stops being dirty.
 *
 * Keep editing (and Escape) returns focus to whatever held it when the prompt opened, so a keyboard user lands back
 * on the control they left instead of on the page body (#3115). When that element is gone or can't take focus,
 * `fallbackFocus` (the dialog's scroll region) takes it. The return is on only when `fallbackFocus` is passed: Board
 * settings omits it because its own `useConfirmFocusReturn` sends focus to the modal's Close button (#1367).
 */
export function useDiscardGuard({ dirty, onDiscard, escapeLevel = 40.63, fallbackFocus }: {
  dirty: boolean;
  onDiscard: () => void;
  escapeLevel?: number;
  fallbackFocus?: () => HTMLElement | null | undefined;
}) {
  const [asking, setAsking] = useState(false);
  const nextRef = useRef<(() => void) | null>(null);
  const returnFocusRef = useRef<Element | null>(null);
  useEffect(() => { if (!dirty) { setAsking(false); returnFocusRef.current = null; } }, [dirty]);
  const request = useCallback((next?: () => void) => {
    const go = next ?? onDiscard;
    if (!dirty) { go(); return false; }
    nextRef.current = go;
    // Kept from the first ask: a second Close while the prompt shows would otherwise remember the prompt's own button.
    if (returnFocusRef.current === null) returnFocusRef.current = document.activeElement;
    setAsking(true);
    return true;
  }, [dirty, onDiscard]);
  const cancel = useCallback(() => {
    setAsking(false);
    const el = returnFocusRef.current;
    returnFocusRef.current = null;
    if (!fallbackFocus) return;
    if (el instanceof HTMLElement && el !== document.body && el.isConnected) el.focus();
    if (!(el instanceof HTMLElement) || document.activeElement !== el) fallbackFocus?.()?.focus();
  }, [fallbackFocus]);
  const confirm = useCallback(() => {
    setAsking(false);
    returnFocusRef.current = null;
    (nextRef.current ?? onDiscard)();
  }, [onDiscard]);
  const confirming = asking && dirty;
  useEscapeStack(() => {
    if (!confirming) return false;
    cancel();
  }, escapeLevel);
  return { confirming, request, cancel, confirm };
}
