import { useEffect, useRef } from "react";
import { useToast } from "../../contexts/useToast";
import {
  BOARD_IMPORTED_LEAD,
  formatImportSkipped,
  IMPORT_SKIPPED_TOAST_MS,
  countImportWarnings,
  importNotices,
  importWarnings,
  importWarningsHeadline,
  skippedFiles,
  unmatchedAssignees,
  unrestoredLinks,
  type ImportNoticeSummary,
} from "../../utils/importSummary";

interface Props {
  summary: ImportNoticeSummary;
  /** Replaces "Board imported." when something else was: a group (#2972). */
  lead?: string;
  onDismiss: () => void;
}

export const IMPORT_TOAST_KEY = "import-summary";

/**
 * Informational notice shown on the new board after an import left something
 * out (#119) or dropped values (CSV `import_summary.warnings`, #1526), as an
 * `info` toast in the shared region (frontend/CLAUDE.md § Post-import notice
 * for the content, § Toasts for placement and timing). Informational tone,
 * never amber: the import succeeded and there is nothing for the user to act
 * on, even when it reports dropped values. Raises nothing when there is
 * nothing to report.
 *
 * A notice that lists warnings or notes (#2973), reports unmatched assignees (#2198) or files the export did not carry (#2897) persists
 * until dismissed; the option-skips-only notice auto-dismisses after 8 s, and the region pauses it while hovered or
 * focused. The announcement carries the headline and a count, never the list;
 * the list stays a focusable, labeled `ul` in the visible toast so it is
 * reachable by keyboard. Renders nothing itself.
 */
function renderList(label: string, items: string[]) {
  return (
    <ul
      tabIndex={0}
      aria-label={label}
      className="mt-2 list-disc pl-4 space-y-1 text-xs text-fg-secondary max-h-40 overflow-y-auto rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
    >
      {items.map((w, i) => (
        <li key={i} className="break-words">{w}</li>
      ))}
    </ul>
  );
}

export default function ImportSkippedToast({ summary, lead = BOARD_IMPORTED_LEAD, onDismiss }: Props) {
  const { notify, dismiss } = useToast();
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;

  useEffect(() => {
    const warnings = importWarnings(summary);
    const skippedMessage = formatImportSkipped(summary, lead);
    const notices = importNotices(summary);
    const message = skippedMessage
      ?? (warnings.length > 0 ? importWarningsHeadline(lead) : notices.length > 0 ? lead : null);
    if (!message) return;
    const warningCount = countImportWarnings(warnings);
    notify({
      key: IMPORT_TOAST_KEY,
      variant: "info",
      title: message,
      details: warnings.length > 0 || notices.length > 0 ? (
        <>
          {warnings.length > 0 && renderList("Import warnings", warnings)}
          {notices.length > 0 && renderList("Import notes", notices)}
        </>
      ) : undefined,
      // A notice carrying warnings, notes about what the restore reset, or
      // unmatched assignees the user may need to reassign (#2198), is never
      // timed out: a loss the user did not opt into persists.
      // Files the export did not carry (#2897) persist for the same reason.
      durationMs: warnings.length > 0 || notices.length > 0 || unmatchedAssignees(summary) > 0 || unrestoredLinks(summary) > 0
        || skippedFiles(summary).files > 0 || skippedFiles(summary).unsupported > 0
        || skippedFiles(summary).references > 0
        ? null
        : IMPORT_SKIPPED_TOAST_MS,
      announceText: [
        skippedMessage ?? (warnings.length > 0 || notices.length > 0 ? lead : message),
        warnings.length > 0 ? `${warningCount} import ${warningCount === 1 ? "warning" : "warnings"}.` : "",
        notices.length > 0 ? `${notices.length} import ${notices.length === 1 ? "note" : "notes"}.` : "",
      ].filter(Boolean).join(" "),
      onDismiss: () => dismissRef.current(),
      testId: "import-notice",
    });
  }, [summary, lead, notify]);

  useEffect(() => () => dismiss(IMPORT_TOAST_KEY), [dismiss]);

  return null;
}
