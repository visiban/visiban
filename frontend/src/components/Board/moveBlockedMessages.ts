/**
 * Copy for card-placement refusals, shared by MoveBlockedToast and the inline
 * create/restore surfaces (#1428). Kept out of the component file so React
 * fast refresh keeps working (a component module must export only components).
 */
import type { MoveBlockedError } from "../../hooks/useBoard";
import type { EntryUnmetItem } from "../../types";
import { inlineOverrideHint, type OverrideEligibility } from "../../utils/forceOverride";
import { formatComparisonOperand, type OperandField } from "../../utils/entryRequirementsEditor";
import { formatGroupedExact } from "../../utils/exactNumber";

/** How many unmet requirements a "Needs:" line names before "and N more" (#1923 ux-design). */
const NEEDS_LIST_MAX = 3;

function formatOperand(operand: string | null): string {
  // Grouped en-US with exact rounding (#3016), as the settings editor shows it.
  return formatGroupedExact(String(operand ?? ""), 6);
}

/** The board's field definitions, for operands shown in their field's number format (#2718). Optional everywhere: without them an operand reads as a plain number. */
export type UnmetFields = readonly OperandField[] | null | undefined;

/**
 * One unmet entry requirement as a short phrase: "Amount more than 50,000",
 * "Win probability at most 20%", "MEDDIC complete" (#1923, #2718). With
 * `fields`, a number comparison's operand takes its field's format.
 */
export function unmetRequirementLabel(item: EntryUnmetItem, fields?: UnmetFields): string {
  const name = item.field_name ?? item.field_set_name ?? "A field";
  const bound = () => formatComparisonOperand(item.operand, fields?.find((f) => f.uid === item.field_uid));
  switch (item.operator) {
    case "set_complete": return `${item.field_set_name ?? name} complete`;
    case "gt": return `${name} more than ${bound()}`;
    case "gte": return `${name} at least ${bound()}`;
    case "lt": return `${name} less than ${bound()}`;
    case "lte": return `${name} at most ${bound()}`;
    case "min_count": {
      const n = Number(item.operand);
      return `${name} with at least ${formatOperand(item.operand)} choice${n === 1 ? "" : "s"}`;
    }
    case "satisfied": return `${name} done`;
    default: return `${name} filled`;
  }
}

/** "Needs: A, B and C." with at most three items, then "and N more" (#1923 ux-design). */
export function entryNeedsLine(unmet: EntryUnmetItem[], fields?: UnmetFields): string {
  const labels = unmet.map((u) => unmetRequirementLabel(u, fields));
  if (labels.length === 0) return "";
  const shown = labels.slice(0, NEEDS_LIST_MAX);
  const rest = labels.length - shown.length;
  if (rest > 0) return `Needs: ${shown.join(", ")} and ${rest} more.`;
  if (shown.length === 1) return `Needs: ${shown[0]}.`;
  return `Needs: ${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}.`;
}

/** "N entry requirement(s)" for counts in titles and toasts. */
export function entryRequirementCount(n: number): string {
  return `${n} entry requirement${n === 1 ? "" : "s"}`;
}

const SENTENCE_CODES = new Set<string>([
  "wip_limit_exceeded", "wip_hard_blocked", "weight_limit_exceeded",
  "swimlane_wip_limit_exceeded", "swimlane_wip_hard_blocked", "swimlane_weight_limit_exceeded",
  "class_wip_limit_exceeded", "class_wip_hard_blocked",
]);

/**
 * The server's `also` (#1923) as sentences for the toast's "Also:" line. The
 * server sends the other refusals' bodies; a client-predicted `also` is
 * already sentences, so strings pass through. Anything unrecognized is dropped
 * rather than rendered as "[object Object]".
 */
