import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  getAdminSettings,
  getEmailConfirmationStatus,
  patchAdminSettings,
  sendOwnConfirmationLink,
} from "../../api/auth";
import { useConfirmAnnouncement } from "../../hooks/useConfirmAnnouncement";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import type { EmailConfirmationStatus, SiteSettings } from "../../types";
import { retryAfterSeconds, tryAgainText } from "../../utils/retryAfter";
import { WarningIcon } from "../Common/StatusIcons";
import { Button, InlineConfirm, SettingsCard, Switch } from "../Page";

const SWITCH_ID = "require-email-confirmation-switch";
const CONFIRM_QUESTION = "Require everyone to confirm their email address?";
const NOW_REQUIRED = "Email confirmation is now required.";

type Message = { tone: "neutral" | "warning" | "danger"; content: ReactNode };

const MESSAGE_CLASS: Record<Message["tone"], string> = {
  neutral: "text-fg-secondary",
  warning: "text-warning-on-tint",
  danger: "text-danger",
};

function Address({ children }: { children: string }) {
  return <span className="[overflow-wrap:anywhere]">{children}</span>;
}

/** Who a turn-on affects. Every line is always shown, so a zero is an answer and not a gap. */
function affectedText(status: EmailConfirmationStatus): { people: string; withoutEmail: string } {
  const { unconfirmed_active_users: people, unconfirmed_site_admins: admins, active_users_without_email: noEmail } = status;
  const unconfirmed = people === 0
    ? "Everyone with an email address has confirmed it."
    : `${people === 1 ? "1 active person hasn't" : `${people} active people haven't`} confirmed yet. They get a link the next time they sign in.`;
  const siteAdmins = admins === 0
    ? "No site admins are affected."
    : admins === 1 ? "1 of them is a site admin." : `${admins} of them are site admins.`;
  return {
    people: `${unconfirmed} ${siteAdmins}`,
    withoutEmail: noEmail === 0
      ? "Everyone has an email address."
      : `${noEmail === 1 ? "1 active person has" : `${noEmail} active people have`} no email address. They'll be refused until an admin adds one.`,
  };
}

function pinnedNote(mode: SiteSettings["email_confirmation_mode"]): string {
  const base = `Set on the server by EMAIL_VERIFICATION=${mode}, so it can't be changed here. To manage it here, remove that variable and restart Visiban.`;
  if (mode === "optional") return `${base} People get a link but can sign in without opening it.`;
  if (mode === "none") return `${base} No confirmation links are sent.`;
  return base;
}

/** True when the server refused the value itself, rather than failing to save it. */
function isRefusal(err: unknown): boolean {
  const response = (err as { response?: { status?: number; data?: unknown } }).response;
  return response?.status === 400 && !!response.data && typeof response.data === "object" && "require_email_confirmation" in response.data;
}

/**
 * Site admin → General → Email confirmation (#3647).
 *
 * Owns its own save and status line. Unlike the other switches on the page nothing here is
 * optimistic: turning this on can lock people out, so the switch moves only once the server has
 * stored the value. What blocks turning it on never blocks turning it off
 * (frontend/ui-conventions/controls-and-settings.md § Settings the server can pin or block).
 */
