/**
 * The phone Add sheet of Links and files (#2895): Take photo, Photo library,
 * Files and Link, 56 px rows, focus order top to bottom, Escape closes.
 *
 * HEIC is not on the server's upload allow-list, so Take photo asks for the
 * image types the server takes; a phone set to HEIC converts to JPEG when
 * the page does not accept HEIC.
 */
import { useRef } from "react";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { IMAGE_VIEWER_ESCAPE_PRIORITY } from "./linksAndFilesItems";

/** The image types on the server's upload allow-list (`_ALLOWED_MIME_TYPES` in boards/views/cards.py). */
export const UPLOAD_IMAGE_ACCEPT = "image/jpeg,image/png,image/gif,image/webp";

const ROW =
  "flex min-h-14 w-full items-center px-4 text-left text-sm text-fg hover:bg-surface-hover " +
  "focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis";

export default function CardAddSheet({ onClose, onFiles, onLink, uploadsOff }: {
  onClose: () => void;
  onFiles: (files: File[]) => void;
  onLink: () => void;
  /** Uploads turned off on this site: only Link is offered. */
  uploadsOff: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const library = useRef<HTMLInputElement>(null);
  const files = useRef<HTMLInputElement>(null);
  useEscapeStack(() => { onClose(); return true; }, IMAGE_VIEWER_ESCAPE_PRIORITY);
  useFocusTrap(ref, true);
  const chosen = (e: React.ChangeEvent<HTMLInputElement>) => {
    const list = Array.from(e.target.files ?? []);
    e.target.value = "";
    onClose();
    if (list.length) onFiles(list);
  };
  return (
    <div role="presentation" className="fixed inset-0 z-[60] flex items-end bg-backdrop/60" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} role="dialog" aria-modal="true" aria-label="Add to Links and files" data-testid="card-add-sheet"
        className="w-full rounded-t-lg bg-surface pb-[env(safe-area-inset-bottom)] shadow-xl">
        {!uploadsOff && (
          <>
            <button type="button" autoFocus className={ROW} onClick={() => camera.current?.click()}>Take photo</button>
            <button type="button" className={ROW} onClick={() => library.current?.click()}>Photo library</button>
            <button type="button" className={ROW} onClick={() => files.current?.click()}>Files</button>
          </>
        )}
        <button type="button" autoFocus={uploadsOff} className={ROW} onClick={() => { onClose(); onLink(); }}>Link</button>
        <input ref={camera} type="file" accept={UPLOAD_IMAGE_ACCEPT} capture="environment" className="hidden" onChange={chosen} data-testid="add-sheet-camera" />
        <input ref={library} type="file" accept={UPLOAD_IMAGE_ACCEPT} multiple className="hidden" onChange={chosen} data-testid="add-sheet-library" />
        <input ref={files} type="file" multiple className="hidden" onChange={chosen} data-testid="add-sheet-files" />
      </div>
    </div>
  );
}