export function alsoSentences(also: unknown): string[] {
  if (!Array.isArray(also)) return [];
  const out: string[] = [];
  for (const item of also) {
    if (typeof item === "string") { out.push(item); continue; }
    const body = item as { code?: unknown; column_name?: unknown; unmet?: unknown } | null;
    if (!body || typeof body.code !== "string") continue;
    if (body.code === "entry_requirements_unmet") {
      const n = Array.isArray(body.unmet) ? body.unmet.length : 0;
      out.push(`"${String(body.column_name ?? "")}" has ${entryRequirementCount(n)} this card doesn't meet.`);
    } else if (SENTENCE_CODES.has(body.code)) {
      out.push(toastBody(body as MoveBlockedError));
    }
  }
  return out;
}

export function toastBody(error: MoveBlockedError, fields?: UnmetFields): string {
  if (error.code === "version_conflict") {
    return "This card was modified by another user. The board has been refreshed.";
  }
  if (error.code === "permission_denied" || error.code === "maintenance_mode" || error.code === "move_failed") {
    return error.detail;
  }
  if (error.code === "entry_requirements_unmet") return entryNeedsLine(error.unmet, fields) || error.detail;
  if (error.code === "wip_limit_exceeded" || error.code === "wip_hard_blocked") {
    const s = error.wip_limit !== 1 ? "s" : "";
    return `"${error.column_name}" is at its limit of ${error.wip_limit} card${s} (${error.current_count} active).`;
  }
  // Swimlane (row) limits (#1150) name the row, which is what the limit is on.
  if (error.code === "swimlane_wip_limit_exceeded" || error.code === "swimlane_wip_hard_blocked") {
    const s = error.wip_limit !== 1 ? "s" : "";
    return `Swimlane "${error.swimlane_name}" is at its limit of ${error.wip_limit} card${s} (${error.current_count} active).`;
  }
  // A class limit (#1103) names the class: the column itself may have room.
  if (error.code === "class_wip_limit_exceeded" || error.code === "class_wip_hard_blocked") {
    const s = error.wip_limit !== 1 ? "s" : "";
    return `"${error.column_name}" is at its ${error.class_name} limit of ${error.wip_limit} card${s} (${error.current_count} active).`;
  }
  const proposed = error.current_weight + error.card_weight;
  if (error.code === "swimlane_weight_limit_exceeded") {
    return `Swimlane "${error.swimlane_name}" has ${error.current_weight} weight — adding this card (+${error.card_weight}) would reach ${proposed} of ${error.weight_limit}.`;
  }
  return `"${error.column_name}" has ${error.current_weight} weight — adding this card (+${error.card_weight}) would reach ${proposed} of ${error.weight_limit}.`;
}

/** Codes of the eight limit refusals (column, swimlane and class). */
const LIMIT_REFUSAL_CODES = new Set<string>([
  "wip_limit_exceeded", "wip_hard_blocked", "weight_limit_exceeded",
  "swimlane_wip_limit_exceeded", "swimlane_wip_hard_blocked", "swimlane_weight_limit_exceeded",
  "class_wip_limit_exceeded", "class_wip_hard_blocked",
]);

/** The container a limit refusal is on: the column, or the swimlane for the three swimlane codes (#3231). */
function limitContainer(error: LimitRefusal): string {
  return error.code.startsWith("swimlane_") ? (error as { swimlane_name: string }).swimlane_name : (error as { column_name: string }).column_name;
}

/**
 * Whether the reader is a board admin, who must not be told to ask one (#3697). A surface with a force action
 * passes `eligibility`, which says so itself; one without passes `isAdmin`. Unknown reads as a member.
 */
function readerIsAdmin(eligibility: OverrideEligibility | undefined, isAdmin: boolean): boolean {
  return eligibility ? eligibility.kind === "admin" : isAdmin;
}

