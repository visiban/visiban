import { useEffect, useState } from "react";
import { getBoardExportFilesEstimate, type BoardExportFilesEstimate } from "../../api/boards";

type LinksEstimate = Pick<BoardExportFilesEstimate, "links_left_out" | "can_export_group">;

/**
 * What the notice says, or null when this export loses no link. It gives no
 * number: links to boards the viewer can't open are not counted, so a number
 * could understate the loss.
 */
function linksNote({ links_left_out, can_export_group }: LinksEstimate): string | null {
  if (!(links_left_out > 0)) return null;
  const base = "This board has parent/child links to cards on other boards. They won't be in the file.";
  if (can_export_group === null) {
    return `${base} To keep them, both boards need to be directly in the same group first. Then use Export group on the group's page.`;
  }
  // False: the board's group would refuse this viewer, so don't send them there.
  if (!can_export_group) return base;
  return `${base} To keep them, use Export group on the group's page. It keeps a link only when both boards are directly in that group.`;
}

/**
 * Says that a single-board export drops the board's parent/child links (#3512),
 * in every format (ADR 0020). Shared by the export dialog and Board settings →
 * Export so the two cannot drift. The status region stays mounted while the
 * estimate loads, so the text is announced when it arrives; `estimate` is null
 * until then, and when it failed.
 */
export function BoardExportLinksNote({ estimate, className }: { estimate: LinksEstimate | null; className: string }) {
  const note = estimate && linksNote(estimate);
  return <div role="status">{note && <p className={`text-sm text-fg-secondary ${className}`}>{note}</p>}</div>;
}

/** The same notice where nothing else needs the estimate (Board settings → Export). */
export function FetchedBoardExportLinksNote({ boardId, className }: { boardId: number; className: string }) {
  const [estimate, setEstimate] = useState<LinksEstimate | null>(null);
  useEffect(() => {
    let canceled = false;
    getBoardExportFilesEstimate(boardId)
      .then((e) => {
        if (!canceled) setEstimate(e);
      })
      .catch(() => {
        // No estimate (a demo, a dropped connection): export works as before, without the notice.
        if (!canceled) setEstimate(null);
      });
    return () => {
      canceled = true;
    };
  }, [boardId]);
  return <BoardExportLinksNote estimate={estimate} className={className} />;
}
