import { useEffect, useRef } from "react";
import ModalWrapper from "../shared/ModalWrapper";
import { Button } from "../Page";
import { WarningIcon } from "../Common/StatusIcons";
import type { AdminUser } from "../../types";
import { bulkSummary, HALTED_REASON, type BulkAction, type BulkPhase, type BulkResult } from "./useBulkUserActions";

/**
 * Confirm, progress and results of a bulk account action (#3185), in one dialog that stays up for
 * the whole run so the page cannot change under it. A bottom sheet on phones.
 */
const nameOf = (u: AdminUser) => u.display_name || u.username;
/** The account number a screen reader hears: the first, every fifth, and the last. */
const announced = ({ done, total }: { done: number; total: number }) =>
  Math.min(total, done < 1 ? 1 : done >= total - 1 ? total : Math.floor((done + 1) / 5) * 5 || 1);
const accounts = (n: number) => `${n} ${n === 1 ? "account" : "accounts"}`;

const CONFIRM_TITLE: Record<BulkAction, (n: number) => string> = {
  deactivate: (n) => `Deactivate ${accounts(n)}?`,
  reactivate: (n) => `Reactivate ${accounts(n)}?`,
  make_admin: (n) => `Make ${accounts(n)} site ${n === 1 ? "admin" : "admins"}?`,
  demote_admin: (n) => `Remove site admin from ${accounts(n)}?`,
};

const CONFIRM_BODY: Record<BulkAction, string> = {
  deactivate: "Each person is signed out, their personal access tokens are revoked, and their pending invites are canceled.",
  reactivate: "Each person can sign in again. Their earlier access tokens and invites stay revoked.",
  make_admin: "Site admins can manage every user and site setting.",
  demote_admin: "Each person keeps their account and board access but loses the admin panel.",
};

const CONFIRM_LABEL: Record<BulkAction, (n: number) => string> = {
  deactivate: (n) => `Deactivate ${n}`,
  reactivate: (n) => `Reactivate ${n}`,
  make_admin: (n) => `Make ${n} admin`,
  demote_admin: (n) => `Demote ${n}`,
};

const RUNNING_VERB: Record<BulkAction, string> = {
  deactivate: "Deactivating",
  reactivate: "Reactivating",
  make_admin: "Making admin",
  demote_admin: "Demoting",
};

// Deactivate and Make admin name every account: one locks people out, the other grants control.
const NAMES_EVERY_ACCOUNT: Record<BulkAction, boolean> = {
  deactivate: true, reactivate: false, make_admin: true, demote_admin: false,
};

interface Props {
  phase: BulkPhase;
  action: BulkAction | null;
  eligible: AdminUser[];
  preSkipped: BulkResult[];
  progress: { done: number; total: number };
  results: BulkResult[];
  stopping: boolean;
  halted: boolean;
  onConfirm: () => void;
  onStop: () => void;
  onClose: () => void;
  restoreFocusTo: () => HTMLElement | null;
}

