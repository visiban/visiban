/**
 * The server's reason for refusing a request: the `detail` text of a 400 or 403.
 * Null for any other failure (network, 404, 5xx) or when there is no such text,
 * so the caller shows its own copy, which may say "try again".
 */
export function refusalReason(err: unknown): string | null {
  const res = (err as { response?: { status?: number; data?: { detail?: unknown } } } | null)?.response;
  if (res?.status !== 400 && res?.status !== 403) return null;
  return typeof res.data?.detail === "string" && res.data.detail ? res.data.detail : null;
}
