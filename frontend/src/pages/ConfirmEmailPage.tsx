import { useCallback, useEffect, useRef, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { verifyEmail } from "../api/auth";
import ResendConfirmation from "../components/Auth/ResendConfirmation";
import { BrandTile, Button, CenteredLayout, RedirectCountdown, StatusCard } from "../components/Page";

type Result = "success" | "expired" | "in_use" | "failed";

/**
 * What a failed confirmation means. Only an answer about the key itself (a 4xx) says the link is
 * spent; a rate limit, a network failure or a server error leaves it usable (#3647).
 * "in_use" (#1293): the key is valid, but another account has already verified this address, so it
 * can't be confirmed for this one. Shown only to whoever holds the link, i.e. controls the inbox,
 * so it discloses nothing they couldn't already learn (see accounts.views.VerifyEmailView).
 */
function failureResult(err: unknown): Result {
  const response = (err as { response?: { status?: number; data?: { code?: unknown } } })?.response;
  const code = response?.status;
  if (code === 409 && response?.data?.code === "email_in_use") return "in_use";
  if (code === undefined || code === 429 || code >= 500) return "failed";
  return "expired";
}

/**
 * `isAuthenticated` picks the next step: a signed-in user was most likely changing their address
 * and can fix it in Settings (#1293); a signed-out one was most likely signing up, and Settings
 * would be a dead end for them. `isSiteAdmin` adds the way to Site admin, where opening a link can
 * turn "Require email confirmation" on (#3647).
 */
export default function ConfirmEmailPage({ isAuthenticated = false, isSiteAdmin = false }: { isAuthenticated?: boolean; isSiteAdmin?: boolean }) {
  const { key } = useParams<{ key: string }>();
  const navigate = useNavigate();
  const [status, setStatus] = useState<"loading" | Result>("loading");
  const hasFired = useRef(false);
  const retried = useRef(false);
  // One heading is mounted at a time, so one ref serves every result.
  const headingRef = useRef<HTMLHeadingElement>(null);

  const confirm = useCallback((confirmationKey: string) => {
    setStatus("loading");
    verifyEmail(confirmationKey)
      .then(() => setStatus("success"))
      .catch((err: unknown) => setStatus(failureResult(err)));
  }, []);

  useEffect(() => {
    if (hasFired.current || !key) return;
    hasFired.current = true;
    confirm(key);
  }, [key, confirm]);

  useEffect(() => {
    // Try again unmounts with its result, so the loading heading takes focus then (#2575).
    if (status !== "loading" || retried.current) headingRef.current?.focus();
  }, [status]);

  // void: navigate() can return a Promise in React Router v7; nothing to roll back.
  const go = (path: string) => { void navigate(path); };
  const goToSiteAdmin = () => go("/admin?tab=general");

  return (
    <CenteredLayout testId="confirm-email-page">
      {status === "loading" && (
        <div role="status" className="flex flex-col items-center gap-3 py-4">
          <h1 ref={headingRef} tabIndex={-1} className="sr-only">Verifying your email</h1>
          <BrandTile />
          <span aria-hidden="true" className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin" />
          <p className="text-sm text-fg-secondary">Verifying your email…</p>
        </div>
      )}

      {status === "success" && !isAuthenticated && (
        <StatusCard
          title="Email verified"
          tone="success"
          headingRef={headingRef}
          actions={<Button variant="primary" size="lg" fullWidth onClick={() => go("/")}>Sign in</Button>}
        >
          <p>Your email address has been confirmed. You can now sign in.</p>
          <RedirectCountdown seconds={5} onDone={() => go("/")} />
        </StatusCard>
      )}

      {status === "success" && isAuthenticated && (
        <StatusCard
          title="Email confirmed"
          tone="success"
          headingRef={headingRef}
          actions={
            <>
              {isSiteAdmin && <Button variant="primary" size="lg" fullWidth onClick={goToSiteAdmin}>Go to Site admin</Button>}
              <Button variant={isSiteAdmin ? "quiet" : "primary"} size="lg" fullWidth onClick={() => go("/")}>Continue</Button>
            </>
          }
        >
          <p>Your email address has been confirmed.</p>
          {isSiteAdmin && <p className="mt-2">Site admin shows whether confirmation is now required for everyone.</p>}
        </StatusCard>
      )}

      {status === "expired" && !isAuthenticated && (
        <StatusCard
          title="Link expired or invalid"
          tone="danger"
          headingRef={headingRef}
          actions={
            <>
              <ResendConfirmation email={null} justSent={false} />
              <Button variant="primary" size="lg" fullWidth onClick={() => go("/")}>Go to sign in</Button>
            </>
          }
        >
          <p>
            This link has expired or was already used. If you&apos;ve already confirmed your
            address, sign in. Otherwise, send yourself a new link.
          </p>
        </StatusCard>
      )}

      {status === "expired" && isAuthenticated && (
        <StatusCard
          title="Link expired or invalid"
          tone="danger"
          headingRef={headingRef}
          actions={
            <>
              <Button variant="primary" size="lg" fullWidth onClick={() => go("/settings")}>Go to Settings</Button>
              {isSiteAdmin && <Button variant="secondary" size="lg" fullWidth onClick={goToSiteAdmin}>Go to Site admin</Button>}
            </>
          }
        >
          <p>
            This link has expired or was already used. If you were changing your address, send a
            new link from Settings → Profile.
            {isSiteAdmin && " If you were turning on email confirmation, send a new link from Site admin → General."}
          </p>
        </StatusCard>
      )}

      {status === "failed" && (
        <StatusCard
          title="We couldn't confirm your email"
          tone="danger"
          headingRef={headingRef}
          actions={
            <>
              <Button variant="primary" size="lg" fullWidth onClick={() => { retried.current = true; if (key) confirm(key); }}>Try again</Button>
              <Button variant="quiet" size="lg" fullWidth onClick={() => go("/")}>{isAuthenticated ? "Continue" : "Back to sign in"}</Button>
            </>
          }
        >
          <p>Your link may still work. Wait a moment, then try again.</p>
        </StatusCard>
      )}

      {status === "in_use" && (
        <StatusCard
          title="Email address already in use"
          tone="danger"
          headingRef={headingRef}
          actions={
            <Button variant="primary" size="lg" fullWidth onClick={() => go(isAuthenticated ? "/settings" : "/")}>
              {isAuthenticated ? "Go to Settings" : "Go to sign in"}
            </Button>
          }
        >
          <p>
            This email address already belongs to another account, so it
            can&apos;t be confirmed for this one.{" "}
            {isAuthenticated
              ? "If you were changing your email address, go to Settings → Profile to cancel the change or choose a different address."
              : "If you were signing up, sign up again with a different email address, or sign in to the account that already uses this one."}
          </p>
        </StatusCard>
      )}
    </CenteredLayout>
  );
}
