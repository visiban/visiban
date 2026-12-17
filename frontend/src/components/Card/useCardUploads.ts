/**
 * Uploads started by paste, drop, the phone Add sheet or the section's
 * buttons (#2895). Held by the card sheet, not the list, so an upload in
 * flight survives a tab switch.
 *
 * Files go up one after another (the server throttles uploads per hour), each
 * through the same endpoint and the same server checks as any upload. An
 * added file can be undone for 12 s: Undo DELETEs it through the API at once,
 * so the file stops being served immediately; after the window the add is
 * final (restore is #2900).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { CardAttachment, CardAttachmentSource } from "../../types";
import type { AttachmentUploadDetails, AttachmentUploadOptions, CardItemPatch } from "../../api/cards";
import { useToast } from "../../contexts/useToast";
import { REMOVE_UNDO_MS } from "./linksAndFilesItems";
import { STORAGE_FULL_CODES, STORAGE_FULL_COPY, formatMb, limitFromRefusal } from "./cardPaste";

export type UploadStatus = "queued" | "uploading" | "done" | "failed" | "too_large" | "storage_full" | "refused";

export interface UploadRow {
  id: number;
  file: File;
  /** The title it is uploaded with (the name step's default for a pasted image). */
  name: string;
  status: UploadStatus;
  loaded: number;
  total: number;
  /** The line shown for a failed or refused upload. */
  message: string | null;
  /** The pasted-image name step is open on this row. */
  naming: boolean;
  attachmentId: number | null;
  /** How the file reached the card (#2890 `source`): `paste` for a paste, else the server's default. */
  source?: CardAttachmentSource;
}

interface Batch {
  /** Attachment ids stored by this action. */
  ids: number[];
  names: string[];
  size: number;
  /** Rows that finished, failed or were canceled; the Undo is offered when all have. */
  settled: number;
  /** The name step owned the announcement. */
  silent: boolean;
  undone: boolean;
}

export interface AddedUndo {
  ids: number[];
  label: string;
}

export interface CardUploads {
  rows: UploadRow[];
  /** The add that can still be undone. */
  added: AddedUndo | null;
  /** The last polite announcement (one per action). */
  announcement: string;
  start: (files: File[], opts?: { nameStep?: boolean; source?: CardAttachmentSource }) => void;
  cancel: (id: number) => void;
  retry: (id: number) => void;
  dismiss: (id: number) => void;
  /** Save the name step: title and description, applied once the file is stored. */
  saveName: (id: number, title: string, description: string) => void;
  /** Skip, Escape or blur: keep the default name. */
  closeName: (id: number) => void;
  undoAdd: () => void;
}

export interface UploadHost {
  cardId: number;
  /** Uploads one file, adds it to the list and the card's count; rejects with the API error. */
  upload: (file: File, details: AttachmentUploadDetails, options: AttachmentUploadOptions) => Promise<CardAttachment>;
  rename: (id: number, patch: CardItemPatch) => Promise<unknown>;
  /** DELETEs a file and updates the list and count; rejects on failure. */
  remove: (id: number) => Promise<void>;
  /** The name step's default ("Screenshot Dec 5, 10:42"). */
  defaultName: () => string;
}

interface ApiError {
  code?: string;
  name?: string;
  response?: { status?: number; data?: { detail?: unknown; code?: unknown } };
}

function outcome(err: unknown, row: UploadRow): Pick<UploadRow, "status" | "message"> {
  const e = (err ?? {}) as ApiError;
  const status = e.response?.status;
  const data = e.response?.data;
  const detail = typeof data?.detail === "string" ? data.detail : null;
  const code = typeof data?.code === "string" ? data.code : null;
  if (code && STORAGE_FULL_CODES.has(code)) return { status: "storage_full", message: STORAGE_FULL_COPY };
  if (status === 413 || (status === 400 && detail?.startsWith("File too large"))) {
    // The limit is the server's, read from its refusal; never a number of ours.
    const limit = limitFromRefusal(detail);
    const size = `${row.name} is ${formatMb(row.file.size)} MB.`;
    return { status: "too_large", message: limit ? `${size} The limit is ${limit}.` : `${size} That is over this site's upload limit.` };
  }
  if (!e.response) {
    const pct = row.total ? Math.round((row.loaded / row.total) * 100) : 0;
    return { status: "failed", message: `Upload failed: connection lost at ${pct}%` };
  }
  if (status === 429) return { status: "failed", message: "Upload failed: too many uploads. Wait a while, then retry." };
  if (status !== undefined && status >= 500) return { status: "failed", message: "Upload failed: the server had a problem." };
  // A refusal that says why (type not allowed, content does not match, card quota).
  return { status: "refused", message: detail ?? "Could not upload attachment." };
}

const isCancel = (err: unknown) => {
  const e = (err ?? {}) as ApiError;
  return e.code === "ERR_CANCELED" || e.name === "CanceledError" || e.name === "AbortError";
};

