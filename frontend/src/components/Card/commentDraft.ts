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

/** After a successful post. Text typed since then is a new draft and stays. */
export function clearPostedCommentDraft(key: string, posted: string): void {
  if (readCommentDraft(key) === posted) writeCommentDraft(key, "");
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
