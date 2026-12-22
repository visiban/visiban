/**
 * Whether a Card-tab section has something in it (#2905, spec #2893 § States).
 *
 * - `unknown`: still loading, or the count has not arrived. Renders nothing: no
 *   heading count, no empty state and no add action, so a slow
 *   read never flashes an empty section that then fills.
 * - `failed`: the read failed. The section shows its failure with Retry and is
 *   never offered as empty (a failed read is not "nothing here").
 * - `empty`: read, and nothing there. The section's add action is offered in
 *   the phone bar's Add list (and in #3305's "Add to this card" row).
 * - `present`: read, with at least one item.
 *
 * Failure wins over loading: a retry that is still running keeps the failure
 * shown until it succeeds.
 */
export type CardSectionPresence = "unknown" | "failed" | "empty" | "present";

export function cardSectionPresence({ loading = false, failed = false, count }: {
  loading?: boolean;
  failed?: boolean;
  count: number | null | undefined;
}): CardSectionPresence {
  if (failed) return "failed";
  if (loading || count === null || count === undefined) return "unknown";
  return count > 0 ? "present" : "empty";
}

export type CardAddActionKey = "checklist" | "link" | "file" | "related";

export const CARD_ADD_ACTION_LABELS: Record<CardAddActionKey, string> = {
  checklist: "Checklist",
  link: "Link",
  file: "File or image",
  related: "Related card",
};

/**
 * The phone bar's Add list (#2905), in order: one action per section that is
 * switched on for the board (#2891) and read as `empty`. It mirrors the rules of
 * the "Add to this card" row, which #3305 owns (owner ruling 2026-12-20), so the
 * bar and the row never disagree.
 *
 * - Viewers (`canAdd` false) get none, so the bar offers no Add for them.
 * - Demo mode (#1179) never offers Link, File or image or Related card: the
 *   demo's server fences refuse links, uploads and relations (#1193). Checklist stays.
 * - Uploads switched off by the site administrator drop File or image only.
 */
export function cardAddActions({ canAdd, demoMode, uploadsOff, checklistOn, relationsOn, checklist, links, connected }: {
  canAdd: boolean;
  demoMode: boolean;
  uploadsOff: boolean;
  checklistOn: boolean;
  relationsOn: boolean;
  checklist: CardSectionPresence;
  links: CardSectionPresence;
  connected: CardSectionPresence;
}): CardAddActionKey[] {
  if (!canAdd) return [];
  const out: CardAddActionKey[] = [];
  if (checklistOn && checklist === "empty") out.push("checklist");
  if (!demoMode && links === "empty") {
    out.push("link");
    if (!uploadsOff) out.push("file");
  }
  if (!demoMode && relationsOn && connected === "empty") out.push("related");
  return out;
}