export function useCardUploads(host: UploadHost): CardUploads {
  const toast = useToast();
  const hostRef = useRef(host);
  hostRef.current = host;
  const [rows, setRows] = useState<UploadRow[]>([]);
  const rowsRef = useRef<UploadRow[]>([]);
  const [added, setAdded] = useState<AddedUndo | null>(null);
  const addedRef = useRef<{ undo: AddedUndo; batchId: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const nextId = useRef(1);
  const queue = useRef<number[]>([]);
  const running = useRef(false);
  const controllers = useRef(new Map<number, AbortController>());
  /** Name-step details saved before the file finished uploading. */
  const pendingNames = useRef(new Map<number, CardItemPatch>());
  /**
   * One entry per action (a drop, a paste, a retry). Each upload is tagged with its batch id, so a
   * file that finishes late joins its own action and never a newer one.
   */
  const batches = useRef(new Map<number, Batch>());
  const rowBatch = useRef(new Map<number, number>());
  const nextBatch = useRef(1);
  /** The card sheet closed: nothing may start, and no Undo is offered for a card that is gone. */
  const closed = useRef(false);
  const toastKey = `links-add:${host.cardId}`;

  const update = useCallback((id: number, patch: Partial<UploadRow> | null) => {
    const next = patch === null
      ? rowsRef.current.filter((r) => r.id !== id)
      : rowsRef.current.map((r) => (r.id === id ? { ...r, ...patch } : r));
    rowsRef.current = next;
    setRows(next);
  }, []);

  const clearAdded = () => {
    if (addedRef.current) clearTimeout(addedRef.current.timer);
    addedRef.current = null;
    setAdded(null);
  };

  const undoAdd = () => {
    const current = addedRef.current;
    if (!current) return;
    clearAdded();
    toast.dismiss(toastKey);
    const { ids, label } = current.undo;
    const batch = batches.current.get(current.batchId);
    if (batch) batch.undone = true;
    batches.current.delete(current.batchId);
    for (const id of ids) pendingNames.current.delete(id);
    // Undo covers the whole action: files still queued or uploading are canceled too.
    for (const [rowId, batchId] of [...rowBatch.current]) {
      if (batchId !== current.batchId) continue;
      rowBatch.current.delete(rowId);
      const c = controllers.current.get(rowId);
      if (c) { c.abort(); continue; }
      if (queue.current.includes(rowId)) { queue.current = queue.current.filter((q) => q !== rowId); update(rowId, null); }
    }
    rowsRef.current.filter((r) => r.attachmentId !== null && ids.includes(r.attachmentId)).forEach((r) => update(r.id, null));
    void Promise.all(ids.map((id) => hostRef.current.remove(id)))
      .then(() => setAnnouncement(`Removed ${label}.`))
      .catch(() => toast.notify({ variant: "danger", title: `Could not remove ${label}. Remove it from the list.` }));
  };

  const offerUndo = (undo: AddedUndo, batchId: number) => {
    if (addedRef.current) clearTimeout(addedRef.current.timer);
    const timer = setTimeout(() => { addedRef.current = null; setAdded(null); }, REMOVE_UNDO_MS);
    addedRef.current = { undo, batchId, timer };
    setAdded(undo);
    // The inline row is the announced one; the mirror toast stays quiet (one announcement per action).
    toast.notify({
      key: toastKey,
      variant: "success",
      title: `Added ${undo.label}`,
      durationMs: REMOVE_UNDO_MS,
      announce: false,
      action: { label: undo.ids.length > 1 ? "Undo all" : "Undo", undo: true, onAction: undoAdd },
      testId: "links-add-toast",
    });
  };

  /** A row of its batch is done (stored, failed or canceled); the action's one toast and announcement come when all are. */
  const settle = (rowId: number) => {
    const batchId = rowBatch.current.get(rowId);
    rowBatch.current.delete(rowId);
    const b = batchId === undefined ? undefined : batches.current.get(batchId);
    if (!b || batchId === undefined) return;
    b.settled += 1;
    if (b.settled < b.size) return;
    if (!b.ids.length || b.undone || closed.current) return;
    const label = b.ids.length > 1 ? `${b.ids.length} files` : b.names[0];
    if (!b.silent) setAnnouncement(`Added ${label}.`);
    offerUndo({ ids: [...b.ids], label }, batchId);
  };

  /** A failed name-step rename keeps the default name and says so; success is announced only then. */
  const applyRename = (attId: number, patch: CardItemPatch, name: string) => {
    hostRef.current.rename(attId, patch)
      .then(() => setAnnouncement(`Named ${patch.title ?? name}.`))
      .catch(() => toast.notify({ variant: "danger", title: `Could not rename ${patch.title ?? name}. It keeps its default name.` }));
  };

  const pump = async () => {
    if (running.current) return;
    running.current = true;
    while (queue.current.length && !closed.current) {
      const id = queue.current.shift()!;
      const row = rowsRef.current.find((r) => r.id === id);
      if (!row) continue;
      const controller = new AbortController();
      controllers.current.set(id, controller);
      update(id, { status: "uploading", loaded: 0, total: row.file.size, message: null });
      try {
        const att = await hostRef.current.upload(row.file, row.source ? { title: row.name, source: row.source } : { title: row.name }, {
          signal: controller.signal,
          onProgress: (loaded, total) => update(id, { loaded, total }),
        });
        const naming = rowsRef.current.find((r) => r.id === id)?.naming ?? false;
        const patch = pendingNames.current.get(id);
        pendingNames.current.delete(id);
        const b = batches.current.get(rowBatch.current.get(id) ?? -1);
        if (patch && !closed.current) applyRename(att.id, patch, row.name);
        update(id, naming ? { status: "done", attachmentId: att.id, loaded: row.file.size } : null);
        if (b) {
          b.ids.push(att.id);
          b.names.push(patch?.title || row.name);
          if (naming) b.silent = true;
        }
        settle(id);
      } catch (err) {
        if (isCancel(err)) {
          update(id, null);
          if (!closed.current) setAnnouncement(`Upload of ${row.name} canceled.`);
        } else {
          const current = rowsRef.current.find((r) => r.id === id) ?? row;
          const next = outcome(err, current);
          update(id, { ...next, naming: false });
          setAnnouncement(next.message ?? "");
        }
        settle(id);
      } finally {
        controllers.current.delete(id);
      }
    }
    running.current = false;
  };

  const start = (files: File[], opts: { nameStep?: boolean; source?: CardAttachmentSource } = {}) => {
    if (!files.length) return;
    const naming = !!opts.nameStep && files.length === 1;
    if (closed.current) return;
    // A new action starts a new Undo: the previous add is final from here.
    const batchId = nextBatch.current++;
    batches.current.set(batchId, { ids: [], names: [], size: files.length, settled: 0, silent: false, undone: false });
    const fresh = files.map((file) => ({
      id: nextId.current++,
      file,
      name: naming ? hostRef.current.defaultName() : file.name,
      status: "queued" as const,
      loaded: 0,
      total: file.size,
      message: null,
      naming,
      attachmentId: null,
      source: opts.source,
    }));
    fresh.forEach((r) => rowBatch.current.set(r.id, batchId));
    rowsRef.current = [...rowsRef.current, ...fresh];
    setRows(rowsRef.current);
    if (naming) setAnnouncement("Image pasted. Name it, or press Escape to keep the default.");
    queue.current.push(...fresh.map((r) => r.id));
    void pump();
  };

  const cancel = (id: number) => {
    const c = controllers.current.get(id);
    if (c) { c.abort(); return; }
    queue.current = queue.current.filter((q) => q !== id);
    update(id, null);
    settle(id);
  };

  const retry = (id: number) => {
    const row = rowsRef.current.find((r) => r.id === id);
    if (!row || row.status !== "failed") return;
    const batchId = nextBatch.current++;
    batches.current.set(batchId, { ids: [], names: [], size: 1, settled: 0, silent: false, undone: false });
    rowBatch.current.set(id, batchId);
    update(id, { status: "queued", message: null, loaded: 0 });
    queue.current.push(id);
    void pump();
  };

  const dismiss = (id: number) => update(id, null);

  const saveName = (id: number, title: string, description: string) => {
    const row = rowsRef.current.find((r) => r.id === id);
    if (!row) return;
    const patch: CardItemPatch = {};
    if (title.trim() && title.trim() !== row.name) patch.title = title.trim();
    if (description.trim()) patch.description = description.trim();
    if (row.attachmentId !== null) {
      if (Object.keys(patch).length) applyRename(row.attachmentId, patch, row.name);
      else setAnnouncement(`Named ${row.name}.`);
      update(id, null);
    } else {
      // Announced once the file is stored and the rename has gone through.
      if (Object.keys(patch).length) pendingNames.current.set(id, patch);
      else setAnnouncement(`Named ${row.name}.`);
      update(id, { naming: false });
    }
  };

  const closeName = (id: number) => {
    const row = rowsRef.current.find((r) => r.id === id);
    if (!row) return;
    update(id, row.status === "done" ? null : { naming: false });
  };

  // Leaving the card: stop uploads in flight; an add still undoable stays.
  useEffect(() => {
    closed.current = false;
    const inFlight = controllers.current;
    return () => {
      closed.current = true;
      queue.current = [];
      inFlight.forEach((c) => c.abort());
      if (addedRef.current) clearTimeout(addedRef.current.timer);
    };
  }, []);

  return { rows, added, announcement, start, cancel, retry, dismiss, saveName, closeName, undoAdd };
}
