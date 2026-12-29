import { useEffect, useMemo, useState, useRef } from "react";
import type { Card, CustomFieldDefinition, CustomFieldSet, EntryUnmetItem } from "../../types";
import type { MoveOutcome } from "../../hooks/useBoard";
import HelpLink from "../Common/HelpLink";
import ModalWrapper from "../shared/ModalWrapper";
import { useIsPhoneViewport } from "../../hooks/useIsPhoneViewport";
import CustomFieldValueInput from "../Card/CustomFieldValueInput";
import { mergeMultiSelect, withCustomFieldValue } from "../../utils/customFieldValue";
import { lateSaveFailureToast } from "../../utils/fieldSaveFailure";
import { useMountedRef } from "../../hooks/useMountedRef";
import { useToast } from "../../contexts/useToast";
import { overrideHint, type OverrideEligibility } from "../../utils/forceOverride";
import { entryNeedLabel } from "../../utils/entryRequirements";
import { failureReason } from "../../utils/moveFailure";
import { entryNextStep, entryRefusal, limitBlockedMessage, unmetRequirementLabel } from "./moveBlockedMessages";
import { ENTRY_RESOLVE_EDITOR_ESCAPE, requirementHint, unmetEditors } from "./entryResolve";

interface Props {
  open: boolean;
  card: Card;
  columnName: string;
  unmet: EntryUnmetItem[];
  definitions: CustomFieldDefinition[];
  sets?: CustomFieldSet[];
  /** The viewer's "Move anyway" eligibility for this card, for the who-can-clear line on a repeat refusal (#3626). */
  eligibility: OverrideEligibility;
  /**
   * `move`: the move was refused; "Save and move" saves, then sends it again.
   * `warn`: the move went through (Warn column); "Save" only saves.
   */
  mode: "move" | "warn";
  /** PATCHes only the fields filled in here (#3487). Rejects on a refused save. */
  save: (values: { field_definition: number; value: string }[]) => Promise<unknown>;
  /** Sends the refused move again without force (useBoard.retryMoveCard). Unused in `warn`. */
  retry?: () => Promise<MoveOutcome>;
  onClose: () => void;
  /** The retry was refused for another reason (only WIP still trips); its own toast is up. */
  onSurfaced?: () => void;
}

/**
 * "Fill in and move" (#2571): one editor per unmet entry requirement. Saves
 * the values, then sends the move again. A failed save keeps the values and
 * says so inline; a second entry refusal shows "Still needed:" in place; a
 * refusal for another reason closes the dialog, and the host adds "Your values
 * were saved." to that refusal's toast.
 */
