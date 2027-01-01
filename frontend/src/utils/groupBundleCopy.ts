// Copy for exporting and importing a group as one file (#2972): the refusals of
// both endpoints, mapped from their stable `code`, never from the wording of `detail`.
import type { GroupExportErrorCode, ImportErrorCode, SampleBoardSummary } from "../types";
import { formatMinutes, plural } from "../components/Board/trello/trelloImportCopy";

export interface BundleMessage {
  tone: "danger" | "warning";
  text: string;
  /** A second, quieter line. */
  note?: string;
  /** Shown under the name field, not in the callout. */
  field?: "name";
}

export const NOTHING_TO_EXPORT_COPY =
  "This group has no boards you can export. Boards in subgroups are exported from their own group.";
export const EXPORT_RESTRICTED_COPY =
  "Export is restricted on every board in this group. A board admin can change this under Board settings › Export.";
export const EXPORT_FORBIDDEN_COPY = "You can't export this group.";

interface AxiosLikeError {
  code?: string;
  name?: string;
  response?: { status?: number; data?: unknown; headers?: Record<string, unknown> };
}

export function isAborted(err: unknown): boolean {
  const e = (err ?? {}) as AxiosLikeError;
  return e.code === "ERR_CANCELED" || e.name === "CanceledError" || e.name === "AbortError";
}

export function errorStatus(err: unknown): number | undefined {
  return (err as AxiosLikeError | null)?.response?.status;
}

/** Null when the header is missing, which it is cross-origin: it is not exposed by CORS (#3444). */
function retryAfter(err: AxiosLikeError): number | null {
  const header = err.response?.headers?.["retry-after"];
  if (header === undefined || header === null || header === "") return null;
  // An HTTP-date Retry-After is NaN here: fall back to "a little while".
  const seconds = Number(header);
  return Number.isFinite(seconds) ? seconds : null;
}

interface ErrorBody {
  code: string | null;
  detail: string | null;
}

function asBody(data: unknown): ErrorBody {
  const { code, detail } = (data && typeof data === "object" ? data : {}) as { code?: unknown; detail?: unknown };
  return {
    code: typeof code === "string" ? code : null,
    detail: typeof detail === "string" && detail !== "" ? detail : null,
  };
}

/** The body of a failed `responseType: "blob"` request is a Blob. FileReader, not `blob.text()`, which jsdom lacks. */
function readBlobBody(blob: Blob): Promise<ErrorBody> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        resolve(asBody(JSON.parse(String(reader.result))));
      } catch {
        resolve(asBody(null));
      }
    };
    reader.onerror = () => resolve(asBody(null));
    reader.readAsText(blob);
  });
}

/** Why a group export failed. Null for a 401 (the client signs the user out) and for an aborted request. */
export async function describeGroupExportError(err: unknown): Promise<BundleMessage | null> {
  if (isAborted(err)) return null;
  const e = (err ?? {}) as AxiosLikeError;
  const status = errorStatus(err);
  if (status === undefined) {
    return { tone: "danger", text: "Couldn't reach the server. Check your connection and try again." };
  }
  if (status === 401) return null;
  if (status === 429) {
    return {
      tone: "warning",
      text: `You've reached the hourly export limit. Try again in ${formatMinutes(retryAfter(e))}.`,
    };
  }
  const data = e.response?.data;
  const { code, detail } = data instanceof Blob ? await readBlobBody(data) : asBody(data);
  switch (code as GroupExportErrorCode | null) {
    case "nothing_to_export":
      return { tone: "danger", text: NOTHING_TO_EXPORT_COPY };
    case "export_restricted":
      return { tone: "danger", text: EXPORT_RESTRICTED_COPY };
    case "export_too_large":
    case "export_not_importable":
      if (detail) return { tone: "danger", text: detail };
      break;
    default:
      if (status === 403) return { tone: "danger", text: EXPORT_FORBIDDEN_COPY };
      if (status === 404) return { tone: "danger", text: "This group isn't available anymore." };
  }
  return { tone: "danger", text: "The export failed. Try again." };
}

/** The server names a board by its position in the file; the user knows its name. */
function nameTheBoard(detail: string, boardNames: string[]): string {
  return detail.replace(/^Board at index (\d+): /, (_match, index: string) => {
    const name = boardNames[Number(index)];
    return name ? `"${name}": ` : `Board ${Number(index) + 1}: `;
  });
}

