import { useRef, useState } from "react";
import type { BoardColor } from "../../utils/boardColors";
import { createColumn } from "../../api/boards";
import type { Column } from "../../types";
import { COLUMN_COLORS } from "../../constants/colors";
import ColorSwatchPicker from "../Common/ColorSwatchPicker";
import { IntakeNoteIcon } from "./IntakeColumnCallout";
import ModalWrapper from "../shared/ModalWrapper";
import { isImeComposing } from "../../utils/imeComposition";
import { activeWipLimit } from "../../utils/wipLimit";
import { ChevronDownIcon } from "../Layout/shellIcons";

interface Props {
  boardId: number;
  /** May return the pending save of the column order; "Add and add another" waits for it. */
  onAdded: (column: Column) => void | Promise<unknown>;
  onClose: () => void;
  /** Colors in use on the board, offered in the custom color popover (#2098). */
  boardColors?: BoardColor[];
  /** The Position choices in board order (#3527); empty on a board with no columns, which hides the field. */
  positionOptions?: { value: string; label: string }[];
  /** The chosen option: "start" or the id of the column to the left. */
  position?: string;
  onPositionChange?: (value: string) => void;
  /** The new column would be the board's first not-done column (#2298). */
  willBecomeIntake?: boolean;
  /** ...and another not-done column is the intake today, so it loses the role. */
  replacesIntake?: boolean;
  /** Focus target when the control that opened the dialog is gone at close (#3336). */
  restoreFocusTo?: () => HTMLElement | null;
  /** The name already typed in the inline field (#749, "More options…"). */
  initialName?: string;
}

