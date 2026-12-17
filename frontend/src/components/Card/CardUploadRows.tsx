/**
 * The upload rows at the top of Links and files (#2895): each upload in
 * flight or refused, the pasted-image name step, and the Undo row of the
 * last add. Copy is the spec's (#2895 § Upload states).
 */
import { useEffect, useRef, useState } from "react";
import type { CardUploads, UploadRow } from "./useCardUploads";
import { formatMb } from "./cardPaste";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { LINKS_FORM_ESCAPE_PRIORITY } from "./linksAndFilesItems";

const BUTTON_SECONDARY =
  "max-sm:min-h-11 px-2.5 py-1 text-xs font-medium rounded border border-line-strong text-fg hover:bg-surface-hover " +
  "focus:outline-none focus:ring-2 focus:ring-primary-emphasis";
const BUTTON_PRIMARY =
  "max-sm:min-h-11 px-3 py-1.5 text-xs font-medium rounded bg-button-primary text-on-primary hover:bg-button-primary-hover " +
  "focus:outline-none focus:ring-2 focus:ring-primary-emphasis";
const BUTTON_QUIET =
  "max-sm:min-h-11 px-2.5 py-1 text-xs font-medium rounded text-fg-secondary hover:text-fg hover:bg-surface-hover " +
  "focus:outline-none focus:ring-2 focus:ring-primary-emphasis";
const INPUT =
  "w-full max-sm:min-h-11 rounded border border-line bg-surface px-2.5 py-1.5 text-sm text-fg placeholder-fg-muted " +
  "focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent";

const percent = (row: UploadRow) => (row.total ? Math.min(100, Math.round((row.loaded / row.total) * 100)) : 0);

function ProgressBar({ row, label }: { row: UploadRow; label: string }) {
  const pct = row.status === "done" ? 100 : percent(row);
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}
      className="h-1 w-full overflow-hidden rounded-full bg-sunken">
      <div className="h-full bg-primary transition-[width] duration-150 motion-reduce:transition-none" style={{ width: `${pct}%` }} />
    </div>
  );
}

function NameStep({ row, uploads, home }: { row: UploadRow; uploads: CardUploads; home: (prefer?: string) => void }) {
  const [title, setTitle] = useState(row.name);
  const [description, setDescription] = useState("");
  const [preview, setPreview] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (typeof URL.createObjectURL !== "function") return;
    const url = URL.createObjectURL(row.file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [row.file]);
  // The name is selected, so typing replaces the default.
  useEffect(() => { nameRef.current?.focus(); nameRef.current?.select(); }, []);
  // Above the sheet's own Escape: Escape keeps the default name and never closes the card.
  useEscapeStack(() => { uploads.closeName(row.id); home(); return true; }, LINKS_FORM_ESCAPE_PRIORITY);
  const progress = row.status === "done" ? "Uploaded" : `Uploading ${percent(row)}%`;
  return (
    <form ref={formRef} data-testid="paste-name-step" className="mb-1.5 flex gap-3 rounded-lg border border-line-strong p-3"
      onSubmit={(e) => { e.preventDefault(); uploads.saveName(row.id, title, description); home(); }}
      onBlur={(e) => {
        // Leaving the group keeps the default name; moving between its own fields does not.
        const next = e.relatedTarget as Node | null;
        if (next && !formRef.current?.contains(next)) uploads.closeName(row.id);
      }}>
      <div className="flex w-24 shrink-0 flex-col gap-1">
        {preview
          ? <img src={preview} alt="" className="h-[72px] w-24 rounded-md bg-sunken object-cover" />
          : <span className="h-[72px] w-24 rounded-md bg-sunken" aria-hidden="true" />}
        <ProgressBar row={row} label={progress} />
        <span className="text-xs text-fg-muted">{progress}</span>
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <label className="text-xs font-medium text-fg-secondary">Name
          <input ref={nameRef} className={INPUT} value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className="text-xs font-medium text-fg-secondary">Describe <span className="font-normal text-fg-muted">(optional)</span>
          <input className={INPUT} value={description} maxLength={500} placeholder="What should people notice?"
            onChange={(e) => setDescription(e.target.value)} />
        </label>
        <div className="flex gap-2">
          <button type="submit" className={BUTTON_PRIMARY}>Save</button>
          <button type="button" className={BUTTON_QUIET} onClick={() => { uploads.closeName(row.id); home(); }}>Skip</button>
        </div>
      </div>
    </form>
  );
}

/**
 * `home` puts focus on a surviving control once the focused one unmounts:
 * the Undo row's button if one is shown, else the section's add control (never `body`).
 */
export default function CardUploadRows({ uploads, onAddAsLink, home = () => {} }: { uploads: CardUploads; onAddAsLink: () => void; home?: (prefer?: string) => void }) {
  const { rows, added } = uploads;
  if (!rows.length && !added) return null;
  return (
    <div className="flex flex-col" data-testid="links-upload-rows">
      {added && (
        <div className="mb-1.5 flex items-center justify-between gap-2 rounded-md bg-surface-hover px-3 py-2 text-sm" data-testid="links-add-undo-row">
          <span className="min-w-0 break-words text-fg-secondary">Added {added.label}</span>
          <button type="button" data-focus="undo-add" className={BUTTON_SECONDARY} onClick={() => { uploads.undoAdd(); home("add"); }}>
            {added.ids.length > 1 ? "Undo all" : "Undo"}
          </button>
        </div>
      )}
      {rows.map((row) => {
        if (row.naming) return <NameStep key={row.id} row={row} uploads={uploads} home={home} />;
        if (row.status === "done") return null;
        const active = row.status === "uploading" || row.status === "queued";
        const line = row.status === "queued"
          ? "Waiting to upload"
          : row.status === "uploading"
            ? `Uploading · ${formatMb(row.loaded)} of ${formatMb(row.total)} MB`
            : row.message;
        return (
          <div key={row.id} data-testid="links-upload-row" data-status={row.status}
            className="mb-1.5 flex flex-col gap-1.5 rounded-md border border-line px-3 py-2 text-sm">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <p className="break-words text-fg">{row.name}</p>
                <p className={`break-words text-xs ${active ? "text-fg-muted" : "text-danger"}`}>{line}</p>
              </div>
              <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                {active && <button type="button" className={BUTTON_QUIET} onClick={() => { uploads.cancel(row.id); home(); }} aria-label={`Cancel upload of ${row.name}`}>Cancel</button>}
                {row.status === "failed" && <button type="button" className={BUTTON_SECONDARY} onClick={() => { uploads.retry(row.id); home(); }}>Retry</button>}
                {row.status === "too_large" && (
                  <button type="button" className={BUTTON_SECONDARY} onClick={() => { uploads.dismiss(row.id); onAddAsLink(); }}>Add as link</button>
                )}
                {!active && <button type="button" className={BUTTON_QUIET} onClick={() => { uploads.dismiss(row.id); home(); }} aria-label={`Dismiss ${row.name}`}>Dismiss</button>}
              </div>
            </div>
            {row.status === "uploading" && <ProgressBar row={row} label={`Uploading ${row.name}`} />}
          </div>
        );
      })}
    </div>
  );
}
