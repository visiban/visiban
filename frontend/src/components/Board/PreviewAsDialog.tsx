import { useState } from "react";
import axios from "axios";
import ModalWrapper from "../shared/ModalWrapper";
import { startBoardPreview } from "../../api/boards";
import type { BoardPreviewDescriptor, EffectiveBoardMember } from "../../types";
import { previewName, previewableMembers } from "../../utils/boardPreview";

const ROLE_LABEL: Record<string, string> = { member: "Member", collaborator: "Collaborator", viewer: "Viewer" };

/**
 * #3202 — "Preview as a member…" picker. Lists "A member with default settings",
 * then the board's members, collaborators and viewers. Choosing one asks the
 * server for the descriptor; the server is the gate and answers one 404 for
 * anyone who can't be previewed. Opens as a bottom sheet on a phone.
 */
export function PreviewAsDialog({
  boardId,
  members,
  ownerId,
  callerId,
  onClose,
  onStarted,
}: {
  boardId: number;
  members: EffectiveBoardMember[];
  ownerId: number | null | undefined;
  callerId: number | null | undefined;
  onClose: () => void;
  onStarted: (preview: BoardPreviewDescriptor) => void;
}) {
  const [pending, setPending] = useState<number | "default" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rows = previewableMembers(members, { ownerId, callerId });

  // aria-disabled, never disabled: a disabled button drops the focus it holds, so a
  // keyboard user would land on <body> while the request is in flight.
  const start = async (subject: number | "default") => {
    if (pending != null) return;
    setPending(subject);
    setError(null);
    try {
      onStarted(await startBoardPreview(boardId, subject));
    } catch (err) {
      setError(
        axios.isAxiosError(err) && err.response?.status === 404
          ? "This person can't be previewed. They may have left the board or changed role."
          : "The preview didn't start. Try again.",
      );
    } finally {
      setPending(null);
    }
  };

  const rowClass =
    "flex w-full items-center justify-between gap-3 rounded px-3 py-2 min-h-11 text-left text-sm text-fg hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis aria-disabled:opacity-60";

  return (
    <ModalWrapper
      open
      onClose={onClose}
      title="Preview as a member"
      subtitle="See the board the way they see it. Read-only, and they are not notified."
      maxWidth="max-w-md"
      placement="bottom"
    >
      <ul className="-mx-3 max-h-[60dvh] relative overflow-y-auto" aria-label="Who to preview" aria-busy={pending != null}>
        <li>
          <button type="button" className={rowClass} aria-disabled={pending != null} onClick={() => void start("default")}>
            <span className="font-medium">A member with default settings</span>
            <span className="text-fg-secondary" aria-hidden="true">{pending === "default" ? "Starting…" : "Member"}</span>
          </button>
        </li>
        {rows.map((m) => (
          <li key={m.user.id}>
            <button type="button" className={rowClass} aria-disabled={pending != null} onClick={() => void start(m.user.id)}>
              <span className="min-w-[8ch] break-words">{previewName(m.user)}</span>
              <span className="min-w-[7ch] shrink-0 text-right text-fg-secondary">{pending === m.user.id ? "Starting…" : (ROLE_LABEL[m.role] ?? m.role)}</span>
            </button>
          </li>
        ))}
      </ul>
      {rows.length === 0 && (
        <p className="mt-2 text-sm text-fg-muted">No one else on this board can be previewed. Admins and the owner can't be.</p>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm text-danger">
          {error}
        </p>
      )}
    </ModalWrapper>
  );
}
