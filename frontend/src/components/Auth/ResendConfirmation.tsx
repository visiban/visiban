import { useEffect, useId, useRef, useState } from "react";
import { resendRegistrationEmail } from "../../api/auth";
import { retryAfterSeconds, tryAgainText } from "../../utils/retryAfter";
import { Field, buttonClasses } from "../Page";

/** The server sends an address at most one link per 3 minutes, so asking sooner sends nothing. */
const WAIT_SECONDS = 180;

type Note = { tone: "neutral" | "warning" | "danger"; text: string };

const NOTE_CLASS: Record<Note["tone"], string> = {
  neutral: "text-fg-secondary",
  warning: "text-warning-on-tint",
  danger: "text-danger",
};

/**
 * "Send a new link" on the signed-out confirmation screens (#3647).
 *
 * Public: every address gets the same answer, so nothing here may depend on the response's text
 * or say whether an account exists. `email` null asks for the address. `justSent` starts in the
 * waiting state, because the server sent a link a moment ago. The wait is stated in words; there
 * is no ticking countdown (frontend/ui-conventions/shell-and-navigation.md).
 */
export default function ResendConfirmation({ email, justSent }: { email: string | null; justSent: boolean }) {
  const [typed, setTyped] = useState("");
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  // Seconds to wait before the next request; null when a request may be made.
  const [wait, setWait] = useState<{ seconds: number } | null>(justSent ? { seconds: WAIT_SECONDS } : null);
  const inputRef = useRef<HTMLInputElement>(null);
  const helpId = useId();
  const inert = sending || wait !== null;

  useEffect(() => {
    if (!wait) return;
    const id = setTimeout(() => {
      setWait(null);
      // The warning is about this wait, so it goes when the wait does.
      setNote((n) => (n?.tone === "warning" ? null : n));
    }, wait.seconds * 1000);
    return () => clearTimeout(id);
  }, [wait]);

  const refuseAddress = () => {
    setFieldError("Enter a valid email address.");
    inputRef.current?.focus();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    // Guarded, not `disabled`: the button keeps the focus it holds.
    if (inert) return;
    setNote(null);
    setFieldError(null);
    const address = (email ?? typed).trim();
    if (email === null && !address.includes("@")) { refuseAddress(); return; }
    setSending(true);
    try {
      await resendRegistrationEmail(address);
      setNote({ tone: "neutral", text: "If that address is waiting to be confirmed, a new link is on its way." });
      setWait({ seconds: WAIT_SECONDS });
    } catch (err: unknown) {
      const status = (err as { response?: { status?: number } }).response?.status;
      if (status === 429) {
        const seconds = retryAfterSeconds(err);
        setNote({ tone: "warning", text: `Too many requests. ${tryAgainText(seconds)}` });
        setWait({ seconds: seconds ?? WAIT_SECONDS });
      } else if (status === 400 && email === null) {
        refuseAddress();
      } else {
        setNote({ tone: "danger", text: "Couldn't send the link. Please try again." });
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <form noValidate onSubmit={handleSubmit} className="flex w-full flex-col gap-2 text-left">
      {email === null && (
        <Field
          label="Email address"
          type="email"
          autoComplete="email"
          value={typed}
          onChange={(e) => { setTyped(e.target.value); setFieldError(null); }}
          error={fieldError}
          inputRef={inputRef}
        />
      )}
      <button
        type="submit"
        aria-disabled={inert || undefined}
        aria-busy={sending || undefined}
        aria-describedby={helpId}
        className={buttonClasses("secondary", { size: "lg", fullWidth: true, className: "aria-disabled:opacity-40 aria-disabled:cursor-not-allowed" })}
      >
        {sending ? "Sending…" : "Send a new link"}
      </button>
      <p id={helpId} className="text-xs text-fg-secondary text-center min-h-8">
        {/* Never a wait that differs from the one the status states. */}
        {!wait
          ? "Didn't get it? Check your spam folder first."
          : note?.tone === "warning"
            ? "You can't ask for a new link yet."
            : "You can ask for a new link 3 minutes after the last one."}
      </p>
      <p role="status" className={`text-sm text-center min-h-10 ${note ? NOTE_CLASS[note.tone] : ""}`}>{note?.text}</p>
    </form>
  );
}
