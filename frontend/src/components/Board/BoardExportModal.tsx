import { useState, useEffect, useRef } from "react";
import ModalWrapper from "../shared/ModalWrapper";
import {
  exportBoardCsv,
  exportBoardJson,
  exportBoardZip,
  getBoardExportFilesEstimate,
  type BoardExportFilesEstimate,
} from "../../api/boards";
import { BoardExportLinksNote } from "./BoardExportLinksNote";
import { EXPORT_FORMAT_HELP } from "./exportFormatHelp";
import { formatFileSize } from "./trello/trelloImportCopy";

interface Props {
  boardId: number;
  onClose: () => void;
}

/**
 * Standalone export modal available to all board roles (viewer, collaborator,
 * member, admin). Admins can also reach export via BoardSettingsModal → Data tab.
 */
export default function BoardExportModal({ boardId, onClose }: Props) {
  const [exportFormat, setExportFormat] = useState<"json" | "csv">("json");
  const [status, setStatus] = useState<{ text: string; type: "success" | "error" } | null>(null);
  const statusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // #2897: "Include files (zip)" downloads the JSON export with the card files.
  const [includeFiles, setIncludeFiles] = useState(false);
  const [estimate, setEstimate] = useState<BoardExportFilesEstimate | null>(null);

  useEffect(() => {
    let cancelled = false;
    getBoardExportFilesEstimate(boardId)
      .then((e) => {
        if (!cancelled) setEstimate(e);
      })
      .catch(() => {
        // No estimate (a demo, a restricted board): the option stays off, and no links notice.
        if (!cancelled) setEstimate(null);
      });
    return () => {
      cancelled = true;
    };
  }, [boardId]);

  const filesOverCap = estimate !== null && estimate.file_bytes > estimate.max_bytes;
  const withFiles = exportFormat === "json" && includeFiles && estimate !== null && !filesOverCap;

  // Cancel any pending status-clear timer when the modal unmounts so the callback
  // does not fire into a torn-down test environment (or a stale React tree).
  useEffect(() => {
    return () => {
      if (statusTimerRef.current !== null) clearTimeout(statusTimerRef.current);
    };
  }, []);

  function handleExport() {
    try {
      if (withFiles) {
        exportBoardZip(boardId);
      } else if (exportFormat === "json") {
        exportBoardJson(boardId);
      } else {
        exportBoardCsv(boardId);
      }
      setStatus({ text: "Download started", type: "success" });
      if (statusTimerRef.current !== null) clearTimeout(statusTimerRef.current);
      statusTimerRef.current = setTimeout(() => setStatus(null), 3000);
    } catch {
      setStatus({ text: "Export failed — please try again", type: "error" });
    }
  }

  return (
    <ModalWrapper
      open
      onClose={onClose}
      title="Export Board"
      maxWidth="max-w-sm"
      labelId="export-board-title"
      noPadding
      // A landscape phone is shorter than the dialog: cap the panel, scroll the body, pin the button (#3460).
      panelClassName="max-h-[calc(100dvh-2rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))]"
    >
      <div className="flex flex-col gap-4 px-6 pt-0.5 pb-4 relative min-h-0 overflow-y-auto" data-testid="export-body">
        <fieldset>
          <legend className="sr-only">Export format</legend>
          <div className="flex flex-col gap-2">
            {(["json", "csv"] as const).map((fmt) => (
              <label
                key={fmt}
                className={`flex items-start gap-3 p-3 rounded-lg border cursor-pointer transition-colors duration-150 focus-within:ring-2 focus-within:ring-primary-emphasis ${
                  exportFormat === fmt
                    ? "border-primary-emphasis bg-primary-emphasis/10"
                    : "border-line-strong hover:bg-surface-hover/40"
                }`}
              >
                <input
                  type="radio"
                  name="export-format"
                  value={fmt}
                  checked={exportFormat === fmt}
                  onChange={() => setExportFormat(fmt)}
                  className="sr-only"
                />
                <div>
                  <span className="text-sm text-fg font-medium">{fmt.toUpperCase()}</span>
                  <p className="text-xs text-fg-tertiary mt-0.5">
                    {EXPORT_FORMAT_HELP[fmt]}
                  </p>
                </div>
              </label>
            ))}
          </div>
        </fieldset>

        {exportFormat === "json" && estimate !== null && estimate.file_count > 0 && (
          <div className="flex flex-col gap-1">
            <label className="flex items-center gap-2 text-sm text-fg">
              <input
                type="checkbox"
                checked={includeFiles && !filesOverCap}
                disabled={filesOverCap}
                onChange={(e) => setIncludeFiles(e.target.checked)}
                className="accent-primary"
                aria-describedby="export-files-estimate"
              />
              Include files (zip)
            </label>
            <p id="export-files-estimate" className="text-xs text-fg-muted">
              {filesOverCap
                ? `${estimate.file_count} ${estimate.file_count === 1 ? "file" : "files"}, ${formatFileSize(estimate.file_bytes)}: over the ${formatFileSize(estimate.max_bytes)} an export with files may hold`
                : `About ${formatFileSize(estimate.file_bytes)} for ${estimate.file_count} ${estimate.file_count === 1 ? "file" : "files"}`}
            </p>
          </div>
        )}

        <BoardExportLinksNote estimate={estimate} className="" />
      </div>
      <div className="px-6 pt-1 pb-4">
        <button
          onClick={handleExport}
          className="w-full bg-button-primary hover:bg-button-primary-hover text-on-primary text-sm font-medium py-2 px-4 rounded transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
        >
          Export {withFiles ? "ZIP" : exportFormat.toUpperCase()}
        </button>

        <p className="text-xs h-4 mt-4">
          {/* Always-mounted failure slot (#2232). */}
          <span role="alert" className="text-danger">{status?.type === "error" && status.text}</span>
          {status?.type === "success" && <span className="text-success">{status.text}</span>}
        </p>
      </div>
    </ModalWrapper>
  );
}