/** The next step for a class limit (#1103): only a card of that class makes room, so the class is named. */
function classNextStep(error: ClassLimitRefusal, eligibility: OverrideEligibility | undefined, isAdmin: boolean): string | null {
  const move = `ove a card with class "${error.class_name}" out of "${error.column_name}"`;
  if (isHardLimit(error.code)) return `To unblock, m${move}, or ${readerIsAdmin(eligibility, isAdmin) ? "raise the limit in Column settings" : "ask an admin to raise the class limit"}.`;
  if (!eligibility) return `M${move} first, or ${isAdmin ? "raise the limit in Column settings" : "ask a board admin to raise the limit"}.`;
  return eligibility.kind === "none" ? `M${move} first, or ask a board admin to move it anyway.` : null;
}

export const NEXT_STEP_HARD = (name: string) => `To unblock, move a card out of "${name}", or ask an admin to raise the WIP limit.`;
export const NEXT_STEP_SOFT_NO_OVERRIDE = (name: string) => `Move a card out of "${name}" first, or ask a board admin to move it anyway.`;
export const NEXT_STEP_SOFT_INLINE = (name: string) => `Move a card out of "${name}" first, or ask a board admin to raise the limit.`;
/**
 * Where there is no force action (inline add/restore, or any surface in Hard mode) a board admin is pointed at the
 * limit's settings: Column settings, or Edit swimlane for a swimlane limit.
 */
export const NEXT_STEP_SOFT_INLINE_ADMIN = (name: string, swimlane = false) => `Move a card out of "${name}" first, or raise the limit in ${swimlane ? "Edit swimlane" : "Column settings"}.`;
export const NEXT_STEP_HARD_ADMIN = (name: string, swimlane = false) => `To unblock, move a card out of "${name}", or raise the limit in ${swimlane ? "Edit swimlane" : "Column settings"}.`;

export const ENTRY_NEXT_STEP_BLOCK = "A board admin can move it anyway.";
export const ENTRY_NEXT_STEP_HARD = "No one can override this column's requirements. Only a board admin can change them.";
/** Hard mode on a surface that passes eligibility, for a board admin (#3697). */
export const ENTRY_NEXT_STEP_HARD_ADMIN = "No one can override this column's requirements. Change them in Column settings.";
/** Create and the child-card picker have no override for an entry refusal, so Block and Hard read the same. */
export const ENTRY_NEXT_STEP_INLINE = "Only a board admin can change this column's requirements.";
/** The same for a board admin, who is that person (#3663). */
export const ENTRY_NEXT_STEP_INLINE_ADMIN = "Change this column's requirements in Column settings.";
/** An archived card can't be edited, so in Hard mode only changed requirements let it back in (#3663). */
export const RESTORE_NEXT_STEP_HARD = "No one can override this column's requirements. To let the card back in, ask a board admin to change them.";
export const RESTORE_NEXT_STEP_HARD_ADMIN = "No one can override this column's requirements. To let the card back in, change them in Column settings.";

/** Who can clear an entry refusal (#3626). Null when the viewer has Move anyway, or `overrideHint` already names who to ask. */
export function entryNextStep(mode: "block" | "hard", eligibility?: OverrideEligibility, isAdmin = false): string | null {
  if (!eligibility) return isAdmin ? ENTRY_NEXT_STEP_INLINE_ADMIN : ENTRY_NEXT_STEP_INLINE;
  if (mode === "hard") return readerIsAdmin(eligibility, isAdmin) ? ENTRY_NEXT_STEP_HARD_ADMIN : ENTRY_NEXT_STEP_HARD;
  return eligibility.kind === "none" ? ENTRY_NEXT_STEP_BLOCK : null;
}

/**
 * The one next-step sentence for a limit refusal, shared by the toast and the inline add/restore
 * surfaces so they cannot disagree (#3231). Null when the viewer has a Move anyway button (admin,
 * assignee) or when `overrideHint` already names who to ask (self_assigned, other_member).
 */
