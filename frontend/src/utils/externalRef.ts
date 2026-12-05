import type { CardExternalRef, ExternalRefProvider } from "../types";

/** Display names for each `external_ref.provider` value (#352). */
export const PROVIDER_LABELS: Record<ExternalRefProvider, string> = {
  github: "GitHub",
  gitlab: "GitLab",
  other: "Other",
};

export const EXTERNAL_REF_URL_MAX = 2048;
export const EXTERNAL_REF_REF_MAX = 255;

/**
 * True only for an absolute http(s) URL within the server's length limit.
 *
 * The server already rejects every other scheme, but this runs at every
 * render site anyway: an `href` is an XSS sink, and data can arrive from
 * older rows, imports, or a future writer that validates differently. A
 * `javascript:` URL must never reach an anchor.
 */
export function isHttpUrl(value: string | null | undefined): boolean {
  if (!value || value.length > EXTERNAL_REF_URL_MAX) return false;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  // Mirror the server: no credentials in the URL, and a real host.
  if (parsed.username || parsed.password || !parsed.hostname) return false;
  return true;
}

/** Client-side mirror of the server's `ref` rule. Returns an error string or null. */
export function validateRef(ref: string): string | null {
  const trimmed = ref.trim();
  if (!trimmed) return "Reference is required.";
  if (/\s/.test(trimmed)) return "Reference can't contain spaces.";
  if (trimmed.length > EXTERNAL_REF_REF_MAX) return `Reference must be ${EXTERNAL_REF_REF_MAX} characters or fewer.`;
  return null;
}

/**
 * Best-effort provider + ref from a pasted PR/MR URL, or null when the URL is
 * not a recognizable one. A convenience only — the user can always override
 * both fields.
 *
 * - GitHub: `github.com/{owner}/{repo}/pull/{n}` -> `owner/repo#n`
 * - GitLab: any host whose path contains `/-/merge_requests/{n}` (so
 *   self-hosted instances work) -> `{namespace/project}!n`, keeping subgroups
 *
 * Trailing segments (`/files`, `/diffs`, `/commits`), query strings and hashes
 * are ignored.
 */
export function deriveExternalRef(url: string): Pick<CardExternalRef, "provider" | "ref"> | null {
  if (!isHttpUrl(url)) return null;
  const parsed = new URL(url);
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname;

  if (host === "github.com" || host === "www.github.com") {
    const m = /^\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:\/|$)/.exec(path);
    if (m) return { provider: "github", ref: `${m[1]}/${m[2]}#${m[3]}` };
    return null;
  }

  const gl = /^\/(.+?)\/-\/merge_requests\/(\d+)(?:\/|$)/.exec(path);
  if (gl) return { provider: "gitlab", ref: `${gl[1]}!${gl[2]}` };

  return null;
}

const FALLBACK_ERROR = "Couldn't save the link. Try again.";
const FIELD_NAMES: Record<string, string> = { url: "URL", ref: "Reference", provider: "Provider" };

/**
 * Turn a failed PATCH into one line of copy. The server nests field errors
 * under `external_ref` as an object (`{url: [...]}`), but a non-object body
 * yields `{non_field_errors: [...]}` and some paths return `detail` — handle
 * each rather than string-matching.
 */
export function externalRefErrorMessage(err: unknown): string {
  const data = (err as { response?: { data?: Record<string, unknown> } })?.response?.data;
  if (!data) return FALLBACK_ERROR;
  const nested = data.external_ref;
  if (Array.isArray(nested) && nested.length > 0) return nested.map(String).join(" ");
  if (nested && typeof nested === "object") {
    for (const [key, value] of Object.entries(nested as Record<string, unknown>)) {
      const first = Array.isArray(value) ? value[0] : value;
      if (typeof first === "string" && first) {
        const label = FIELD_NAMES[key];
        return label ? `${label}: ${first}` : first;
      }
    }
  }
  if (typeof data.detail === "string" && data.detail) return data.detail;
  return FALLBACK_ERROR;
}

/**
 * #2890: what a general link on a card points at, recognized from the URL
 * alone. Nothing is fetched and nothing is stored: the server keeps only the
 * URL. Hosts are matched exactly or as a dot-bounded suffix, so
 * `docs.google.com.evil.test` is a generic link.
 */
export type LinkKind =
  | "doc" | "sheet" | "slides" | "drive" | "dropbox" | "box" | "onedrive" | "sharepoint"
  | "github" | "gitlab" | "link";

export interface RecognizedLink {
  kind: LinkKind;
  /** Provider name ("Google Sheets", "GitHub"), or the domain for a generic link. */
  name: string;
  /** The host without a leading `www.`; "" when the URL does not parse. */
  domain: string;
  /** `#N` (GitHub PR/issue, GitLab issue) or `!N` (GitLab merge request), when present. */
  number?: string;
}

function hostIs(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

export function recognizeLink(url: string): RecognizedLink {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { kind: "link", name: url, domain: "" };
  }
  const host = parsed.hostname.toLowerCase();
  const domain = host.replace(/^www\./, "");
  const path = parsed.pathname;
  if (host === "docs.google.com") {
    if (path.startsWith("/document")) return { kind: "doc", name: "Google Docs", domain };
    if (path.startsWith("/spreadsheets")) return { kind: "sheet", name: "Google Sheets", domain };
    if (path.startsWith("/presentation")) return { kind: "slides", name: "Google Slides", domain };
  }
  if (host === "drive.google.com") return { kind: "drive", name: "Google Drive", domain };
  if (hostIs(host, "dropbox.com") && /^\/(s|scl)\//.test(path)) return { kind: "dropbox", name: "Dropbox", domain };
  if (host === "app.box.com" || (hostIs(host, "box.com") && path.startsWith("/s/"))) {
    return { kind: "box", name: "Box", domain };
  }
  if (host === "onedrive.live.com" || host === "1drv.ms") return { kind: "onedrive", name: "OneDrive", domain };
  if (hostIs(host, "sharepoint.com")) return { kind: "sharepoint", name: "SharePoint", domain };
  const github = hostIs(host, "github.com") && path.match(/\/(?:pull|issues)\/(\d+)/);
  if (hostIs(host, "github.com")) return { kind: "github", name: "GitHub", domain, number: github ? `#${github[1]}` : undefined };
  if (hostIs(host, "gitlab.com") || /\/-\/(merge_requests|issues|blob)\//.test(path)) {
    const mr = path.match(/\/-\/merge_requests\/(\d+)/);
    const issue = path.match(/\/-\/issues\/(\d+)/);
    return { kind: "gitlab", name: "GitLab", domain, number: mr ? `!${mr[1]}` : issue ? `#${issue[1]}` : undefined };
  }
  return { kind: "link", name: domain, domain };
}

/**
 * #2890: a title suggestion from the URL path only (the last segment, without
 * its extension, dashes and underscores as spaces). Never fetched.
 */
export function suggestTitleFromUrl(url: string): string {
  try {
    const segments = new URL(url).pathname.split("/").filter(Boolean);
    const last = segments[segments.length - 1] ?? "";
    const decoded = decodeURIComponent(last).replace(/\.[a-z0-9]{1,5}$/i, "").replace(/[-_]+/g, " ").trim();
    return /[a-z]/i.test(decoded) && decoded.length <= 200 ? decoded : "";
  } catch {
    return "";
  }
}