/**
 * Why a group import failed. Null for a 401 and for an aborted request.
 * `limit` is the file size limit as text ("25 MB"). `sample` is set for a pair
 * from the sample gallery (#3507), where the user has no file to check.
 */
export function describeGroupImportError(
  err: unknown,
  { boardNames, limit, sample = false }: { boardNames: string[]; limit: string; sample?: boolean },
): BundleMessage | null {
  if (isAborted(err)) return null;
  const e = (err ?? {}) as AxiosLikeError;
  const status = errorStatus(err);
  const { code, detail } = asBody(e.response?.data);
  if (status === 401) return null;
  // Too many imports running on the site, not this user's hourly limit.
  if (code === "import_busy" && detail) return { tone: "warning", text: detail };
  if (status === undefined || (status >= 500 && !code)) {
    return {
      tone: "danger",
      text: "Couldn't confirm the import. The group may have been created, so check your groups before trying again.",
    };
  }
  if (status === 429) {
    return {
      tone: "warning",
      text: `You've reached the hourly import limit. Try again in ${formatMinutes(retryAfter(e))}.`,
    };
  }
  const known = code as ImportErrorCode | null;
  if (known === "invalid_name") {
    return { tone: "danger", field: "name", text: "This name can't be used. Try a shorter one." };
  }
  const fixed: Partial<Record<ImportErrorCode, string>> = {
    not_a_bundle: "This file isn't a Visiban group export.",
    invalid_options: "Couldn't import this group. Reload the page and try again.",
    no_file: "Choose a file to import.",
    file_too_large: `File is too large. Maximum size is ${limit}.`,
  };
  const text =
    (known && fixed[known]) ||
    // A reverse proxy answers an oversized upload itself, with no code.
    (status === 413 && fixed.file_too_large) ||
    (detail
      ? nameTheBoard(detail, boardNames)
      : sample ? "Import failed. Try again." : "Import failed. Please check your file and try again.");
  // A refused import is all or nothing; a 400 with a code is the server saying so.
  return { tone: "danger", text, note: status === 400 && code ? "Nothing was imported." : undefined };
}

/** What a chosen file says about itself when it is a group export. Read from the file, so untrusted text. */
export interface BundleInfo {
  groupName: string | null;
  /** By position in the file; "" for a board without a readable name. */
  boardNames: string[];
}

const MAX_NAME_CHARS = 200;

function readName(value: unknown): string {
  const name = (value as { name?: unknown } | null | undefined)?.name;
  return typeof name === "string" ? name.trim().slice(0, MAX_NAME_CHARS) : "";
}

/** The bundle in a parsed file, or null for any other file. The same test as the server's: either marker key. */
export function readBundleInfo(data: unknown): BundleInfo | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  if (!("bundle" in data || "bundle_version" in data)) return null;
  const { group, boards } = data as { group?: unknown; boards?: unknown };
  return {
    groupName: readName(group) || null,
    boardNames: Array.isArray(boards) ? boards.map((b) => readName(b)) : [],
  };
}

/**
 * What importing a sample together with its child board (#3507) creates, or null
 * for a sample without one. Also null when the list does not hold the child:
 * the dialog could not name it, so the parent is an ordinary sample.
 */
export function samplePairInfo(sample: SampleBoardSummary, samples: SampleBoardSummary[]): BundleInfo | null {
  const child = sample.child_sample_id ? samples.find((s) => s.id === sample.child_sample_id) : undefined;
  if (!child) return null;
  return { groupName: `${sample.title} and ${child.title}`, boardNames: [sample.title, child.title] };
}

/** "Delivery group · 2 boards"; "Group export" stands in for a name the file does not give. */
export function bundleTitle({ groupName, boardNames }: BundleInfo): string {
  const name = groupName ?? "Group export";
  return boardNames.length > 0 ? `${name} · ${plural(boardNames.length, "board", "boards")}` : name;
}

/** Announced once when a chosen file turns out to be a group export. */
export function bundleAnnouncement({ groupName, boardNames }: BundleInfo): string {
  const parts = [groupName, boardNames.length > 0 ? plural(boardNames.length, "board", "boards") : null].filter(Boolean);
  return `Group export selected${parts.length > 0 ? `: ${parts.join(", ")}` : ""}. It will be imported as a new group.`;
}

/** The download name when Content-Disposition cannot be read. Mirrors the server's `<slug>-…json`. */
export function groupExportFallbackName(groupName: string): string {
  const slug = groupName
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[-\s]+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "");
  return `${slug || "group"}-export.json`;
}
