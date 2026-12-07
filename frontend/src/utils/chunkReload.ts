/**
 * Reload once when a lazy chunk fails to download (#2944).
 *
 * After a deploy the old hashed file under /assets/ 404s, so the in-app Retry can never
 * recover; only a page reload fetches the new index and its new hashes. The reload is
 * guarded by a sessionStorage flag so a chunk that is genuinely unreachable cannot loop the
 * page: the second failure in the same tab falls through to the inline error card. Storage
 * that is unavailable (private mode, blocked site data) means the guard cannot be kept, so
 * no reload is attempted at all.
 */
export const CHUNK_RELOAD_KEY = "visiban:chunk-reload-attempted";

/** Reload the page and return true when this is the first chunk failure in the tab; false when the card should show. */
export function reloadOnceForChunkFailure(): boolean {
  try {
    if (sessionStorage.getItem(CHUNK_RELOAD_KEY)) return false;
    sessionStorage.setItem(CHUNK_RELOAD_KEY, "1");
  } catch {
    return false;
  }
  window.location.reload();
  return true;
}

/** A chunk arrived: clear the guard so a later deploy in the same tab can reload once again. */
export function clearChunkReloadFlag(): void {
  try {
    sessionStorage.removeItem(CHUNK_RELOAD_KEY);
  } catch {
    // Nothing was stored, so nothing to clear.
  }
}
