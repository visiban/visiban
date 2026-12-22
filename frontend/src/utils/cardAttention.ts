/**
 * The card face's attention ladder (#2887 slice 1, #2892): one lead signal and,
 * below it, secondary signals that mark their home slot by glyph only.
 *
 * Rank order (first that applies leads): 1 Blocked (or Waiting until, #1842), 2 Overdue, 3 Due soon,
 * 4 Date passed while planned, 5 Needed now, 6 Stale, 7 Planned, 8 Unmet entry
 * requirement. Pure, so the copy is testable on its own; the face decides where
 * each glyph is drawn. Only overdue ever changes the card border (the caller's
 * job); blocked never does.
 */
import {
  BLOCKED_LABEL_REASON_MAX, blockedElapsedMs, formatBlockedDuration, isManuallyBlocked,
} from "./blockedState";
import { waitingLine, waitingShort, waitingToday } from "./cardWaiting";
import { staleCardFace } from "./staleness";
import type { CardStatusLine, PlannedStatusLine } from "./cardStatusLine";

export type AttentionKind =
  | "blocked" | "waiting" | "overdue" | "due-soon" | "planned-passed" | "needed-now" | "stale" | "planned" | "entry";

export type AttentionGlyph = "blocked" | "overdue" | "due-soon-flag" | "stale" | "lock" | null;
export type AttentionTone = "danger" | "warning" | "secondary" | "tertiary";

export interface AttentionSignal {
  kind: AttentionKind;
  rank: number;
  glyph: AttentionGlyph;
  tone: AttentionTone;
  /** The face text at Comfortable and Standard. */
  text: string;
  /** The Dense and compact word. */
  shortText: string;
  /** Screen-reader prefix when the short text alone would not name the state. */
  srPrefix: string;
}

export interface AttentionInput {
  blocked: boolean;
  blockedAt: string | null;
  blockedReason: string | null;
  /** Overdue, due soon or stale, from `buildCardStatusLine`. */
  status: CardStatusLine | null;
  /** Planned, passed or needed now, from `buildPlannedStatusLine`. */
  planned: PlannedStatusLine | null;
  /** Entry requirements the card does not meet (0 hides the signal). */
  entryUnmet: number;
  entryText: string;
  entryShortText: string;
  /** #1842: the date the card waits until, only while it is waiting (`isWaiting`); null or absent otherwise. */
  waitingUntil?: string | null;
  /** An active relation blocks the card too: Blocked keeps the lead and Waiting is secondary. */
  relationBlocked?: boolean;
  /** Whole idle days, for the waiting line. */
  idleDays?: number;
  now?: number;
}

/** `Blocked · <reason>` (cut), `Blocked 3d` for a manual block with no reason, `Blocked` for a relation-only block. */
export function blockedFaceText(
  input: Pick<AttentionInput, "blockedAt" | "blockedReason" | "now">,
): string {
  const full = (input.blockedReason ?? "").trim();
  if (full) {
    const reason = full.length > BLOCKED_LABEL_REASON_MAX
      ? `${full.slice(0, BLOCKED_LABEL_REASON_MAX - 1).trimEnd()}…`
      : full;
    return `Blocked · ${reason}`;
  }
  if (input.blockedAt != null && isManuallyBlocked({ blocked_at: input.blockedAt })) {
    return `Blocked ${formatBlockedDuration(blockedElapsedMs(input.blockedAt, input.now), 1)}`;
  }
  return "Blocked";
}

