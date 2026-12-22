import { staleAtLimit, staleClockNote, staleIdleAge } from "./staleness";
/**
 * Card aging: a graduated severity ramp driven by how long a card has been
 * idle, measured in multiples of the board's `staleness_threshold_days` (#1841).
 *
 * | Stage      | Ratio (idle / threshold)        | Hue    |
 * |------------|---------------------------------|--------|
 * | `none`     | below the warning point          | —      |
 * | `warning`  | warning point ≤ ratio < 1.0      | yellow |
 * | `stale`    | 1.0 ≤ ratio < 2.0                | orange |
 * | `stale2x`  | 2.0 ≤ ratio < 3.0                | red    |
 * | `stale3x`  | ratio ≥ 3.0                      | deep red |
 *
 * Every lower bound is inclusive: a card exactly at an edge is in the higher
 * stage. The multiples are fixed on purpose (no board setting) until the fixed
 * ramp proves insufficient.
 *
 * The ratio is not capped, so a card idle 15 days and one idle 150 days no
 * longer look identical — the whole reason for the ramp. There is no green
 * stage: color means "needs attention", never "good".
 *
 * Color is not the only signal (WCAG 1.4.1): the card's badge and its
 * hover/keyboard-focus tooltip state the idle days, the `AgingCue` meter marks
 * every tinted stage by shape where the badge is absent (#1843, #1863), and
 * from 2x a `· Stale Nd` callout joins an overdue, due-soon or blocked lead
 * line (#2911). No stage draws a ring or border: a red outline means overdue
 * only (#2911 reversed the 3x inset ring). The body-opacity step (100 → 90 → 85) is
 * a weak supplementary cue only; 1–2x vs 2–3x share opacity-85 and differ by
 * hue and text.
 */

export type AgingStage = "none" | "warning" | "stale" | "stale2x" | "stale3x";

const DAY_MS = 86_400_000;

/**
 * The fraction of the threshold at which the warning stage begins, or `null`
 * when the warning stage is off.
 *
 * `stale_warning_pct` is the percentage of the threshold a card has *used*
 * before the warning appears (settings copy and model help_text). Earlier code
 * computed `1 - pct / 100`, which agreed with the contract only at the default
 * 50% (#1841). `0` turns the warning stage off: read literally it would tint
 * every card, including one moved a second ago, which contradicts "fresh cards
 * stay uncolored". `100` leaves the warning stage empty because it coincides
 * with the stale edge.
 */
export function warningFraction(warningPct: number): number | null {
  if (!(warningPct > 0)) return null;
  return Math.min(100, warningPct) / 100;
}

/** Maps an uncapped idle ratio onto a stage. Shared by the card tint and the analytics heatmap. */
export function agingStage(ratio: number, warningPct: number): AgingStage {
  if (ratio >= 3) return "stale3x";
  if (ratio >= 2) return "stale2x";
  if (ratio >= 1) return "stale";
  const warn = warningFraction(warningPct);
  if (warn !== null && ratio >= warn) return "warning";
  return "none";
}

/**
 * Classes per stage. `metaClass` goes on the card's metadata row whenever a tint
 * is shown (#1844): `card-aging-meta` (index.css) rescopes the metadata text
 * tokens (`fg-tertiary`, `fg-muted`, `fg-faint`, `info`, `danger`, `success`) to on-tint
 * values for that subtree, because each of them falls below 4.5:1 on at least
 * one tinted stage. before #2030, `fg-muted` was 3.07:1 on an untinted dark card, so
 * no overlay alpha or body opacity could fix it; only the text tone can. Since
 * #1862 the untinted row uses `fg-tertiary` for that text instead.
 */
export const AGING_STAGE_CLASSES: Record<AgingStage, { overlayClass: string | null; bodyOpacityClass: string; metaClass: string }> = {
  none: { overlayClass: null, bodyOpacityClass: "", metaClass: "" },
  warning: { overlayClass: "absolute inset-0 rounded-md pointer-events-none bg-warning-emphasis/10", bodyOpacityClass: "opacity-90", metaClass: "card-aging-meta" },
  stale: { overlayClass: "absolute inset-0 rounded-md pointer-events-none bg-stale-tint/15", bodyOpacityClass: "opacity-85", metaClass: "card-aging-meta" },
  stale2x: { overlayClass: "absolute inset-0 rounded-md pointer-events-none bg-danger/15", bodyOpacityClass: "opacity-85", metaClass: "card-aging-meta" },
  // #2911: no inset ring at 3x; the only red outline on a card is the overdue border.
  stale3x: { overlayClass: "absolute inset-0 rounded-md pointer-events-none bg-stale-severe/20", bodyOpacityClass: "opacity-85", metaClass: "card-aging-meta" },
};