export function limitNextStep(error: LimitRefusal, eligibility?: OverrideEligibility, isAdmin = false): string | null {
  if (isClassLimit(error)) return classNextStep(error, eligibility, isAdmin);
  const name = limitContainer(error);
  const swimlane = error.code.startsWith("swimlane_");
  if (isHardLimit(error.code)) return readerIsAdmin(eligibility, isAdmin) ? NEXT_STEP_HARD_ADMIN(name, swimlane) : NEXT_STEP_HARD(name);
  if (!eligibility) return isAdmin ? NEXT_STEP_SOFT_INLINE_ADMIN(name, swimlane) : NEXT_STEP_SOFT_INLINE(name);
  return eligibility.kind === "none" ? NEXT_STEP_SOFT_NO_OVERRIDE(name) : null;
}

/** What a limit refusal is on, as a phrase: `"Doing"`, `swimlane "East"`; null when the body does not name it. */
function namedContainer(error: LimitRefusal): { kind: "column" | "swimlane" | "class"; name: string; phrase: string } | null {
  const swimlane = error.code.startsWith("swimlane_");
  const name = limitContainer(error);
  if (!name) return null;
  if (swimlane) return { kind: "swimlane", name, phrase: `swimlane "${name}"` };
  if (isClassLimit(error)) return error.class_name ? { kind: "class", name: `${name}\n${error.class_name}`, phrase: `"${name}"` } : null;
  return { kind: "column", name, phrase: `"${name}"` };
}

/**
 * The clause and next step for one or more limit refusals in a partial-failure sentence (#3262):
 * "{n} of {m} cards could not be moved — {clause}. {next}". One container gets the single-card next step;
 * several of one kind name the first in `order` (board order) and count the rest. Null when the bodies or
 * `order` cannot say which, or the refusals are on different kinds, so the caller keeps its generic wording.
 */
export function limitFailureSummary(
  refusals: LimitRefusal[], isAdmin = false, order?: { column?: string[]; swimlane?: string[] },
): { clause: string; next: string } | null {
  const named = refusals.map((r) => namedContainer(r));
  if (named.length === 0 || named.some((c) => c === null)) return null;
  const all = named as NonNullable<(typeof named)[number]>[];
  const kind = all[0].kind;
  if (all.some((c) => c.kind !== kind)) return null;
  const names = [...new Set(all.map((c) => c.name))];
  // A hard refusal decides the next step: nobody can move past it.
  const lead = refusals.find((r) => isHardLimit(r.code)) ?? refusals[0];
  if (names.length === 1) {
    // A weight refusal can leave room for a lighter card, so it is not "at" the limit.
    const clause = isClassLimit(lead) ? `${all[0].phrase} is at its ${lead.class_name} limit`
      : refusals.every((r) => r.code.endsWith("weight_limit_exceeded")) ? `${all[0].phrase} would go over its weight limit`
      : `${all[0].phrase} is at its limit`;
    return { clause, next: limitNextStep(lead, undefined, isAdmin) ?? "" };
  }
  if (kind === "class") return null;
  const positions = order?.[kind];
  if (!positions || names.some((n) => !positions.includes(n))) return null;
  const first = [...names].sort((a, b) => positions.indexOf(a) - positions.indexOf(b))[0];
  const others = names.length - 1;
  const clause = `${all.find((c) => c.name === first)!.phrase} and ${others} other ${kind}${others === 1 ? "" : "s"} are at their limit`;
  const hard = isHardLimit(lead.code);
  const where = kind === "swimlane" ? "Edit swimlane" : "Column settings";
  const raise = isAdmin ? `raise the limits in ${where}` : hard ? "ask an admin to raise the WIP limits" : "ask a board admin to raise the limits";
  return { clause, next: hard ? `To unblock, make room in each, or ${raise}.` : `Make room in each first, or ${raise}.` };
}

/** True for the hard WIP refusals, which no role can override. */
export function isHardLimit(code: string): boolean {
  return code === "wip_hard_blocked" || code === "swimlane_wip_hard_blocked" || code === "class_wip_hard_blocked";
}

