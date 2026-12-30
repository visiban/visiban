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
import { removalRefusalReason, type ReportActionFailure } from "../../utils/fieldSaveFailure";

interface Pending {
  items: LinkItem[];
  timer: ReturnType<typeof setTimeout>;
}

export interface LinkRemoval {
  /** The removal that can still be undone (the first item of a batch). */
  pending: LinkItem | null;
  /** What it removed, for "Removed …": the item's title, or "N files". */
  pendingLabel: string;
  /** Keys to leave out of the list: undoable, being deleted, or deleted. */
  hidden: ReadonlySet<string>;
  /** The message of the last failed DELETE. */
  error: string | null;
  clearError: () => void;
  /** Several items are one removal: one Undo restores them all (a save removing images, #3309). */
  remove: (...items: LinkItem[]) => void;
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
  /** A DELETE refused after the list unmounted or the sheet closed (#3528). */
  onLateFailure: ReportActionFailure,
): LinkRemoval {
  const toast = useToast();
  const [pendingItems, setPendingItems] = useState<LinkItem[]>([]);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const current = useRef<Pending | null>(null);
  const listener: LinkRemoval["listener"] = useRef(null);
  const removeAttachmentRef = useRef(onRemoveAttachment);
  removeAttachmentRef.current = onRemoveAttachment;
  const lateFailureRef = useRef(onLateFailure);
  lateFailureRef.current = onLateFailure;
  const toastKey = `links-remove:${cardId}`;
  const label = (items: LinkItem[]) => (items.length > 1 ? `${items.length} files` : items.length ? itemTitle(items[0]) : "");
  const mounted = useRef(true);

  const unhide = (key: string) => setHidden((prev) => new Set([...prev].filter((k) => k !== key)));
  const send = (item: LinkItem): Promise<unknown> => {
    if (item.type === "reference") return deleteCardReference(boardId, cardId, item.ref.id);
    if (item.type === "attachment") return removeAttachmentRef.current(item.att.id);
    return Promise.resolve();
  };
  const failure = (item: LinkItem) => `Failed to remove ${itemTitle(item)}. Please try again.`;

  const lateTitle = (item: LinkItem) => `“${itemTitle(item)}” not removed`;
  const reportLate = (item: LinkItem, err: unknown) => lateFailureRef.current(lateTitle(item), err, removalRefusalReason(err));

  const commit = async (items: LinkItem[]) => {
    if (current.current?.items === items) {
      listener.current?.settling();
      current.current = null;
      setPendingItems([]);
    }
    await Promise.all(items.map(async (item) => {
      try {
        await send(item);
        lateFailureRef.current.succeeded?.(lateTitle(item));
      } catch (err) {
        unhide(item.key);
        // The list's own line says it while the list is shown. Gone with a tab switch or with the sheet, the
        // sheet reports it (#3528), and no line is kept to repeat it when the list comes back.
        if (!mounted.current || !listener.current) reportLate(item, err);
        else setError(failure(item));
      }
    }));
  };

  const undo = () => {
    const p = current.current;
    if (!p) return;
    clearTimeout(p.timer);
    current.current = null;
    setPendingItems([]);
    for (const item of p.items) unhide(item.key);
    toast.dismiss(toastKey);
    listener.current?.undone(p.items[0].key);
  };

  // No sheet left to offer Undo on: send now, and report a failure as a toast naming the card.
  const sendNow = (items: LinkItem[]) => {
    for (const item of items) void send(item).catch((err: unknown) => reportLate(item, err));
  };

  const remove = (...items: LinkItem[]) => {
    if (!items.length) return;
    // A save that outlived the sheet (#3309): a removal still pending at close is committed, so is this.
    if (!mounted.current) { sendNow(items); return; }
    // One undoable removal at a time: a second one commits the first now.
    const previous = current.current;
    if (previous) {
      clearTimeout(previous.timer);
      current.current = null;
      void commit(previous.items);
    }
    setError(null);
    const timer = setTimeout(() => {
      toast.dismiss(toastKey);
      void commit(items);
    }, REMOVE_UNDO_MS);
    current.current = { items, timer };
    setPendingItems(items);
    setHidden((prev) => new Set([...prev, ...items.map((i) => i.key)]));
    toast.notify({
      key: toastKey,
      variant: "info",
      title: `Removed ${label(items)}`,
      durationMs: REMOVE_UNDO_MS,
      announce: false,
      action: { label: "Undo", undo: true, onAction: undo },
      testId: "links-remove-toast",
    });
  };

  // A removal still pending when the sheet closes is committed, not dropped.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const p = current.current;
      if (!p) return;
      current.current = null;
      clearTimeout(p.timer);
      // The removal commits now, so its Undo toast must not outlive the sheet.
      toast.dismiss(toastKey);
      sendNow(p.items);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- unmount only; ids are stable for this sheet's lifetime
  }, []);

  const clearError = useCallback(() => setError(null), []);
  return { pending: pendingItems[0] ?? null, pendingLabel: label(pendingItems), hidden, error, clearError, remove, undo, listener };
}