/**
 * The timestamp a card ages from: when it entered its current column, else its
 * last movement, else (a card imported with no movement at all) its creation
 * time. This mirrors the server's stale clock (#2913), so a swimlane or
 * sub-column move does not reset the age and re-entering a column does. Done
 * columns send no `column_entered_at`, and their cards show no aging anyway.
 * A planned child has none while planned and, after its release, ages from
 * the later of that and its release (#2371).
 */
export function agingReference(card: {
  column_entered_at?: string | null;
  last_moved_at: string | null;
  created_at: string;
  planned?: boolean;
  planned_released_at?: string | null;
}): string | null {
  // A planned child (#2371) is not idle, it is waiting for its parent: no reference, so no tint or clock.
  if (card.planned === true) return null;
  const base = card.column_entered_at ?? card.last_moved_at ?? card.created_at ?? null;
  // Once released, it ages from the later of that and its release, as the server's is_stale does.
  const released = card.planned_released_at ?? null;
  if (released && (!base || Date.parse(released) > Date.parse(base))) return released;
  return base;
}

export interface AgingTint {
  stage: AgingStage;
  /** Idle time divided by the threshold, uncapped. 0 when the card has no reference time. */
  ratio: number;
  /** Whole days since the card entered its column (see `agingReference`). */
  idleDays: number;
  overlayClass: string | null;
  bodyOpacityClass: string;
  /** Scopes metadata text to on-tint tones while a tint is shown (#1844). Empty when untinted. */
  metaClass: string;
}

export function agingTint(
  lastMovedAt: string | null,
  thresholdDays: number,
  warningPct: number,
  now: number = Date.now(),
  // #1842: a card waiting until a date is not aging: no stage and no ratio, but its idle days are still told.
  paused = false,
): AgingTint {
  if (!lastMovedAt) return { stage: "none", ratio: 0, idleDays: 0, ...AGING_STAGE_CLASSES.none };
  const days = Math.max(1, thresholdDays); // prevent division by zero
  const idleMs = Math.max(0, now - new Date(lastMovedAt).getTime());
  if (paused) return { stage: "none", ratio: 0, idleDays: Math.floor(idleMs / DAY_MS), ...AGING_STAGE_CLASSES.none };
  const ratio = idleMs / (days * DAY_MS);
  const stage = agingStage(ratio, warningPct);
  return { stage, ratio, idleDays: Math.floor(idleMs / DAY_MS), ...AGING_STAGE_CLASSES[stage] };
}

/** Past the threshold: the stale rungs, not the hollow warning rung before it (#1863). */
export function isStaleStage(stage: AgingStage): boolean {
  return stage === "stale" || stage === "stale2x" || stage === "stale3x";
}

/**
 * Hover text for the aging tint. States the idle days (WCAG 1.4.1: the tint is
 * never the only signal) and, past the threshold, how many multiples of it.
 *
 * "Stale" is only claimed when the server agrees (`serverStale`, from
 * `card.is_stale`): the tint is client-computed from `agingReference` (column
 * entry) and the two can disagree by a day at the edge, so a client-only stale tint reads
 * the idle and "stale at" parts (`staleIdleAge`, `staleAtLimit`) instead of asserting a verdict the badge does not
 * show. The ramp reports age, not that the card is stuck.
 */
// #3200: the clock note follows the card's real clock start (released from planned, else column entry).
const clockNote = (releasedOn: string | null | undefined): string => staleClockNote(releasedOn).replace(/\.$/, "");

