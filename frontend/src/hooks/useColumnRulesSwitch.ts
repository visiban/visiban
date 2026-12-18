import { useCallback, useState } from "react";
import { updateQuietDefaultsPrefs } from "../api/auth";
import type { User } from "../types";
import { resolveColumnRules } from "../utils/columnRulesVisibility";

/**
 * View › Show column rules (#3174): whether this viewer sees column rules persistently, and the View menu
 * switch that changes it. Admins always see the rules and get no switch (an admin never sees less than a
 * member). Everyone else goes through `resolveColumnRules`: the board lock, then their own switch. The
 * switch is saved on the account; in the public demo (one shared account) it stays local to the tab.
 */
export function useColumnRulesSwitch({ isAdmin, boardLock, currentUser, demoMode, onUserUpdated }: {
  isAdmin: boolean;
  boardLock: boolean | undefined;
  currentUser: User | null;
  demoMode: boolean;
  onUserUpdated?: (user: User) => void;
}): { show: boolean; switchProps: { checked: boolean; locked: boolean; onChange: (show: boolean) => void } | undefined } {
  // Demo, or the instant between a click and the server's answer: the local choice wins.
  const [local, setLocal] = useState<boolean | null>(null);
  const ownSwitch = local ?? currentUser?.show_column_rules;
  const decision = resolveColumnRules({ boardLock, ownSwitch });
  const onChange = useCallback((show: boolean) => {
    setLocal(show);
    if (demoMode || !currentUser) return;
    updateQuietDefaultsPrefs({ show_column_rules: show })
      .then((u) => { onUserUpdated?.({ ...currentUser, show_column_rules: u.show_column_rules ?? show }); setLocal(null); })
      .catch(() => setLocal(null));
  }, [demoMode, currentUser, onUserUpdated]);
  if (isAdmin) return { show: true, switchProps: undefined };
  return { show: decision.show, switchProps: { checked: ownSwitch === true, locked: decision.decidingLayer === "board_lock", onChange } };
}
