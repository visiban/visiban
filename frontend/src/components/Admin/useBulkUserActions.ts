import { useCallback, useEffect, useRef, useState } from "react";
import { deactivateAdminUser, patchAdminUser } from "../../api/auth";
import type { AdminUser, User } from "../../types";
import { canToggleActive, canToggleAdmin } from "./userRowGates";

/**
 * Bulk account actions on the admin Users page (#3185).
 *
 * Deliberately client-side: each account goes through the same per-user endpoint a row action
 * uses (POST .../deactivate/, PATCH .../), one request at a time, so every server guard (your own
 * account, superuser targets, the last active site admin under its lock, board owners, the
 * superuser-only all-content grant) applies unchanged and the audit log keeps one row per
 * account. Sequential, not parallel, so the last-site-admin floor refuses the right row.
 */
export type BulkAction = "deactivate" | "reactivate" | "make_admin" | "demote_admin";

export type BulkOutcome = "ok" | "skipped" | "failed" | "not_attempted";

export interface BulkResult {
  user: AdminUser;
  outcome: BulkOutcome;
  reason?: string;
}

export type BulkPhase = "idle" | "confirm" | "running" | "done";

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** Whether `action` changes `u` at all, ignoring board ownership (handled as a skip reason). */
export function appliesTo(action: BulkAction, u: AdminUser, actor: Pick<User, "id" | "is_superuser">): boolean {
  switch (action) {
    case "deactivate": return u.is_active && canToggleActive(u, actor);
    case "reactivate": return !u.is_active && canToggleActive(u, actor);
    case "make_admin": return !u.is_site_admin && canToggleAdmin(u, actor);
    case "demote_admin": return u.is_site_admin && canToggleAdmin(u, actor);
  }
}

/** The reason a selected account is skipped before any request, or null when it will be sent. */
export function preSkipReason(action: BulkAction, u: AdminUser, actor: Pick<User, "id" | "is_superuser">): string | null {
  if (!appliesTo(action, u, actor)) {
    if (u.id === actor.id) return "You can't change your own account";
    if (action === "deactivate") return u.is_active ? "Only a superuser can change this account" : "Already deactivated";
    if (action === "reactivate") return u.is_active ? "Already active" : "Only a superuser can change this account";
    if (action === "make_admin") return "Already an admin";
    return u.is_site_admin ? "Only a superuser can change this account" : "Not an admin";
  }
  if (action === "deactivate" && u.owned_boards.length > 0) {
    const n = u.owned_boards.length;
    return `Owns ${n} ${plural(n, "board", "boards")} — use Deactivate on their row to transfer ${plural(n, "it", "them")}`;
  }
  return null;
}

function runOne(action: BulkAction, u: AdminUser): Promise<AdminUser> {
  switch (action) {
    case "deactivate": return deactivateAdminUser(u.id);
    case "reactivate": return patchAdminUser(u.id, { is_active: true });
    case "make_admin": return patchAdminUser(u.id, { is_site_admin: true });
    case "demote_admin": return patchAdminUser(u.id, { is_site_admin: false });
  }
}

export const HALTED_REASON = "Stopped: your session no longer allows this action. Sign in again or ask a superuser.";

