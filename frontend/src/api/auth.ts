import client from "./client";
import { patchSettings } from "./saveOrder";
import type { User, NoticeKey, SiteConfig, SiteSettings, EmailConfirmationStatus, ConfirmationLinkSent, RegistrationResult, SiteEmailSettings, SiteEmailSettingsPatch, EmailTestResult, AdminUser, AdminUserList, AdminUserOrdering, AdminUserStatus, AdminInviteLink, CreatedAdminInviteLink, AdminBoardInviteLink, AdminBoardInviteStatusFilter, AdminLegacyToken, InviteEmailSent, PersonalAccessToken, PersonalAccessTokenPolicy, PersonalAccessTokenScope, CreatedPersonalAccessToken, ConnectedAccount, ConnectedAccountStart, PendingSocialSignup, SocialSignupResult } from "../types";

export const getCurrentUser = () =>
  client.get<User>("/api/v1/auth/user/").then((r) => r.data);

export const getVersion = () =>
  client.get<{ version: string }>("/api/v1/version/").then((r) => r.data.version);

/** Two saves of the same field go out in turn, so the last one wins (#3524). */
export const updateCurrentUser = (data: Partial<Pick<User, "display_name" | "first_name" | "last_name" | "email" | "username" | "timezone" | "date_format" | "time_format" | "number_locale" | "close_editor_on_enter" | "theme" | "notif_card_assigned" | "notif_mentioned" | "notif_due_soon" | "notif_card_moved" | "notif_comment_added" | "notif_board_invite" | "notif_stale" | "email_notif_card_assigned" | "email_notif_mentioned" | "email_notif_due_soon" | "email_notif_card_moved" | "email_notif_comment_added">> & { current_password?: string }) =>
  patchSettings<User>("user", "/api/v1/auth/user/", data, getCurrentUser);

export const logout = () => client.post("/api/v1/auth/logout/");

export const login = (username: string, password: string) =>
  client.post("/api/v1/auth/login/", { username, password });

/**
 * `code: "email_unverified"` in the answer means the address has to be confirmed first and nobody
 * is signed in yet (#3647). Otherwise the new account has a session.
 */
export const register = (email: string, password1: string, password2: string, invite_token?: string) =>
  client.post<RegistrationResult | undefined>("/api/v1/auth/registration/", { email, password1, password2, ...(invite_token ? { invite_token } : {}) }).then((r) => r.data);

/** Ask for another confirmation link. The answer is the same for every valid address (#3647). */
export const resendRegistrationEmail = (email: string): Promise<void> =>
  client.post("/api/v1/auth/registration/resend-email/", { email }).then(() => undefined);

export const getAuthProviders = () =>
  client.get<{ google: boolean; github: boolean; gitlab: boolean; oidc: boolean; oidc_name: string | null }>("/api/v1/auth/providers/").then((r) => r.data);

// #1913: the signed-in app and the login page both read site-config on load.
// Anonymous requests share a per-IP throttle (and demo visitors share one
// bucket behind the tunnel), so calls within this window share one request.
// `fresh` bypasses it for deliberate refreshes (tab focus).
const SITE_CONFIG_SHARE_MS = 5_000;
let siteConfigShared: { at: number; promise: Promise<SiteConfig> } | null = null;

export const getSiteConfig = (opts: { fresh?: boolean } = {}): Promise<SiteConfig> => {
  const now = Date.now();
  if (!opts.fresh && siteConfigShared && now - siteConfigShared.at < SITE_CONFIG_SHARE_MS) {
    return siteConfigShared.promise;
  }
  const promise = client.get<SiteConfig>("/api/v1/auth/site-config/").then((r) => r.data);
  const entry = { at: now, promise };
  siteConfigShared = entry;
  // A failed request must not be replayed to the next caller.
  promise.catch(() => {
    if (siteConfigShared === entry) siteConfigShared = null;
  });
  return promise;
};

/** Test hook: forget the shared site-config request. */
export const resetSiteConfigShare = () => {
  siteConfigShared = null;
};

export const changePassword = (current_password: string, new_password: string) =>
  client.post<{ detail: string; key?: string }>("/api/v1/auth/change-password/", { current_password, new_password }).then((r) => r.data);

export const requestPasswordReset = (email: string): Promise<void> =>
  client.post("/api/v1/auth/password/reset/", { email }).then(() => undefined);

export const confirmPasswordReset = (uid: string, token: string, new_password1: string, new_password2: string): Promise<void> =>
  client.post("/api/v1/auth/password/reset/confirm/", { uid, token, new_password1, new_password2 }).then(() => undefined);