export function buildAttentionSignals(input: AttentionInput): AttentionSignal[] {
  const out: AttentionSignal[] = [];
  if (input.blocked && input.waitingUntil) {
    // #1842: neutral, never danger or warning. It takes the Blocked rung because it is what the block says now.
    const today = waitingToday(input.now);
    out.push({
      kind: "waiting", rank: input.relationBlocked ? 1.5 : 1, glyph: "blocked", tone: "secondary",
      text: waitingLine(input.waitingUntil, input.idleDays ?? 0, today),
      shortText: waitingShort(input.waitingUntil, today), srPrefix: "Waiting until",
    });
  }
  if (input.blocked && (!input.waitingUntil || input.relationBlocked)) {
    out.push({
      kind: "blocked", rank: 1, glyph: "blocked", tone: "danger",
      // While it waits, the manual reason belongs to the waiting signal; the lead is the relation's plain "Blocked".
      text: input.waitingUntil ? "Blocked" : blockedFaceText(input), shortText: "Blocked", srPrefix: "",
    });
  }
  const s = input.status;
  if (s?.kind === "overdue") {
    out.push({ kind: "overdue", rank: 2, glyph: "overdue", tone: "danger", text: s.text, shortText: s.shortText, srPrefix: s.shortSrPrefix });
  } else if (s?.kind === "due-soon") {
    out.push({ kind: "due-soon", rank: 3, glyph: "due-soon-flag", tone: "secondary", text: s.text, shortText: s.shortText, srPrefix: s.shortSrPrefix });
  }
  const p = input.planned;
  if (p?.kind === "planned-passed") {
    out.push({ kind: "planned-passed", rank: 4, glyph: null, tone: "warning", text: p.text, shortText: p.shortText, srPrefix: "" });
  } else if (p?.kind === "needed-now") {
    out.push({ kind: "needed-now", rank: 5, glyph: null, tone: "warning", text: p.text, shortText: p.shortText, srPrefix: "" });
  }
  if (s?.kind === "stale") {
    out.push({ kind: "stale", rank: 6, glyph: "stale", tone: "warning", text: s.text, shortText: s.shortText, srPrefix: s.shortSrPrefix });
  }
  if (p?.kind === "planned") {
    out.push({ kind: "planned", rank: 7, glyph: null, tone: "tertiary", text: p.text, shortText: p.shortText, srPrefix: "" });
  }
  if (input.entryUnmet > 0) {
    // Warning tone, never danger; never above rank 8 (#2656).
    out.push({ kind: "entry", rank: 8, glyph: "lock", tone: "warning", text: input.entryText, shortText: input.entryShortText, srPrefix: "" });
  }
  return out.sort((a, b) => a.rank - b.rank);
}

/** Words for a secondary signal's sr-only text ("Also overdue"). */
export function secondaryLabel(signal: AttentionSignal): string {
  switch (signal.kind) {
    case "blocked": return "Also blocked";
    case "waiting": return "Also waiting";
    case "overdue": return "Also overdue";
    case "due-soon": return "Also due soon";
    case "stale": return "Also stale";
    case "entry": return "Also has unmet entry requirements";
    // Lowercase only the sentence's first letter: the rest holds column names ("Planned for QA Review").
    default: return `Also ${signal.text.charAt(0).toLowerCase()}${signal.text.slice(1)}`;
  }
}

/** The leads a stale callout may join: the ones that outrank stale and are not about the planned date. */
const CALLOUT_LEADS: ReadonlySet<AttentionKind> = new Set(["blocked", "overdue", "due-soon"]);

export interface StaleCallout {
  /** Comfortable and Standard: `Stale 43d`, drawn after the lead as `· Stale 43d`. */
  text: string;
  /** Dense and compact: `43d`. */
  shortText: string;
  /** Screen-reader word before the short form. */
  srPrefix: string;
}

/**
 * #2911: the trailing `· Stale Nd` on the lead line. A card can be very stale and
 * still lead with Overdue, Due soon or Blocked; the 3x inset ring used to be the
 * only face cue for that, and it made a stale card look overdue. The ring is gone,
 * so the age joins the lead line instead, from 2x the threshold up (below 2x the
 * tint and the AgingCue meter carry it). `serverStale` (`card.is_stale`) must
 * agree, as for the Stale badge, because the stage is client-computed.
 */
export function staleCallout(
  lead: AttentionSignal | null,
  aging: { stage: string; idleDays: number },
  serverStale: boolean,
): StaleCallout | null {
  if (!lead || !CALLOUT_LEADS.has(lead.kind) || !serverStale) return null;
  if (aging.stage !== "stale2x" && aging.stage !== "stale3x") return null;
  const d = Math.max(0, aging.idleDays);
  return { text: staleCardFace(d, undefined, true), shortText: `${d}d`, srPrefix: "Stale " };
}

/** The whole lead line as words, callout included (`Due in 2 days · Stale 43d`). */
export function leadLineText(lead: AttentionSignal, callout: StaleCallout | null): string {
  return callout ? `${lead.text} · ${callout.text}` : lead.text;
}

export interface Attention {
  lead: AttentionSignal | null;
  secondary: AttentionSignal[];
}

export function buildAttention(input: AttentionInput): Attention {
  const [lead = null, ...secondary] = buildAttentionSignals(input);
  return { lead, secondary };
}
