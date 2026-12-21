import { useEffect, useRef } from "react";
import type { BoardPreviewDescriptor } from "../../types";
import { buttonClasses } from "../Page/buttonClasses";
import { columnRulesSentence, previewName } from "../../utils/boardPreview";

/**
 * #3202 — the Preview as… banner. It always names who is previewed and which
 * layer decided whether column rules show, and says nothing is saved. Amber,
 * like the offline banner, because the board's actions are off while it shows.
 * At 320px the text wraps above a full-width Exit preview button. Focus moves to
 * Exit preview when the banner appears: a status region inserted with its text
 * already in it is often not announced, and the button is otherwise a whole
 * toolbar away from the menu that started the preview.
 */
export function BoardPreviewBanner({ preview, onExit }: { preview: BoardPreviewDescriptor; onExit: () => void }) {
  const exitRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { exitRef.current?.focus(); }, []);
  const who = preview.subject ? previewName(preview.subject) : "a member with default settings";
  return (
    <div
      role="status"
      data-testid="board-preview-banner"
      data-layer={preview.deciding_layer}
      className="mx-4 mt-2 flex flex-col gap-2 rounded-lg border border-warning/40 bg-warning/10 px-4 py-2 text-sm text-warning-on-tint min-[600px]:flex-row min-[600px]:items-center min-[600px]:justify-between"
    >
      <p className="min-w-0">
        <strong className="font-bold">Previewing as {who}.</strong> {columnRulesSentence(preview)}
        {preview.subject ? " Their own filters, links to other boards, stars and notifications are not shown." : ""}
        {" "}Nothing you change on this board is saved; your own view settings still are.
      </p>
      <button
        ref={exitRef}
        type="button"
        onClick={onExit}
        className={buttonClasses("secondary", { className: "shrink-0 bg-surface max-[599px]:min-h-11 max-[599px]:w-full" })}
      >
        Exit preview
      </button>
    </div>
  );
}
