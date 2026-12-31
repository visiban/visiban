import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { dropPendingSocialSignup, getAuthProviders, getCurrentUser, getPendingSocialSignup, submitSocialSignup } from "../api/auth";
import { BrandTile, Button, CenteredHeader, CenteredLayout, Field, StatusCard } from "../components/Page";
import { providerLabel } from "../components/Common/ProviderIcons";
import ResendConfirmation from "../components/Auth/ResendConfirmation";
import { useToast } from "../contexts/useToast";
import type { PendingSocialSignup, User } from "../types";
import { RETURN_TO_KEY } from "../utils/signInReturn";
import { signupWelcomeToast } from "../utils/signupWelcome";

const FIELDS = ["name", "username", "email"] as const;
type FieldName = (typeof FIELDS)[number];
type FieldErrors = Partial<Record<FieldName, string>>;

/** The server's message for an address in use; registration sends the same one, and it has no code. */
const EMAIL_IN_USE = "User is already registered with this e-mail address.";

/**
 * That this tab's sign-up reached "Check your email", kept across a reload or Back: the server drops the
 * attempt once it is used, so its `410` alone can't tell "expired" from "done, check your email". Holds no
 * address, because sessionStorage outlives the page on a shared browser.
 */
const PROGRESS_KEY = "welcomeProgress";
type Progress = "check_email";

function readProgress(): Progress | null {
  try {
    const value = sessionStorage.getItem(PROGRESS_KEY);
    return value === "check_email" ? value : null;
  } catch {
    return null;
  }
}

function saveProgress(value: Progress | null): void {
  try {
    if (value) sessionStorage.setItem(PROGRESS_KEY, value);
    else sessionStorage.removeItem(PROGRESS_KEY);
  } catch {
    // Storage blocked: a reload falls back to the expired card.
  }
}

type View =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "form"; pending: PendingSocialSignup }
  | { kind: "expired" }
  /** `sent` is null after a reload, when the typed address is no longer known. */
  | { kind: "check_email"; sent: { email: string; provider: string } | null };

function responseOf(err: unknown): { status?: number; data?: Record<string, unknown> } {
  return (err as { response?: { status?: number; data?: Record<string, unknown> } })?.response ?? {};
}

function fieldErrorsOf(data: Record<string, unknown> | undefined): FieldErrors {
  const errors: FieldErrors = {};
  for (const field of FIELDS) {
    const first = [data?.[field]].flat()[0];
    if (typeof first === "string") errors[field] = first;
  }
  return errors;
}

function emailHint({ email, email_verification }: PendingSocialSignup, label: string): string {
  const source = email ? `${label} didn't confirm this address.` : `${label} didn't share an email address.`;
  if (email_verification === "optional") return `${source} We'll send a link to confirm it.`;
  if (email_verification === "mandatory") return `${source} You'll need to confirm it before you can sign in.`;
  return source;
}

/**
 * The Welcome step (#1318): someone signed in with a provider for the first time and the provider did
 * not verify their email address, so they check it, with their name and username, before the account
 * exists. The attempt itself is held in the server session; this page only prefills from it.
 */
