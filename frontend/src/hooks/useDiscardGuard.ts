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
 */
export function useDiscardGuard({ dirty, onDiscard, escapeLevel = 40.63 }: {
  dirty: boolean;
  onDiscard: () => void;
  escapeLevel?: number;
}) {
  const [asking, setAsking] = useState(false);
  const nextRef = useRef<(() => void) | null>(null);
  useEffect(() => { if (!dirty) setAsking(false); }, [dirty]);
  const request = useCallback((next?: () => void) => {
    const go = next ?? onDiscard;
    if (!dirty) { go(); return false; }
    nextRef.current = go;
    setAsking(true);
    return true;
  }, [dirty, onDiscard]);
  const cancel = useCallback(() => setAsking(false), []);
  const confirm = useCallback(() => {
    setAsking(false);
    (nextRef.current ?? onDiscard)();
  }, [onDiscard]);
  const confirming = asking && dirty;
  useEscapeStack(() => {
    if (!confirming) return false;
    cancel();
  }, escapeLevel);
  return { confirming, request, cancel, confirm };
}
