import { useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { Card } from "../../types";

/** The fields a user edits in the open card that another session can also change (#3361). */
const FIELDS = ["title", "description", "priority", "assignee", "due_date"] as const;
type Field = (typeof FIELDS)[number];

/** A field's value as something `===` can compare: an assignee by id. */
const valueOf = (card: Card, field: Field) => (field === "assignee" ? card.assignee?.id ?? null : card[field]);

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
      const entry = { field, value };
      added.push(entry);
      sentRef.current.push(entry);
      if (field === "title") setTitleConflict(false);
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
