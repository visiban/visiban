import axios from "axios";
import type { ToastInput } from "./toastQueue";
import { limitBlockedMessage } from "../components/Board/moveBlockedMessages";

/**
 * The first readable reason in a refused write's body: DRF's `detail`, or a field's first error, one level down
 * too (`{"values": {"stage": ["..."]}}`, a card extension's refused field, #2452).
 */
function serverReason(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const { detail } = data as { detail?: unknown };
  if (typeof detail === "string" && detail.trim()) return detail.trim();
  for (const value of Object.values(data as Record<string, unknown>)) {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (Array.isArray(value) && typeof value[0] === "string" && value[0].trim()) return value[0].trim();
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const nested = serverReason(value);
      if (nested) return nested;
    }
  }
  return null;
}

/** Someone else changed the same field while its save was on its way, so the save was not repeated over it (#3509). */
export class ChangedElsewhereError extends Error {}

/** The card extension section being edited is not there for this viewer any more (#2452): removed, hidden, or its card is. */
export class SectionGoneError extends Error {}

/**
 * Why a card field save failed, as a sentence for the card sheet's alert (#3364). Offline, a 403 or a
 * 429 used to flip the value back with no word; the server's own reason is shown when it gave one.
 */
export function fieldSaveFailureReason(err: unknown, thing: "card" | "swimlane" = "card", isAdmin = false): string {
  if (err instanceof ChangedElsewhereError) return "Someone else changed it at the same time.";
  if (err instanceof SectionGoneError) return "This section is no longer available on this card.";
  if (!axios.isAxiosError(err) || !err.response) return "Check your connection and try again.";
  // A 404's "Not found." and a server error's body say nothing a person can act on.
  if (err.response.status === 404) {
    return thing === "card" ? "This card may have been deleted or moved to a board you can't see." : "This swimlane may have been deleted.";
  }
  // A card extension that failed (#2452): the server's own fixed sentence, which says what did not save.
  if ((err.response.data as { code?: unknown } | null)?.code === "extension_failed") return "This section could not be saved. Please try again.";
  if (err.response.status >= 500) return "Something went wrong on the server. Please try again.";
  // A limit refusal's body has a `code` and numbers and no sentence, so it gets the move toast's words (#1103).
  const reason = limitBlockedMessage(err, undefined, true, isAdmin) ?? serverReason(err.response.data);
  if (reason) return /[.!?]$/.test(reason) ? reason : `${reason}.`;
  if (err.response.status === 403) return `You don't have permission to change this ${thing}.`;
  if (err.response.status === 429) return "Too many changes at once. Wait a moment and try again.";
  return "Please try again.";
}

/**
 * The toast for a card save that fails once the surface that would have shown it is gone (#3508): a list or field
 * saved by closing the card, then refused. It names the card, since the viewer has moved on. `what`: the field.
 */
export const lateSaveFailureToast = (card: { id: number; title: string }, what: string, err: unknown, isAdmin = false): ToastInput => ({
  key: `late-save:${card.id}:${what}`, variant: "danger", title: `${what} not saved on “${card.title}”`, message: fieldSaveFailureReason(err, "card", isAdmin),
});

/**
 * Reports a card action (not a field edit) that failed where its own inline message is gone (#3528).
 * `failed` says which action, e.g. "Relation not removed"; `reason` overrides the sentence made from `err`.
 * CardDetail provides it: a toast naming the card when the sheet is closed, else the line under its header.
 */
export type ReportActionFailure = ((failed: string, err: unknown, reason?: string) => void) & {
  /** The same action has since gone through: a header line still saying it failed goes. */
  succeeded?: (failed: string) => void;
};

/**
 * The reason for a refused removal of an item on a card. A 404 there usually means someone else removed that item,
 * so the general "this card may have been deleted" sentence would be wrong. Undefined: say what `err` says.
 */
export const removalRefusalReason = (err: unknown): string | undefined =>
  (err as { response?: { status?: number } } | null)?.response?.status === 404 ? "It may already have been removed." : undefined;

/** The toast for such a failure once the sheet is closed. */
export const lateActionFailureToast = (card: { id: number; title: string }, failed: string, reason: string): ToastInput => ({
  key: `late-action:${card.id}:${failed}`, variant: "danger", title: `${failed} on “${card.title}”`, message: reason,
});

/** The same for a swimlane's settings, which are saved all at once (#3508). */
export const lateLaneSaveFailureToast = (lane: { id: number; name: string }, err: unknown): ToastInput => ({
  key: `late-lane-save:${lane.id}`, variant: "danger", title: `Changes not saved on “${lane.name}”`, message: fieldSaveFailureReason(err, "swimlane"),
});
