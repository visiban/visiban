/** The wait a refusal asks for, in whole seconds; null when the header is absent or unusable. */
export function retryAfterSeconds(err: unknown): number | null {
  const headers = (err as { response?: { headers?: Record<string, unknown> } } | null)?.response?.headers;
  const seconds = Number(headers?.["retry-after"]);
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : null;
}

/** "Try again in about 3 minutes." or, when the server named no time, "Try again later." */
export function tryAgainText(seconds: number | null): string {
  if (seconds === null) return "Try again later.";
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return `Try again in about ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`;
}
