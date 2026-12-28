import { useId, useLayoutEffect, useRef, useState } from "react";
import type { CardExtensionField, FieldDefinitionShape } from "../../types";
import { useAutosaveStatus } from "../../hooks/useAutosaveStatus";
import { useLateFailure } from "../../hooks/useLateFailure";
import { fieldSaveFailureReason } from "../../utils/fieldSaveFailure";
import { focusEnclosingDialog } from "../../utils/focusEnclosingDialog";
import AutosaveIndicator from "../Common/AutosaveIndicator";
import CustomFieldValueInput from "./CustomFieldValueInput";

// Above CardDetail's panel close (30) and ModalWrapper's (40), as for a custom field (#1478).
const ESCAPE_PRIORITY = 41;

interface Props {
  field: CardExtensionField;
  /** `null` clears the field. Rejects when it was not saved. */
  onSave: (value: string | number | null) => Promise<void>;
  /** A save that failed after this row was gone, so neither its indicator nor its reason can say so (#3508). */
  onLateFailure?: (err: unknown) => void;
  userDateFormat: string;
}

/** The editor's text as the server takes it. A number JSON cannot hold is sent as typed, and refused, never as a clear. */
function toWire(field: CardExtensionField, text: string): string | number | null {
  if (text === "") return null;
  if (field.type !== "number") return text;
  const n = Number(text);
  return Number.isFinite(n) ? n : text;
}

/**
 * One field of an extension section the viewer may edit (#2452): the custom-field editor in the row the field
 * has when read-only, saving itself. The editor holds `value`; `display` is the extension's text for reading and
 * cannot be typed back. A refused save keeps what was entered and says why, in OSS copy only.
 */
export default function CardExtensionEditRow({ field, onSave: saveValue, onLateFailure, userDateFormat }: Props) {
  const { status, fadingOut, runSave } = useAutosaveStatus();
  const onSave = useLateFailure(saveValue, onLateFailure);
  const [reason, setReason] = useState<string | null>(null);
  const reasonId = useId();
  const newestCommit = useRef(0);
  // The reason is about what was entered: once the field holds another value it no longer applies.
  const [reasonFor, setReasonFor] = useState(field.value);
  if (field.value !== reasonFor) {
    setReasonFor(field.value);
    setReason(null);
  }

  const rowRef = useRef<HTMLDivElement>(null);
  // React's focus events also bubble from the choice menu, which is portaled out of the row.
  const focused = useRef<Element | null>(null);
  // Someone else's change, or this one, can take the row away while it has focus: keep focus in the card. Not when
  // the card itself is closing and has already sent focus back to where it came from.
  useLayoutEffect(() => {
    const row = rowRef.current;
    return () => {
      const active = document.activeElement;
      if (row && focused.current && (active === focused.current || active === document.body)) focusEnclosingDialog(row);
    };
  }, []);

  const definition: FieldDefinitionShape = {
    name: field.label,
    field_type: field.type === "choice" ? "dropdown" : field.type,
    choices: field.choices ?? [],
    help_text: "",
  };

  const commit = (text: string) => {
    const mine = ++newestCommit.current;
    // Saves of one field go out in turn, so an earlier one can fail after a later one was sent.
    const say = (text: string | null) => { if (mine === newestCommit.current) setReason(text); };
    say(null);
    void runSave(onSave(toWire(field, text)).catch((err: unknown) => {
      say(fieldSaveFailureReason(err));
      throw err;
    }));
  };

  return (
    <div
      ref={rowRef}
      onFocus={(e) => { focused.current = e.target; }}
      onBlur={() => { focused.current = null; }}
      className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-x-3 max-sm:grid-cols-1 max-sm:gap-y-0.5"
    >
      <dt className="text-xs font-semibold uppercase tracking-wide text-fg-muted sm:pt-2 break-words">{field.label}</dt>
      <dd className="min-w-0">
        <CustomFieldValueInput
          definition={definition}
          value={field.value === null ? undefined : String(field.value)}
          onCommit={commit}
          userDateFormat={userDateFormat}
          escapePriority={ESCAPE_PRIORITY}
          ariaDescribedBy={reason ? reasonId : undefined}
        />
        <AutosaveIndicator status={status} fadingOut={fadingOut} />
        <p id={reasonId} role="alert" className={reason ? "text-xs text-danger break-words" : "sr-only"}>{reason}</p>
      </dd>
    </div>
  );
}
