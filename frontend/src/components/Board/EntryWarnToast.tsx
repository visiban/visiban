import { useEffect, useRef } from "react";
import { useToast } from "../../contexts/useToast";
import type { EntryWarning } from "../../hooks/useBoard";
import { entryNeedsLine, entryRequirementCount, type UnmetFields } from "./moveBlockedMessages";

/** Coalescing key: a later Warn move replaces the previous notice in place. */
export const ENTRY_WARN_TOAST_KEY = "entry-warn";

interface Props {
  warning: EntryWarning;
  onDismiss: () => void;
  /** The board's field definitions, so a bound reads in its field's format (#2718). */
  fields?: UnmetFields;
  /** False when the user may not edit this card's fields (#3089): no action. Read when the warning arrives. */
  canFill: boolean;
  /** "Fill in" opens EntryResolveDialog's fill step (#2571); without it, the card opens. */
  onFillIn?: (warning: EntryWarning) => void;
}

/**
 * The Warn-mode notice (#1923, owner decision 2026-11-24): the move went
 * through, and the server's `entry_unmet` says what the card still lacks.
 * A non-blocking `warning` toast for 12 s with at most one action, "Fill in", which
 * opens EntryResolveDialog's fill step (#2571), or the card when the host has no dialog. Renders nothing.
 */
export default function EntryWarnToast({ warning, onDismiss, fields, canFill, onFillIn }: Props) {
  const { notify, dismiss } = useToast();
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;
  const fillRef = useRef(onFillIn);
  fillRef.current = onFillIn;
  // Read when a warning arrives; a board update's fresh array must not re-raise the toast.
  const fieldsRef = useRef(fields);
  fieldsRef.current = fields;
  const canFillRef = useRef(canFill);
  canFillRef.current = canFill;

  useEffect(() => {
    const count = entryRequirementCount(warning.unmet.length);
    const title = warning.columnName ? `Moved to ${warning.columnName} · ${count} not met` : `Moved · ${count} not met`;
    notify({
      key: ENTRY_WARN_TOAST_KEY,
      variant: "warning",
      title,
      message: entryNeedsLine(warning.unmet, fieldsRef.current),
      durationMs: 12000,
      action: !canFillRef.current ? undefined : {
        label: "Fill in",
        onAction: () => {
          if (fillRef.current) fillRef.current(warning);
          else window.dispatchEvent(new CustomEvent("visiban:open-card", { detail: { cardId: warning.cardId } }));
          dismiss(ENTRY_WARN_TOAST_KEY);
          dismissRef.current();
        },
      },
      onDismiss: () => dismissRef.current(),
      testId: "entry-warn-toast",
    });
  }, [warning, notify, dismiss]);

  useEffect(() => () => dismiss(ENTRY_WARN_TOAST_KEY), [dismiss]);
  return null;
}
