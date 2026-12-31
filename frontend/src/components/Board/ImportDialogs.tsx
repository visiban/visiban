import { useCallback, useState } from "react";
import { useNavigate } from "react-router-dom";
import ImportBoardModal, { type ImportMeta } from "./ImportBoardModal";
import TrelloImportModal from "./TrelloImportModal";
import { importBoard } from "../../api/boards";
import { useShellNavData } from "../../contexts/ShellNavContext";
import { useGroupImport } from "../../hooks/useGroupImport";
import type { ImportOptions, User } from "../../types";
import { forSampleImport, hasImportSkips } from "../../utils/importSummary";

/**
 * The Import dialog of Home and the Groups page (#3441): a board file, a group export or a Trello export, then
 * on to what was imported. Mount it while open; `onClose` ends the whole flow, Trello included.
 */
export default function ImportDialogs({ dateFormat, onClose }: { dateFormat: User["date_format"]; onClose: () => void }) {
  const navigate = useNavigate();
  const { addBoard } = useShellNavData();
  const [trello, setTrello] = useState(false);
  const handleImportGroup = useGroupImport(onClose);

  const handleImportBoard = useCallback(async (file: File, name?: string, options?: ImportOptions, meta?: ImportMeta) => {
    const board = options ? await importBoard(file, name, undefined, options) : await importBoard(file, name);
    addBoard(board);
    onClose();
    // void: navigate() can return a Promise in React Router v7; fire-and-forget,
    // the board was already imported and there is nothing to roll back.
    // A selective import that left something out hands its summary to the
    // board page, which shows the skipped counts (#119) and any CSV import
    // warnings (#1526).
    const importSummary = meta?.sample ? forSampleImport(board.import_summary) : board.import_summary;
    if (hasImportSkips(importSummary)) {
      void navigate(`/boards/${board.id}`, { state: { importSummary } });
    } else {
      void navigate(`/boards/${board.id}`);
    }
  }, [addBoard, onClose, navigate]);

  if (trello) {
    return (
      <TrelloImportModal
        onCancel={onClose}
        onImported={(b) => {
          onClose();
          addBoard(b);
          // void: the board was already imported and there is nothing to roll back.
          void navigate(`/boards/${b.id}`);
        }}
      />
    );
  }
  return (
    <ImportBoardModal
      onImport={handleImportBoard}
      onImportGroup={handleImportGroup}
      onCancel={onClose}
      dateFormat={dateFormat}
      onSwitchToTrello={() => setTrello(true)}
    />
  );
}