export const verifyEmail = (key: string): Promise<void> =>
  client.post("/api/v1/auth/registration/verify-email/", { key }).then(() => undefined);

// #1293: act on a pending email change (EMAIL_VERIFICATION=mandatory). Both
// act only on the signed-in user's own pending address; neither takes one.
// The cancel answers 204 with no body (#2005): refetch getCurrentUser() for
// the new state.
export const cancelPendingEmailChange = (): Promise<void> =>
  client.delete("/api/v1/auth/me/pending-email/").then(() => undefined);

export const resendPendingEmailConfirmation = () =>
  client.post<{ detail: string }>("/api/v1/auth/me/pending-email/resend/").then((r) => r.data);

export const chooseUsername = (username: string) =>
  client.post<User>("/api/v1/auth/choose-username/", { username }).then((r) => r.data);

// updateDefaultBoard uses /api/v1/auth/me/ (Visiban's own CurrentUserView) rather than
// /api/v1/auth/user/ (dj-rest-auth's built-in endpoint) because dj-rest-auth does not
// know about the Visiban-specific `default_board_id` field — only CurrentUserView's
// serializer handles it. getCurrentUser and updateCurrentUser use /api/v1/auth/user/
// for everything else because dj-rest-auth's session/token management hooks into
// that path. Do not consolidate these two paths without migrating the dj-rest-auth
// integration first.
export const updateDefaultBoard = (boardId: number | null) =>
  client.patch<import("../types").User>("/api/v1/auth/me/", { default_board_id: boardId }).then((r) => r.data);

export const completeTour = () =>
  client.patch<import("../types").User>("/api/v1/auth/me/", { has_completed_tour: true }).then((r) => r.data);

export const resetTour = (): Promise<void> =>
  client.patch("/api/v1/auth/me/", { has_completed_tour: false }).then(() => undefined);

// #3174/#3176: the person's own quiet-defaults display preferences. Only the
// fields sent change; show_column_rules accepts null to go back to "not
// chosen" (follow the default).
export const updateQuietDefaultsPrefs = (
  data: Partial<Pick<User, "show_column_rules" | "advanced_filters_open">>,
) => client.patch<User>("/api/v1/auth/me/", data).then((r) => r.data);

// #3174: dismiss a one-time notice (first-meet tip or upgrade note) for this
// account on every tab and device. 204 with no body, idempotent: refetch
// getCurrentUser() (dismissed_notices) for the new state, or update it locally.
// Not allowed in the public demo (shared account); keep demo dismissals local.
export const dismissNotice = (key: NoticeKey): Promise<void> =>
  client.post(`/api/v1/auth/me/notices/${encodeURIComponent(key)}/dismiss/`).then(() => undefined);

export const searchUsers = (query: string) =>
  client.get<User[]>(`/api/v1/users/?search=${encodeURIComponent(query)}`).then((r) => r.data);

// Personal Access Tokens

export const listTokens = () =>
  client.get<PersonalAccessToken[]>("/api/v1/auth/tokens/").then((r) => r.data);

/**
 * Create a personal access token.
 *
 * `scopes` is omitted from the request body entirely when not supplied, so the
 * backend applies its own default (read + write) rather than receiving an
 * explicit `undefined`. Sending `scopes: null` would be wrong — null means
 * "legacy, full authority" and no write path may request it.
 */
export const createToken = (
  name: string,
  expires_at?: string,
  scopes?: PersonalAccessTokenScope[],
) =>
  client
    .post<CreatedPersonalAccessToken>("/api/v1/auth/tokens/", {
      name,
      expires_at,
      ...(scopes ? { scopes } : {}),
    })
    .then((r) => r.data);

/** The site's token lifetime policy (#1572), for the token form's required flag, date limit and pre-fill. */
export const getTokenPolicy = () =>
  client.get<PersonalAccessTokenPolicy>("/api/v1/auth/tokens/policy/").then((r) => r.data);

export const revokeToken = (id: number) =>
  client.delete(`/api/v1/auth/tokens/${id}/`);

// #1314: connected sign-in providers. Connecting is a browser round trip
// through the provider; startConnectedAccount below only starts it (see
// startProviderConnect in utils/oauth.ts).
export const listConnectedAccounts = () =>
  client.get<ConnectedAccount[]>("/api/v1/auth/me/connected-accounts/").then((r) => r.data);

// Allowlist matching the backend route (`[a-z0-9_-]{1,64}`, accounts/urls.py),
// so a provider id can never reshape the request path (#2233).
const PROVIDER_ID = /^[a-z0-9_-]{1,64}$/i;

/** Throws unless `provider` is a plausible allauth provider id. */
export function assertProviderId(provider: string): void {
  if (!PROVIDER_ID.test(provider)) {
    throw new Error(`Invalid provider id: ${JSON.stringify(provider)}`);
  }
}