export function toastTitle(error: MoveBlockedError): string {
  if (error.code === "version_conflict") return "Card was updated";
  if (error.code === "move_failed") return "Move failed";
  if (error.code === "permission_denied") return "Cannot move this card";
  // Fixed, non-admin-authored lead sentence (#1127) — distinguishes an
  // instance-wide, temporary, systemic block from a personal permission
  // error. Do not let the operator's free-text `detail` (rendered in
  // toastBody below) stand in for this: a terse or generic operator
  // message must not read as "you personally did something wrong".
  if (error.code === "maintenance_mode") return "The instance is temporarily read-only";
  if (error.code === "wip_hard_blocked") return "Column at capacity — no exceptions";
  if (error.code === "swimlane_wip_hard_blocked") return "Swimlane at capacity — no exceptions";
  if (error.code === "class_wip_hard_blocked") return "Class at capacity — no exceptions";
  if (error.code === "class_wip_limit_exceeded") return "Class limit reached";
  if (error.code === "entry_requirements_unmet") return `Can't move to ${error.column_name}`;
  return error.code === "wip_limit_exceeded" || error.code === "swimlane_wip_limit_exceeded"
    ? "WIP limit reached"
    : "Weight limit reached";
}

/**
 * One-line reason for a WIP/weight-limit 409 on a non-move path (#1428).
 *
 * Card create returns the move endpoint's limit bodies verbatim, so it
 * reuses this toast's own title and body copy rather than inventing a
 * second wording. Returns null for anything that is not one of the eight
 * limit codes, so callers keep their existing generic message for every other
 * failure. No override is offered: the inline surfaces have no force action.
 */
export function limitBlockedMessage(err: unknown, fields?: UnmetFields, withNextStep = true, isAdmin = false): string | null {
  const entry = entryRefusal(err);
  if (entry) return `${toastTitle(entry)}: ${toastBody(entry, fields)}${withNextStep ? ` ${entryNextStep(entry.mode, undefined, isAdmin)}` : ""}`;
  const data = limitRefusal(err);
  if (data === null) return null;
  const next = withNextStep ? limitNextStep(data, undefined, isAdmin) : null;
  return `${toastTitle(data)}: ${toastBody(data)}${next ? ` ${next}` : ""}`;
}

/**
 * A refused restore from the archive (#3663): what stops the card, every other limit it trips, and the next step for
 * this viewer. `overridable` when the server would take an override from someone who may give one; `needsReason` when
 * that override needs a reason whoever gives it. Null for anything but a limit or entry refusal.
 */
export function restoreRefusal(
  err: unknown, eligibility: OverrideEligibility, fields?: UnmetFields,
): { message: string; overridable: boolean; needsReason: boolean } | null {
  const entry = entryRefusal(err);
  const limit = limitRefusal(err);
  const refusal = entry ?? limit;
  if (!refusal) return null;
  const isAdmin = eligibility.kind === "admin";
  const hard = entry ? entry.mode === "hard" : isHardLimit(refusal.code);
  const also = alsoSentences((refusal as { also?: unknown }).also);
  let next: string | null = null;
  // An assignee who may override has the button, and is not sent to a board admin.
  if (limit) next = !hard && eligibility.kind === "assignee" ? null : limitNextStep(limit, undefined, isAdmin);
  else if (hard) next = isAdmin ? RESTORE_NEXT_STEP_HARD_ADMIN : RESTORE_NEXT_STEP_HARD;
  else if (isAdmin) next = ENTRY_NEXT_STEP_INLINE_ADMIN;
  return {
    message: [
      `${entry ? `Can't return to ${entry.column_name}` : toastTitle(refusal)}: ${toastBody(refusal, fields)}`,
      also.length > 0 ? `Also: ${also.join(" ")}` : null,
      next,
      hard ? null : inlineOverrideHint(eligibility, "unarchive"),
    ].filter(Boolean).join(" "),
    overridable: !hard,
    needsReason: entry !== null,
  };
}

