import { useCallback, useRef } from "react";

/**
 * What became of one save:
 * - `unchanged`: the value was already stored or on its way, so nothing was sent;
 * - `saved` / `refused`: it was the newest one;
 * - `overtaken`: a newer one took its place, so there is nothing to say about it;
 * - `late`: it landed after a newer one was refused, so it is what is stored now.
 */
export type LatestSaveOutcome = "unchanged" | "saved" | "refused" | "overtaken" | "late";

/**
 * Saves for a control that saves on each change (#3524). The API layer sends two saves of one setting in turn
 * (`saveInOrder`); this keeps the control honest meanwhile. A new value is compared with the newest one sent, not
 * with the stored one, so putting the stored value back during a save is sent too. `accepted()` is the last value
 * the server took, which a refusal goes back to, never an earlier pick that was refused as well.
 *
 * `stored` is the value the page holds; a change to it (someone else's, or a reply merged into the board) is accepted.
 */
export function useLatestSave<T>(stored: T, save: (next: T) => Promise<unknown>) {
  const accepted = useRef(stored);
  const seen = useRef(stored);
  if (!Object.is(seen.current, stored)) {
    seen.current = stored;
    accepted.current = stored;
  }
  const newest = useRef<{ value: T } | null>(null);
  const saveRef = useRef(save);
  saveRef.current = save;

  const send = useCallback(async (value: T): Promise<LatestSaveOutcome> => {
    if (Object.is(value, newest.current ? newest.current.value : accepted.current)) return "unchanged";
    const mine = { value };
    newest.current = mine;
    let landed = true;
    try {
      await saveRef.current(value);
      accepted.current = value;
    } catch {
      landed = false;
    }
    if (newest.current === mine) {
      newest.current = null;
      return landed ? "saved" : "refused";
    }
    return landed && newest.current === null && Object.is(accepted.current, value) ? "late" : "overtaken";
  }, []);

  return {
    send,
    accepted: useCallback(() => accepted.current, []),
    saving: useCallback(() => newest.current !== null, []),
  };
}
