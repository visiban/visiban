/**
 * Which refused moves a Move form reports itself (#3701). A form's own refusal shows in its `role="alert"`, so the
 * move toast is then only its visible mirror; a refusal from anywhere else (a drag, the card menu, an override from
 * the toast) is announced, whatever forms happen to be open. The origin travels with the move, not through the page:
 * the form wraps its call, the move takes the origin as it starts, and marks the error it raises.
 */
import type { MoveBlockedError } from "../hooks/useBoard";

type StillShown = (error: MoveBlockedError) => boolean;

let sending: StillShown | null = null;
const reported = new WeakSet<object>();

/**
 * Send a move from a Move form. `stillShown` says, when a refusal arrives, whether the form will show that refusal:
 * one closed meanwhile, or one that drops it as out of date, reports nothing, so the toast announces. `call` must
 * start the move synchronously.
 */
export function sendFromMoveForm<T>(stillShown: StillShown, call: () => T): T {
  sending = stillShown;
  try {
    return call();
  } finally {
    sending = null;
  }
}

/** Taken by the move as it starts, before its first `await`: returns the marker for the error it may raise. */
export function takeMoveOrigin(): (error: MoveBlockedError) => MoveBlockedError {
  const stillShown = sending;
  sending = null;
  return (error) => {
    if (stillShown?.(error)) reported.add(error);
    return error;
  };
}

export function reportedByMoveForm(error: MoveBlockedError): boolean {
  return reported.has(error);
}
