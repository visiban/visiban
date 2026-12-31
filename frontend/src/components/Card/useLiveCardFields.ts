import { useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { Card } from "../../types";
import type { CardPatch } from "../../api/cards";
import { pickPlannedFields } from "../../utils/plannedFields";

/** The fields a user edits in the open card that another session can also change (#3361). */
const FIELDS = ["title", "description", "priority", "assignee", "due_date", "next_action", "external_ref"] as const;
type Field = (typeof FIELDS)[number];

/** A value as something `===` can compare: the external reference by its parts. */
const comparable = (field: keyof Card, raw: unknown) => {
  if (field !== "external_ref" || !raw) return raw;
  const { provider, ref, url } = raw as NonNullable<Card["external_ref"]>;
  return JSON.stringify([provider, ref, url]);
};
/** A card's field, comparable: an assignee by id. */
const valueOf = (card: Card, field: Field) =>
  field === "assignee" ? card.assignee?.id ?? null : comparable(field, card[field]);

/** The per-reader fields only board and card reads send: a write response or socket frame lacks them (#2371). */
const pickReadOnlyParts = (card: Card): Partial<Card> => ({
  ...(card.parent !== undefined ? { parent: card.parent } : {}),
  ...(card.children_rollup !== undefined ? { children_rollup: card.children_rollup } : {}),
  ...pickPlannedFields(card),
});

/** A write response as the panel's new copy, keeping what that response never carries. */
export const carryReadOnlyParts = (updated: Card, local: Card): Card => ({ ...pickReadOnlyParts(local), ...updated });

/** Whether `local` still shows what a patch sent for `key`. */
function showsSent(local: Card, key: string, sent: unknown): boolean {
  if (key === "label_ids") return JSON.stringify(local.labels.map((l) => l.id)) === JSON.stringify(sent);
  const field = (key === "assignee_id" ? "assignee" : key) as keyof Card;
  return (field === "assignee" ? local.assignee?.id ?? null : comparable(field, local[field])) === comparable(field, sent);
}
/** The card field a patch key changes. */
const cardField = (key: string) => (key === "label_ids" ? "labels" : key === "assignee_id" ? "assignee" : key) as keyof Card;

/**
 * `next`, a saved copy, with what `local` shows for the `unsaved` patches (#3509). Saves of one field go out in turn,
 * so the reply to an earlier one arrives without the later ones. Taken as it is, it would show the older value again,
 * and the next label toggle would be built on a list without the last one.
 */
export function keepUnsaved(next: Card, local: Card, unsaved: CardPatch[]): Card {
  const kept: Partial<Card> = {};
  for (const [key, sent] of unsaved.flatMap((patch) => Object.entries(patch))) {
    if (showsSent(local, key, sent)) Object.assign(kept, { [cardField(key)]: local[cardField(key)] });
  }
  return { ...next, ...kept };
}

/**
 * What a refused `patch` puts back in `local`: only the fields it sent, and only where `local` still
 * shows the refused value. A field that moved on since (a teammate's value, or a newer edit of ours)
 * is left alone. The title is never put back: the text stays in its input to correct or retry.
 */
export function undoRefusedPatch(local: Card, source: Card, patch: CardPatch): Partial<Card> {
  const undo: Partial<Card> = {};
  for (const [key, sent] of Object.entries(patch)) {
    if (key === "title") continue;
    if (showsSent(local, key, sent)) Object.assign(undo, { [cardField(key)]: source[cardField(key)] });
  }
  return undo;
}

/**
 * Keeps the open card's own copy (`localCard`) following another session's edits to the fields it
 * can save. Without this, the panel shows stale text and the next save silently overwrites theirs.
 *
 * Only a field the live card actually changed is touched, and our own saves are recognized by the
 * value they sent (`noteSent`), so an early socket echo never undoes a newer local change. A title
 * the user has typed into is kept and flagged instead, and so is a due date held as a draft (#3465;
 * `due.draft`, null when the input holds none). The description needs no flag here:
 * `RichTextEditor` holds its open draft apart from `value` and says so itself.
 */
export function useLiveCardFields(
  card: Card,
  localCardRef: MutableRefObject<Card>,
  setLocalCard: Dispatch<SetStateAction<Card>>,
  titleBaselineRef: MutableRefObject<string>,
  due: { draft: string | null; setDraft: (draft: string | null) => void },
) {
  const lastLiveRef = useRef(card);
  const sentRef = useRef<{ field: Field; value: unknown }[]>([]);
  const [titleConflict, setTitleConflict] = useState(false);
  const [dueConflict, setDueConflict] = useState(false);
  const dueRef = useRef(due);
  dueRef.current = due;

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
      const { draft, setDraft } = dueRef.current;
      if (field === "due_date" && ownIndex === -1 && draft !== null) {
        // A draft that only repeats the old date is no edit: left in the input, a blur would save it over theirs.
        if (draft === (prev.due_date ?? "")) setDraft(null);
        else setDueConflict(true);
      }
      // Our own echo: the panel shows that value already, or a newer one. Not the description (#3662),
      // which shows only once its save is confirmed: when the reply is lost, this echo is all that says
      // it was stored. `RichTextEditor` keeps an open draft apart from it.
      if (ownIndex !== -1 && (field !== "description" || card.version < local.version)) continue;
      if (value === valueOf(local, field)) continue;
      Object.assign(adopt, { [field]: card[field] });
    }
    if (Object.keys(adopt).length > 0) setLocalCard((c) => ({ ...c, ...adopt }));
  }, [card, localCardRef, setLocalCard, titleBaselineRef]);

  // Needed and planned state (#2371) change with the parent, not with this card's version, so they
  // are followed on their own whenever a read brings new ones.
  const plannedKey = JSON.stringify(pickReadOnlyParts(card));
  const seenPlannedKeyRef = useRef(plannedKey);
  useEffect(() => {
    if (seenPlannedKeyRef.current === plannedKey) return;
    seenPlannedKeyRef.current = plannedKey;
    setLocalCard((c) => ({ ...c, ...(JSON.parse(plannedKey) as Partial<Card>) }));
  }, [plannedKey, setLocalCard]);

  // The conflict ends once the field holds their title ("Use theirs", Escape, a save that landed).
  // Left set, the next edit would be flagged for a change the user has already taken.
  if (titleConflict && localCardRef.current.title === card.title) setTitleConflict(false);

  const dueChangedElsewhere =
    dueConflict && due.draft !== null && due.draft !== (localCardRef.current.due_date ?? "");
  // Ends when the draft goes (saved, "Use theirs", Escape) or holds their date.
  if (dueConflict && !dueChangedElsewhere) setDueConflict(false);

  /** Call with every PATCH before it is sent; call the returned function if it fails. */
  const noteSent = (patch: object) => {
    const added: { field: Field; value: unknown }[] = [];
    const hadConflict = titleConflict && "title" in patch;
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
    return () => {
      sentRef.current = sentRef.current.filter((s) => !added.includes(s));
      // Refused, so their title is still the saved one and the typed one would still replace it.
      if (hadConflict) setTitleConflict(true);
    };
  };

  return {
    noteSent,
    /** True while the user's typed title differs from one saved elsewhere since they started. */
    titleChangedElsewhere: titleConflict && localCardRef.current.title !== card.title,
    /** True while a held due-date draft differs from a date saved elsewhere since it was typed. */
    dueChangedElsewhere,
  };
}
