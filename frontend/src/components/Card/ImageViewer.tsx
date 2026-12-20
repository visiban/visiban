import { useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { CardAttachment } from "../../types";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { isSafeHttpUrl } from "../../utils/safeUrl";
import { IMAGE_VIEWER_ESCAPE_PRIORITY, fileHref } from "./linksAndFilesItems";

/**
 * The card's image lightbox (#3279), shared by Links and files and comment images.
 * Escape closes it, focus is trapped and returns to the opener, prev/next step the images.
 */
const BUTTON_SECONDARY =
  "max-sm:min-h-11 px-2.5 py-1 text-xs font-medium rounded border border-line-strong text-fg hover:bg-surface-hover " +
  "focus:outline-none focus:ring-2 focus:ring-primary-emphasis disabled:opacity-40 disabled:cursor-not-allowed";

export default function ImageViewer({ images, index, onIndex, onClose, onRename }: {
  images: CardAttachment[]; index: number; onIndex: (i: number) => void; onClose: () => void; onRename?: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const img = images[index];
  // A dead URL shows a message and the two escape hatches instead of an empty frame (#3280).
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const broken = failedUrl === img.url;
  useEscapeStack(() => { onClose(); return true; }, IMAGE_VIEWER_ESCAPE_PRIORITY);
  // Traps Tab and returns focus to the thumbnail on close.
  useFocusTrap(dialogRef, true);
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowRight" && index < images.length - 1) onIndex(index + 1);
    if (e.key === "ArrowLeft" && index > 0) onIndex(index - 1);
  };
  // aria-disabled, not disabled: an end stop keeps focus, so the arrows and the trap still work.
  const nav = "min-h-11 min-w-11 rounded text-fg hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis aria-disabled:opacity-40 aria-disabled:cursor-not-allowed";
  // Portaled: the viewer can be opened from inside rendered markdown (a <p>), where a <div> is invalid.
  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-backdrop/60 pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))]">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={onKeyDown}
        className="flex max-h-full w-full max-w-3xl flex-col gap-2 rounded-lg bg-surface p-3 shadow-xl" data-testid="image-viewer">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id={titleId} className="basis-full sm:basis-0 sm:flex-1 min-w-0 text-sm font-medium text-fg break-words">
            {img.title || img.filename} <span className="font-normal text-fg-muted">{index + 1} of {images.length}</span>
          </h2>
          {onRename && <button type="button" className={BUTTON_SECONDARY} onClick={onRename}>Rename</button>}
          {!broken && isSafeHttpUrl(fileHref(img)) && <a href={fileHref(img)} download={img.filename} className={`${BUTTON_SECONDARY} inline-flex items-center`}>Download</a>}
          {!broken && isSafeHttpUrl(fileHref(img)) && <a href={fileHref(img)} target="_blank" rel="noopener noreferrer" className={`${BUTTON_SECONDARY} inline-flex items-center`} aria-label={`Open in new tab: ${img.title || img.filename}`}>Open in new tab</a>}
          <button autoFocus type="button" className={BUTTON_SECONDARY} onClick={onClose}>Close</button>
        </div>
        <div className="flex items-center gap-2 min-h-0">
          <button type="button" className={nav} aria-label="Previous image" aria-disabled={index === 0} onClick={() => { if (index > 0) onIndex(index - 1); }}>‹</button>
          {broken ? (
            <div data-testid="image-viewer-broken" className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 py-10 text-sm text-fg-secondary">
              <p role="alert">This image can't be shown.</p>
              {isSafeHttpUrl(fileHref(img)) && (
                <div className="flex gap-2">
                  <a href={fileHref(img)} download={img.filename} className={`${BUTTON_SECONDARY} inline-flex items-center`}>Download</a>
                  <a href={fileHref(img)} target="_blank" rel="noopener noreferrer" className={`${BUTTON_SECONDARY} inline-flex items-center`}>Open in new tab</a>
                </div>
              )}
            </div>
          ) : (
            <img src={img.url} alt={img.title || img.filename} onError={() => setFailedUrl(img.url)} className="min-w-0 flex-1 max-h-[70vh] object-contain" />
          )}
          <button type="button" className={nav} aria-label="Next image" aria-disabled={index === images.length - 1} onClick={() => { if (index < images.length - 1) onIndex(index + 1); }}>›</button>
        </div>
        {img.description && <p className="text-xs text-fg-secondary break-words">{img.description}</p>}
      </div>
    </div>,
    document.body,
  );
}
