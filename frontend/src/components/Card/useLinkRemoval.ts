/**
 * The undo window of a removed link or file (#2890). It belongs to the card
 * sheet, not to the list: the list unmounts when the user switches tabs, and a
 * pending removal must survive that. The DELETE is sent when the window ends,
 * when another item is removed, or when the sheet closes.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { deleteCardReference } from "../../api/cards";
import { useToast } from "../../contexts/useToast";
import { REMOVE_UNDO_MS, itemTitle } from "./linksAndFilesItems";
import type { LinkItem } from "./linksAndFilesItems";

interface Pending {
  item: LinkItem;
  timer: ReturnType<typeof setTimeout>;
}

export interface LinkRemoval {
  /** The removal that can still be undone. */
  pending: LinkItem | null;
  /** Keys to leave out of the list: undoable, being deleted, or deleted. */
  hidden: ReadonlySet<string>;
  /** The message of the last failed DELETE. */
  error: string | null;
  clearError: () => void;
  remove: (item: LinkItem) => void;
  undo: () => void;
  /** The mounted list's focus hooks: after Undo, and before the Undo row unmounts. */
  listener: React.RefObject<{ undone: (key: string) => void; settling: () => void } | null>;
}

/** The attachment ids among a removal's hidden keys (`a<id>`): the files a draft must stop pointing at (#3268). */
export function hiddenAttachmentIds(hidden: ReadonlySet<string>): number[] {
  const ids: number[] = [];
  for (const key of hidden) {
    const m = /^a(\d+)$/.exec(key);
    if (m) ids.push(Number(m[1]));
  }
  return ids;
}

export function useLinkRemoval(
  boardId: number,
  cardId: number,
  /** Sends a file's DELETE and updates the card's count; rejects on failure. */
  onRemoveAttachment: (id: number) => Promise<void>,
): LinkRemoval {
  const toast = useToast();
  const [pending, setPending] = useState<LinkItem | null>(null);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const current = useRef<Pending | null>(null);
  const listener: LinkRemoval["listener"] = useRef(null);
  const removeAttachmentRef = useRef(onRemoveAttachment);
  removeAttachmentRef.current = onRemoveAttachment;
  const toastKey = `links-remove:${cardId}`;

  const unhide = (key: string) => setHidden((prev) => new Set([...prev].filter((k) => k !== key)));
  const send = (item: LinkItem): Promise<unknown> => {
    if (item.type === "reference") return deleteCardReference(boardId, cardId, item.ref.id);
    if (item.type === "attachment") return removeAttachmentRef.current(item.att.id);
    return Promise.resolve();
  };
  const failure = (item: LinkItem) => `Failed to remove ${itemTitle(item)}. Please try again.`;

  const commit = async (item: LinkItem) => {
    if (current.current?.item.key === item.key) {
      listener.current?.settling();
      current.current = null;
      setPending(null);
    }
    try {
      await send(item);
    } catch {
      unhide(item.key);
      setError(failure(item));
    }
  };

  const undo = () => {
    const p = current.current;
    if (!p) return;
    clearTimeout(p.timer);
    current.current = null;
    setPending(null);
    unhide(p.item.key);
    toast.dismiss(toastKey);
    listener.current?.undone(p.item.key);
  };

  const remove = (item: LinkItem) => {
    // One undoable removal at a time: a second one commits the first now.
    const previous = current.current;
    if (previous) {
      clearTimeout(previous.timer);
      current.current = null;
      void commit(previous.item);
    }
    setError(null);
    const timer = setTimeout(() => {
      toast.dismiss(toastKey);
      void commit(item);
    }, REMOVE_UNDO_MS);
    current.current = { item, timer };
    setPending(item);
    setHidden((prev) => new Set(prev).add(item.key));
    toast.notify({
      key: toastKey,
      variant: "info",
      title: `Removed ${itemTitle(item)}`,
      durationMs: REMOVE_UNDO_MS,
      announce: false,
      action: { label: "Undo", undo: true, onAction: undo },
      testId: "links-remove-toast",
    });
  };

  // A removal still pending when the sheet closes is committed, not dropped.
  useEffect(() => () => {
    const p = current.current;
    if (!p) return;
    current.current = null;
    clearTimeout(p.timer);
    // The removal commits now, so its Undo toast must not outlive the sheet.
    toast.dismiss(toastKey);
    void send(p.item).catch(() => toast.notify({ variant: "danger", title: failure(p.item) }));
  // eslint-disable-next-line react-hooks/exhaustive-deps -- unmount only; ids are stable for this sheet's lifetime
  }, []);

  const clearError = useCallback(() => setError(null), []);
  return { pending, hidden, error, clearError, remove, undo, listener };
}