export default function AddColumnModal({ boardId, onAdded, onClose, boardColors, positionOptions = [], position = "start", onPositionChange, willBecomeIntake, replacesIntake, restoreFocusTo, initialName = "" }: Props) {
  const [name, setName] = useState(initialName);
  const [color, setColor] = useState(COLUMN_COLORS[0]);
  const [wipLimit, setWipLimit] = useState("");
  const [weightLimit, setWeightLimit] = useState("");
  // Which button started the save in flight, so only that one reads "Adding…".
  const [saving, setSaving] = useState<false | "close" | "another">(false);
  const [error, setError] = useState<string | null>(null);
  // #3336: how many columns "Add and add another" has created in this dialog session, and the last one's name.
  const [added, setAdded] = useState<{ count: number; name: string }>({ count: 0, name: "" });
  const nameRef = useRef<HTMLInputElement>(null);
  // A ref, not `saving`: two Enter presses in one frame both read the stale state.
  const savingRef = useRef(false);
  const positionLabel = positionOptions.find((o) => o.value === position)?.label;

  const handleSave = async (addAnother = false) => {
    if (!name.trim() || savingRef.current) return;
    savingRef.current = true;
    // Before the buttons disable, or focus on the pressed button drops to <body>.
    if (addAnother) nameRef.current?.focus();
    setSaving(addAnother ? "another" : "close");
    setError(null);
    try {
      const column = await createColumn(boardId, {
        name: name.trim(),
        color,
        // 0 is no limit (#3245): sent as none, as the column settings save it.
        wip_limit: activeWipLimit(parseInt(wipLimit)) ?? undefined,
        weight_limit: weightLimit ? parseInt(weightLimit) : undefined,
      });
      if (!addAnother) {
        void onAdded(column);
        onClose();
        return;
      }
      // Waits for the order to be saved (after Insert column left / right), so the next insert never overlaps it.
      await onAdded(column);
      setName("");
      setColor(COLUMN_COLORS[0]);
      setWipLimit("");
      setWeightLimit("");
      setAdded((a) => ({ count: a.count + 1, name: column.name }));
    } catch {
      setError("Failed to add column. Please try again.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <ModalWrapper open={true} onClose={onClose} title="Add Column" maxWidth="max-w-md" placement="bottom" restoreFocusTo={restoreFocusTo}>
      <div className="flex flex-col gap-3">
        <div>
          <label htmlFor="add-column-name" className="text-xs text-fg-tertiary mb-1 block">Name *</label>
          <input
            id="add-column-name"
            autoFocus
            ref={nameRef}
            aria-describedby={positionLabel ? "add-column-position-desc" : undefined}
            // Read-only while saving: the fields are cleared on success, so anything typed now would be lost.
            readOnly={saving !== false}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !isImeComposing(e)) void handleSave(); }} // handleSave manages its own saving/error state and never rejects
            placeholder="e.g. In Progress"
            className="w-full bg-surface border border-line rounded px-3 py-1.5 text-sm text-fg-secondary focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent placeholder-fg-muted"
          />
          {/* Read with Name, so name-then-Enter still says where it goes. `hidden` is not read a second time. */}
          {positionLabel && <span id="add-column-position-desc" hidden>Position: {positionLabel}.</span>}
        </div>
        {positionOptions.length > 0 && (
          <div className="min-w-0">
            <label htmlFor="add-column-position" className="text-xs text-fg-tertiary mb-1 block">Position</label>
            {/* appearance-none: WebKit ignores min-height and padding on a natively drawn select, so we draw the arrow. */}
            <div className="relative">
              <select
                id="add-column-position"
                value={position}
                onChange={(e) => onPositionChange?.(e.target.value)}
                disabled={saving !== false}
                aria-describedby={willBecomeIntake ? "add-column-intake" : undefined}
                title={positionLabel}
                className="peer w-full min-w-0 truncate appearance-none bg-surface border border-line rounded pl-3 pr-8 py-1.5 text-sm text-fg-secondary max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {positionOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
              <span aria-hidden="true" className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-fg-tertiary peer-disabled:opacity-40">
                <ChevronDownIcon />
              </span>
            </div>
          </div>
        )}
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label htmlFor="add-column-wip" className="text-xs text-fg-tertiary mb-1 block">WIP limit (optional)</label>
            <input
              id="add-column-wip"
              readOnly={saving !== false}
              value={wipLimit}
              onChange={(e) => setWipLimit(e.target.value.replace(/\D/g, ""))}
              placeholder="e.g. 5"
              className="w-full bg-surface border border-line rounded px-3 py-1.5 text-sm text-fg-secondary focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent placeholder-fg-muted"
            />
          </div>
          <div>
            <label htmlFor="add-column-weight" className="text-xs text-fg-tertiary mb-1 block">Weight limit (optional)</label>
            <input
              id="add-column-weight"
              readOnly={saving !== false}
              value={weightLimit}
              onChange={(e) => setWeightLimit(e.target.value.replace(/\D/g, ""))}
              placeholder="e.g. 20"
              className="w-full bg-surface border border-line rounded px-3 py-1.5 text-sm text-fg-secondary focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent placeholder-fg-muted"
            />
          </div>
        </div>
        <div>
          <label className="text-xs text-fg-tertiary mb-1 block">Color</label>
          <ColorSwatchPicker colors={COLUMN_COLORS} value={color} onChange={setColor} allowCustom boardColors={boardColors} />
        </div>
        {willBecomeIntake && (
          <div
            role="note"
            aria-label="Intake column"
            data-testid="intake-takeover-note"
            className="flex gap-2 rounded-lg border border-line bg-sunken px-3 py-2.5 text-xs text-fg-secondary"
          >
            <IntakeNoteIcon className="w-4 h-4" />
            <p id="add-column-intake">
              {replacesIntake
                ? "This column will become the board's intake column, because it will be the first not-done column. Analytics won't name it as the bottleneck. The current intake column can be named as the bottleneck again."
                : "This will be the board's intake column, because it will be the first not-done column. Analytics won't name it as the bottleneck."}
            </p>
          </div>
        )}
      </div>

      {/* The messages have their own lines, so their text never competes with the three buttons for width. */}
      <p role="status" className="text-xs text-fg-secondary mt-3 empty:mt-0 break-words">
        {added.count > 0 ? `Added “${added.name}”.${added.count > 1 ? ` ${added.count} columns added.` : ""}` : ""}
      </p>
      <p role="alert" className="text-xs text-danger mt-3 empty:mt-0">{error}</p>
      <div className="flex flex-wrap items-center justify-end gap-2 mt-5">
        {/* "Done" once something was added: closing does not undo those columns. */}
        <button type="button" onClick={onClose} className="text-sm text-fg-secondary hover:text-fg hover:bg-surface-hover px-3 py-1.5 rounded transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis">{added.count > 0 ? "Done" : "Cancel"}</button>
        <button
          type="button"
          onClick={() => void handleSave(true)}
          disabled={!name.trim() || saving !== false}
          className="text-sm bg-surface border border-line-strong text-fg font-medium px-3 py-1.5 rounded hover:bg-surface-hover disabled:opacity-40 transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
        >
          {saving === "another" ? "Adding…" : "Add and add another"}
        </button>
        <button
          type="button"
          onClick={() => void handleSave()}
          disabled={!name.trim() || saving !== false}
          className="text-sm bg-button-primary text-on-primary px-4 py-1.5 rounded hover:bg-button-primary-hover disabled:opacity-40 transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis font-medium"
        >
          {saving === "close" ? "Adding…" : "Add Column"}
        </button>
      </div>
    </ModalWrapper>
  );
}
