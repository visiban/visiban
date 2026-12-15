/**
 * The unsent comment on a card, kept in this tab only (#3135): closing the sheet or opening another
 * card never loses it. Keyed by account and card, so another account signing in to this tab never
 * sees it. Dropped when the comment posts, when the box is emptied and on logout.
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
