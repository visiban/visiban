import type { ImportSkippedCounts, ImportSummary } from "../types";
import { NOT_INCLUDED_COPY } from "./richComment";

/** How long the post-import notice stays before dismissing itself. */
export const IMPORT_SKIPPED_TOAST_MS = 8000;

/**
 * What the notice reads. A board import and a group import (#2972) both fit;
 * the two last counts exist only for a group.
 */
export type ImportNoticeSummary = Pick<ImportSummary, "warnings" | "notices" | "files" | "members"> & {
  skipped: ImportSkippedCounts & { parent_links?: number; default_child_boards?: number };
};

/** How the notice opens for a board import; a group import passes its own lead. */
export const BOARD_IMPORTED_LEAD = "Board imported.";

/** "Group imported with 2 boards and 5 parent/child links." (#2972) */
export function groupImportLead(boards: number, links: number): string {
  const boardText = `${boards} ${boards === 1 ? "board" : "boards"}`;
  const linkText = links > 0 ? ` and ${links} parent/child ${links === 1 ? "link" : "links"}` : "";
  return `Group imported with ${boardText}${linkText}.`;
}

/** At most this many counts are spelled out; the rest collapse to "and N more". */
const MAX_LISTED = 3;

/**
 * The post-import notice copy, or `null` when nothing was skipped (#119):
 * "Board imported. Skipped: 12 cards, 30 comments, 4 card labels."
 * Movements, activity entries and (#2413) block and gate history are reported
 * together as history entries; card relations (#1448) are their own item.
 * Only non-zero counts, singular for 1, at most three then "and N more".
 * `lead` replaces "Board imported." for a group (#2972).
 */
export function formatImportSkipped(
  summary: ImportNoticeSummary | null | undefined,
  lead: string = BOARD_IMPORTED_LEAD,
): string | null {
  const skipped = summary?.skipped;
  if (!skipped) return null;
  const items: { n: number; one: string; many: string }[] = [
    { n: skipped.cards ?? 0, one: "card", many: "cards" },
    { n: skipped.comments ?? 0, one: "comment", many: "comments" },
    { n: skipped.checklist_items ?? 0, one: "checklist item", many: "checklist items" },
    { n: skipped.label_refs ?? 0, one: "card label", many: "card labels" },
    {
      n: (skipped.movements ?? 0) + (skipped.activities ?? 0)
        + (skipped.blocks ?? 0) + (skipped.gate_transitions ?? 0),
      one: "history entry",
      many: "history entries",
    },
    { n: skipped.relations ?? 0, one: "card relation", many: "card relations" },
    // #2761: a lane's default-team person who matched no user, and a board
    // setting (commitment column, rollup field) the file named but did not define.
    { n: skipped.team_members ?? 0, one: "default team member", many: "default team members" },
    { n: skipped.board_settings ?? 0, one: "board setting", many: "board settings" },
    // #1392: a person field value whose user matched nobody on the board.
    { n: skipped.person_values ?? 0, one: "person field value", many: "person field values" },
  ];
  const parts = items.filter(({ n }) => n > 0).map(({ n, one, many }) => `${n} ${n === 1 ? one : many}`);
  // Unmatched assignees (#2198) get their own sentence, ahead of the list: the
  // card or item was imported, only its assignee was dropped, so "Skipped"
  // would misstate it, and it must never fold into "and N more".
  const unmatched = unmatchedAssignees(summary);
  const assigneeSentence = unmatched > 0
    ? unmatched === 1
      ? "1 assignee didn't match a user and was left unassigned."
      : `${unmatched} assignees didn't match a user and were left unassigned.`
    : null;
  const filesSentences = skippedFilesSentences(summary);
  const linkSentences = unrestoredLinkSentences(summary);
  if (parts.length === 0 && !assigneeSentence && filesSentences.length === 0 && linkSentences.length === 0) return null;
  const sentences = [lead];
  if (assigneeSentence) sentences.push(assigneeSentence);
  // A dropped parent/child link (#2972) was not opted out either.
  sentences.push(...linkSentences);
  // Files the file listed but did not carry (#2897) get their own sentence for
  // the same reason: nothing was opted out, and it must not fold into "and N more".
  sentences.push(...filesSentences);
  if (parts.length > 0) {
    const listed = parts.slice(0, MAX_LISTED);
    const rest = parts.length - listed.length;
    if (rest > 0) listed.push(`and ${rest} more`);
    sentences.push(`Skipped: ${listed.join(", ")}.`);
  }
  return sentences.join(" ");
}

