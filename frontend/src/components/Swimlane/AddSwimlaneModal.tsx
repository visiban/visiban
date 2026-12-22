import { errorFieldProps } from "../../utils/fieldError";
import { useState } from "react";
import type { BoardColor } from "../../utils/boardColors";
import { createSwimlane } from "../../api/boards";
import type { Swimlane } from "../../types";
import { PALETTE_COLORS } from "../../constants/colors";
import ColorSwatchPicker from "../Common/ColorSwatchPicker";
import ModalWrapper from "../shared/ModalWrapper";
import { isImeComposing } from "../../utils/imeComposition";

interface Props {
  boardId: number;
  onAdded: (swimlane: Swimlane) => void;
  onClose: () => void;
  /** Colors in use on the board, offered in the custom color popover (#2098). */
  boardColors?: BoardColor[];
  /** Focus target when the control that opened the dialog is gone at close (#3336). */
  restoreFocusTo?: () => HTMLElement | null;
}

export default function AddSwimlaneModal({ boardId, onAdded, onClose, boardColors, restoreFocusTo }: Props) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [color, setColor] = useState(PALETTE_COLORS[0]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The field is marked only when the message is about the name (#3381).
  const [nameInvalid, setNameInvalid] = useState(false);

  const handleSave = async () => {
    if (!name.trim()) return;
    setSaving(true);
    setError(null);
    setNameInvalid(false);
    try {
      const swimlane = await createSwimlane(boardId, { name: name.trim(), contact_email: email.trim(), color });
      onAdded(swimlane);
      onClose();
    } catch (err: unknown) {
      // This call had no error surface at all before #1375 — a failed create
      // silently reset the saving spinner with no indication anything went
      // wrong. Reuse the same inline-error pattern as CreateGroupModal.
      const detail = (err as { response?: { data?: { detail?: string; name?: string[] } } })?.response?.data;
      setError(detail?.detail ?? detail?.name?.[0] ?? "Failed to add swimlane.");
      setNameInvalid(Boolean(!detail?.detail && detail?.name?.[0]));
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalWrapper open={true} onClose={onClose} title="Add Swimlane" maxWidth="max-w-sm" restoreFocusTo={restoreFocusTo}>
      <div className="flex flex-col gap-3">
        <div>
          <label className="text-xs text-fg-tertiary mb-1 block">Name *</label>
          <input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            {...errorFieldProps(nameInvalid ? error : null, "add-swimlane-error")}
            // void: handleSave now catches its own rejection and surfaces it via `error`.
            onKeyDown={(e) => { if (e.key === "Enter" && !isImeComposing(e)) void handleSave(); }}
            placeholder="Swimlane name"
            className="w-full bg-surface border border-line rounded px-3 py-1.5 text-sm text-fg-secondary focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent placeholder-fg-muted"
          />
        </div>
        <div>
          <label className="text-xs text-fg-tertiary mb-1 block">Contact email</label>
          <input
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="email@example.com"
            type="email"
            className="w-full bg-surface border border-line rounded px-3 py-1.5 text-sm text-fg-secondary focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent placeholder-fg-muted"
          />
        </div>
        <p id="add-swimlane-error" role="alert" className="text-xs h-4">
          {error && <span className="text-danger">{error}</span>}
        </p>
        <div>
          <label className="text-xs text-fg-tertiary mb-1 block">Color</label>
          <ColorSwatchPicker colors={PALETTE_COLORS} value={color} onChange={setColor} allowCustom boardColors={boardColors} />
        </div>
      </div>

      <div className="flex justify-end gap-3 mt-5">
        <button type="button" onClick={onClose} className="text-sm text-fg-secondary hover:text-fg hover:bg-surface-hover px-3 py-1.5 rounded transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis">Cancel</button>
        <button
          onClick={handleSave}
          disabled={!name.trim() || saving}
          className="text-sm bg-button-primary text-on-primary px-4 py-1.5 rounded hover:bg-button-primary-hover disabled:opacity-40 transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis font-medium"
        >
          {saving ? "Adding…" : "Add Swimlane"}
        </button>
      </div>
    </ModalWrapper>
  );
}