export function formatAgingTooltip(
  aging: AgingTint,
  thresholdDays: number,
  warningPct: number,
  serverStale: boolean,
  blockerCount: number,
  // #1149: the blocked note covers the manual + relation union, like the
  // card-face indicator. Optional so existing callers keep their output.
  manuallyBlocked = false,
  // #2913: names the column whose number applies and where it comes from.
  // #3194: `reader` = the viewer cannot configure columns; the summary is then the fact alone and
  // the ramp numbers that would reveal the threshold (warning point, the multiple) are left out.
  column?: { name: string; summary: string; reader?: boolean; releasedOn?: string | null }
): string | null {
  if (aging.stage === "none") return null;
  const thresh = Math.max(1, thresholdDays);
  const parts: string[] = [];
  if (column?.reader) {
    parts.push(column.summary, clockNote(column.releasedOn));
  } else if (column) {
    // #3177: lead with the shared stale sentence, then the idle time, then the ramp numbers the
    // sentence does not carry (warning point before the threshold, the multiple past it).
    // #3200: the admin summary carries the exact age, the limit and the source, so no separate idle part.
    parts.push(column.summary);
    if (aging.stage === "warning") {
      const warn = warningFraction(warningPct) ?? 0;
      parts.push(`warning at ${Math.floor(thresh * warn)}d`);
    } else if (isStaleStage(aging.stage) && serverStale) {
      // Only when the server agrees: the summary then says "Stale after...", so the multiple cannot contradict it.
      parts.push(`${(Math.floor(aging.ratio * 10) / 10).toFixed(1)}× the ${thresh}d threshold`);
    }
    parts.push(clockNote(column.releasedOn));
  } else if (aging.stage === "warning") {
    const warn = warningFraction(warningPct) ?? 0;
    // Floor, like idleDays: whenever the tint shows, "warning at" can never
    // exceed "Idle" (rounding put 10.5d at "11d" while a 10.6d card was tinted).
    parts.push(staleIdleAge(aging.idleDays), `warning at ${Math.floor(thresh * warn)}d`, staleAtLimit(thresh));
  } else if (serverStale) {
    // Floor to one decimal so a card at 2.96x never reads "3.0×" while still in the 2x stage.
    const multiple = (Math.floor(aging.ratio * 10) / 10).toFixed(1);
    parts.push("Stale", `${aging.idleDays}d`, `${multiple}× the ${thresh}d threshold`);
  } else {
    parts.push(staleIdleAge(aging.idleDays), staleAtLimit(thresh));
  }
  if (isStaleStage(aging.stage) && (blockerCount > 0 || manuallyBlocked)) {
    const byCards = blockerCount === 1 ? "1 card" : `${blockerCount} cards`;
    parts.push(
      !manuallyBlocked ? `blocked by ${byCards}`
        : blockerCount > 0 ? `blocked, also by ${byCards}`
          : "blocked"
    );
  }
  return parts.join(" · ");
}

/**
 * Text tone for the card-face "Stale" urgency badge. The badge sits on the
 * card's aging tint, so it uses the on-tint token of the stage's hue (#1550)
 * rather than plain `text-warning`, which falls below 4.5:1 on a tint.
 */
export function staleBadgeToneClass(stage: AgingStage): string {
  return stage === "stale2x" || stage === "stale3x" ? "text-danger-on-tint" : "text-warning-on-tint";
}

export type UrgencyTone = "danger" | "warning" | "info";

/**
 * Text tone for a non-stale urgency badge (overdue, due-soon, recent) given
 * the card's aging stage. On an untinted card danger and info use their plain
 * tokens and warning uses `warning-on-tint` (plain orange-600 was 3.56:1 before #2029). On
 * a tint the on-tint token of the badge's hue applies (#1550), except that on
 * the red 2x/3x stages amber `warning-on-tint` drops to 4.38:1 / 3.94:1 in
 * light mode, so a warning-toned badge (due-soon) takes `danger-on-tint`
 * there; its status-line text ("Due soon" / the date) still tells it apart from an overdue one.
 * Literal class names so Tailwind's JIT sees them.
 */
export function urgencyBadgeToneClass(tone: UrgencyTone, stage: AgingStage): string {
  // Untinted warning is `warning-on-tint`, not plain `text-warning`: orange-600 is
  // 3.56:1 on a white card before #2029, `warning-on-tint` 7.31:1 (#871, § System signals).
  if (stage === "none") {
    if (tone === "warning") return "text-warning-on-tint";
    return tone === "danger" ? "text-danger" : "text-info";
  }
  if (tone === "info") return "text-info-on-tint";
  if (tone === "danger" || stage === "stale2x" || stage === "stale3x") return "text-danger-on-tint";
  return "text-warning-on-tint";
}

/** Returns the number of whole days since lastMovedAt. Returns 0 if null. */
export function idleDays(lastMovedAt: string | null): number {
  if (!lastMovedAt) return 0;
  return Math.floor((Date.now() - new Date(lastMovedAt).getTime()) / DAY_MS);
}