/**
 * The files and references an import could not keep (#2897), from
 * `import_summary.files`; 0 from servers and imports without the block.
 */
export function skippedFiles(
  summary: ImportNoticeSummary | null | undefined,
): { files: number; unsupported: number; references: number } {
  const files = summary?.files;
  return {
    files: files?.skipped ?? 0,
    unsupported: files?.unsupported ?? 0,
    references: files?.references_skipped ?? 0,
  };
}

/**
 * "3 files were not in this export; their places show “File not included”.",
 * "2 files had a type that cannot be imported; their places show “File not
 * included”." and "1 link was left out.", only for non-zero counts. Files not
 * in the export and files of a type that cannot be imported are separate
 * sentences: the fix for each differs. With file uploads turned off on the site,
 * the skipped files' sentence says that instead.
 */
function skippedFilesSentences(summary: ImportNoticeSummary | null | undefined): string[] {
  const { files, unsupported, references } = skippedFiles(summary);
  const out: string[] = [];
  if (files > 0 && summary?.files?.uploads_disabled) {
    out.push(files === 1
      ? `1 file was not imported because file uploads are turned off on this site; its place shows \u201c${NOT_INCLUDED_COPY}\u201d.`
      : `${files} files were not imported because file uploads are turned off on this site; their places show \u201c${NOT_INCLUDED_COPY}\u201d.`);
  } else if (files > 0) {
    out.push(files === 1
      ? `1 file was not in this export; its place shows \u201c${NOT_INCLUDED_COPY}\u201d.`
      : `${files} files were not in this export; their places show \u201c${NOT_INCLUDED_COPY}\u201d.`);
  }
  if (unsupported > 0) {
    out.push(unsupported === 1
      ? `1 file had a type that cannot be imported; its place shows \u201c${NOT_INCLUDED_COPY}\u201d.`
      : `${unsupported} files had a type that cannot be imported; their places show \u201c${NOT_INCLUDED_COPY}\u201d.`);
  }
  if (references > 0) {
    out.push(references === 1
      ? "1 link was left out."
      : `${references} links were left out.`);
  }
  return out;
}

/** Parent/child links and default child boards of a group export that were dropped (#2972); 0 for a board import. */
export function unrestoredLinks(summary: ImportNoticeSummary | null | undefined): number {
  return (summary?.skipped?.parent_links ?? 0) + (summary?.skipped?.default_child_boards ?? 0);
}

/** One sentence per kind that lost any: "2 parent/child links couldn't be restored." */
function unrestoredLinkSentences(summary: ImportNoticeSummary | null | undefined): string[] {
  const kinds: [number, string][] = [
    [summary?.skipped?.parent_links ?? 0, "parent/child link"],
    [summary?.skipped?.default_child_boards ?? 0, "child card destination"],
  ];
  return kinds.filter(([n]) => n > 0).map(([n, noun]) => `${n} ${noun}${n === 1 ? "" : "s"} couldn't be restored.`);
}

/**
 * How many card and checklist item assignees matched no user (#2198); 0 from
 * servers that predate the count. A notice reporting any stays until
 * dismissed: the user did not choose this loss and may need to reassign.
 */
export function unmatchedAssignees(summary: ImportNoticeSummary | null | undefined): number {
  return summary?.skipped?.assignees ?? 0;
}

