import { useState } from "react";
import type { CustomFieldDefinition } from "../../types";
import CustomFieldValueInput from "./CustomFieldValueInput";
import CustomFieldValueDisplay from "./CustomFieldValueDisplay";
import AutosaveIndicator from "../Common/AutosaveIndicator";
import { useAutosaveStatus } from "../../hooks/useAutosaveStatus";
import { useLateFailure } from "../../hooks/useLateFailure";
import { limitBlockedMessage } from "../Board/moveBlockedMessages";
import { urlErrorFromServer } from "../../utils/customFieldValue";
import { isValueFilled } from "../../utils/fieldSets";
import ThresholdNote from "./ThresholdNote";

const CARD_DETAIL_FIELD_ESCAPE_PRIORITY = 41;

interface Props {
  definition: CustomFieldDefinition;
  value: string | undefined;
  /** `!canEdit` — read-only rows render via `CustomFieldValueDisplay`, no save affordance. */
  disabled: boolean;
  onSave: (value: string) => Promise<void>;
  /** A save that failed after this row unmounted, so neither its indicator nor its editor can say so (#3508). */
  onLateFailure?: (err: unknown) => void;
  userDateFormat?: string;
  /** The viewer's timezone, for "today" in date thresholds (#1122); blank = UTC. */
  userTimezone?: string;
  /** Inside a field set block (#2570): an empty value is dashed, or reads "Not set" when read-only. */
  fieldSetCell?: boolean;
  /** The viewer is a board or site admin, so a limit refusal points at the limit's setting, not at "a board admin" (#1103). */
  isAdmin?: boolean;
}

/**
 * One row in `CardDetail`'s Custom fields section — one board field
 * definition, editable or read-only depending on `disabled`. Owns its own
 * `useAutosaveStatus()` instance; this component is instantiated once per
 * field (0-30 times), so each row gets an independent save/saving/error
 * indicator rather than sharing one across the whole section — the same
 * "extract a component so the hook isn't called in a loop" shape as
 * `CardDetail`'s single Weight field, just repeated per row here.
 */
export default function CustomFieldEditRow({ definition, value, disabled, onSave: saveValue, onLateFailure, userDateFormat, userTimezone = "", fieldSetCell = false, isAdmin = false }: Props) {
  const { status, fadingOut, runSave } = useAutosaveStatus();
  const onSave = useLateFailure(saveValue, onLateFailure);
  // #1390: a URL the server refused (400) gets the editor's inline copy next
  // to the input, not just the row's generic "Failed to save".
  const [urlServerError, setUrlServerError] = useState<string | null>(null);
  // #1103: a class of service change its column has no room for. The value has rolled back; this says why. No override
  // here: the limit is freed or raised on the board.
  const [limitReason, setLimitReason] = useState<string | null>(null);
  const isUrl = definition.field_type === "url";

  const commit = (v: string): Promise<void> | void => {
    if (definition.field_type === "multi_select") {
      // #1391: hand the save back so the editor can revert its selection and
      // say which field failed; runSave still drives the row's indicator.
      const saving = onSave(v);
      void runSave(saving);
      return saving;
    }
    if (!isUrl) {
      setLimitReason(null);
      const saving = onSave(v).catch((err: unknown) => { setLimitReason(limitBlockedMessage(err, undefined, true, isAdmin)); throw err; });
      void runSave(saving);
      // Handed back for a dropdown, as for a multi-select: the editor shows the saved choice again (#1103).
      return definition.field_type === "dropdown" || definition.field_type === "person" ? saving : undefined;
    }
    setUrlServerError(null);
    void runSave(
      onSave(v).catch((err: unknown) => {
        setUrlServerError(urlErrorFromServer(err));
        throw err;
      })
    );
  };

  // checkbox's ToggleField renders the field name + help text internally —
  // duplicating them in this row's own label would show the name twice.
  const isCheckbox = definition.field_type === "checkbox";

  return (
    <div>
      {/* A read-only checkbox has no ToggleField to name it; in a set block it keeps its label. */}
      {(!isCheckbox || (disabled && fieldSetCell)) && (
        <p className="text-xs font-semibold uppercase tracking-wide text-fg-muted mb-1.5 break-words">{definition.name}</p>
      )}
      {/* Never for a checkbox: a missing one must not read as "No" or as unfilled. */}
      {disabled && fieldSetCell && !isCheckbox && !isValueFilled(definition, value) ? (
        <p className="text-sm text-fg-muted">Not set</p>
      ) : disabled ? (
        <CustomFieldValueDisplay definition={definition} value={value} variant="detail" userDateFormat={userDateFormat} />
      ) : (
        <CustomFieldValueInput
          definition={definition}
          value={value}
          disabled={disabled}
          onCommit={commit}
          dashedWhenEmpty={fieldSetCell}
          userDateFormat={userDateFormat}
          // Above CardDetail's panel close (30) and ModalWrapper's (40), so Escape on an
          // open dropdown menu closes only the menu (#1478).
          escapePriority={CARD_DETAIL_FIELD_ESCAPE_PRIORITY}
          serverError={isUrl ? urlServerError : undefined}
        />
      )}
      {/* #1122: a crossed threshold in words, beside the read-only display
          and the editable input alike. Neutral text: no hue. */}
      <ThresholdNote definition={definition} value={value} userTimezone={userTimezone} userDateFormat={userDateFormat} />
      {!isCheckbox && definition.help_text && (
        <p className="text-xs text-fg-muted mt-1">{definition.help_text}</p>
      )}
      <p role="alert" data-testid={(!disabled && limitReason) ? "field-limit-reason" : undefined} className={(!disabled && limitReason) ? "text-xs text-danger mt-1 break-words" : "sr-only"}>{(!disabled && limitReason) ? limitReason : null}</p>
      {!disabled && <AutosaveIndicator status={status} fadingOut={fadingOut} />}
    </div>
  );
}