export default function EntryResolveDialog({ open, card, columnName, unmet, definitions, sets, eligibility, mode, save, retry, onClose, onSurfaced }: Props) {
  const [values, setValues] = useState(card.custom_field_values);
  const [remaining, setRemaining] = useState<EntryUnmetItem[]>(unmet);
  // The column mode of a repeat refusal; null until the retry is refused.
  const [refusedMode, setRefusedMode] = useState<"block" | "hard" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The fields filled in here. Only these are saved: sending the card's whole list would write back values a
  // teammate changed while the dialog was open (#3487).
  const edited = useRef(new Set<number>());
  // The card's values the edits started from, to tell the viewer's own multi-select picks from a teammate's (#3508).
  const base = useRef(card.custom_field_values);
  const mounted = useMountedRef();
  const { notify } = useToast();

  // A new refusal or card starts over.
  useEffect(() => {
    if (!open) return;
    setValues(card.custom_field_values);
    base.current = card.custom_field_values;
    edited.current.clear();
    setRemaining(unmet);
    setRefusedMode(null);
    setError("");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset per opening, not on every board update of the card
  }, [open, unmet, card.id]);

  const isPhone = useIsPhoneViewport();
  const editors = useMemo(() => unmetEditors(remaining, card, definitions, sets), [remaining, card, definitions, sets]);
  // As the toast says it: Hard has no override for anyone; on Block a member's hint names who to ask.
  const whoCanClear = refusedMode === null ? null
    : (refusedMode === "block" ? overrideHint(eligibility) : null) ?? entryNextStep(refusedMode, eligibility);
  const valueOf = (id: number) => values.find((v) => v.field_definition === id)?.value;

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const sent = values.filter((v) => edited.current.has(v.field_definition)).map((v) => {
        const def = definitions.find((d) => d.id === v.field_definition);
        const stored = (list: typeof values) => list.find((x) => x.field_definition === v.field_definition)?.value;
        return def?.field_type === "multi_select"
          ? { ...v, value: mergeMultiSelect(stored(base.current), v.value, stored(card.custom_field_values), def.choices) }
          : v;
      });
      try {
        await save(sent);
        const withSent = (list: typeof values) => sent.reduce((acc, v) => withCustomFieldValue(acc, v.field_definition, v.value), list);
        base.current = withSent(base.current);
        setValues(withSent);
      } catch (err) {
        // The card or board went away with the dialog: nothing here can say it any more (#3508).
        if (!mounted.current) {
          notify(lateSaveFailureToast(card, sent.length === 1 ? definitions.find((d) => d.id === sent[0].field_definition)?.name ?? "Change" : "Changes", err));
          return;
        }
        setError(`Your values could not be saved: ${failureReason(err)}.`);
        return;
      }
      if (mode === "warn" || !retry) { onClose(); return; }
      const outcome = await retry();
      if (outcome.ok) { onClose(); return; }
      if (outcome.surfaced) { onSurfaced?.(); onClose(); return; }
      const again = entryRefusal(outcome.error);
      if (again) {
        setRemaining(again.unmet);
        setRefusedMode(again.mode);
        setError("");
        return;
      }
      // A limit refusal names what is full and what to do next (#3262).
      const limit = limitBlockedMessage(outcome.error, definitions, true, eligibility.kind === "admin");
      setError(limit ? `Your values were saved, but the card could not be moved. ${limit}` : `Your values were saved, but the card could not be moved: ${failureReason(outcome.error)}.`);
    } finally {
      setBusy(false);
    }
  };

  const submitLabel = mode === "warn" ? "Save" : "Save and move";
  // Every close returns focus to the card (ux-review, #2656): the toast action
  // that opened the dialog is gone by now, so the opener restore cannot apply.
  // Looked up at close, after the same commit, so a successful move finds the
  // card's node in its new column; Cancel finds it where it was.
  const cardNode = () => document.querySelector<HTMLElement>(`[data-card-id="${card.id}"]`);
  const submitButton = (
    <button
      type="button"
      onClick={() => void submit()}
      aria-disabled={busy || undefined}
      className="max-sm:min-h-12 max-sm:text-base text-sm font-medium bg-button-primary hover:bg-button-primary-hover text-on-primary px-3 py-1.5 rounded transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis aria-disabled:opacity-40 aria-disabled:cursor-not-allowed"
    >{busy ? (mode === "warn" ? "Saving…" : "Moving…") : submitLabel}</button>
  );
  return (
    <ModalWrapper
      open={open}
      onClose={onClose}
      dismissable={!busy}
      title={entryNeedLabel(columnName, mode === "warn")}
      maxWidth="max-w-md"
      restoreFocusTo={cardNode}
      // On a phone the dialog is a bottom sheet (PhoneMove artboard): its body
      // scrolls inside a 90dvh cap, so "Save and move" stays reachable above
      // the on-screen keyboard. The focus trap is ModalWrapper's own.
      placement="bottom"
    >
      <div data-testid="entry-resolve-dialog" className="flex flex-col gap-3">
        {/* Always mounted, so a refused retry that swaps the editors announces it. */}
        <div role="status" aria-atomic="true" className={refusedMode ? "flex flex-col gap-1" : "sr-only"}>
          {refusedMode && <p className="text-sm font-medium text-warning-on-tint">Still needed:</p>}
          {whoCanClear && <p className="text-xs text-fg-tertiary">{whoCanClear}</p>}
        </div>
        <ul className="flex flex-col gap-3">
          {editors.map(({ item, fields }) => (
            <li key={item.requirement_uid} className="flex flex-col gap-1">
              {fields.length === 0 ? (
                <p className="text-sm text-fg">{unmetRequirementLabel(item, definitions)}<span className="block text-xs text-fg-tertiary">Fill this in on the card.</span></p>
              ) : fields.map((field) => (
                <div key={field.id} className="flex flex-col gap-1">
                  <span className="text-xs font-medium text-fg-secondary break-words" id={`entry-resolve-${field.id}`}>{field.name}</span>
                  <CustomFieldValueInput
                    definition={field}
                    value={valueOf(field.id)}
                    onCommit={(v) => {
                      edited.current.add(field.id);
                      setValues((cur) => withCustomFieldValue(cur, field.id, v));
                    }}
                    debounceMs={0}
                    escapePriority={ENTRY_RESOLVE_EDITOR_ESCAPE}
                    disabled={busy}
                    size="md"
                    fullWidthOnPhone
                    // The editor's name is the field's; the hint says what this column needs of it.
                    ariaDescribedBy={`entry-resolve-${field.id}-hint`}
                  />
                  <span id={`entry-resolve-${field.id}-hint`} className="text-xs text-fg-tertiary">{item.operator === "set_complete" ? `${item.field_set_name ?? "Set"} complete` : requirementHint(item, field)}</span>
                </div>
              ))}
            </li>
          ))}
        </ul>
        <HelpLink topic="entry-requirements.refused" variant="text" className="self-start" />
        <p role="alert" className={error ? "text-xs text-danger" : "sr-only"}>{error}</p>
        {/* Phone: full-width stacked buttons, primary first, in DOM order so the
            tab order matches the paint order (no flex-col-reverse). */}
        <div className={isPhone ? "flex flex-col gap-2" : "flex justify-end gap-2"}>
          {isPhone && submitButton}
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="max-sm:min-h-11 text-sm text-fg-secondary hover:text-fg hover:bg-surface-hover px-3 py-1.5 rounded transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis disabled:opacity-40 max-sm:text-base"
          >Cancel</button>
          {!isPhone && submitButton}
        </div>
      </div>
    </ModalWrapper>
  );
}
