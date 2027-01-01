/**
 * The unsent comment on a card, kept in this tab only (#3135): closing the sheet or opening another
 * card never loses it. Keyed by account and card, so another account signing in to this tab never
 * sees it. Dropped when the comment posts, when the box is emptied and on logout.
 *
 * An unsaved edit of a posted comment (#3700) is kept under the same prefix, by comment id, so the
 * same logout cleanup drops it.
 */
const PREFIX = "visiban:comment-draft:";

export function commentDraftKey(userId: number | undefined, cardId: number): string {
  return `${PREFIX}user-${userId ?? "none"}:card-${cardId}`;
}

export function readCommentDraft(key: string): string {
  try {
    return sessionStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

export function writeCommentDraft(key: string, body: string): void {
  try {
    if (body) sessionStorage.setItem(key, body);
    else sessionStorage.removeItem(key);
  } catch { /* storage full or blocked: the draft lives only as long as the sheet */ }
}

/**
 * `base` is the stored body the edit began from, so a restore can tell that the comment changed since.
 * `uploads` are the images this edit uploaded, so Cancel still asks about them after a reopen.
 */
export interface EditDraft { draft: string; base: string; uploads: number[] }

export function editDraftKey(userId: number | undefined, cardId: number, commentId: number): string | undefined {
  // No account to scope it to: keep nothing, rather than under a key anyone could read back.
  return userId === undefined ? undefined : `${commentDraftKey(userId, cardId)}:edit-${commentId}`;
}

export function readEditDraft(key: string | undefined): EditDraft | null {
  if (!key) return null;
  try {
    const parsed = JSON.parse(sessionStorage.getItem(key) ?? "null") as Partial<EditDraft> | null;
    if (typeof parsed?.draft !== "string" || typeof parsed.base !== "string") return null;
    return { draft: parsed.draft, base: parsed.base, uploads: Array.isArray(parsed.uploads) ? parsed.uploads : [] };
  } catch {
    return null;
  }
}

/**
 * The attachment ids these texts reference (`attachment:<id>`). An image a saved comment uses is
 * never a draft's to discard (#3700). Matching too much only keeps a file.
 */
export function attachmentIdsIn(...bodies: string[]): Set<number> {
  const ids = new Set<number>();
  for (const body of bodies) for (const m of body.matchAll(/attachment:(\d+)/g)) ids.add(Number(m[1]));
  return ids;
}

/** `ids` without the ones any of `bodies` references. */
export function unusedBy(ids: number[], ...bodies: string[]): number[] {
  const used = attachmentIdsIn(...bodies);
  return ids.filter((id) => !used.has(id));
}

/** A failed send that may still have been stored: no answer, or a server error. A 4xx refused it. */
export function mayHaveSaved(err: unknown): boolean {
  const status = (err as { response?: { status?: number } } | null)?.response?.status;
  return status === undefined || status >= 500;
}

/** `null` forgets it. */
export function writeEditDraft(key: string | undefined, value: EditDraft | null): void {
  if (key) writeCommentDraft(key, value ? JSON.stringify(value) : "");
}

// A post outlives the sheet that sent it: a sheet reopened before the answer restores the same
// text, so it must neither send it again nor keep it once the first one lands.
// One entry per card and text: a second, different send must not drop the first one's guard.
const posting = new Set<string>();
const postingId = (key: string, body: string) => `${key}\n${body}`;
const postedListeners = new Set<(key: string, posted: string) => void>();

/** False when this exact text is already on its way for this card. */
export function beginCommentPost(key: string, body: string): boolean {
  const id = postingId(key, body);
  if (posting.has(id)) return false;
  posting.add(id);
  return true;
}

/** On success, drops the draft and tells a mounted composer. Text typed since is a new draft and stays. */
export function finishCommentPost(key: string, body: string, posted: boolean): void {
  posting.delete(postingId(key, body));
  if (!posted) return;
  if (readCommentDraft(key) === body) writeCommentDraft(key, "");
  postedListeners.forEach((listener) => listener(key, body));
}

export function onCommentPosted(listener: (key: string, posted: string) => void): () => void {
  postedListeners.add(listener);
  return () => { postedListeners.delete(listener); };
}

export function clearCommentDrafts(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i);
      if (key?.startsWith(PREFIX)) keys.push(key);
    }
    keys.forEach((key) => sessionStorage.removeItem(key));
  } catch { /* storage blocked: nothing was kept */ }
}
