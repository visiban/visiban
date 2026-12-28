import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { getAuthProviders, listConnectedAccounts } from "../../../api/auth";
import { startProviderReauth } from "../../../utils/oauth";
import { providerLabel } from "../../Common/ProviderIcons";
import type { ReauthError, WebhookResumeFrom } from "../../../api/webhooks";
import type { ProviderId, WebhookStatus, WebhookSubscription, WebhookTestResult } from "../../../types";
import { useConfirmFocusReturn } from "../../../hooks/useConfirmFocusReturn";
import { useConfirmAnnouncement } from "../../../hooks/useConfirmAnnouncement";
import { relativeTime } from "../../../utils/relativeTime";
import {
  ROTATE_OVERLAP_SECONDS,
  ROTATE_UNCONFIRMED_COPY,
  SAMPLE_PAYLOAD,
  SESSION_REQUIRED_COPY,
  URL_ERROR_COPY,
  URL_HELPER_COPY,
  VERIFY_STEPS,
  disabledReasonCopy,
  lastErrorLabel,
  reenableConfirmCopy,
  testResultCopy,
  urlErrorFromResponse,
  urlShapeError,
  webhookPersonLabel,
} from "../../../constants/webhooks";
import WebhookStatusPill from "./WebhookStatusPill";
import { axiosResponse, outcomeUnknown, urlInputClass } from "./webhookFormUtils";
import { CheckIcon } from "../../Common/StatusIcons";

const REAUTH_STALE_COPY = "You haven't signed in with your provider recently. Sign out, sign in again with it, then take the webhook over within a few minutes.";
const REAUTH_OFFER_COPY = "You haven't signed in with your provider recently. Continue with your provider to confirm it's you, then take the webhook over.";
const REAUTH_MISMATCH_COPY = "That sign-in was for a different provider account than the one connected to your Visiban account. Check which account you're signed in to, then try again.";
const REAUTH_RETURN_COPY: Record<ReauthError, string> = {
  identity_mismatch: REAUTH_MISMATCH_COPY,
  canceled: "Signing in with your provider was canceled. Continue with your provider to try again.",
  failed: "Signing in with your provider didn't work. Please try again.",
};
const REAUTH_START_FAILED_COPY = "Couldn't start signing in with that provider. Please try again.";

export type WebhookConfirm = "delete" | "disable" | "reenable" | "rotate";
type InFlightKind = WebhookConfirm | "test" | "address";

interface Props {
  sub: WebhookSubscription;
  status: WebhookStatus;
  now: number;
  /** The open inline confirm; owned by the tab so Escape (52-55) can close it. */
  confirm: WebhookConfirm | null;
  onConfirmChange: (next: WebhookConfirm | null) => void;
  /** The rotate reveal, when a rotation just happened. */
  reveal?: ReactNode;
  /** A one-time secret is on screen: rotating again would overwrite it unseen. */
  revealOpen?: boolean;
  currentUserHasPassword: boolean;
  /** Where a provider re-authentication comes back to: this webhook's take-over confirm (#2065). */
  reauthReturnTo: string;
  /** This open followed a re-authentication that did not succeed. */
  reauthError?: ReauthError | null;
  onBack: () => void;
  onTest: () => Promise<WebhookTestResult>;
  onDisable: () => Promise<void>;
  onReenable: (resumeFrom: WebhookResumeFrom, password?: string) => Promise<void>;
  /** `overlapSeconds`: how long the replaced secret keeps signing; 0 stops it now. */
  onRotate: (overlapSeconds: number) => Promise<void>;
  onDelete: () => Promise<void>;
  onChangeAddress: (url: string) => Promise<void>;
}

const SECONDARY_BTN =
  "text-xs text-fg-secondary hover:text-fg hover:bg-surface-hover px-3 py-1.5 rounded border border-line-strong transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis disabled:opacity-40";
// Every Cancel is the Quiet variant, never the bordered Secondary (frontend/CLAUDE.md § Buttons, #2475).
const QUIET_BTN = "px-3 py-1.5 text-xs rounded text-fg-secondary hover:text-fg hover:bg-surface-hover transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis disabled:opacity-40 disabled:cursor-not-allowed";
const PRIMARY_BTN =
  "text-xs bg-button-primary text-on-primary px-3 py-1.5 rounded hover:bg-button-primary-hover transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis font-medium disabled:opacity-40";
