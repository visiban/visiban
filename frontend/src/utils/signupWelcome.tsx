import type { User } from "../types";
import type { ToastInput } from "./toastQueue";

/** The query parameter a silent provider sign-up returns with (`/?signed_up=1`, #1318). */
export const SIGNED_UP_PARAM = "signed_up";

export function isSignupReturn(search: string): boolean {
  return new URLSearchParams(search).get(SIGNED_UP_PARAM) === "1";
}

/**
 * The one confirmation a new provider account gets: which name and username it was given. 8 s, twice
 * the `success` default, because the username may be one Visiban picked and this is where it is said.
 */
export function signupWelcomeToast(user: User): ToastInput {
  const title = `Welcome, ${user.display_name || user.first_name || user.username}`;
  const username = `Your username is @${user.username}. You can change it in Settings.`;
  return {
    key: "signup-welcome",
    variant: "success",
    title,
    // `details`, not `message`: a phone cuts title and message off after three lines, and a long name
    // would hide the username, which is what this toast is for. Details are not announced by themselves.
    details: <p className="mt-0.5 [overflow-wrap:anywhere]">{username}</p>,
    announceText: `${title}. ${username}`,
    durationMs: 8000,
    testId: "signup-welcome",
  };
}
