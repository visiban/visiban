import { useEffect, useRef } from "react";
import { Button, StatusCard } from "../Page";
import ResendConfirmation from "./ResendConfirmation";

/**
 * Replaces the sign-in page when an address has to be confirmed first (#3647): after a sign-up,
 * or when a sign-in was refused. The server has just sent a link in both cases.
 */
export default function CheckEmailCard({ reason, email, hasInvite, onBack }: {
  reason: "signup" | "refused";
  /** What the person typed, when it is an address. Null after a username or a provider sign-in. */
  email: string | null;
  /** They came from an invite link, which still has to open its board or group after sign-in. */
  hasInvite: boolean;
  onBack: () => void;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => { headingRef.current?.focus(); }, []);

  return (
    <StatusCard
      testId="check-email-card"
      title={reason === "signup" ? "Check your email" : "Confirm your email to sign in"}
      tone={reason === "signup" ? "success" : "neutral"}
      headingRef={headingRef}
      actions={
        <>
          <ResendConfirmation email={email} justSent />
          <Button variant="quiet" size="lg" fullWidth onClick={onBack}>Back to sign in</Button>
        </>
      }
    >
      {reason === "signup" ? (
        <p>
          We sent a link to <strong className="font-semibold text-fg [overflow-wrap:anywhere]">{email}</strong>. Open it to confirm your address, then sign in.
        </p>
      ) : (
        <p>If your account has an email address, we sent a link to it. Open it, then sign in again. If it has none, ask your admin.</p>
      )}
      {hasInvite && (
        <p className="mt-2">
          Your invite is still here. If you don&apos;t see the board or group after you sign in, open your invite link again.
        </p>
      )}
    </StatusCard>
  );
}