/** The typed 409 body of an entry-requirements refusal (#1923), or null for anything else. */
export function entryRefusal(err: unknown): Extract<MoveBlockedError, { code: "entry_requirements_unmet" }> | null {
  const response = (err as { response?: { status?: number; data?: unknown } } | null)?.response;
  const data = response?.data as MoveBlockedError | undefined;
  if (response?.status !== 409 || data?.code !== "entry_requirements_unmet") return null;
  return { ...data, unmet: Array.isArray(data.unmet) ? data.unmet : [], also: alsoSentences(data.also) };
}

/** The eight limit refusal bodies (WIP soft, WIP hard, weight; column and swimlane; class WIP soft and hard, #1103). */
export type LimitRefusal = Extract<
  MoveBlockedError,
  {
    code:
      | "wip_limit_exceeded" | "wip_hard_blocked" | "weight_limit_exceeded"
      | "swimlane_wip_limit_exceeded" | "swimlane_wip_hard_blocked" | "swimlane_weight_limit_exceeded"
      | "class_wip_limit_exceeded" | "class_wip_hard_blocked";
  }
>;

/** A refusal by the column's limit for the card's class (#1103). */
export type ClassLimitRefusal = Extract<MoveBlockedError, { code: "class_wip_limit_exceeded" | "class_wip_hard_blocked" }>;

export function isClassLimit(refusal: LimitRefusal): refusal is ClassLimitRefusal {
  return refusal.code === "class_wip_limit_exceeded" || refusal.code === "class_wip_hard_blocked";
}

/**
 * The typed 409 body of a column-limit refusal, or null for anything else
 * (another 409 code, a non-409 status, a network error). Shared by
 * limitBlockedMessage and CardDetail's Move popover, which needs the body to
 * show the limit's numbers and decide whether to offer the admin override
 * (#1772).
 */
export function limitRefusal(err: unknown): LimitRefusal | null {
  const response = (err as { response?: { status?: number; data?: unknown } } | null)?.response;
  if (response?.status !== 409) return null;
  const data = response.data as MoveBlockedError | undefined;
  if (!data || !LIMIT_REFUSAL_CODES.has(data.code)) return null;
  return data as LimitRefusal;
}

/**
 * The numbers behind a limit refusal, for a surface that already names the
 * column in its own message (CardDetail's Move popover, #1772). Never repeats
 * the column name; pluralization matches toastBody.
 */
export function limitCounts(refusal: LimitRefusal): string {
  if (refusal.code === "swimlane_weight_limit_exceeded") {
    return `Swimlane "${refusal.swimlane_name}": weight would reach ${refusal.current_weight + refusal.card_weight} of ${refusal.weight_limit} (this card +${refusal.card_weight}).`;
  }
  if (refusal.code === "swimlane_wip_limit_exceeded" || refusal.code === "swimlane_wip_hard_blocked") {
    // The popover names the column, so the row is named here (#1150).
    const s = refusal.wip_limit !== 1 ? "s" : "";
    return `Swimlane "${refusal.swimlane_name}": limit ${refusal.wip_limit} card${s}, ${refusal.current_count} active.`;
  }
  if (isClassLimit(refusal)) {
    const s = refusal.wip_limit !== 1 ? "s" : "";
    return `${refusal.class_name} limit ${refusal.wip_limit} card${s}, ${refusal.current_count} active.`;
  }
  if (refusal.code === "weight_limit_exceeded") {
    return `Weight would reach ${refusal.current_weight + refusal.card_weight} of ${refusal.weight_limit} (this card +${refusal.card_weight}).`;
  }
  const s = refusal.wip_limit !== 1 ? "s" : "";
  return `Limit ${refusal.wip_limit} card${s}, ${refusal.current_count} active.`;
}
