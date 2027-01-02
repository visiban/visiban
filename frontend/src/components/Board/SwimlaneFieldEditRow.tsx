import type { SwimlaneCustomFieldDefinition } from "../../types";
import CustomFieldValueInput from "../Card/CustomFieldValueInput";
import ThresholdNote from "../Card/ThresholdNote";
import AdminOnlyFieldGlyph from "../Common/AdminOnlyFieldGlyph";

interface Props {
  definition: SwimlaneCustomFieldDefinition;
  value: string | undefined;
  /** Updates local form state only — no network call. */
  onChange: (value: string) => void;
  /** URL fields (#1390): the input holds invalid, uncommitted text. */
  onInvalidChange?: (invalid: boolean) => void;
  /** URL fields (#1390): a server 400 for this field, mapped to inline copy. */
  serverError?: string | null;
  /** The user's `date_format` preference (#1993). */
  userDateFormat?: string;
  /** The viewer's timezone, for "today" in date thresholds (#2217). */
  userTimezone?: string;
}

/**
 * One editable row field inside `EditSwimlaneModal` (#1140).
 *
 * Deliberately **not** a reuse of `CustomFieldEditRow`: that component owns a
 * `useAutosaveStatus()` per row and fires an API call on every commit, which is
 * right for the card detail panel's autosave surface and wrong here — this
 * modal commits once, explicitly, behind its Save button. Sharing it would mean
 * every keystroke in a swimlane field writing to the server, and Cancel no
 * longer cancelling anything.
 *
 * `debounceMs={0}` is load-bearing for the same reason: with the default 600ms
 * debounce, clicking Save within that window of the last keystroke would drop
 * those characters, because the timer never fires before the form is read.
 */
export default function SwimlaneFieldEditRow({ definition, value, onChange, onInvalidChange, serverError, userDateFormat, userTimezone }: Props) {
  // ToggleField renders its own label and description, so a checkbox row must
  // not print them again — same carve-out CustomFieldEditRow makes.
  const isCheckbox = definition.field_type === "checkbox";

  return (
    <div>
      {!isCheckbox && (
        <p className="text-xs font-semibold uppercase tracking-wide text-fg-tertiary mb-1.5 flex items-center gap-1.5">
          <span className="min-w-0 break-words">{definition.name}</span>
          {definition.is_admin_only && <AdminOnlyFieldGlyph />}
        </p>
      )}
      <CustomFieldValueInput
        definition={definition}
        value={value}
        onCommit={onChange}
        debounceMs={0}
        // Above ModalWrapper's 40, so Escape inside an open dropdown closes the
        // dropdown rather than the modal and the half-filled form with it.
        // 46 for the multi-select menu (#1391) — see frontend/CLAUDE.md.
        escapePriority={definition.field_type === "multi_select" ? 46 : 45}
        onInvalidChange={onInvalidChange}
        serverError={serverError}
        userDateFormat={userDateFormat}
      />
      {/* #2217: follows the draft, so the words change as the value is typed. */}
      <ThresholdNote definition={definition} value={value} userTimezone={userTimezone} userDateFormat={userDateFormat} />
      {!isCheckbox && definition.help_text && (
        <p className="text-xs text-fg-tertiary mt-1">{definition.help_text}</p>
      )}
    </div>
  );
}