export function useBulkUserActions({ actor, onFinished }: {
  actor: Pick<User, "id" | "is_superuser">;
  /** Called once a run ends (finished, stopped or halted), with the results, so the page can refetch. */
  onFinished: (results: BulkResult[]) => void;
}) {
  const [phase, setPhase] = useState<BulkPhase>("idle");
  const [action, setAction] = useState<BulkAction | null>(null);
  const [eligible, setEligible] = useState<AdminUser[]>([]);
  const [preSkipped, setPreSkipped] = useState<BulkResult[]>([]);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [results, setResults] = useState<BulkResult[]>([]);
  const [stopping, setStopping] = useState(false);
  const [halted, setHalted] = useState(false);
  const stopRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => () => { mountedRef.current = false; }, []);

  // Leaving mid-run would drop the rest of the batch with no record of where it stopped.
  useEffect(() => {
    if (phase !== "running") return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [phase]);

  const start = useCallback((next: BulkAction, selected: AdminUser[]) => {
    const send: AdminUser[] = [];
    const skipped: BulkResult[] = [];
    for (const u of selected) {
      const reason = preSkipReason(next, u, actor);
      if (reason) skipped.push({ user: u, outcome: "skipped", reason });
      else send.push(u);
    }
    setAction(next);
    setEligible(send);
    setPreSkipped(skipped);
    setResults([]);
    setHalted(false);
    setStopping(false);
    setProgress({ done: 0, total: send.length });
    setPhase("confirm");
  }, [actor]);

  const confirm = useCallback(async () => {
    if (!action) return;
    stopRef.current = false;
    setPhase("running");
    const out: BulkResult[] = [...preSkipped];
    let wasHalted = false;
    for (let i = 0; i < eligible.length; i++) {
      const u = eligible[i];
      if (stopRef.current || wasHalted) {
        out.push({ user: u, outcome: "not_attempted" });
        continue;
      }
      try {
        const updated = await runOne(action, u);
        out.push({ user: updated, outcome: "ok" });
      } catch (err: unknown) {
        const response = (err as { response?: { status?: number; data?: { detail?: string; code?: string; owned_boards?: unknown[] } } }).response;
        const statusCode = response?.status;
        if (statusCode === 401 || statusCode === 403) {
          // The actor lost standing (signed out, demoted, deactivated): every later request would
          // fail the same way, so stop rather than record identical failures.
          wasHalted = true;
          out.push({ user: u, outcome: "not_attempted" });
        } else if (statusCode === 409 && response?.data?.code === "owned_boards") {
          // Became an owner since the page loaded.
          const n = response.data.owned_boards?.length ?? 0;
          out.push({ user: u, outcome: "skipped", reason: `Owns ${n} ${plural(n, "board", "boards")} — use Deactivate on their row to transfer ${plural(n, "it", "them")}` });
        } else if (statusCode !== undefined && statusCode >= 400 && statusCode < 500 && response?.data?.detail) {
          out.push({ user: u, outcome: "skipped", reason: response.data.detail });
        } else {
          out.push({ user: u, outcome: "failed", reason: response?.data?.detail ?? "Something went wrong" });
        }
      }
      if (mountedRef.current) setProgress({ done: i + 1, total: eligible.length });
    }
    if (!mountedRef.current) return;
    setResults(out);
    setHalted(wasHalted);
    setStopping(false);
    setPhase("done");
    onFinished(out);
  }, [action, eligible, preSkipped, onFinished]);

  const stop = useCallback(() => { stopRef.current = true; setStopping(true); }, []);

  const close = useCallback(() => {
    setPhase("idle");
    setAction(null);
    setEligible([]);
    setPreSkipped([]);
    setResults([]);
    setHalted(false);
  }, []);

  return { phase, action, eligible, preSkipped, progress, results, stopping, halted, start, confirm, stop, close };
}

const DONE_VERB: Record<BulkAction, string> = {
  deactivate: "deactivated",
  reactivate: "reactivated",
  make_admin: "made admin",
  demote_admin: "demoted",
};

/** "10 deactivated, 2 skipped, 1 failed" / "No accounts changed", plus "N not attempted" when stopped. */
export function bulkSummary(action: BulkAction, results: BulkResult[]): string {
  const n = (o: BulkOutcome) => results.filter((r) => r.outcome === o).length;
  const ok = n("ok");
  const parts: string[] = [];
  if (ok > 0) parts.push(`${ok} ${DONE_VERB[action]}`);
  if (n("skipped") > 0) parts.push(`${n("skipped")} skipped`);
  if (n("failed") > 0) parts.push(`${n("failed")} failed`);
  if (n("not_attempted") > 0) parts.push(`${n("not_attempted")} not attempted`);
  if (ok === 0) return ["No accounts changed", ...parts].join(", ");
  return parts.join(", ");
}
