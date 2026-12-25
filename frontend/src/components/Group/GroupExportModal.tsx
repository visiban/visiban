import { useCallback, useEffect, useRef, useState } from "react";
import { exportGroup, getGroupExportEstimate } from "../../api/groups";
import { useToast } from "../../contexts/useToast";
import type { Group, GroupExportEstimate } from "../../types";
import {
  describeGroupExportError,
  errorStatus,
  EXPORT_FORBIDDEN_COPY,
  EXPORT_RESTRICTED_COPY,
  groupExportFallbackName,
  NOTHING_TO_EXPORT_COPY,
  type BundleMessage,
} from "../../utils/groupBundleCopy";
import HelpLink from "../Common/HelpLink";
import Spinner from "../Common/Spinner";
import { Button } from "../Page";
import ModalWrapper from "../shared/ModalWrapper";

interface Props {
  group: Pick<Group, "id" | "name">;
  onClose: () => void;
}

type EstimateState =
  | { status: "loading" }
  | { status: "ready"; estimate: GroupExportEstimate }
  | { status: "forbidden" }
  | { status: "failed" };

const CALLOUT: Record<BundleMessage["tone"], string> = {
  danger: "bg-danger/10 border border-danger/30 rounded-lg px-4 py-3 text-sm text-danger-on-tint",
  warning: "bg-warning/10 border border-warning/30 rounded-lg px-4 py-3 text-sm text-warning-on-tint",
};

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  // Revoked late: Safari and Firefox can drop the download if the URL goes at once.
  // eslint-disable-next-line no-restricted-syntax -- must outlive the modal, which closes right after the download starts; it touches no React state
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Why this group cannot be exported at all, so the dialog offers only Close; null when it can. */
function blockedReason({ boards, max_boards }: GroupExportEstimate): string | null {
  const included = boards.filter((b) => b.included).length;
  if (boards.length === 0) return NOTHING_TO_EXPORT_COPY;
  if (included === 0) return EXPORT_RESTRICTED_COPY;
  if (included > max_boards) {
    return `You can export ${included} boards here, but one file holds up to ${max_boards}. Export its boards one at a time from Board actions.`;
  }
  return null;
}

function summaryText(included: number, total: number): string {
  if (included < total) {
    return `${included} of ${total} boards will be saved in one JSON file, with the parent/child links between them.`;
  }
  if (total === 1) return "1 board will be saved in one JSON file.";
  return `${total} boards will be saved in one JSON file, with the parent/child links between their cards.`;
}

/** The links the file will not hold (#3512), or null when it loses none. */
function linksLeftOutText({ links_left_out }: GroupExportEstimate): string | null {
  if (!(links_left_out > 0)) return null;
  return links_left_out === 1
    ? "1 parent/child link to a card on a board outside this file will be left out."
    : `${links_left_out} parent/child links to cards on boards outside this file will be left out.`;
}

/**
 * Export a group as one file (#2972): shows which boards go in before the
 * download, because an export restriction can leave some out. Closing aborts
 * whatever is in flight.
 */
