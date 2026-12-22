import { useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { importGroup } from "../api/groups";
import { useShellNavData } from "../contexts/ShellNavContext";
import type { GroupImportSummary } from "../types";

/** What the new group's page gets in its navigation state, for the post-import notice. */
export interface GroupImportNavState {
  boards: number;
  summary: GroupImportSummary;
}

/**
 * Import a group export (#2972) and go to the new group. Shared by the two
 * pages that open the import dialog. A refusal rejects, so the dialog shows it.
 */
export function useGroupImport(closeModal: () => void) {
  const navigate = useNavigate();
  const { addGroup, reloadNav } = useShellNavData();
  return useCallback(
    async (file: File, name?: string) => {
      const res = await importGroup(file, name);
      addGroup(res.group);
      // The response names the boards by id only, so the shell re-reads its list.
      reloadNav?.();
      closeModal();
      const groupImport: GroupImportNavState = { boards: res.boards.length, summary: res.import_summary };
      // void: navigate() can return a Promise in React Router v7; the group
      // already exists and there is nothing to roll back.
      void navigate(`/groups/${res.group.id}`, { state: { groupImport } });
    },
    [addGroup, reloadNav, closeModal, navigate],
  );
}