const DANGER_BTN =
  "text-xs bg-danger-bg text-on-danger px-3 py-1.5 rounded hover:bg-danger-bg-hover transition focus:outline-none focus:ring-2 focus:ring-danger-emphasis font-medium aria-disabled:opacity-40 aria-disabled:cursor-not-allowed";
const INERT_WHEN_ARIA_DISABLED = "aria-disabled:opacity-40 aria-disabled:cursor-not-allowed";
const CONFIRM_BTN = "min-h-6 px-1 text-danger hover:text-danger font-medium transition rounded disabled:opacity-40 focus:outline-none focus:ring-2 focus:ring-danger-emphasis";
const CANCEL_BTN = "min-h-6 px-1 text-fg-secondary hover:text-fg hover:bg-surface-hover transition rounded disabled:opacity-40 focus:outline-none focus:ring-2 focus:ring-primary-emphasis";

function when(iso: string | null, now: number): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  return Number.isNaN(t) ? "" : relativeTime(t, now);
}

function dateLabel(iso: string | null): string {
  if (!iso) return "";
  const t = new Date(iso);
  return Number.isNaN(t.getTime()) ? "" : t.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function dateTimeLabel(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** The end of an open rotation overlap, or null. The server says null once past; so does this between refetches. */
function overlapEnd(sub: WebhookSubscription, now: number): number | null {
  const end = sub.previous_secret_expires_at ? Date.parse(sub.previous_secret_expires_at) : NaN;
  return end > now ? end : null;
}

function lastErrorLine(sub: WebhookSubscription, now: number): string | null {
  const label = lastErrorLabel(sub);
  if (!label) return null;
  const ago = when(sub.last_attempt_at, now);
  return `${label}${ago ? ` · ${ago}` : ""}`;
}

/** One webhook's detail view (1.3 UI spec Part 8 § webhook-detail). */
export default function WebhookDetail(props: Props) {
  const { sub, status, now, confirm, onConfirmChange, reveal, revealOpen = false, currentUserHasPassword } = props;
  const uid = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const turnOnRef = useRef<HTMLButtonElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const turnOnConfirmRef = useRef<HTMLButtonElement>(null);
  const keepOldRef = useRef<HTMLButtonElement>(null);
  const changeAddressRef = useRef<HTMLButtonElement>(null);
  const [focusChangeAddress, setFocusChangeAddress] = useState(false);
  const triggerRef = useConfirmFocusReturn<WebhookConfirm>(confirm);
  // One entry per action, not one slot: a test send finishing must not re-arm a
  // rotate still running, which would let a second rotate replace its secret.
  const [inFlight, setInFlight] = useState<ReadonlySet<InFlightKind>>(() => new Set());
  const busy = (kind: InFlightKind) => inFlight.has(kind);
  const [rotateChoice, setRotateChoice] = useState<"keep" | "revoke" | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [expiredOnServer, setExpiredOnServer] = useState(false);
  const [testResult, setTestResult] = useState<ReturnType<typeof testResultCopy> | null>(null);
  const [editingAddress, setEditingAddress] = useState(false);
  const [address, setAddress] = useState("");
  const [addressError, setAddressError] = useState<string | null>(null);
  const addressRef = useRef<HTMLInputElement>(null);
  const [focusTurnOn, setFocusTurnOn] = useState(false);
  const [reauthProviders, setReauthProviders] = useState<ReadonlyArray<{ id: string; label: string }>>([]);
  const [redirectingTo, setRedirectingTo] = useState<string | null>(null);
  const firstProviderRef = useRef<HTMLButtonElement>(null);
  // A start request still out when its confirm closes (or this view unmounts)
  // must not navigate; closing bumps the attempt so a reopen doesn't revive it.
  const attemptRef = useRef(0);
  const mountedRef = useRef(true);
  // Read by the provider fetch below: a confirm closed meanwhile takes no late buttons.
  const openConfirmRef = useRef(confirm);
  openConfirmRef.current = confirm;

  // Focus moves below run in layout effects, in the commit that removed the
  // focused control (the Manage button, the confirm's trigger), so focus is
  // never left on <body> past paint (#2608 rule; #2065: a return from the
  // provider mounts this view with the confirm already open). Declared in this
  // order so that open confirm, not the heading, ends up with focus.
  // Manage → focus the detail heading.
  useLayoutEffect(() => {
    headingRef.current?.focus();
  }, []);

  useLayoutEffect(() => {
    // The confirm replaced its trigger: move focus into it (the password
    // field when there is one, else the confirm's own button).
    if (confirm === "reenable") (passwordRef.current ?? turnOnConfirmRef.current)?.focus();
    if (confirm === "rotate") keepOldRef.current?.focus();
  }, [confirm]);

  useEffect(() => {
    setConfirmError(null);
    setPasswordError(null);
    if (confirm !== "reenable") {
      setPassword("");
      setReauthProviders([]);
      setRedirectingTo(null);
      attemptRef.current += 1;
      setExpiredOnServer(false);
    }
  }, [confirm]);

  // An SSO account needs a fresh provider sign-in to take over: offer the
  // round trip for each provider it is connected to that this instance still
  // offers (#2065); the start call 404s for any other. With none to offer, or
  // if either list can't be read, the sign-out instruction stands.
  const offerReauth = (returnMessage?: string) => {
    // A return from the provider has its own message, shown at once. Otherwise
    // which instruction is true depends on the list, so say nothing until then.
    setConfirmError(returnMessage ?? null);
    const settle = (linked: ReadonlyArray<{ id: string; label: string }>) => {
      if (openConfirmRef.current !== "reenable") return;
      setReauthProviders(linked);
      if (!returnMessage) setConfirmError(linked.length > 0 ? REAUTH_OFFER_COPY : REAUTH_STALE_COPY);
    };
    void Promise.all([listConnectedAccounts(), getAuthProviders()])
      .then(([accounts, providers]) => settle(accounts
        // Keyed by provider id; the OIDC app's id is "oidc".
        .filter((a) => a.connected && providers[a.provider as ProviderId] === true)
        .map((a) => ({ id: a.provider, label: providerLabel(a.provider, providers.oidc_name) }))))
      .catch(() => settle([]));
  };

  // Declared after the effect above, which clears the error when the confirm opens.
  useEffect(() => {
    if (confirm === "reenable" && props.reauthError) offerReauth(REAUTH_RETURN_COPY[props.reauthError]);
  }, [confirm, props.reauthError]);

  // Layout, like the moves above: the buttons take focus in the commit that mounts them.
  useLayoutEffect(() => {
    if (reauthProviders.length > 0) firstProviderRef.current?.focus();
  }, [reauthProviders]);

  useEffect(() => {
    mountedRef.current = true;
    // Back from the provider through the browser cache: the page is as it was
    // left, so the busy button has to be re-armed.
    const restore = (e: PageTransitionEvent) => {
      if (e.persisted) setRedirectingTo(null);
    };
    window.addEventListener("pageshow", restore);
    return () => {
      mountedRef.current = false;
      window.removeEventListener("pageshow", restore);
    };
  }, []);

  const continueWithProvider = (provider: string) => {
    if (redirectingTo !== null) return; // aria-disabled needs its own guard
    setConfirmError(null);
    setRedirectingTo(provider);
    const attempt = ++attemptRef.current;
    const stillWanted = () => mountedRef.current && openConfirmRef.current === "reenable" && attemptRef.current === attempt;
    startProviderReauth(provider, props.reauthReturnTo, stillWanted).catch(() => {
      if (!stillWanted()) return;
      setRedirectingTo(null);
      setConfirmError(REAUTH_START_FAILED_COPY);
    });
  };

  // Layout effects, like the moves at the top: each target replaces the focused control.
  useLayoutEffect(() => {
    if (editingAddress) addressRef.current?.focus();
  }, [editingAddress]);
  // The address form unmounts on Save and on Cancel: return to its trigger.
  useLayoutEffect(() => {
    if (focusChangeAddress && !editingAddress) {
      changeAddressRef.current?.focus();
      setFocusChangeAddress(false);
    }
  }, [focusChangeAddress, editingAddress]);

  // Turn off success focuses Turn on again (spec Part 8 § Turn off · delete).
  useLayoutEffect(() => {
    if (focusTurnOn && !sub.enabled) {
      turnOnRef.current?.focus();
      setFocusTurnOn(false);
    }
  }, [focusTurnOn, sub.enabled]);

  const reason = disabledReasonCopy(sub, status.disable_after_failures);
  const takeOver = sub.disabled_reason === "creator_lost_access";
  const expired = sub.disabled_reason === "cursor_expired" || expiredOnServer;
  // One string feeds both the visible prompt and the announcement, so a screen
  // reader user hears exactly what a sighted user reads.
  const reenablePrompt = expired && !takeOver ? reenableConfirmCopy({ ...sub, disabled_reason: "cursor_expired" }) : reenableConfirmCopy(sub);
  useConfirmAnnouncement(
    confirm === null
      ? null
      : {
          disable: "Turn off this webhook? Visiban stops sending to this address until an admin turns it back on.",
          delete: "Delete this webhook? Visiban stops sending to this address, and its secret is destroyed. This can't be undone.",
          reenable: reenablePrompt,
          rotate: "Rotate the secret? Choose what happens to the current one.",
        }[confirm],
  );

  const handle = async (kind: InFlightKind, fn: () => Promise<void>, fail: (err: unknown) => void) => {
    setInFlight((prev) => new Set(prev).add(kind));
    try {
      await fn();
    } catch (err) {
      const code = axiosResponse(err)?.data?.code;
      if (code === "session_required") {
        if (kind === "address") setAddressError(SESSION_REQUIRED_COPY);
        else if (kind === "test") setTestResult({ tone: "err", headline: SESSION_REQUIRED_COPY, remedy: "" });
        else setConfirmError(SESSION_REQUIRED_COPY);
      } else fail(err);
    } finally {
      setInFlight((prev) => {
        const next = new Set(prev);
        next.delete(kind);
        return next;
      });
    }
  };

  const runTest = () => {
    if (busy("test")) return; // aria-disabled needs its own guard
    // Clear the old result so an identical new one is announced again.
    setTestResult(null);
    void handle(
      "test",
      async () => setTestResult(testResultCopy(await props.onTest(), status.test_timeout_seconds)),
      (err) => setTestResult(axiosResponse(err)?.status === 429
        ? testResultCopy("rate_limited")
        : { tone: "err", headline: "Couldn't send the test event.", remedy: "Try again." }),
    );
  };

  const confirmReenable = () => {
    if (takeOver && currentUserHasPassword && !password) {
      setPasswordError("Enter your current password.");
      passwordRef.current?.focus();
      return;
    }
    void handle(
      "reenable",
      async () => {
        await props.onReenable(expired ? "latest" : "cursor", takeOver && currentUserHasPassword ? password : undefined);
        setPassword("");
      },
      (err) => {
        const code = axiosResponse(err)?.data?.code;
        setPassword("");
        if (code === "password_incorrect" || code === "password_required") {
          setPasswordError(code === "password_incorrect" ? "That password isn't right." : "Enter your current password.");
          passwordRef.current?.focus();
        } else if (code === "recent_login_required") {
          offerReauth();
        } else if (code === "cursor_expired") {
          setExpiredOnServer(true);
          setConfirmError("The events it missed are gone, so it can only resume with new events.");
        } else if (axiosResponse(err)?.status === 429) {
          setConfirmError("Too many attempts. Try again in a few minutes.");
        } else {
          setConfirmError("Failed to turn on the webhook. Please try again.");
        }
      },
    );
  };

  const rotate = (choice: "keep" | "revoke") => {
    if (busy("rotate")) return; // aria-disabled needs its own guard
    setConfirmError(null);
    setRotateChoice(choice);
    void handle(
      "rotate",
      () => props.onRotate(choice === "keep" ? ROTATE_OVERLAP_SECONDS : 0),
      (err) => {
        setConfirmError(outcomeUnknown(err) ? ROTATE_UNCONFIRMED_COPY : "Failed to rotate the secret. Please try again.");
      },
    );
  };

  const saveAddress = (e: React.FormEvent) => {
    e.preventDefault();
    const shape = urlShapeError(address);
    if (shape) {
      setAddressError(URL_ERROR_COPY[shape]);
      addressRef.current?.focus();
      return;
    }
    void handle(
      "address",
      async () => {
        await props.onChangeAddress(address.trim());
        setEditingAddress(false);
        setAddress("");
        setAddressError(null);
        setFocusChangeAddress(true);
      },
      (err) => {
        setAddressError(urlErrorFromResponse(axiosResponse(err)?.data) ?? "Couldn't change the address. Try again.");
        addressRef.current?.focus();
      },
    );
  };

  const inlineConfirm = (kind: WebhookConfirm, text: string, run: () => void) => (
    <div className="flex flex-wrap items-center gap-2 text-xs text-fg py-1">
      <span>{text}</span>
      <button type="button" onClick={run} disabled={busy(kind)} aria-label={`Confirm: ${text}`} className={CONFIRM_BTN}>
        Confirm
      </button>
      <button type="button" onClick={() => onConfirmChange(null)} disabled={busy(kind)} className={CANCEL_BTN}>
        Cancel
      </button>
      {/* Failure slot only (#2232): the question is announced by useConfirmAnnouncement. */}
      <p role="alert" className={confirmError ? "basis-full text-danger" : "sr-only"}>{confirmError}</p>
    </div>
  );

  const errLine = lastErrorLine(sub, now);
  const oldSecretUntil = overlapEnd(sub, now);
  const rotating = busy("rotate");

  return (
    <section aria-labelledby={`${uid}-heading`} className="flex flex-col gap-3.5">
      <div>
        <button
          type="button"
          onClick={props.onBack}
          className="text-xs text-fg-secondary hover:text-fg hover:bg-surface-hover px-1.5 py-0.5 min-h-6 rounded transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
        >
          ← All webhooks
        </button>
      </div>
      <div className="flex items-center gap-2.5 min-w-0">
        <h3
          id={`${uid}-heading`}
          ref={headingRef}
          tabIndex={-1}
          data-webhook-status-heading
          className="flex-1 min-w-0 truncate font-mono text-sm font-semibold text-fg focus:outline-none"
          title={sub.url_display}
        >
          {sub.url_display}
        </h3>
        <WebhookStatusPill sub={sub} />
      </div>

      {!sub.enabled && (
        <div
          role="note"
          className={`flex flex-col gap-1.5 rounded-lg border px-3 py-2.5 text-fg ${reason ? "bg-warning/15 border-warning/60" : "bg-sunken border-line"}`}
        >
          <p className={`text-sm font-semibold ${reason ? "text-warning-on-tint" : "text-fg"}`}>
            {reason ? reason.headline : `Turned off by a board admin${sub.disabled_at ? ` on ${dateLabel(sub.disabled_at)}` : ""}`}
          </p>
          {reason && <p className="text-xs leading-relaxed">{reason.body}</p>}
          {reason && <p className="text-xs text-fg-tertiary font-mono">Reason code: {sub.disabled_reason}</p>}
          {sub.disabled_reason !== "secret_unavailable" && (confirm === "reenable" ? (
            <div role="group" aria-labelledby={`${uid}-reenable`} className="flex flex-col gap-2 border-t border-warning/40 pt-2.5 mt-1">
              <p id={`${uid}-reenable`} className="text-xs text-fg">
                {reenablePrompt}
              </p>
              {takeOver && currentUserHasPassword && (
                <div className="flex flex-col gap-1">
                  <label htmlFor={`${uid}-pw`} className="text-xs text-fg-tertiary">Current password</label>
                  <input
                    id={`${uid}-pw`}
                    ref={passwordRef}
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => { setPassword(e.target.value); setPasswordError(null); }}
                    aria-invalid={passwordError ? true : undefined}
                    aria-describedby={`${uid}-pw-help`}
                    className={`max-w-[280px] bg-surface border rounded px-3 py-1.5 text-sm text-fg-secondary focus:outline-none focus:ring-2 ${passwordError ? "border-danger focus:ring-danger-emphasis" : "border-line focus:ring-primary-emphasis focus:border-transparent"}`}
                  />
                  <p id={`${uid}-pw-help`} className={`text-xs min-h-4 ${passwordError ? "text-danger" : "text-fg-tertiary"}`}>
                    {passwordError ?? "Confirms it's you before you take over."}
                  </p>
                  {/* Failure slot only (#2232): the help line mounts with its text, so it is not a live region. */}
                  <p role="alert" className="sr-only">{passwordError}</p>
                </div>
              )}
              {takeOver && !currentUserHasPassword && (
                <p className="text-xs text-fg-tertiary">Your account signs in with SSO, so instead of a password Visiban checks that you signed in with your provider in the last few minutes.</p>
              )}
              {/* Always-mounted failure slot (#2232): the text changes, the region stays mounted. */}
              <p role="alert" className={confirmError ? "text-xs text-danger" : "sr-only"}>{confirmError}</p>
              {takeOver && !currentUserHasPassword && reauthProviders.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {reauthProviders.map((p, index) => (
                    <button
                      key={p.id}
                      ref={index === 0 ? firstProviderRef : undefined}
                      type="button"
                      onClick={() => continueWithProvider(p.id)}
                      aria-disabled={redirectingTo !== null || undefined}
                      className={`${SECONDARY_BTN} ${INERT_WHEN_ARIA_DISABLED} max-w-full break-words`}
                    >
                      {redirectingTo === p.id ? `Opening ${p.label}…` : `Continue with ${p.label}`}
                    </button>
                  ))}
                </div>
              )}
              <div className="flex justify-end gap-3">
                <button type="button" onClick={() => onConfirmChange(null)} disabled={busy("reenable")} className={QUIET_BTN}>
                  Cancel
                </button>
                <button ref={turnOnConfirmRef} type="button" onClick={confirmReenable} disabled={busy("reenable")} className={PRIMARY_BTN}>
                  {takeOver ? "Take over and turn on" : expired ? "Turn on from now" : "Turn on"}
                </button>
              </div>
            </div>
          ) : (
            <div>
              <button
                ref={(el) => { triggerRef("reenable")(el); turnOnRef.current = el; }}
                type="button"
                onClick={() => onConfirmChange("reenable")}
                className={PRIMARY_BTN}
              >
                {reason?.action || "Turn on again"}
              </button>
            </div>
          ))}
        </div>
      )}

      {reveal}

      <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5 text-xs">
        <dt className="text-fg-tertiary">Endpoint</dt>
        <dd className="min-w-0">
          {editingAddress ? (
            <form onSubmit={saveAddress} noValidate className="flex flex-col gap-1">
              <label htmlFor={`${uid}-addr`} className="sr-only">New endpoint URL</label>
              <input
                id={`${uid}-addr`}
                ref={addressRef}
                type="url"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                placeholder="https://hooks.example.com/visiban"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                aria-invalid={addressError ? true : undefined}
                aria-describedby={`${uid}-addr-help`}
                className={urlInputClass(Boolean(addressError))}
              />
              <p id={`${uid}-addr-help`} role="status" aria-live="polite" aria-atomic="true" className={`text-xs min-h-4 ${addressError ? "text-danger" : "text-fg-tertiary"}`}>
                {addressError ?? `${URL_HELPER_COPY} Changing it makes you this webhook's owner; the secret stays the same${oldSecretUntil ? ", and the old secret stops being signed" : ""}.`}
              </p>
              <div className="flex gap-2">
                <button type="submit" disabled={busy("address")} className={PRIMARY_BTN}>Save address</button>
                <button type="button" onClick={() => { setEditingAddress(false); setAddress(""); setAddressError(null); setFocusChangeAddress(true); }} className={QUIET_BTN}>
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <span className="flex flex-wrap items-center gap-2 min-w-0">
              <span className="font-mono text-fg break-all min-w-0" title={sub.url_display}>{sub.url_display}</span>
              <button ref={changeAddressRef} type="button" onClick={() => setEditingAddress(true)} className="min-h-6 px-1 text-fg-secondary underline hover:text-fg rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis">
                Change address…
              </button>
            </span>
          )}
        </dd>
        <dt className="text-fg-tertiary">Events</dt>
        <dd className="text-fg">
          {sub.event_types.length ? sub.event_types.map((e, i) => (
            <span key={e}>{i > 0 && ", "}<span className="font-mono">{e}</span></span>
          )) : "All events"}
        </dd>
        <dt className="text-fg-tertiary">Failures in a row</dt>
        <dd className="font-mono text-fg">{sub.consecutive_failures}</dd>
        <dt className="text-fg-tertiary">Last error</dt>
        <dd className="min-w-0">
          {errLine ? <span className="block font-mono text-fg break-words" title={errLine}>{errLine}</span> : <span className="text-fg-tertiary">None</span>}
        </dd>
        <dt className="text-fg-tertiary">Created by</dt>
        <dd className="min-w-0 text-fg">
          {webhookPersonLabel(sub.created_by)}{sub.created_at ? ` · ${dateLabel(sub.created_at)}` : ""}
          {sub.configured_by?.id !== sub.created_by?.id && (
            <span className="block text-fg-tertiary">Owner now: {webhookPersonLabel(sub.configured_by)}.</span>
          )}
          <span className="block text-fg-tertiary">You can manage it like any other webhook. Its notices go to this board's admins.</span>
        </dd>
        <dt className="text-fg-tertiary">ID</dt>
        <dd className="font-mono text-fg">{sub.id}</dd>
      </dl>

      <div className="flex flex-col gap-1.5">
        <span className="text-xs text-fg-tertiary">Signing secret</span>
        <p className="text-xs text-fg-secondary">Set. It can't be shown again.</p>
        {oldSecretUntil !== null && (
          <p className="text-xs text-fg-secondary">Old secret still signed until {dateTimeLabel(oldSecretUntil)}.</p>
        )}
        <div className="ml-6 border-l-2 border-line pl-4 flex flex-col gap-2">
          <p id={`${uid}-rotate-help`} className="text-xs text-fg-tertiary">
            Rotating issues a new secret, shown once. You choose whether the current one keeps signing for 24 hours or stops right away.
          </p>
          {confirm === "rotate"
            ? (
              <div role="group" aria-labelledby={`${uid}-rotate`} className="flex flex-col gap-2 py-1">
                <p id={`${uid}-rotate`} className="text-xs text-fg">
                  Rotate the secret? Choose what happens to the current one.
                </p>
                <p id={`${uid}-rotate-keep`} className="text-xs text-fg-secondary">
                  <span className="font-medium text-fg">Keep old secret for 24 hours:</span> Visiban signs each delivery with both secrets, so your receiver keeps working while you update it. Your receiver's check must accept any signature the header lists; see Verify the signature below.
                  {oldSecretUntil !== null && " The older secret from your last rotation stops being signed either way, so update your receiver right away."}
                </p>
                <p id={`${uid}-rotate-revoke`} className="text-xs text-fg-secondary">
                  <span className="font-medium text-fg">Revoke old secret now:</span> only the new secret signs from now on, and your receiver rejects deliveries until you update it.
                </p>
                <p id={`${uid}-rotate-leak`} className="text-xs text-fg-secondary">
                  If the secret leaked, choose Revoke old secret now, then replace the secret on your receiver. Visiban can't revoke the old secret on your receiver, so anyone who holds it can forge requests until your receiver stops accepting it.
                </p>
                {/* Always-mounted failure slot (#2232): the text changes, the region stays mounted. */}
                <p role="alert" className={confirmError ? "text-xs text-danger" : "sr-only"}>{confirmError}</p>
                <div className="flex flex-wrap justify-end gap-3">
                  <button type="button" onClick={() => { if (!rotating) onConfirmChange(null); }} aria-disabled={rotating || undefined} className={`${QUIET_BTN} ${INERT_WHEN_ARIA_DISABLED}`}>
                    Cancel
                  </button>
                  <button type="button" onClick={() => rotate("revoke")} aria-disabled={rotating || undefined} aria-describedby={`${uid}-rotate-revoke ${uid}-rotate-leak`} className={DANGER_BTN}>
                    {rotating && rotateChoice === "revoke" ? "Rotating…" : "Revoke old secret now"}
                  </button>
                  <button ref={keepOldRef} type="button" onClick={() => rotate("keep")} aria-disabled={rotating || undefined} aria-describedby={`${uid}-rotate-keep`} className={`${PRIMARY_BTN} ${INERT_WHEN_ARIA_DISABLED}`}>
                    {rotating && rotateChoice === "keep" ? "Rotating…" : "Keep old secret for 24 hours"}
                  </button>
                </div>
              </div>
            )
            : sub.disabled_reason !== "secret_unavailable" && !revealOpen && (
              <div>
                <button ref={triggerRef("rotate")} type="button" onClick={() => onConfirmChange("rotate")} aria-describedby={`${uid}-rotate-help`} className={SECONDARY_BTN}>
                  Rotate secret…
                </button>
              </div>
            )}
        </div>
      </div>

      <details className="rounded border border-line px-3 py-2">
        <summary className="text-xs font-medium text-fg-secondary cursor-pointer rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis">Payload sample · read-only</summary>
        <p className="text-xs text-fg-tertiary mt-2 mb-1.5">
          The body is the board change-feed event, exactly. Redacted to what a board member can see: admin-only swimlane field values and admin-only rows are left out. Values here are placeholders.
        </p>
        <pre role="region" tabIndex={0} aria-label="Sample payload" className="focus:outline-none focus:ring-2 focus:ring-primary-emphasis font-mono text-xs bg-sunken border border-line rounded p-2 overflow-x-auto text-fg-secondary">{SAMPLE_PAYLOAD}</pre>
      </details>
      <details className="rounded border border-line px-3 py-2">
        <summary className="text-xs font-medium text-fg-secondary cursor-pointer rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis">Verify the signature</summary>
        <p className="text-xs text-fg-tertiary mt-2 mb-1.5">
          Each POST carries <span className="font-mono">X-Visiban-Signature</span> (HMAC-SHA256) and <span className="font-mono">X-Visiban-Timestamp</span>. Compute over the raw body, before any JSON parsing.
        </p>
        <pre role="region" tabIndex={0} aria-label="Verification steps" className="font-mono text-xs bg-sunken border border-line rounded p-2 overflow-x-auto text-fg-secondary select-all focus:outline-none focus:ring-2 focus:ring-primary-emphasis">{VERIFY_STEPS}</pre>
      </details>

      <div className="pt-3 border-t border-line flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" onClick={runTest} aria-disabled={busy("test") || undefined} className={SECONDARY_BTN}>
            {busy("test") ? "Sending…" : "Send test event"}
          </button>
          <span className="text-xs text-fg-tertiary">Sends one <span className="font-mono">webhook.test</span> event to the saved address.</span>
        </div>
        <div role="status" aria-live="polite" aria-atomic="true" className="flex flex-col gap-0.5 min-h-9">
          {testResult && (
            <>
              <p className={`text-xs font-medium ${testResult.tone === "ok" ? "text-success-on-tint" : testResult.tone === "warn" ? "text-warning-on-tint" : "text-danger"}`}>
                <span aria-hidden="true">{testResult.tone === "ok" ? <CheckIcon size={12} className="mr-1" /> : testResult.tone === "err" ? "✕ " : ""}</span>
                {testResult.headline}
              </p>
              <p className="text-xs text-fg-tertiary">{testResult.remedy}</p>
            </>
          )}
        </div>
      </div>

      <div className="pt-3 border-t border-line flex flex-col gap-1">
        {sub.enabled && (confirm === "disable"
          ? inlineConfirm("disable", "Turn off this webhook? Visiban stops sending to this address until an admin turns it back on.", () =>
              void handle("disable", async () => { await props.onDisable(); setFocusTurnOn(true); }, () => setConfirmError("Failed to turn off the webhook. Please try again.")))
          : (
            <div>
              <button ref={triggerRef("disable")} type="button" onClick={() => onConfirmChange("disable")} className="min-h-6 px-1 text-sm text-fg-secondary hover:text-fg rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis">
                Turn off
              </button>
            </div>
          ))}
        {confirm === "delete"
          ? inlineConfirm("delete", "Delete this webhook? Visiban stops sending to this address, and its secret is destroyed. This can't be undone.", () =>
              void handle("delete", props.onDelete, () => setConfirmError("Failed to delete the webhook. Please try again.")))
          : (
            <div>
              <button ref={triggerRef("delete")} type="button" onClick={() => onConfirmChange("delete")} className="min-h-6 px-1 text-sm text-danger hover:text-danger rounded focus:outline-none focus:ring-2 focus:ring-danger-emphasis">
                Delete webhook
              </button>
            </div>
          )}
      </div>
    </section>
  );
}
