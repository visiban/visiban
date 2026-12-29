import axios from "axios";
import type { MoveBlockedError } from "../hooks/useBoard";
import { limitFailureSummary, limitRefusal } from "../components/Board/moveBlockedMessages";

/** Server `code` values that mean a swimlane's own limit refused the move (#1150). */
export const SWIMLANE_LIMIT_CODES = new Set([
  "swimlane_wip_limit_exceeded", "swimlane_wip_hard_blocked", "swimlane_weight_limit_exceeded",
]);

/** Server `code` values that mean a column's limit for the card's class refused it (#1103). */
export const CLASS_LIMIT_CODES = new Set(["class_wip_limit_exceeded", "class_wip_hard_blocked"]);

/** Server `code` values that mean a column, swimlane or class limit refused the move. */
export const LIMIT_CODES = new Set([
  "wip_limit_exceeded", "wip_hard_blocked", "weight_limit_exceeded", ...SWIMLANE_LIMIT_CODES,
  ...CLASS_LIMIT_CODES,
  // #1923: a column's entry requirements (Block or Hard mode) refused the card.
  "entry_requirements_unmet",
]);

/** True when the server's `code` says a column, swimlane or class limit refused the request. */
export function isLimitFailure(err: unknown): boolean {
  if (!axios.isAxiosError(err)) return false;
  const code = (err.response?.data as { code?: unknown } | undefined)?.code;
  return typeof code === "string" && LIMIT_CODES.has(code);
}

/** Why one move/update request failed, as a clause for "could not be X — {reason}". A limit refusal names the
 * column or swimlane when the body does (#3262). */
export function failureReason(err: unknown, forbidden = "you do not have permission"): string {
  const limit = limitRefusal(err);
  return (limit && limitFailureSummary([limit])?.clause) || genericFailureReason(err, forbidden);
}

/** `failureReason` without names: the fallback for a set of refusals that cannot be summed up by name.
 * The WIP/weight wording is used only when the server's `code` says so; a
 * network or permission failure must not be blamed on a column limit (#1733, #1761). */
export function genericFailureReason(err: unknown, forbidden = "you do not have permission"): string {
  if (!axios.isAxiosError(err) || !err.response) return "a network error occurred";
  const data = err.response.data as { code?: unknown } | undefined;
  if (typeof data?.code === "string" && SWIMLANE_LIMIT_CODES.has(data.code)) return "a swimlane limit was reached";
  if (typeof data?.code === "string" && CLASS_LIMIT_CODES.has(data.code)) return "a class limit was reached";
  if (data?.code === "entry_requirements_unmet") return "it does not meet the column's entry requirements";
  if (typeof data?.code === "string" && LIMIT_CODES.has(data.code)) return "a column limit was reached";
  if (data?.code === "maintenance_mode") return "maintenance mode is active";
  // #1923: the assignee override's own refusals.
  if (data?.code === "force_not_permitted" && (data as { reason?: unknown }).reason === "self_assigned") {
    return "you assigned this card to yourself, so a board admin needs to move it anyway";
  }
  if (data?.code === "override_reason_required") return "a reason is required to move it anyway";
  // Number-neutral wording: the same clause follows "1 of 1 card" and "2 of 5 cards".
  if (err.response.status === 403) return forbidden;
  if (err.response.status === 404) return "not found";
  if (err.response.status === 409) return "someone else changed a card";
  return "something went wrong";
}

/**
 * A failed move's response as the `MoveBlockedError` the move toast reads (#2960). The same classification as
 * `useBoard.moveCard`'s catch, minus its board-state work (reload, pending retry, predicted `also` limits), for a
 * move made outside the board's own state: a child board's card moved from Children mode. A limit or entry body
 * passes through without `also` (those are server bodies, not sentences); anything unrecognized is `move_failed`,
 * so a refusal is never silent (#1761).
 */
export function moveBlockedFromError(err: unknown): MoveBlockedError {
  const res = axios.isAxiosError(err) ? err.response : undefined;
  const data = res?.data as { code?: unknown; detail?: unknown } | undefined;
  const detail = typeof data?.detail === "string" ? data.detail : undefined;
  if (res?.status === 403) return { code: "permission_denied", detail: detail ?? "You do not have permission to move this card." };
  if (res?.status === 503 && data?.code === "maintenance_mode") return { code: "maintenance_mode", detail: detail ?? "Maintenance mode is active." };
  if (res?.status === 409 && typeof data?.code === "string" && (LIMIT_CODES.has(data.code) || data.code === "version_conflict")) {
    const { also: _also, ...body } = data as MoveBlockedError & { also?: unknown };
    void _also;
    return body as MoveBlockedError;
  }
  const reason = res?.status === 404 ? "the card or board no longer exists" : failureReason(err);
  return { code: "move_failed", detail: `${reason.charAt(0).toUpperCase()}${reason.slice(1)}.` };
}