export default function GroupExportModal({ group, onClose }: Props) {
  const { notify } = useToast();
  const [state, setState] = useState<EstimateState>({ status: "loading" });
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<BundleMessage | null>(null);
  const estimateAbort = useRef<AbortController | null>(null);
  const exportAbort = useRef<AbortController | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  const loadEstimate = useCallback(() => {
    estimateAbort.current?.abort();
    const ctrl = new AbortController();
    estimateAbort.current = ctrl;
    setState({ status: "loading" });
    getGroupExportEstimate(group.id, ctrl.signal)
      .then((estimate) => {
        if (!ctrl.signal.aborted) setState({ status: "ready", estimate });
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return;
        const status = errorStatus(err);
        setState({ status: status === 403 || status === 404 ? "forbidden" : "failed" });
      });
  }, [group.id]);

  useEffect(() => {
    loadEstimate();
    return () => {
      estimateAbort.current?.abort();
      exportAbort.current?.abort();
    };
  }, [loadEstimate]);

  const retryEstimate = () => {
    // The pressed button unmounts; keep focus in the dialog.
    bodyRef.current?.closest<HTMLElement>('[role="dialog"]')?.focus();
    loadEstimate();
  };

  const blocked = state.status === "forbidden"
    ? EXPORT_FORBIDDEN_COPY
    : state.status === "ready" ? blockedReason(state.estimate) : null;
  const canExport = state.status === "ready" && blocked === null;

  const handleExport = async () => {
    if (!canExport || exporting) return;
    const ctrl = new AbortController();
    exportAbort.current = ctrl;
    setExporting(true);
    setError(null);
    try {
      const { blob, filename } = await exportGroup(group.id, ctrl.signal);
      if (ctrl.signal.aborted) return;
      const name = filename ?? groupExportFallbackName(group.name);
      saveBlob(blob, name);
      onClose();
      notify({
        key: "group-export",
        variant: "success",
        title: "Group exported",
        message: `Check your downloads for ${name}.`,
      });
    } catch (err: unknown) {
      const message = await describeGroupExportError(err);
      if (ctrl.signal.aborted) return;
      setError(message);
      setExporting(false);
    }
  };

  const boards = state.status === "ready" ? state.estimate.boards : [];
  const linksLeftOut = state.status === "ready" && canExport ? linksLeftOutText(state.estimate) : null;
  const included = boards.filter((b) => b.included);
  const excluded = boards.filter((b) => !b.included);

  return (
    <ModalWrapper
      open
      onClose={onClose}
      title="Export group"
      labelId="export-group-title"
      maxWidth="max-w-md"
      placement="bottom"
    >
      <div ref={bodyRef} className="flex flex-col gap-4">
        <div className="min-h-32">
          {state.status === "loading" && (
            <div className="flex items-center gap-2 text-sm text-fg-tertiary">
              {/* Hidden: the status region below says it once. */}
              <span aria-hidden="true"><Spinner /></span>
              <span>Checking boards…</span>
            </div>
          )}
          {state.status === "failed" && (
            <div className="flex flex-col items-start gap-3">
              <p className="text-sm text-fg-secondary">Couldn&apos;t check which boards can be exported.</p>
              <Button variant="secondary" onClick={retryEstimate}>Try again</Button>
            </div>
          )}
          {blocked && <p className="text-sm text-fg-secondary">{blocked}</p>}
          {canExport && (
            <div className="flex flex-col gap-3">
              <p className="text-sm text-fg-secondary">{summaryText(included.length, boards.length)}</p>
              <ul
                tabIndex={0}
                aria-label="Boards in this group"
                className="max-h-60 relative overflow-y-auto bg-sunken border border-line rounded-lg divide-y divide-line focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis"
              >
                {included.map((b) => (
                  <li key={b.id} className="px-3 py-2 text-sm">
                    <span className="text-fg break-words">{b.name}</span>
                  </li>
                ))}
                {excluded.map((b) => (
                  <li key={b.id} className="px-3 py-2 text-sm">
                    <span className="text-fg-tertiary break-words">{b.name}</span>
                    <span className="block text-xs text-fg-tertiary">
                      Left out: its export restriction does not include your role
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        {/* Its own region, mounted before its text: sharing the progress region's aria-atomic would
            re-read it each time progress or an error changes. The negative margin cancels its gap while
            empty; `empty:hidden` could drop the announcement. */}
        <div role="status" className="empty:-mb-4">
          {linksLeftOut && <p className="text-sm text-fg-secondary">{linksLeftOut}</p>}
        </div>

        {blocked === null && (
          <p className="text-xs text-fg-tertiary">
            Not included: boards in subgroups, files and members. <HelpLink topic="groups.export" variant="text" />
          </p>
        )}

        {/* The progress and error region, always mounted so its text is announced. The links note has its own, above. */}
        <div role="status" aria-live="polite" aria-atomic="true" className="flex flex-col gap-2">
          {state.status === "loading" && <span className="sr-only">Checking boards.</span>}
          {exporting && (
            <p className="text-xs text-fg-tertiary">Preparing the file. A large group can take a minute.</p>
          )}
          {error && <p className={CALLOUT[error.tone]}>{error.text}</p>}
        </div>

        <div className="flex flex-wrap justify-end gap-3">
          <Button variant="quiet" onClick={onClose}>{blocked ? "Close" : "Cancel"}</Button>
          {blocked === null && state.status !== "failed" && (
            <Button
              variant="primary"
              onClick={() => void handleExport()}
              // aria-disabled, not disabled: the button keeps focus while it works.
              aria-disabled={!canExport || exporting || undefined}
              className="aria-disabled:opacity-40 aria-disabled:cursor-not-allowed"
            >
              {exporting && (
                <span aria-hidden="true" className="w-3 h-3 border-2 border-on-primary border-t-transparent rounded-full animate-spin" />
              )}
              {exporting ? "Exporting…" : "Export"}
            </Button>
          )}
        </div>
      </div>
    </ModalWrapper>
  );
}
