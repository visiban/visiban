import { useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { Card } from "../../types";

/** The fields a user edits in the open card that another session can also change (#3361). */
const FIELDS = ["title", "description", "priority", "assignee", "due_date", "next_action", "external_ref"] as const;
type Field = (typeof FIELDS)[number];

/** A value as something `===` can compare: the external reference by its parts. */
const comparable = (field: Field, raw: unknown) => {
  if (field !== "external_ref" || !raw) return raw;
  const { provider, ref, url } = raw as NonNullable<Card["external_ref"]>;
  return JSON.stringify([provider, ref, url]);
};
/** A card's field, comparable: an assignee by id. */
const valueOf = (card: Card, field: Field) =>
  field === "assignee" ? card.assignee?.id ?? null : comparable(field, card[field]);

/**
 * Keeps the open card's own copy (`localCard`) following another session's edits to the fields it
 * can save. Without this, the panel shows stale text and the next save silently overwrites theirs.
 *
 * Only a field the live card actually changed is touched, and our own saves are recognized by the
 * value they sent (`noteSent`), so an early socket echo never undoes a newer local change. A title
 * the user has typed into is kept and flagged instead. The description needs no flag here:
 * `RichTextEditor` holds its open draft apart from `value` and says so itself.
 */
export function useLiveCardFields(
  card: Card,
  localCardRef: MutableRefObject<Card>,
  setLocalCard: Dispatch<SetStateAction<Card>>,
  titleBaselineRef: MutableRefObject<string>,
) {
  const lastLiveRef = useRef(card);
  const sentRef = useRef<{ field: Field; value: unknown }[]>([]);
  const [titleConflict, setTitleConflict] = useState(false);

  useEffect(() => {
    const prev = lastLiveRef.current;
    // Version-gated like the panel's other syncs: an older copy is not a remote change.
    if (card.version <= prev.version) return;
    lastLiveRef.current = card;
    const local = localCardRef.current;
    const adopt: Partial<Card> = {};
    for (const field of FIELDS) {
      const value = valueOf(card, field);
      if (value === undefined || value === valueOf(prev, field)) continue;
      const ownIndex = sentRef.current.findIndex((s) => s.field === field && s.value === value);
      if (ownIndex !== -1) sentRef.current.splice(ownIndex, 1);
      // Someone else's change: whatever is still pending here will no longer echo as sent (a no-op
      // or coalesced save), and left behind it would swallow a later change to the same value.
      else sentRef.current = sentRef.current.filter((s) => s.field !== field);
      if (field === "title") {
        const typed = local.title !== titleBaselineRef.current && local.title !== card.title;
        if (ownIndex !== -1) continue;
        // Escape reverts to the baseline, so it takes their title either way.
        titleBaselineRef.current = card.title;
        if (typed) {
          setTitleConflict(true);
          continue;
        }
        setTitleConflict(false);
      }
      if (ownIndex !== -1 || value === valueOf(local, field)) continue;
      Object.assign(adopt, { [field]: card[field] });
    }
    if (Object.keys(adopt).length > 0) setLocalCard((c) => ({ ...c, ...adopt }));
  }, [card, localCardRef, setLocalCard, titleBaselineRef]);

  /** Call with every PATCH before it is sent; call the returned function if it fails. */
  const noteSent = (patch: object) => {
    const added: { field: Field; value: unknown }[] = [];
    for (const [key, value] of Object.entries(patch)) {
      const field = key === "assignee_id" ? "assignee" : (key as Field);
      if (!FIELDS.includes(field)) continue;
      if (field === "title") setTitleConflict(false);
      const entry = { field, value: comparable(field, value) };
      // Saving what the card already holds changes nothing, so no echo will come to clear it.
      const pending = sentRef.current.some((s) => s.field === field);
      if (!pending && entry.value === valueOf(lastLiveRef.current, field)) continue;
      added.push(entry);
      sentRef.current.push(entry);
    }
    // A refused save will never echo: a teammate setting the same value must still be followed.
    return () => { sentRef.current = sentRef.current.filter((s) => !added.includes(s)); };
  };

  return {
    noteSent,
    /** True while the user's typed title differs from one saved elsewhere since they started. */
    titleChangedElsewhere: titleConflict && localCardRef.current.title !== card.title,
  };
}