export default function WelcomePage({ onLogin }: { onLogin: (user: User) => void }) {
  const navigate = useNavigate();
  const { notify } = useToast();
  const [view, setView] = useState<View>({ kind: "loading" });
  const [values, setValues] = useState<Record<FieldName, string>>({ name: "", username: "", email: "" });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [oidcName, setOidcName] = useState<string | null>(null);
  const submittingRef = useRef(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const inputs = { name: useRef<HTMLInputElement>(null), username: useRef<HTMLInputElement>(null), email: useRef<HTMLInputElement>(null) };

  const finishSignIn = useCallback((user: User) => {
    notify(signupWelcomeToast(user));
    onLogin(user);
  }, [notify, onLogin]);

  /** The sign-up is gone: used by a submit that did sign this browser in, or expired. */
  const resolveGone = useCallback(async () => {
    try {
      const user = await getCurrentUser();
      saveProgress(null);
      finishSignIn(user);
    } catch (err) {
      if (responseOf(err).status !== 401) setView({ kind: "error" });
      else if (readProgress() === "check_email") setView({ kind: "check_email", sent: null });
      else {
        // Whoever signs in after an expiry may be someone else on a shared browser, so the invite or
        // link this person brought (kept until now by useAuth) must not pass to them.
        sessionStorage.removeItem("pendingJoinToken");
        sessionStorage.removeItem("invite_token");
        sessionStorage.removeItem(RETURN_TO_KEY);
        setView({ kind: "expired" });
      }
    }
  }, [finishSignIn]);

  const load = useCallback(async () => {
    setView({ kind: "loading" });
    try {
      const pending = await getPendingSocialSignup();
      saveProgress(null);
      setValues({ name: pending.name, username: pending.username, email: pending.email });
      setView({ kind: "form", pending });
      if (pending.provider === "oidc") getAuthProviders().then((p) => setOidcName(p.oidc_name)).catch(() => {});
    } catch (err) {
      if (responseOf(err).status === 410) await resolveGone();
      else setView({ kind: "error" });
    }
  }, [resolveGone]);

  const loadStarted = useRef(false);
  useEffect(() => {
    if (loadStarted.current) return;
    loadStarted.current = true;
    void load();
  }, [load]);

  useEffect(() => {
    if (view.kind !== "loading") headingRef.current?.focus();
  }, [view.kind]);

  const label = (provider: string) => providerLabel(provider, oidcName);
  const backToSignIn = () => { void navigate("/"); };

  const handleSubmit = async (e: React.FormEvent, pending: PendingSocialSignup) => {
    e.preventDefault();
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setErrors({});
    setFormError(null);
    try {
      const { status } = await submitSocialSignup({ signup_id: pending.signup_id, ...values });
      if (status === "signed_in") {
        await resolveGone();
      } else {
        // As after a password registration: the invite token kept for the form is spent.
        sessionStorage.removeItem("invite_token");
        saveProgress("check_email");
        setView({ kind: "check_email", sent: { email: values.email, provider: pending.provider } });
      }
    } catch (err) {
      const { status, data } = responseOf(err);
      const fieldErrors = status === 400 ? fieldErrorsOf(data) : {};
      const invalid = FIELDS.find((f) => fieldErrors[f]);
      if (status === 410) {
        await resolveGone();
      } else if (status === 403 && typeof data?.code === "string") {
        // The sign-up is over (registration closed, the invite died). The sign-in page has the words.
        void navigate(`/?auth_error=${encodeURIComponent(data.code)}`);
      } else if (invalid) {
        setErrors(fieldErrors);
        inputs[invalid].current?.focus();
      } else {
        // No response: the server may have created the account and only the answer was lost.
        setFormError(
          status === undefined ? "We couldn't tell if your account was created. Try again."
            : status === 429 ? "Too many attempts. Wait a minute and try again."
              : "Couldn't create your account. Try again.",
        );
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const handleSignInInstead = async () => {
    if (submittingRef.current) return;
    // Best effort: a sign-up left behind expires on its own, and any sign-in clears it. The invite or
    // link that brought the person here is kept: they are about to sign in to use it.
    await dropPendingSocialSignup().catch(() => {});
    backToSignIn();
  };

  const field = (name: FieldName) => ({
    value: values[name],
    error: errors[name],
    inputRef: inputs[name],
    required: true,
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => setValues((v) => ({ ...v, [name]: e.target.value })),
  });

  return (
    <CenteredLayout testId="welcome-page">
      {view.kind === "loading" && (
        <div role="status" className="flex flex-col items-center gap-3 py-4">
          <BrandTile />
          <h1 className="sr-only">Finish creating your account</h1>
          <span aria-hidden="true" className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin" />
          <p className="text-sm text-fg-secondary">Loading your sign-up…</p>
        </div>
      )}

      {view.kind === "error" && (
        <StatusCard
          title="This page didn't load"
          tone="danger"
          headingRef={headingRef}
          actions={
            <>
              <Button variant="primary" size="lg" fullWidth onClick={() => { void load(); }}>Try again</Button>
              <Button variant="quiet" size="lg" fullWidth onClick={backToSignIn}>Back to sign in</Button>
            </>
          }
        />
      )}

      {view.kind === "expired" && (
        <StatusCard
          title="This sign-up has expired"
          headingRef={headingRef}
          actions={<Button variant="primary" size="lg" fullWidth onClick={backToSignIn}>Back to sign in</Button>}
        >
          For your security, we only hold it for 10 minutes. If you didn&apos;t finish it, no account was created.
        </StatusCard>
      )}

      {view.kind === "check_email" && (
        <StatusCard
          title="Check your email"
          tone="success"
          headingRef={headingRef}
          actions={
            <>
              <ResendConfirmation email={view.sent?.email ?? null} justSent />
              <Button variant="primary" size="lg" fullWidth onClick={backToSignIn}>Back to sign in</Button>
            </>
          }
        >
          {/* "If": the same words whether or not the address already has an account (#1877). */}
          <p className="[overflow-wrap:anywhere]">
            If {view.sent ? view.sent.email : "the address you entered"} can be used for a new account, we&apos;ve sent a
            link to it. Open the link, then sign in {view.sent ? `with ${label(view.sent.provider)}` : "the same way"}.
          </p>
        </StatusCard>
      )}

      {view.kind === "form" && (
        <>
          <CenteredHeader
            title="Finish creating your account"
            subtitle={<p className="[overflow-wrap:anywhere]">You&apos;re signing up with {label(view.pending.provider)}.</p>}
            headingRef={headingRef}
          />
          <form onSubmit={(e) => { void handleSubmit(e, view.pending); }} className="flex flex-col gap-3">
            <Field label="Name" type="text" autoComplete="name" maxLength={150} {...field("name")} />
            <Field
              label="Username"
              type="text"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={150}
              hint="People use this to @mention you."
              {...field("username")}
            />
            <Field
              label="Email address"
              type="email"
              autoComplete="email"
              hint={<span className="[overflow-wrap:anywhere]">{emailHint(view.pending, label(view.pending.provider))}</span>}
              {...field("email")}
            />
            {errors.email === EMAIL_IN_USE && (
              // The sign-up is kept: signing in to that account offers to connect this provider (#1314).
              <Button
                variant="quiet"
                size="lg"
                fullWidth
                onClick={() => navigate(`/?auth_error=account_exists&provider=${encodeURIComponent(view.pending.provider)}`)}
              >
                Sign in to that account
              </Button>
            )}
            <p className={formError ? "text-danger text-xs" : "sr-only"} role="alert">{formError}</p>
            {/* aria-disabled, not disabled: the pressed button keeps focus while the request runs. */}
            <Button
              variant="primary"
              size="lg"
              fullWidth
              type="submit"
              aria-disabled={submitting || undefined}
              className="aria-disabled:opacity-40 aria-disabled:cursor-not-allowed"
            >
              {submitting ? "Creating account…" : "Create account"}
            </Button>
            <p className="text-center text-sm text-fg-secondary">
              Already have an account?{" "}
              <button
                type="button"
                onClick={() => { void handleSignInInstead(); }}
                aria-disabled={submitting || undefined}
                className="aria-disabled:opacity-40 aria-disabled:cursor-not-allowed text-info hover:underline font-medium focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded"
              >
                Sign in instead
              </button>
            </p>
          </form>
        </>
      )}
    </CenteredLayout>
  );
}