export default function UsersBulkDialog({
  phase, action, eligible, preSkipped, progress, results, stopping, halted, onConfirm, onStop, onClose, restoreFocusTo,
}: Props) {
  const summaryRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (phase === "done") summaryRef.current?.focus();
  }, [phase]);

  if (phase === "idle" || !action) return null;
  const n = eligible.length;
  const running = phase === "running";
  const title =
    phase === "confirm" ? (n === 0 ? "No accounts to change" : CONFIRM_TITLE[action](n))
    : running ? `${RUNNING_VERB[action]} ${accounts(progress.total)}`
    : "Results";

  return (
    <ModalWrapper
      open
      onClose={running ? () => {} : onClose}
      dismissable={!running}
      title={title}
      maxWidth="max-w-md"
      placement="bottom"
      restoreFocusTo={restoreFocusTo}
    >
      {phase === "confirm" && (
        <div className="flex flex-col gap-3 text-sm text-fg-secondary">
          {n > 0 && <p>{CONFIRM_BODY[action]}</p>}
          {n > 0 && NAMES_EVERY_ACCOUNT[action] && (
            <ul aria-label="Accounts that will change" className="max-h-48 relative overflow-y-auto divide-y divide-line border border-line rounded text-sm">
              {eligible.map((u) => (
                <li key={u.id} className="px-3 py-1.5 flex items-baseline gap-2 min-w-0">
                  <span className="text-fg min-w-[8ch] break-words">{nameOf(u)}</span>
                  <span className="text-xs text-fg-muted shrink-0 max-w-[50%] break-all">@{u.username}</span>
                </li>
              ))}
            </ul>
          )}
          {preSkipped.length > 0 && (
            <div id="bulk-preskipped" className="border border-warning/30 bg-warning/10 text-warning-on-tint rounded px-3 py-2">
              <p className="flex items-center gap-1.5 font-medium">
                <WarningIcon aria-hidden="true" className="w-4 h-4 shrink-0" />
                {preSkipped.length} will be skipped
              </p>
              <ul className="mt-1 max-h-32 relative overflow-y-auto flex flex-col gap-0.5 text-xs">
                {preSkipped.map((r) => (
                  <li key={r.user.id}><span className="font-medium">{nameOf(r.user)}</span>: {r.reason}</li>
                ))}
              </ul>
            </div>
          )}
          <div className="flex justify-end gap-2 pt-1">
            {/* Initial focus on Cancel, the safe choice. */}
            <Button variant="quiet" autoFocus onClick={onClose}>{n === 0 ? "Close" : "Cancel"}</Button>
            {n > 0 && (
              <Button
                variant={action === "deactivate" || action === "demote_admin" ? "danger" : "primary"}
                aria-describedby={preSkipped.length > 0 ? "bulk-preskipped" : undefined}
                onClick={onConfirm}
              >
                {CONFIRM_LABEL[action](n)}
              </Button>
            )}
          </div>
        </div>
      )}

      {running && (
        <div className="flex flex-col gap-3 text-sm">
          <progress className="w-full accent-primary" max={progress.total} value={progress.done} aria-label="Progress" />
          <p aria-hidden="true" className="text-fg-secondary">
            {stopping ? "Stopping after the current account…" : `${RUNNING_VERB[action]} ${Math.min(progress.done + 1, progress.total)} of ${progress.total}…`}
          </p>
          {/* Announced every fifth account, not every one, so a long run is not a stream of speech. */}
          <p role="status" className="sr-only">
            {stopping ? "Stopping after the current account" : `${RUNNING_VERB[action]} ${announced(progress)} of ${progress.total}`}
          </p>
          <div className="flex justify-end">
            {/* Focus moves here from the confirm button, which unmounts. aria-disabled, not disabled, once
                pressed, so focus stays on it. */}
            <Button
              variant="quiet"
              autoFocus
              onClick={() => { if (!stopping) onStop(); }}
              aria-disabled={stopping || undefined}
              aria-busy={stopping || undefined}
              className="aria-disabled:opacity-40 aria-disabled:cursor-not-allowed"
            >
              {stopping ? "Stopping…" : "Stop after this one"}
            </Button>
          </div>
        </div>
      )}

      {/* The wrapper is always mounted so the alert inside it exists before the run can halt (#3453). */}
      <div className={phase === "done" ? "flex flex-col gap-3 text-sm" : "contents"}>
        {phase === "done" && (
          <h3 ref={summaryRef} tabIndex={-1} className="text-fg font-medium focus:outline-none">
            {bulkSummary(action, results)}
          </h3>
        )}
        <p role="alert" className={phase === "done" && halted ? "text-danger" : "sr-only"}>{phase === "done" && halted ? HALTED_REASON : null}</p>
        {phase === "done" && (<>
          {results.some((r) => r.outcome !== "ok") && (
            <ul aria-label="Accounts not changed" className="max-h-64 relative overflow-y-auto divide-y divide-line border border-line rounded">
              {results.filter((r) => r.outcome !== "ok").map((r) => (
                <li key={r.user.id} className="px-3 py-1.5">
                  <span className="text-fg">{nameOf(r.user)}</span>
                  <span className="text-xs text-fg-muted"> @{r.user.username}</span>
                  <p className={`text-xs ${r.outcome === "failed" ? "text-danger" : "text-fg-secondary"}`}>
                    {r.outcome === "not_attempted" ? "Not attempted" : r.outcome === "failed" ? `Failed: ${r.reason}` : `Skipped: ${r.reason}`}
                  </p>
                </li>
              ))}
            </ul>
          )}
          <div className="flex justify-end">
            <Button variant="primary" onClick={onClose}>Done</Button>
          </div>
        </>)}
      </div>
    </ModalWrapper>
  );
}
