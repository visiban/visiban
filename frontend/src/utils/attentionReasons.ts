import type { Card, FlowAttention, FlowAttentionItem } from "../types";
import { dayUnit, formatNumber } from "../components/Board/flowMetrics/flowFormat";
import { blockedElapsedMs, formatBlockedDuration } from "./blockedState";
import { isWaiting, waitingToday } from "./cardWaiting";
import { staleAttentionReason } from "./staleness";

/**
 * Copy for the board's "Needs attention" strip and list (#1358). The server decides which cards are
 * listed, why, and in what order (ADR 0037); this only words its reasons, in the order it sent them.
 */
export interface AttentionReason {
  text: string;
  tone: "danger" | "warning";
  /** The figure behind the reason, for the list only. */
  detail?: string;
}

/** One decimal at most, as Analytics shows the same figures, so an age never reads as below its own limit. */
const days = (n: number) => `${formatNumber(n)} ${dayUnit(n)}`;

interface ReasonContext {
  /** The card as the board has it now, when it is still there. */
  card?: Pick<Card, "blocked_at" | "blocked_reason" | "blocked_until">;
  columnName?: string;
  p85: number | null;
  /** Length of the measured window, in days. */
  periodDays: number;
  now?: number;
}

/** "Blocked 3d: waiting on legal", "Blocked 3d" with no text, "Blocked" when only another card blocks it. */
function blockedText(item: FlowAttentionItem, card: ReasonContext["card"], now: number): string {
  // A waiting card (#1842) is listed only for another card's block, so its own block, time and text stay
  // out, as they do in the server's `block_reason`.
  const manual = card?.blocked_at && !isWaiting(card, waitingToday(now)) ? card : null;
  // The live card's own clock: the API's `blocked_days` adds up every block since the card started.
  const head = manual?.blocked_at ? `Blocked ${formatBlockedDuration(blockedElapsedMs(manual.blocked_at, now), 1)}` : "Blocked";
  const text = (manual ? manual.blocked_reason ?? "" : item.block_reason ?? "").trim();
  return text ? `${head}: ${text}` : head;
}

export function attentionReasons(
  item: FlowAttentionItem,
  { card, columnName, p85, periodDays, now = Date.now() }: ReasonContext,
): AttentionReason[] {
  return item.reasons.map((reason): AttentionReason => {
    if (reason === "blocked") return { text: blockedText(item, card, now), tone: "danger" };
    if (reason === "past_p85") {
      return {
        text: item.age_days === null ? "Longer than most finished cards" : `In progress ${days(item.age_days)}, longer than most finished cards`,
        tone: "danger",
        ...(p85 !== null && { detail: `85% of cards finished in the last ${periodDays} days took ${days(p85)} or less.` }),
      };
    }
    if (item.column_age_days != null && item.stale_threshold_days != null) {
      return { text: staleAttentionReason(days(item.column_age_days), columnName || "its column", days(item.stale_threshold_days)), tone: "warning" };
    }
    return { text: item.unmoved_days != null ? `No movement for ${days(item.unmoved_days)}` : "No movement", tone: "warning" };
  });
}

/** What the strip adds after the first reason, or null when there is only one. */
export function moreReasonsText(count: number): string | null {
  if (count < 2) return null;
  return count === 2 ? "+1 more reason" : `+${count - 1} more reasons`;
}

/** "7 cards need attention", for the live region and the list button's name. */
export function attentionCountText(total: number): string {
  if (total === 0) return "Nothing needs attention.";
  return total === 1 ? "1 card needs attention" : `${total} cards need attention`;
}

/** #3436: cards waiting until a date (#1842) are left out on purpose; this says how many. */
export function waitingExcludedText(count: number): string {
  return `${count === 1 ? "1 waiting card not shown" : `${formatNumber(count)} waiting cards not shown`}. Waiting cards return to this list on their date.`;
}

/** The size of the whole list, which `limit` may have cut. */
export function attentionTotal(data: FlowAttention): number {
  return data.items_total ?? data.items.length;
}