/**
 * CSV import warnings (dropped custom-field values, swimlane conflicts), already
 * worded and capped by the server (#1449). Empty for JSON/Trello imports and for
 * a CSV import that dropped nothing (#1526).
 */
export function importWarnings(summary: ImportNoticeSummary | null | undefined): string[] {
  return (summary?.warnings ?? []).filter((w) => typeof w === "string" && w.trim() !== "");
}

/**
 * Facts about a JSON restore that lost nothing from the file (#2973), such as
 * the export restriction being reset to the default. Empty from servers that
 * predate them.
 */
export function importNotices(summary: ImportNoticeSummary | null | undefined): string[] {
  const server = (summary?.notices ?? []).filter((n) => typeof n === "string" && n.trim() !== "");
  return [...server, ...memberNotices(summary)];
}

const MEMBER_NAMES_SHOWN = 20;

/**
 * What an import with "Include board members" did (#1441), from
 * `import_summary.members` (present only when the option was sent). Unmatched
 * people are one count: the server does not say whether a name is unknown,
 * inactive or outside the importer's pool, and neither do we.
 */
export function memberNotices(summary: ImportNoticeSummary | null | undefined): string[] {
  const m = summary?.members;
  if (!m) return [];
  const notes: string[] = [];
  const names = (m.added_members ?? []).map((a) => `${a.username} (${a.role})`);
  const shown = names.slice(0, MEMBER_NAMES_SHOWN).join(", ");
  const more = names.length > MEMBER_NAMES_SHOWN ? `, and ${names.length - MEMBER_NAMES_SHOWN} more` : "";
  notes.push(
    m.added > 0
      ? `Members: ${m.added} of ${m.in_file} added: ${shown}${more}.`
      : `Members: none of the ${m.in_file} listed were added.`,
  );
  if (m.unmatched > 0) notes.push(`${m.unmatched} could not be matched to someone you can see and were skipped.`);
  if (m.role_capped > 0) notes.push(`${m.role_capped} named as admin joined as a member.`);
  if (m.skipped > 0) notes.push(`${m.skipped} skipped: repeated, already on the board, or not valid.`);
  return notes;
}

/**
 * How many values the warnings cover, for the screen-reader announcement. The
 * server caps the list and appends "\u2026and N more"; that entry stands for N
 * further warnings, not one (#1449).
 */
export function countImportWarnings(warnings: string[]): number {
  return warnings.reduce((total, w) => {
    const more = /^\u2026and (\d+) more$/.exec(w);
    return total + (more ? Number(more[1]) : 1);
  }, 0);
}

/** Lead-in for a notice that carries warnings but nothing was skipped. */
export const IMPORT_WARNINGS_HEADLINE = "Board imported, with import warnings:";

/** The same headline after another lead: "Group imported with 2 boards. Import warnings:" (#2972). */
export function importWarningsHeadline(lead: string): string {
  return lead === BOARD_IMPORTED_LEAD ? IMPORT_WARNINGS_HEADLINE : `${lead} Import warnings:`;
}

/** True when the import left anything out or raised warnings, i.e. the notice should be shown. */
export function hasImportSkips(summary: ImportNoticeSummary | null | undefined): boolean {
  return formatImportSkipped(summary) !== null || importWarnings(summary).length > 0 || importNotices(summary).length > 0;
}

/**
 * The summary to hand the notice for a sample-gallery import (#2198): samples
 * name `demo1`-`demo5` as assignees and are meant to import unassigned, so the
 * unmatched-assignee count is noise there. The API still counts them. Also for
 * a linked pair (#3507), whose dropped links are still reported.
 */
export function forSampleImport<T extends ImportNoticeSummary>(summary: T): T {
  const out = { ...summary };
  // Notices are about restoring a backup; a sample is not one.
  if (out.notices) out.notices = [];
  if (out.skipped?.assignees) out.skipped = { ...out.skipped, assignees: 0 };
  return out;
}
