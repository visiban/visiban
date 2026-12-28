import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { getAdminLegacyTokens, revokeAdminLegacyToken } from "../../api/auth";
import { docsUrl } from "../../help/docsUrl";
import { useConfirmFocusReturn } from "../../hooks/useConfirmFocusReturn";
import { useConfirmAnnouncement } from "../../hooks/useConfirmAnnouncement";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { useIsPhoneViewport } from "../../hooks/useIsPhoneViewport";
import type { AdminLegacyToken } from "../../types";
import { Button, EmptyState, InlineConfirm, ListWell, PageHeading } from "../Page";

/**
 * Admin → Legacy tokens (#3044): every unexpired personal access token created
 * before 1.2 (no scopes recorded), across all owners, with revoke (#3045).
 * Built on the Board invites tab: same table, paging and inline confirm. The
 * list exists so an admin can ask each owner to rotate before
 * PAT_REFUSE_LEGACY_TOKENS is turned on; revoke is for an owner who can't be reached.
 */

const GENERIC_REVOKE_ERROR = "Failed to revoke token. Please try again.";
const ALREADY_GONE_NOTICE = "That token was already revoked or has expired. The list is up to date.";

function formatDate(iso: string | null, never = "—"): string {
  if (!iso) return never;
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function confirmMessage(row: AdminLegacyToken): string {
  return `Revoke "${row.name}" (${row.prefix}) owned by ${row.owner.username}? It stops working immediately and can't be undone. Anything using it will break.`;
}

export default function LegacyTokensTab({ onCount }: { onCount?: (n: number) => void } = {}) {
  const isPhone = useIsPhoneViewport();
  const [rows, setRows] = useState<AdminLegacyToken[]>([]);
  const [total, setTotal] = useState(0);
  const [pageSize, setPageSize] = useState(50);
  // The nav count (#3071) follows every total this tab learns; unknown until a load succeeds.
  const [loaded, setLoaded] = useState(false);
  useEffect(() => { if (loaded) onCount?.(total); }, [loaded, total, onCount]);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [confirmId, setConfirmId] = useState<number | null>(null);
  const [revokingId, setRevokingId] = useState<number | null>(null);
  const [revokeError, setRevokeError] = useState<{ id: number; message: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const revokeTriggerRef = useConfirmFocusReturn(confirmId);
  const confirmingRow = confirmId === null ? undefined : rows.find((r) => r.id === confirmId);
  useConfirmAnnouncement(confirmingRow ? confirmMessage(confirmingRow) : null);
  // A revoke removes its own row (and Revoke button): focus moves to the heading.
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [focusHeading, setFocusHeading] = useState(false);
  useEffect(() => {
    if (!focusHeading) return;
    headingRef.current?.focus();
    setFocusHeading(false);
  }, [focusHeading]);

  // Escape cancels an open revoke prompt before AdminPage's Escape-to-navigate (#1238).
  useEscapeStack(() => {
    if (confirmId !== null && revokingId === null) { setConfirmId(null); setRevokeError(null); return; }
    return false;
  }, 40);

  const fetchRows = useCallback(async (offsetVal: number) => {
    setLoading(true);
    setError(false);
    try {
      const data = await getAdminLegacyTokens({ offset: offsetVal });
      setRows(data.results);
      setTotal(data.count);
      setPageSize(data.page_size);
      setLoaded(true);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchRows(offset);
  }, [fetchRows, offset]);

  const changeOffset = (next: number) => {
    setRevokeError(null);
    setNotice(null);
    setConfirmId(null);
    setOffset(next);
  };

  const handleRevoke = async (row: AdminLegacyToken) => {
    // In-flight guard (#1421): a second click must not send another DELETE.
    if (revokingId !== null) return;
    setRevokingId(row.id);
    setRevokeError(null);
    setNotice(null);
    try {
      await revokeAdminLegacyToken(row.id);
      setConfirmId(null);
      const remaining = rows.filter((r) => r.id !== row.id);
      setTotal((t) => Math.max(0, t - 1));
      if (remaining.length === 0 && offset > 0) {
        // The page emptied: step back a page rather than show an empty list while earlier pages hold tokens.
        setOffset(Math.max(0, offset - pageSize));
      } else {
        setRows(remaining);
      }
      setFocusHeading(true);
    } catch (err: unknown) {
      const httpStatus = (err as { response?: { status?: number } }).response?.status;
      if (httpStatus === 404) {
        // Already revoked elsewhere (or expired) while the prompt was open: show the real list.
        setConfirmId(null);
        await fetchRows(offset);
        setNotice(ALREADY_GONE_NOTICE);
        setFocusHeading(true);
      } else {
        // Leave the prompt open with both buttons re-enabled so it can be retried.
        setRevokeError({ id: row.id, message: GENERIC_REVOKE_ERROR });
      }
    } finally {
      setRevokingId(null);
    }
  };

  const openConfirm = (id: number) => { setRevokeError(null); setNotice(null); setConfirmId(id); };
  const revokeLabel = (row: AdminLegacyToken) => `Revoke token ${row.prefix} owned by ${row.owner.username}`;

  // One confirm for both layouts (table row and phone card): same state, same focus return.
  const renderConfirm = (row: AdminLegacyToken) => {
    const inFlight = revokingId === row.id;
    const failure = revokeError?.id === row.id ? revokeError.message : null;
    return (
      <div className="min-w-0 break-words">
        <InlineConfirm
          message={confirmMessage(row)}
          actionLabel="Revoke token"
          busy={inFlight}
          onConfirm={() => void handleRevoke(row)}
          onCancel={() => { if (inFlight) return; setConfirmId(null); setRevokeError(null); }}
        />
        {/* Failure slot only (#2232): the question is announced by useConfirmAnnouncement. */}
        <p role="status" aria-live="polite" aria-atomic="true" className={failure ? "mt-1 text-xs text-danger" : "sr-only"}>
          {failure ?? ""}
        </p>
      </div>
    );
  };

  const totalPages = pageSize > 0 ? Math.ceil(total / pageSize) : 1;
  const currentPage = pageSize > 0 ? Math.floor(offset / pageSize) + 1 : 1;

  return (
    <>
      <PageHeading
        level="h3"
        title="Legacy tokens"
        help="admin.legacy-tokens"
        description="Personal access tokens created before 1.2, which have no scopes and full REST access. Ask each owner to replace theirs, or revoke one you can't resolve."
        headingRef={headingRef}
      />

      {/* A revoke that lost to another revoke closes its prompt, so the outcome is announced here, always mounted. */}
      <div role="status" aria-live="polite" aria-atomic="true">
        {notice && <p className="text-sm text-fg-secondary">{notice}</p>}
      </div>

      {loading ? (
        <div className="text-fg-tertiary text-sm">Loading…</div>
      ) : error ? (
        <div className="flex flex-wrap items-center gap-3 rounded-[10px] border border-danger/40 bg-danger/10 px-4 py-3">
          <p role="alert" className="text-sm text-danger-on-tint">Failed to load legacy tokens.</p>
          <Button variant="secondary" onClick={() => { headingRef.current?.focus(); void fetchRows(offset); }}>Try again</Button>
        </div>
      ) : rows.length === 0 ? (
        <EmptyState
          title="No legacy tokens."
          headingLevel="h3"
          description={
            <>
              Every token on this instance has scopes.{" "}
              <a href={docsUrl("tokens.personal")} target="_blank" rel="noopener noreferrer" className="rounded underline hover:text-fg focus:outline-none focus:ring-2 focus:ring-primary-emphasis">
                Personal access tokens<span className="sr-only"> (opens in a new tab)</span>
              </a>
            </>
          }
        />
      ) : (
        <>
          <ListWell>
            {isPhone ? rows.map((row) => {
              const isConfirming = confirmId === row.id;
              return (
                <div key={row.id} data-testid="legacy-token-card" className="min-w-0 rounded-lg px-3 py-2 text-sm">
                  <div className="text-fg break-words">{row.owner.username}</div>
                  <div className="mt-0.5 text-fg-secondary break-words">{row.name}</div>
                  <div className="text-xs text-fg-muted font-mono break-all">{row.prefix}</div>
                  <div className="mt-1 text-xs text-fg-muted">
                    Created {formatDate(row.created_at)} · Last used {formatDate(row.last_used_at, "Never")} · Expires {formatDate(row.expires_at, "Never")}
                  </div>
                  {!isConfirming && (
                    <div className="mt-2">
                      <Button variant="quiet" buttonRef={revokeTriggerRef(row.id)} onClick={() => openConfirm(row.id)} aria-label={revokeLabel(row)}>
                        Revoke
                      </Button>
                    </div>
                  )}
                  {isConfirming && renderConfirm(row)}
                </div>
              );
            }) : (
            <table className="w-full min-w-[720px] text-sm">
              <thead>
                <tr className="text-fg-tertiary text-[13px] uppercase tracking-[0.06em]">
                  <th className="text-left px-3 py-2 font-semibold">Owner</th>
                  <th className="text-left px-3 py-2 font-semibold">Token</th>
                  <th className="text-left px-3 py-2 font-semibold">Created</th>
                  <th className="text-left px-3 py-2 font-semibold">Last used</th>
                  <th className="text-left px-3 py-2 font-semibold">Expires</th>
                  <th className="text-left px-3 py-2 font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const isConfirming = confirmId === row.id;
                  return (
                    <Fragment key={row.id}>
                      <tr className="hover:bg-surface transition-colors">
                        <td className="px-3 py-2 text-fg"><div className="max-w-[14rem]">{row.owner.username}</div></td>
                        <td className="px-3 py-2 text-fg-secondary">
                          <div className="max-w-[14rem] break-words" title={row.name}>{row.name}</div>
                          <div className="text-xs text-fg-muted font-mono">{row.prefix}</div>
                        </td>
                        <td className="px-3 py-2 text-fg-muted">{formatDate(row.created_at)}</td>
                        <td className="px-3 py-2 text-fg-muted">{formatDate(row.last_used_at, "Never")}</td>
                        <td className="px-3 py-2 text-fg-muted">{formatDate(row.expires_at, "Never")}</td>
                        <td className="px-3 py-2">
                          {!isConfirming && (
                            <Button
                              variant="quiet"
                              buttonRef={revokeTriggerRef(row.id)}
                              onClick={() => openConfirm(row.id)}
                              aria-label={revokeLabel(row)}
                            >
                              Revoke
                            </Button>
                          )}
                        </td>
                      </tr>
                      {isConfirming && (
                        <tr>
                          <td colSpan={6} className="px-3 pb-2">
                            {renderConfirm(row)}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
            )}
          </ListWell>

          <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-fg-secondary">
            <span>Showing {offset + 1}–{Math.min(offset + rows.length, total)} of {total}</span>
            {totalPages > 1 && (
              <div className="flex items-center gap-2">
                <Button variant="quiet" onClick={() => changeOffset(Math.max(0, offset - pageSize))} disabled={offset === 0}>Previous</Button>
                <Button variant="quiet" onClick={() => changeOffset(Math.min((totalPages - 1) * pageSize, offset + pageSize))} disabled={currentPage === totalPages}>Next</Button>
              </div>
            )}
          </div>
        </>
      )}
    </>
  );
}