/**
 * Start connecting `provider` (#2233). The backend stores the round trip's
 * state in this session and answers the provider URL to navigate to. A normal
 * API write (CORS fetch + X-CSRFToken), so it works when VITE_API_URL is
 * another origin whatever the SPA host's Referrer-Policy.
 */
export const startConnectedAccount = async (provider: string) => {
  assertProviderId(provider);
  const r = await client.post<ConnectedAccountStart>(
    `/api/v1/auth/me/connected-accounts/${encodeURIComponent(provider)}/connect/`,
  );
  return r.data;
};

/** Longer than the 5 seconds the backend waits for the provider, so its answer arrives first. */
const PROVIDER_START_TIMEOUT_MS = 20_000;

/**
 * Start signing in with `provider`, signed out (#3655). Needs the CSRF cookie
 * that `getAuthProviders` leaves. `inviteToken` is the raw token of an invite
 * link; the answer never says whether it is still good.
 */
export const startProviderSignIn = async (provider: string, inviteToken?: string) => {
  assertProviderId(provider);
  const r = await client.post<ConnectedAccountStart>(
    `/api/v1/auth/providers/${encodeURIComponent(provider)}/login/`,
    inviteToken ? { invite_token: inviteToken } : {},
    { timeout: PROVIDER_START_TIMEOUT_MS },
  );
  return r.data;
};

/**
 * Start re-authenticating with an already connected `provider` (#2065). The
 * backend returns the browser to `returnTo`, a relative path on this app.
 */
export const startProviderReauthentication = (provider: string, returnTo: string) =>
  client
    .post<ConnectedAccountStart>(
      `/api/v1/auth/me/connected-accounts/${encodeURIComponent(provider)}/reauth/`,
      { return_to: returnTo },
    )
    .then((r) => r.data);

// Answers 204 with no body (#2005): refetch listConnectedAccounts() for the new state.
export const disconnectAccount = async (provider: string): Promise<void> => {
  assertProviderId(provider);
  await client.delete(`/api/v1/auth/me/connected-accounts/${encodeURIComponent(provider)}/`);
};

// "Not now" on the post-login connect prompt — clears pending_connect_provider.
// Answers 204 with no body (#2005).
export const dismissPendingConnect = (): Promise<void> =>
  client.delete("/api/v1/auth/me/pending-connect/").then(() => undefined);

// Admin API

export const getAdminSettings = () =>
  client.get<SiteSettings>("/api/v1/admin/settings/").then((r) => r.data);

export const patchAdminSettings = (data: Partial<SiteSettings>) =>
  client.patch<SiteSettings>("/api/v1/admin/settings/", data).then((r) => r.data);

/** What turning "Require email confirmation" on would do, and what blocks it (#3647). */
export const getEmailConfirmationStatus = () =>
  client.get<EmailConfirmationStatus>("/api/v1/admin/settings/email-confirmation/").then((r) => r.data);

/** Mail the signed-in admin a link that confirms their own address (#3647). */
export const sendOwnConfirmationLink = () =>
  client.post<ConfirmationLinkSent>("/api/v1/admin/settings/email-confirmation/send-link/").then((r) => r.data);

// Email (SMTP) settings — deliberately separate endpoints rather than folded
// into SiteSettings, so the existing 1.0 SiteSettings contract is untouched.
export const getAdminEmailSettings = () =>
  client.get<SiteEmailSettings>("/api/v1/admin/email-settings/").then((r) => r.data);

export const patchAdminEmailSettings = (data: SiteEmailSettingsPatch) =>
  client.patch<SiteEmailSettings>("/api/v1/admin/email-settings/", data).then((r) => r.data);

export const sendAdminTestEmail = () =>
  client.post<EmailTestResult>("/api/v1/admin/email-settings/test/", {}).then((r) => r.data);

/**
 * `status` other than "all" filters server-side before paging (#2501); "all" is the server default and is not sent.
 * Likewise `ordering` (#3184): "username" is the default and is not sent.
 */
export const getAdminUsers = (params?: { search?: string; offset?: number; page_size?: number; status?: AdminUserStatus; ordering?: AdminUserOrdering }) => {
  const { status, ordering, ...rest } = params ?? {};
  return client.get<AdminUserList>(
    "/api/v1/admin/users/",
    {
      params: {
        ...rest,
        ...(status && status !== "all" ? { status } : {}),
        ...(ordering && ordering !== "username" ? { ordering } : {}),
      },
    }
  ).then((r) => r.data);
};

