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
  const rowRef = useRef<HTMLDivElement>(null);

  // Someone else's change, or this one, can take the row away while it has focus: keep focus in the card.
  useLayoutEffect(() => {
    const row = rowRef.current;
    return () => {
      const active = document.activeElement;
      if (active instanceof HTMLElement && row?.contains(active)) focusEnclosingDialog(active);
    };
  }, []);

  const definition: FieldDefinitionShape = {
    name: field.label,
    field_type: field.type === "choice" ? "dropdown" : field.type,
    choices: field.choices ?? [],
    help_text: "",
  };

  const commit = (text: string) => {
    setReason(null);
    void runSave(onSave(toWire(field, text)).catch((err: unknown) => {
      setReason(fieldSaveFailureReason(err));
      throw err;
    }));
  };

  return (
    <div ref={rowRef} className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-x-3 max-sm:grid-cols-1 max-sm:gap-y-0.5">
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
        {reason && <p id={reasonId} role="alert" className="text-xs text-danger break-words">{reason}</p>}
      </dd>
    </div>
  );
}