export default function EmailConfirmationSection({ settings, email, onSettings, onOpenEmailSettings, onOpenProfile }: {
  settings: SiteSettings;
  /** The signed-in admin's own account address; empty when they have none. */
  email: string;
  /** Receives the settings the server returned after a save or a refetch. */
  onSettings: (updated: SiteSettings) => void;
  onOpenEmailSettings: () => void;
  onOpenProfile: () => void;
}) {
  const ids = useId();
  const labelId = `${ids}-label`;
  const descriptionId = `${ids}-description`;
  const noteId = `${ids}-note`;
  const affectedId = `${ids}-affected`;

  const [status, setStatus] = useState<EmailConfirmationStatus | null>(null);
  const [failed, setFailed] = useState(false);
  // Selecting the switch checks again before the confirm opens.
  const [checking, setChecking] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);

  const on = settings.require_email_confirmation;
  const pinned = settings.email_confirmation_source === "environment";
  const undecided = settings.email_confirmation_source === "default";
  const loading = status === null && !failed;
  const busy = checking || saving;

  // The latest props for callbacks that outlive the render that made them.
  const latest = useRef({ on, onSettings, quiet: true });
  latest.current = { on, onSettings, quiet: !confirming && !saving && !checking && !sending };
  // Bumped by every action, so an answer that was already on its way cannot overwrite the result.
  const actions = useRef(0);

  // Focus goes to the switch only when the control that held it has gone (#1367).
  const [refocus, setRefocus] = useState(0);
  useEffect(() => {
    if (refocus === 0) return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    document.getElementById(SWITCH_ID)?.focus();
  }, [refocus]);

  const load = useCallback(() => {
    const started = actions.current;
    return getEmailConfirmationStatus()
      .then((next) => { if (started === actions.current) { setStatus(next); setFailed(false); } })
      .catch(() => { if (started === actions.current) { setStatus(null); setFailed(true); } });
  }, []);

  useEffect(() => { void load(); }, [load]);

  /** Read the setting and its status again, without a loading state. Keeps what is shown on failure. */
  const refresh = useCallback(async () => {
    const started = actions.current;
    const [nextSettings, nextStatus] = await Promise.allSettled([getAdminSettings(), getEmailConfirmationStatus()]);
    if (started !== actions.current) return;
    if (nextStatus.status === "fulfilled") { setStatus(nextStatus.value); setFailed(false); }
    if (nextSettings.status === "fulfilled") {
      // Opening the link in another tab turns it on while this page waits.
      if (!latest.current.on && nextSettings.value.require_email_confirmation) {
        setMessage({ tone: "neutral", content: NOW_REQUIRED });
      }
      latest.current.onSettings(nextSettings.value);
    }
  }, []);

  useEffect(() => {
    const onFocus = () => { if (latest.current.quiet) void refresh(); };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh]);

  const closeConfirm = () => { setConfirming(false); setRefocus((n) => n + 1); };
  useConfirmAnnouncement(confirming ? CONFIRM_QUESTION : null);
  useEscapeStack(() => {
    if (!confirming) return false;
    if (!saving) closeConfirm();
  }, 40);

  const save = async (next: boolean, done: string) => {
    actions.current += 1;
    setSaving(true);
    setMessage(null);
    try {
      const updated = await patchAdminSettings({ require_email_confirmation: next });
      latest.current.onSettings(updated);
      setMessage({ tone: "neutral", content: done });
    } catch (err: unknown) {
      if (isRefusal(err)) {
        setMessage({ tone: "neutral", content: "Nothing was changed." });
        await refresh();
      } else {
        setMessage({ tone: "danger", content: "Failed to save email confirmation. Please try again." });
      }
    } finally {
      setSaving(false);
      closeConfirm();
    }
  };

  const openConfirm = async () => {
    actions.current += 1;
    setChecking(true);
    setMessage(null);
    try {
      const next = await getEmailConfirmationStatus();
      setStatus(next);
      if (next.blocked_reason === null) setConfirming(true);
      else setMessage({ tone: "neutral", content: "Nothing was changed." });
    } catch {
      setStatus(null);
      setFailed(true);
      setMessage({ tone: "danger", content: "Couldn't check email confirmation. Nothing was changed." });
    } finally {
      setChecking(false);
    }
  };

  const handleSwitch = (next: boolean) => {
    if (busy || confirming) return;
    if (next) void openConfirm();
    else void save(false, "Email confirmation is no longer required. It won't turn on by itself.");
  };

  const keepOff = () => {
    if (busy || sending) return;
    void save(false, "Email confirmation stays off. It won't turn on by itself.");
  };

  const retry = () => {
    setFailed(false);
    setRefocus((n) => n + 1);
    void load();
  };

  const sendLink = async () => {
    if (sending || busy) return;
    actions.current += 1;
    setSending(true);
    setMessage(null);
    try {
      const { turns_on_setting: turnsOn } = await sendOwnConfirmationLink();
      setMessage({
        tone: "neutral",
        content: <>Link sent to <Address>{email}</Address>. {turnsOn ? "Open it to turn this on." : "Open it to confirm your address."}</>,
      });
      setStatus((s) => (s ? { ...s, link_requested: turnsOn } : s));
    } catch (err: unknown) {
      const response = (err as { response?: { status?: number; data?: { code?: string } } }).response;
      const code = response?.status;
      if (code === 409) {
        await refresh();
        setMessage(response?.data?.code === "email_in_use"
          ? {
            tone: "warning",
            content: <>No link was sent. Another account has already confirmed <Address>{email}</Address>. Change your address in Settings → Profile.</>,
          }
          : { tone: "neutral", content: "No link was sent. See the note above." });
        setRefocus((n) => n + 1);
      } else if (code === 429) {
        setMessage({ tone: "warning", content: `Too many links requested. ${tryAgainText(retryAfterSeconds(err))}` });
      } else if (code === 502) {
        setMessage({ tone: "danger", content: "Couldn't send the link. Check the email settings in Site admin → Email, then try again." });
      } else {
        setMessage({ tone: "danger", content: "Couldn't send the link. Please try again." });
      }
    } finally {
      setSending(false);
    }
  };

  const inertClass = "aria-disabled:opacity-40 aria-disabled:cursor-not-allowed";
  const emailSettingsButton = (
    <Button key="email" variant="secondary" onClick={onOpenEmailSettings}>Open email settings</Button>
  );
  const keepOffButton = (
    <Button key="keep-off" variant="quiet" onClick={keepOff} aria-disabled={busy || sending || undefined} className={inertClass}>Keep it off</Button>
  );
  const linkButton = (label: string) => (
    <Button key="link" variant="secondary" onClick={() => void sendLink()} aria-disabled={sending || busy || undefined} aria-busy={sending || undefined} className={inertClass}>
      {sending ? "Sending…" : label}
    </Button>
  );

  let note: ReactNode = null;
  let warning = false;
  let blocked = false;
  let buttons: ReactNode[] = [];
  if (pinned) {
    // First, because the value is known without the status request.
    note = pinnedNote(settings.email_confirmation_mode);
  } else if (loading) {
    blocked = !on;
    note = "Checking email confirmation…";
  } else if (status === null) {
    blocked = !on;
    note = "Couldn't check email confirmation.";
    buttons = [<Button key="retry" variant="secondary" onClick={retry}>Retry</Button>];
  } else if (on) {
    if (!status.mail_available) {
      warning = true;
      note = "Mail isn't set up, so people can't get confirmation links. Set up email, or turn this off.";
      buttons = [emailSettingsButton];
    }
  } else if (status.blocked_reason === "demo_mode") {
    blocked = true;
    note = "This can't be turned on in demo mode.";
  } else if (status.blocked_reason === "mail_unavailable") {
    blocked = true;
    note = "Set up email first. Without it, people can't get a confirmation link.";
    buttons = [emailSettingsButton];
  } else if (status.blocked_reason === "own_email_unconfirmed") {
    blocked = true;
    if (!email) {
      note = "Your account has no email address. Add one in Settings → Profile.";
      buttons = [<Button key="profile" variant="secondary" onClick={onOpenProfile}>Open profile settings</Button>];
      if (undecided) buttons.push(keepOffButton);
    } else if (!undecided) {
      note = "Confirm your own address first, so you aren't locked out. The link doesn't turn this on; come back here afterward.";
      buttons = [linkButton("Send me a confirmation link")];
    } else if (status.link_requested) {
      note = <>We sent a link to <Address>{email}</Address>. Opening it turns this on.</>;
      buttons = [linkButton("Send another link"), keepOffButton];
    } else {
      note = "Not decided yet. Open a confirmation link sent to your own address and this turns on, because that proves mail arrives.";
      buttons = [linkButton("Send me a confirmation link"), keepOffButton];
    }
  } else if (status.blocked_reason !== null) {
    // The server pinned it since this page loaded; returning to the window shows that.
    blocked = true;
    note = "This can't be changed here right now.";
  } else {
    note = "Your address is confirmed, but that doesn't prove that mail from this server arrives. Send yourself a test email before you turn this on.";
    buttons = undecided ? [emailSettingsButton, keepOffButton] : [emailSettingsButton];
  }

  const affected = status ? affectedText(status) : null;

  return (
    <SettingsCard title="Email confirmation">
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p id={labelId} className="text-sm font-medium text-fg">Require email confirmation</p>
            <p id={descriptionId} className="mt-0.5 text-sm text-fg-secondary">
              People must confirm their email address before they can sign in. An address confirmed by a sign-in provider counts.
            </p>
          </div>
          {pinned ? (
            <p className="shrink-0 text-sm font-medium text-fg">{on ? "On" : "Off"}</p>
          ) : (
            <Switch
              id={SWITCH_ID}
              checked={on}
              onChange={handleSwitch}
              ariaDisabled={blocked}
              busy={busy}
              aria-labelledby={labelId}
              aria-describedby={note ? `${descriptionId} ${noteId}` : descriptionId}
            />
          )}
        </div>

        {note && (warning ? (
          <p id={noteId} className="rounded border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-warning-on-tint">
            <WarningIcon className="mr-1.5" />{note}
          </p>
        ) : (
          <p id={noteId} className="text-sm text-fg-secondary">{note}</p>
        ))}

        {buttons.length > 0 && !confirming && (
          <div className="flex flex-wrap gap-2 max-sm:flex-col max-sm:items-stretch">{buttons}</div>
        )}

        {confirming && affected && (
          <InlineConfirm
            tone="warning"
            message={
              <>
                {CONFIRM_QUESTION}
                <span id={affectedId}>
                  <span className="block mt-2">{affected.people}</span>
                  <span className="block mt-2">{affected.withoutEmail}</span>
                  <span className="block mt-2">Existing sessions and API tokens keep working. Staff can still sign in at /admin/login/.</span>
                </span>
              </>
            }
            describedBy={affectedId}
            actionLabel="Turn on confirmation"
            busyLabel="Turning on…"
            busy={saving}
            onConfirm={() => void save(true, NOW_REQUIRED)}
            onCancel={closeConfirm}
          />
        )}

        <p role="status" aria-live="polite" aria-atomic="true" className={`text-sm min-h-5 ${message ? MESSAGE_CLASS[message.tone] : ""}`}>
          {message?.content}
        </p>
      </div>
    </SettingsCard>
  );
}
