import { errorFieldProps } from "../../utils/fieldError";
import { useEffect, useRef, useState } from "react";
import { useInlineEditEscape } from "../../hooks/useInlineEditEscape";
import { isImeComposing } from "../../utils/imeComposition";
import ClippedName from "../Common/ClippedName";
import { PencilIcon } from "../Layout/shellIcons";

// The one message about the typed name, so the one that marks the field (#3381).
const EMPTY_NAME = "Board name cannot be empty.";

interface Props {
  name: string;
  canEdit: boolean;
  onSave: (name: string) => Promise<void>;
  /** Open straight into the editor (#2473: Board actions > Rename board (#3122) swaps the board switcher for it). */
  initialEditing?: boolean;
  /**
   * Called once the editor closes, saved or canceled. `restoreFocus` is true only for Enter/Escape;
   * a blur-commit passes false so the caller never pulls focus off the control the user moved to.
   */
  onDone?: (restoreFocus: boolean) => void;
}

export default function InlineBoardName({ name, canEdit, onSave, initialEditing = false, onDone }: Props) {
  const [editing, setEditing] = useState(initialEditing);
  const [value, setValue] = useState(name);
  const [error, setError] = useState<string | null>(null);

  // Focus returns to the name button on Escape/Enter (#2087); a blur-commit never steals focus back.
  const triggerRef = useRef<HTMLButtonElement>(null);
  const focusTriggerRef = useRef(false);
  const savingRef = useRef(false);
  const wasEditing = useRef(editing);
  useEffect(() => {
    // Declared before the effect below that resets focusTriggerRef, so the flag is still readable here.
    if (wasEditing.current && !editing) onDone?.(focusTriggerRef.current);
    wasEditing.current = editing;
  // onDone is a caller callback; only the editing transition matters.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- see comment above
  }, [editing]);
  useEffect(() => {
    if (!editing && focusTriggerRef.current) {
      focusTriggerRef.current = false;
      triggerRef.current?.focus();
    }
  }, [editing]);

  const cancel = () => {
    focusTriggerRef.current = true;
    setEditing(false);
    setError(null);
  };

  // Escape cancels the rename through the stack so it does not also clear the board selection (#1860).
  useInlineEditEscape(() => editing, cancel);

  if (!canEdit) {
    return (
      <ClippedName name={name}>
        <span className="text-fg text-sm font-medium max-[599px]:truncate max-[599px]:min-w-0">{name}</span>
      </ClippedName>
    );
  }

  const start = () => {
    setValue(name);
    setError(null);
    setEditing(true);
  };

  const save = async (restoreFocus = false) => {
    const trimmed = value.trim();
    if (!trimmed) {
      setError(EMPTY_NAME);
      return;
    }
    // Set only once the editor is certain to close; an empty-name Enter keeps it open, and a stale flag
    // would pull focus off whatever the user clicks next when a later blur-commit closes it.
    if (restoreFocus) focusTriggerRef.current = true;
    if (trimmed === name) {
      setEditing(false);
      return;
    }
    // The editor stays open until onSave settles (#3122): a caller that unmounts the field in onDone (the header
    // swaps it back for the board switcher) would otherwise drop a failure before its error could show. A blur
    // that lands while the save is in flight (Enter, then a click away) is the same commit, not a second one.
    if (savingRef.current) return;
    savingRef.current = true;
    setError(null);
    try {
      await onSave(trimmed);
      setEditing(false);
    } catch {
      // The field stays open with the error, so focus stays in it rather than jumping to the name.
      focusTriggerRef.current = false;
      setError("Failed to rename board. Please try again.");
    } finally {
      savingRef.current = false;
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && !isImeComposing(e)) { e.preventDefault(); void save(true); } // save manages its own error state and never rejects
  };

  return (
    <span className="relative group/rename inline-flex items-center gap-1 max-[599px]:min-w-0">
      {editing ? (
        <input
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          {...errorFieldProps(error === EMPTY_NAME ? error : null, "board-name-error")}
          onKeyDown={onKeyDown}
          onBlur={() => void save()}
          aria-label="Board name"
          className="text-fg text-sm font-medium bg-transparent border border-primary-emphasis rounded px-1 min-w-[8rem] [@media(pointer:coarse)]:min-h-11 focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent"
        />
      ) : (
        <>
          <ClippedName name={name} interactive>
            <button
              type="button"
              ref={triggerRef}
              onClick={start}
              className="text-fg text-sm font-medium cursor-text border border-transparent hover:border-line-emphasis rounded px-1 -mx-1 max-[599px]:mx-0 max-[599px]:min-h-11 [@media(pointer:coarse)]:min-h-11 transition-colors max-w-[12rem] max-[599px]:max-w-none max-[599px]:min-w-0 max-[599px]:shrink truncate focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
            >
              {name}
            </button>
          </ClippedName>
          {/* Mouse-only shortcut: the name button is the single keyboard tab stop (#1376). */}
          <button
            type="button"
            tabIndex={-1}
            onClick={start}
            className="max-[599px]:hidden inline-flex items-center justify-center [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 opacity-0 group-hover/rename:opacity-100 focus:opacity-100 [@media(hover:none)]:opacity-100 focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded text-fg-muted hover:text-fg-secondary transition-opacity"
            title="Rename board"
            aria-label="Rename board"
          >
            <PencilIcon className="w-3.5 h-3.5" />
          </button>
        </>
      )}
      <span id="board-name-error" role="alert" className="absolute left-0 top-full mt-0.5 text-xs h-4 pointer-events-none whitespace-nowrap">
        {error && <span className="text-danger">{error}</span>}
      </span>
    </span>
  );
}