export const createAdminUser = (data: {
  username: string;
  email: string;
  password: string;
  force_password_reset: boolean;
}) =>
  client.post<AdminUser>("/api/v1/admin/users/", data).then((r) => r.data);

export const patchAdminUser = (
  id: number,
  data: Partial<Pick<AdminUser, "is_active" | "is_site_admin" | "must_change_password" | "has_completed_tour">>
) =>
  client.patch<AdminUser>(`/api/v1/admin/users/${id}/`, data).then((r) => r.data);

export const deactivateAdminUser = (
  id: number,
  transfers: Array<{ board_id: number; transfer_to: number }> = []
) =>
  client.post<AdminUser>(`/api/v1/admin/users/${id}/deactivate/`, { transfers }).then((r) => r.data);

// Clears the per-account login lockout (5 failed attempts / 5 min) early —
// idempotent, a no-op if the account isn't currently locked out (#1203).
export const clearAdminUserLockout = (id: number) =>
  client.post<AdminUser>(`/api/v1/admin/users/${id}/clear-lockout/`, {}).then((r) => r.data);

export const getAdminInviteLinks = () =>
  client.get<AdminInviteLink[]>("/api/v1/admin/invite-links/").then((r) => r.data);

/**
 * The invite list caps past (used / expired / revoked) links and says so in headers
 * (#1885): `X-Total-Count` is every link, `X-Truncated` is true when older past ones
 * were left out. `getAdminInviteLinks` keeps its bare-array shape for existing callers.
 */
export interface AdminInviteLinkPage {
  links: AdminInviteLink[];
  /** Server-reported number of links, or `links.length` if the header is absent. */
  total: number;
  /** True when older past links exist that are not in `links`. */
  truncated: boolean;
}

export const getAdminInviteLinksPage = (): Promise<AdminInviteLinkPage> =>
  client.get<AdminInviteLink[]>("/api/v1/admin/invite-links/").then((r) => {
    const headerTotal = Number(r.headers?.["x-total-count"]);
    const truncated = String(r.headers?.["x-truncated"]).toLowerCase() === "true";
    return {
      links: r.data,
      total: Number.isFinite(headerTotal) ? Math.max(headerTotal, r.data.length) : r.data.length,
      truncated,
    };
  });

export const createAdminInviteLink = (data: {
  expires_in_days: number | null;
  single_use: boolean;
}) =>
  client.post<CreatedAdminInviteLink>("/api/v1/admin/invite-links/", data).then((r) => r.data);

export const sendAdminInviteEmail = (data: { email: string }) =>
  client.post<InviteEmailSent>("/api/v1/admin/invite-links/send/", data).then((r) => r.data);

export const revokeAdminInviteLink = (id: number) =>
  client.delete<AdminInviteLink>(`/api/v1/admin/invite-links/${id}/`).then((r) => r.data);

// Site-admin view of every board's invites, emailed and shareable (#439).
export const getAdminBoardInviteLinks = (params: { status: AdminBoardInviteStatusFilter; offset?: number }) =>
  client.get<{ count: number; offset: number; page_size: number; results: AdminBoardInviteLink[] }>(
    "/api/v1/admin/board-invite-links/",
    { params }
  ).then((r) => r.data);

export const revokeAdminBoardInviteLink = (id: number) =>
  // 204 No Content (#1867): no body, matching the board-scoped revoke.
  client.delete<void>(`/api/v1/admin/board-invite-links/${id}/`).then(() => undefined);


// Site-admin list of unexpired pre-1.2 (scopeless) personal access tokens (#1571, #3044).
export const getAdminLegacyTokens = (params: { offset?: number } = {}) =>
  client.get<{ count: number; offset: number; page_size: number; results: AdminLegacyToken[] }>(
    "/api/v1/admin/legacy-tokens/",
    { params }
  ).then((r) => r.data);

// 204 No Content (#3045): a hard delete; the owner's integrations using it stop working.
export const revokeAdminLegacyToken = (id: number) =>
  client.delete<void>(`/api/v1/admin/legacy-tokens/${id}/`).then(() => undefined);

// The Welcome step (#1318): a first provider sign-in whose email the provider did not
// verify. All three act on the sign-up held in this browser's session, and answer 410
// (GET, POST) when there is none.
export const getPendingSocialSignup = () =>
  client.get<PendingSocialSignup>("/api/v1/auth/social-signup/").then((r) => r.data);

export const submitSocialSignup = (data: { signup_id: string; name: string; username: string; email: string }) =>
  client.post<SocialSignupResult>("/api/v1/auth/social-signup/", data).then((r) => r.data);

export const dropPendingSocialSignup = (): Promise<void> =>
  client.delete("/api/v1/auth/social-signup/").then(() => undefined);
