import { useEffect, useRef, useState } from "react";
import { CARD_FIELD_CAP } from "../../utils/stageSettings";
import type { ReactNode } from "react";
import { ChevronDownIcon, PencilIcon, UserIcon } from "../Layout/shellIcons";
import { CUSTOM_FIELD_TYPE_LABEL as TYPE_LABEL } from "../../utils/customFieldValue";
import { useConfirmFocusReturn } from "../../hooks/useConfirmFocusReturn";
import { useConfirmAnnouncement } from "../../hooks/useConfirmAnnouncement";
import { DndContext, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy, useSortable, arrayMove } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { BoardFull, CustomFieldDefinition, CustomFieldType, DimensionResolution } from "../../types";
import { isDimensionField } from "../../utils/stages";
import { DIMENSION_PIN_CAP, FIELD_PIN_CAP } from "../../utils/dimensionChips";
import ModalWrapper from "../shared/ModalWrapper";
import { useDragSensors } from "../../hooks/useDragSensors";
import { useSortableFieldDrag } from "../../hooks/useSortableFieldDrag";
import { Toggle } from "../Common/Toggle";
import HelpLink from "../Common/HelpLink";
import {
  createCustomFieldDefinition,
  updateCustomFieldDefinition,
  listCustomFieldDefinitions,
  getCustomFieldDefinition,
  deleteCustomFieldDefinition,
  reorderCustomFields,
} from "../../api/boards";
import NumberFormatFields from "./NumberFormatFields";
import ThresholdFields from "./ThresholdFields";
import { EMPTY_NUMBER_FORMAT, EMPTY_THRESHOLD_DRAFT, thresholdDraftFrom, thresholdPayload, type ThresholdDraft, choiceColorsPayload, draftChoiceColor, numberFormatDraftFrom, numberFormatPayload, pastedChoicesToAdd, withChoiceColor, withoutChoiceColor, type NumberFormatDraft } from "../../utils/customFieldValue";
import ChoiceColorPicker from "./ChoiceColorPicker";
import SortableChoiceList from "./SortableChoiceList";
import DimensionSettings from "./DimensionSettings";
import ChoiceRenameOffer from "./ChoiceRenameOffer";
import SelectDropdown from "../Common/SelectDropdown";
import { resolveChoiceColor } from "../../constants/choiceColors";
import { typeLockedMessage } from "../../constants/customFields";
import { isImeComposing } from "../../utils/imeComposition";
import { ownResolution } from "../../utils/choiceResolution";
import { choiceRenames } from "../../utils/choiceRenames";
import { mergeRead } from "./mergeRead";
import { InlineConfirm } from "../Page";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { FIELD_SAVE_CONFIRM_ESCAPE_PRIORITY, deleteFieldImpact, saveFieldImpact } from "../../utils/fieldRequirementImpact";

interface Props {
  board: BoardFull;
  isAdmin: boolean;
  onFieldsUpdated: (definitions: CustomFieldDefinition[]) => void;
  /** The viewer's date format, for a fixed-date threshold (#2219). */
  userDateFormat?: string;
}

/** Read-only name of the field set a field belongs to (#2570). */
function FieldSetChip({ name }: { name: string | undefined }) {
  if (!name) return null;
  return <span className="text-xs text-fg-secondary bg-surface-hover rounded px-2 py-0.5 shrink-0 max-w-[10rem] truncate" title={`In field set ${name}`}>{name}</span>;
}

const FIELD_TYPE_OPTIONS: { value: CustomFieldType; label: string; glyph: ReactNode }[] = [
  { value: "text", label: "Text", glyph: "Aa" },
  { value: "number", label: "Number", glyph: "#" },
  { value: "date", label: "Date", glyph: "📅" },
  { value: "dropdown", label: "Dropdown", glyph: <ChevronDownIcon className="w-3.5 h-3.5 inline" /> },
  { value: "checkbox", label: "Checkbox", glyph: "☑" },
  { value: "url", label: "URL", glyph: "↗" },
  { value: "multi_select", label: "Multi-select", glyph: "☰" },
  { value: "person", label: "Person", glyph: <UserIcon /> },
];

const TYPE_GLYPH: Record<CustomFieldType, ReactNode> = {
  text: "Aa",
  number: "#",
  date: "📅",
  dropdown: <ChevronDownIcon className="w-3.5 h-3.5 inline" />,
  checkbox: "☑",
  url: "↗",
  multi_select: "☰",
  person: <UserIcon />,
};

const RESOLUTION_OPTIONS: { value: DimensionResolution; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "satisfied", label: "Done" },
  { value: "not_applicable", label: "Not applicable" },
];

/** Marks a dimension in the list's type cell, in place of "Dropdown", so it adds no width on a phone (#2730). */
function DimensionBadge() {
  return <span className="w-20 shrink-0"><span className="text-xs text-fg-secondary bg-surface-hover rounded px-1.5 py-0.5 whitespace-nowrap">Check</span></span>;
}

/**
 * Why the server would refuse to turn this saved dimension off, or null. Checked in the
 * server's order: a track, then an entry requirement that it be done (#2831). A swimlane
 * exception left without a track does not lock it (#2832).
 */
function dimensionLockReason(board: BoardFull, field: { id: number; uid: string }): string | null {
  const fieldId = field.id;
  const stages = board.columns.filter((c) => c.tracks?.some((t) => t.field_id === fieldId)).map((c) => c.name);
  if (stages.length > 0) {
    return `This check is shown in ${stages.join(", ")}. Remove it there first, in Column settings, then turn this off.`;
  }
  // Without the dimension a "satisfied" condition could never be met, so the server refuses (#2831).
  const required = board.columns
    .filter((c) => c.entry_requirements?.some((r) => r.operator === "satisfied" && r.field_uid === field.uid))
    .map((c) => c.name);
  if (required.length > 0) {
    return `Entry requirements on ${required.join(", ")} need this check to be done. Change them in Rules & limits first, then turn this off.`;
  }
  return null;
}

/** The server's own words for a refused dimension or pin change, or null for any other failure. */
function dimensionRefusal(data: Record<string, unknown> | undefined): string | null {
  for (const key of ["is_dimension", "choices", "choice_resolutions", "choice_renames", "show_on_card", "field_type"]) {
    const raw = data?.[key];
    const text = Array.isArray(raw) ? raw[0] : raw;
    if (typeof text === "string" && (key !== "field_type" || /dimension|check/.test(text))) return text;
  }
  return null;
}

/** Types whose definition carries a `choices` list (#1391: dropdown, multi-select). */
function hasChoices(t: CustomFieldType): boolean {
  return t === "dropdown" || t === "multi_select";
}


const PIN_ERROR = "Couldn't change that pin. The list now shows what is pinned.";
const FIELD_CAP = CARD_FIELD_CAP;
const PIN_CAP = FIELD_PIN_CAP;

interface FormState {
  name: string;
  field_type: CustomFieldType;
  choices: string[];
  help_text: string;
  /** #1391: number-format options; sent only meaningfully when field_type is "number". */
  number_format: NumberFormatDraft;
  /** #1391: per-choice colors keyed by the choice text as typed; sent only for choice types. */
  choice_colors: Record<string, string>;
  /** #1122: threshold marking; sent only for number and date fields. */
  thresholds: ThresholdDraft;
  /** What the user asked for; what Save sends is derived by `effectivePin` (#2730). */
  show_on_card: boolean;
  /** The pin switch was used since Dimension last changed, so an "on" is a request for a swap. */
  pin_chosen: boolean;
  /** #1921 / #2730: whether the dropdown is a dimension. */
  is_dimension: boolean;
  /** Parallel to `choices`: each row's resolution, `null` when it has none (reads as open). */
  choice_states: (DimensionResolution | null)[];
  /** Parallel to `choices`: each row's saved name, `null` for a row added in this session (#3489). */
  choice_origins: (string | null)[];
  /** #3489: the definition this edit started from, so the save can tell what the user changed. Null for a new field. */
  started_from: CustomFieldDefinition | null;
  /** Save also moves cards from a renamed choice's old name to its new one (#3489). */
  update_cards: boolean;
}

function emptyForm(): FormState {
  return { name: "", field_type: "text", choices: [], help_text: "", number_format: EMPTY_NUMBER_FORMAT, choice_colors: {}, thresholds: EMPTY_THRESHOLD_DRAFT, show_on_card: false, pin_chosen: false, is_dimension: false, choice_states: [], choice_origins: [], update_cards: true, started_from: null };
}

function formFromDefinition(d: CustomFieldDefinition): FormState {
  return { name: d.name, field_type: d.field_type, choices: [...d.choices], help_text: d.help_text, number_format: numberFormatDraftFrom(d), choice_colors: { ...(d.choice_colors ?? {}) }, thresholds: thresholdDraftFrom(d), show_on_card: d.show_on_card, pin_chosen: false, is_dimension: isDimensionField(d), choice_states: d.choices.map((c) => ownResolution(d.choice_resolutions, c) ?? null), choice_origins: [...d.choices], update_cards: true, started_from: d };
}

const TYPE_LOCKED_MESSAGE = typeLockedMessage("cards");
const DIMENSION_EDITOR_PIN_REASON = "Save, then use Pin on this field's row";
/** #1922: shown, and tied by aria-describedby, on a dimension's Pin control at the cap. */
const DIMENSION_PIN_CAP_REASON = `Up to ${DIMENSION_PIN_CAP} checks can be pinned to the card. Unpin one to pin another.`;

/**
 * The map sent on save. Each resolution travels with its row (rename, reorder, remove) and is keyed by
 * the trimmed final name here, once, so editing one choice's text never touches a sibling's setting.
 */
function resolutionsPayload(choices: string[], states: (DimensionResolution | null)[]): Record<string, DimensionResolution> {
  const entries: [string, DimensionResolution][] = [];
  choices.forEach((raw, i) => {
    const state = states[i];
    const name = raw.trim();
    if (state != null && name !== "") entries.push([name, state]);
  });
  return Object.fromEntries(entries);
}

function sameEntries(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && a[k] === b[k]);
}

/**
 * Board Settings → Fields tab (#371) — Layout 1: single pane, inline
 * expansion. See the ux-design spec posted on issue #371 for the full
 * rationale; this component implements it directly rather than composing
 * from smaller pieces, since the list/add/edit/reorder states are tightly
 * interdependent (only one row can be in edit mode, drag is disabled while
 * editing, etc.) in a way that doesn't decompose cleanly.
 */
export default function BoardSettingsFieldsTab({ board, isAdmin, userDateFormat = "MM/DD/YYYY", onFieldsUpdated }: Props) {
  const [fields, setFields] = useState<CustomFieldDefinition[]>(
    () => [...board.custom_field_definitions].sort((a, b) => a.position - b.position)
  );

  // Saves of different fields overlap, so a reply edits the latest list, never the one it was sent from (#3524).
  const fieldsRef = useRef(fields);
  fieldsRef.current = fields;

  // Re-sync from the parent's board state when it changes for a reason other
  // than this component's own edits (e.g. another admin editing fields
  // concurrently — board.custom_field_definitions updates via the
  // custom_field.* WS handlers in BoardView while this modal is open). Only
  // while no row is mid-edit, so an incoming update never clobbers
  // in-progress local form state.
  useEffect(() => {
    if (editingId === null) {
      setFields([...board.custom_field_definitions].sort((a, b) => a.position - b.position));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally excludes editingId: this should re-run only when board's data changes, not when the user starts/stops editing
  }, [board.custom_field_definitions]);
  const [editingId, setEditingId] = useState<number | "new" | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm());
  const [formError, setFormError] = useState<string | null>(null);
  const [swapError, setSwapError] = useState<string | null>(null);
  const [pasteListOpen, setPasteListOpen] = useState(false);
  const [pasteListText, setPasteListText] = useState("");
  const [pendingTypeChange, setPendingTypeChange] = useState<CustomFieldType | null>(null);
  const [swapPromptId, setSwapPromptId] = useState<number | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CustomFieldDefinition | null>(null);
  const [deleteInput, setDeleteInput] = useState("");
  const [saving, setSaving] = useState(false);
  /** #3675: Save is asking about the entry requirements this edit touches. */
  const [confirmSave, setConfirmSave] = useState(false);
  /** The confirm replaces the editor's buttons, so Save takes the focus back once they are on screen again. */
  const [focusSave, setFocusSave] = useState(false);
  const saveRef = useRef<HTMLButtonElement>(null);
  // Keeps DndContext's default keyboard reordering; adds touch press-and-hold (#1287).
  const dragSensors = useDragSensors({ keyboard: true, sortable: true });
  const fieldDrag = useSortableFieldDrag(fields);

  // #1922: dimensions (tracks included) pin from their own pool of DIMENSION_PIN_CAP, counted separately by the
  // server (assert_definition_caps), and render as state chips (CardItem), never as pinned value chips.
  const pinnedCount = fields.filter((f) => f.show_on_card && !isDimensionField(f)).length;
  const dimensionPinnedCount = fields.filter((f) => f.show_on_card && isDimensionField(f)).length;

  const commit = (next: CustomFieldDefinition[]) => {
    const sorted = [...next].sort((a, b) => a.position - b.position);
    fieldsRef.current = sorted;
    setFields(sorted);
    onFieldsUpdated(sorted);
  };

  /** The server's whole list, without undoing what other fields saved while it was out; `own` takes the server's row. */
  const readFields = async (...own: number[]) => {
    const asked = fieldsRef.current;
    const busy = new Set(pinSaving.current);
    own.forEach((id) => busy.delete(id));
    const read = await listCustomFieldDefinitions(board.id);
    return mergeRead(read, asked, fieldsRef.current, busy);
  };

  const startAdd = () => {
    setConfirmSave(false);
    setEditingId("new");
    setForm(emptyForm());
    setFormError(null);
    setPendingTypeChange(null);
    setPasteListOpen(false);
    setPasteListText("");
  };

  /** A non-empty value for field *id* on a card already on screen. */
  const valueOnScreen = (id: number) =>
    board.cards.some((c) => c.custom_field_values.some((v) => v.field_definition === id && v.value !== ""));

  const startEdit = (def: CustomFieldDefinition) => {
    setConfirmSave(false);
    setEditingId(def.id);
    setForm(formFromDefinition(def));
    setFormError(null);
    setPendingTypeChange(null);
    setPasteListOpen(false);
    setPasteListText("");
    // `has_values` only refreshes on /full/ or a custom_field.* event, so it
    // stays true after the last value is cleared (a card value write sends
    // neither). With no value on screen to back the lock, re-read the
    // definition (retrieve is annotated) before trusting it. A failed read
    // keeps the lock: the server still refuses a type change it disallows.
    if (def.has_values === true && !valueOnScreen(def.id)) {
      void (async () => {
        try {
          const fresh = await getCustomFieldDefinition(board.id, def.id);
          if (typeof fresh?.has_values !== "boolean") return;
          setFields((prev) => prev.map((f) => (f.id === def.id ? { ...f, has_values: fresh.has_values } : f)));
        } catch {
          // Keep the cached lock.
        }
      })();
    }
  };

  const cancelEdit = () => {
    setConfirmSave(false);
    setEditingId(null);
    setPendingTypeChange(null);
    setPasteListOpen(false);
    setPasteListText("");
  };

  /**
   * Whether the server would refuse a type change for this field (#2202):
   * `has_values` from the definition (archived cards count), or a value on a
   * card already on screen, which covers a value set after the definitions
   * were loaded. The type picker locks up front, as the swimlane tab does.
   */
  const fieldHasValues = (def: CustomFieldDefinition) => def.has_values === true || valueOnScreen(def.id);

  const handleTypeSelect = (nextType: CustomFieldType) => {
    // A field with values has its other types disabled (#2202), so this only
    // runs for a type the server accepts. The "Change type" prompt is kept for
    // a definition whose payload has no `has_values` (a server before 1.3),
    // where the refusal can only be explained after the save. A brand-new
    // field ("new") and a return to the *saved* type never prompt.
    const saved = fields.find((f) => f.id === editingId);
    if (editingId !== "new" && saved?.has_values === undefined && nextType !== form.field_type && nextType !== saved?.field_type) {
      setPendingTypeChange(nextType);
      return;
    }
    // #1122: thresholds never carry across a type change (the server clears them too).
    setForm((f) => ({ ...f, field_type: nextType, thresholds: EMPTY_THRESHOLD_DRAFT }));
  };

  const confirmTypeChange = () => {
    if (pendingTypeChange) setForm((f) => ({ ...f, field_type: pendingTypeChange, thresholds: EMPTY_THRESHOLD_DRAFT }));
    setPendingTypeChange(null);
  };

  const savedDefinition = fields.find((f) => f.id === editingId);
  const savedIsDimension = savedDefinition !== undefined && isDimensionField(savedDefinition);

  /*
   * Turning dimension on or off moves a pinned field to the other pin pool (#1922). The user's pin
   * request is kept in the form and the pin Save sends is derived from it on every render, so
   * unpinning another field while the editor is open gives the pin back (#2730).
   */
  const isDimensionDraft = form.field_type === "dropdown" && form.is_dimension;
  const savedPinned = savedDefinition?.show_on_card === true;
  const poolChangedDraft = savedDefinition !== undefined && isDimensionDraft !== savedIsDimension;
  const poolFull = isDimensionDraft ? dimensionPinnedCount >= DIMENSION_PIN_CAP : pinnedCount >= PIN_CAP;
  const noRoom = poolChangedDraft && poolFull;
  // A dimension cannot be newly pinned from the editor; a saved pin can be kept while its pool has room.
  const dimensionPinHeld = savedPinned && !noRoom;
  const effectivePin = isDimensionDraft
    ? form.show_on_card && dimensionPinHeld
    : form.show_on_card && !(noRoom && !form.pin_chosen);

  const setDimension = (next: boolean) => setForm((f) => ({ ...f, is_dimension: next, pin_chosen: false }));

  let pinNotice: string | null = null;
  if (form.show_on_card && !effectivePin) {
    if (isDimensionDraft) {
      pinNotice = savedPinned
        ? `${DIMENSION_PIN_CAP} of ${DIMENSION_PIN_CAP} checks are already pinned, so saving will unpin this field from the card. To keep it there, unpin another check first.`
        : "Saving will not pin this field: a check is pinned from its row.";
    } else {
      // A plain draft only loses its pin when the plain pool is full; an unpinned field has nothing to unpin.
      const outcome = savedPinned ? "unpin this field from the card" : "not pin this field";
      pinNotice = `${PIN_CAP} of ${PIN_CAP} fields are already pinned, so saving will ${outcome}. Turn Pin to card face on to pick a swap.`;
    }
  }

  const dimensionProps = {
    savedDimension: savedIsDimension,
    onDimensionChange: setDimension,
    dimensionLock: savedIsDimension && savedDefinition ? dimensionLockReason(board, savedDefinition) : null,
    pinChecked: effectivePin,
    pinLocked: isDimensionDraft && !dimensionPinHeld,
    pinNotice,
  };

  // One save of a field's pin at a time: a second click while it is on its way could land first and be undone (#3524).
  const pinSaving = useRef(new Set<number>());
  const handlePin = (def: CustomFieldDefinition) => {
    if (pinSaving.current.has(def.id)) return;
    setSwapError(null);
    if (isDimensionField(def)) {
      if (def.show_on_card) void savePin(def, false);
      else if (dimensionPinnedCount < DIMENSION_PIN_CAP) void savePin(def, true);
      return;
    }
    if (def.show_on_card) {
      void savePin(def, false);
      return;
    }
    if (pinnedCount >= PIN_CAP) {
      setSwapPromptId(def.id);
      return;
    }
    void savePin(def, true);
  };

  const savePin = async (def: CustomFieldDefinition, pinned: boolean) => {
    pinSaving.current.add(def.id);
    fieldsRef.current = fieldsRef.current.map((f) => (f.id === def.id ? { ...f, show_on_card: pinned } : f));
    setFields(fieldsRef.current);
    try {
      const updated = await updateCustomFieldDefinition(board.id, def.id, { show_on_card: pinned });
      commit(fieldsRef.current.map((f) => (f.id === def.id ? updated : f)));
    } catch {
      // The server may have refused on a stale count (#2193): say so and
      // re-sync, keeping the pre-click list only if the re-sync fails too.
      setSwapError(PIN_ERROR);
      try {
        commit(await readFields(def.id));
      } catch {
        commit(fieldsRef.current.map((f) => (f.id === def.id ? { ...f, show_on_card: def.show_on_card } : f)));
      }
    } finally {
      pinSaving.current.delete(def.id);
    }
  };

  // The unpin must commit before the pin is sent: the server checks the cap
  // before taking any lock, so a parallel pin can be refused while the unpin
  // still succeeds (#2193). On any failure we re-sync from the server rather
  // than roll back to a stale snapshot, since the unpin may have landed.
  const swapPin = async (replaceId: number, newId: number) => {
    setSwapPromptId(null);
    setSwapError(null);
    let unpinned: typeof fields[number] | null = null;
    try {
      unpinned = await updateCustomFieldDefinition(board.id, replaceId, { show_on_card: false });
      const pinned = await updateCustomFieldDefinition(board.id, newId, { show_on_card: true });
      commit(fieldsRef.current.map((f) => (f.id === replaceId ? unpinned! : f.id === newId ? pinned : f)));
    } catch {
      setSwapError("Couldn't finish replacing the pinned field. The list now shows what is pinned; try again.");
      try {
        commit(await readFields(replaceId, newId));
      } catch {
        // Re-sync failed too: keep only what the server actually confirmed.
        if (unpinned) {
          const confirmed = unpinned;
          commit(fieldsRef.current.map((f) => (f.id === replaceId ? confirmed : f)));
        }
      }
    }
  };

  const addChoice = () => setForm((f) => ({ ...f, choices: [...f.choices, ""], choice_states: [...f.choice_states, null], choice_origins: [...f.choice_origins, null] }));
  // #1391: the color is keyed by the choice text, so removing or renaming a
  // choice drops its color from the draft ("Renaming a choice resets its color").
  const removeChoice = (i: number) => setForm((f) => ({
    ...f,
    choices: f.choices.filter((_, idx) => idx !== i),
    // The row's resolution goes with it, so it is not carried onto the save payload.
    choice_states: f.choice_states.filter((_, idx) => idx !== i),
    choice_origins: f.choice_origins.filter((_, idx) => idx !== i),
    choice_colors: withoutChoiceColor(f.choice_colors, f.choices[i]),
  }));
  const updateChoice = (i: number, value: string) =>
    setForm((f) => ({
      ...f,
      choices: f.choices.map((c, idx) => (idx === i ? value : c)),
      choice_colors: f.choices[i] === value ? f.choice_colors : withoutChoiceColor(f.choice_colors, f.choices[i]),
    }));
  const moveChoice = (from: number, to: number) =>
    setForm((f) => ({ ...f, choices: arrayMove(f.choices, from, to), choice_states: arrayMove(f.choice_states, from, to), choice_origins: arrayMove(f.choice_origins, from, to) }));

  /**
   * Move whatever is in the "Paste a list" box into the choices and close it,
   * returning the resulting choice list (#2192). Save calls this too: before
   * #2192 text still sitting in the box was ignored on Save, so removing the
   * original choices and saving straight after a paste failed with "needs at
   * least one choice" (or, with choices left, silently dropped the paste).
   */
  const takePastedChoices = (): string[] => {
    if (!pasteListOpen || !pasteListText.trim()) return form.choices;
    const added = pastedChoicesToAdd(pasteListText, form.choices);
    setForm((f) => ({ ...f, choices: [...f.choices, ...added], choice_states: [...f.choice_states, ...added.map(() => null)], choice_origins: [...f.choice_origins, ...added.map(() => null)] }));
    setPasteListText("");
    setPasteListOpen(false);
    return [...form.choices, ...added];
  };
  const applyPastedChoices = () => { takePastedChoices(); };

  /** #3675: what saving this draft with `choices` does to the entry requirements on the field, or null. */
  const requirementImpact = (choices: string[]): string | null => {
    const before = form.started_from;
    if (editingId === "new" || before === null) return null;
    const names = hasChoices(form.field_type) ? choices.map((c) => c.trim()).filter((c) => c !== "") : [];
    // A row that kept its origin was renamed, not removed; a blanked row is dropped by the save.
    const kept = new Set<string>(names);
    form.choice_origins.forEach((origin, i) => { if (origin !== null && choices[i]?.trim()) kept.add(origin); });
    const dropped = before.choices.some((c) => !hasChoices(form.field_type) || !kept.has(c));
    return saveFieldImpact(board.columns, before.uid, before, {
      field_type: form.field_type,
      choices: names,
      is_dimension: isDimensionDraft,
      choice_resolutions: isDimensionDraft ? resolutionsPayload(choices, form.choice_states) : {},
    }, dropped);
  };
  const saveImpact = confirmSave ? requirementImpact(form.choices) : null;
  useEffect(() => {
    // An edit behind the open confirm undid what it asked about, so the next Save starts over.
    if (confirmSave && saveImpact === null) setConfirmSave(false);
  }, [confirmSave, saveImpact]);
  useEffect(() => {
    if (!focusSave) return;
    saveRef.current?.focus();
    setFocusSave(false);
  }, [focusSave]);
  const cancelSaveConfirm = () => { setConfirmSave(false); setFocusSave(true); };
  useEscapeStack(() => {
    if (saveImpact === null) return false;
    if (!saving) cancelSaveConfirm();
  }, FIELD_SAVE_CONFIRM_ESCAPE_PRIORITY);

  const handleSave = async (confirmed = false) => {
    const choices = takePastedChoices();
    const name = form.name.trim();
    if (!name) { setFormError("Name is required."); return; }
    const dupe = fields.some((f) => f.id !== editingId && f.name.trim().toLowerCase() === name.toLowerCase());
    if (dupe) { setFormError("A field with this name already exists."); return; }
    const cleanedChoices = choices.map((c) => c.trim()).filter((c) => c !== "");
    if (form.field_type === "dropdown" && cleanedChoices.length === 0) {
      setFormError("A dropdown field needs at least one choice.");
      return;
    }
    if (form.field_type === "multi_select" && cleanedChoices.length === 0) {
      setFormError("A multi-select field needs at least one choice.");
      return;
    }
    // The server caps choices at 100 and its message would be swallowed by the
    // generic save error; a pasted spreadsheet range can easily exceed it.
    if (hasChoices(form.field_type) && cleanedChoices.length > 100) {
      setFormError(`A ${form.field_type === "multi_select" ? "multi-select" : "dropdown"} field may have at most 100 choices.`);
      return;
    }
    // #1391: an invalid decimals entry is already flagged inline under the
    // Format block; refuse to save rather than send something the server 400s.
    const numberFormat = numberFormatPayload(form.field_type === "number", form.number_format);
    if (!numberFormat) return;
    // #1122: same rule for an invalid Thresholds block.
    const thresholds = thresholdPayload(form.field_type, form.thresholds);
    if (!thresholds) return;

    if (!confirmed && requirementImpact(choices) !== null) { setFormError(null); setConfirmSave(true); return; }

    const isDimension = form.field_type === "dropdown" && form.is_dimension;
    // Rows the save itself pasted have no state yet: absent from the map, so they read as open.
    const dimensionBody = isDimension ? { choice_resolutions: resolutionsPayload(choices, form.choice_states) } : {};

    setSaving(true);
    setFormError(null);
    setSwapError(null);
    try {
      if (editingId === "new") {
        const created = await createCustomFieldDefinition(board.id, {
          name,
          field_type: form.field_type,
          choices: hasChoices(form.field_type) ? cleanedChoices : undefined,
          choice_colors: hasChoices(form.field_type) ? choiceColorsPayload(choices, form.choice_colors) : undefined,
          help_text: form.help_text.trim() || undefined,
          ...numberFormat,
          ...thresholds,
          ...(isDimension ? { is_dimension: true, ...dimensionBody } : {}),
        });
        // Commit the created field first: if the follow-up pin is refused the
        // field still exists server-side, and a second Save would re-create it.
        commit(fieldsRef.current.concat(created));
        // At the cap the pin goes through the swap prompt (the editor's "you'll
        // pick a swap" hint), never a PATCH the server refuses (#2193).
        let swapFor: number | null = null;
        if (effectivePin) {
          if (pinnedCount >= PIN_CAP) swapFor = created.id;
          else {
            try {
              const pinned = await updateCustomFieldDefinition(board.id, created.id, { show_on_card: true });
              commit(fieldsRef.current.map((f) => (f.id === created.id ? pinned : f)));
            } catch {
              setSwapError(PIN_ERROR);
              try {
                commit(await readFields(created.id));
              } catch {
                // Re-sync failed: the created field is already in the list.
              }
            }
          }
        }
        setSwapPromptId(swapFor);
      } else if (editingId !== null) {
        // #2193: the editor's pin toggle used to be read on create only, so
        // saving an existing field could not unpin, re-pin or pin it. Sent only
        // when it changed, so a plain rename never touches the pin.
        const current = fields.find((f) => f.id === editingId);
        const pinChanged = current !== undefined && effectivePin !== current.show_on_card;
        // Turning dimension on or off moves the field to the other pin pool (#2730).
        const poolChanged = current !== undefined && isDimension !== isDimensionField(current);
        const needsSwap = !isDimension && effectivePin && (pinChanged || poolChanged) && pinnedCount >= PIN_CAP;
        // Before a swap, a field that already holds a pin releases it: its new pool has no room yet.
        const pinBody = needsSwap
          ? current?.show_on_card ? { show_on_card: false } : {}
          : pinChanged ? { show_on_card: effectivePin } : {};
        // #3489: sent even when no card held the old name at the count, since one may have taken it since.
        const { renames } = choiceRenames(current?.choices ?? [], choices, form.choice_origins);
        // #1103: the class of service field too, or a renamed class would lose its limits and its cards.
        const renamable = isDimension || (form.field_type === "dropdown" && editingId === board.class_of_service_field);
        const renamesBody = renamable && form.update_cards && renames.length > 0
          ? { choice_renames: Object.fromEntries(renames.map((r) => [r.from, r.to])) }
          : {};
        // #3489: the choice list and its two maps are sent only when this edit changed them. Another tab or admin may
        // have renamed a choice since the editor opened, and sending the old list back would undo that.
        const start = form.started_from?.field_type === form.field_type ? form.started_from : null;
        const sameChoices = start !== null && start.choices.length === cleanedChoices.length
          && start.choices.every((c, i) => c === cleanedChoices[i]);
        const choiceColors = choiceColorsPayload(choices, form.choice_colors);
        const sameColors = start !== null && sameEntries(choiceColors, choiceColorsPayload(start.choices, start.choice_colors ?? {}));
        // Always sent with a rename: without it the server moves the stored settings to the new names itself.
        const sameResolutions = start !== null && !renamesBody.choice_renames
          && sameEntries(dimensionBody.choice_resolutions ?? {}, start.choice_resolutions ?? {});
        const updated = await updateCustomFieldDefinition(board.id, editingId, {
          name,
          field_type: form.field_type,
          choices: hasChoices(form.field_type) && !sameChoices ? cleanedChoices : undefined,
          choice_colors: hasChoices(form.field_type) && !sameColors ? choiceColors : undefined,
          help_text: form.help_text.trim() || undefined,
          ...numberFormat,
          ...thresholds,
          // Sent only when it changed, so a rename never overwrites another admin's toggle.
          ...(poolChanged ? { is_dimension: isDimension } : {}),
          ...(sameResolutions ? {} : dimensionBody),
          ...renamesBody,
          ...pinBody,
        });
        commit(fieldsRef.current.map((f) => (f.id === editingId ? updated : f)));
        setSwapPromptId(needsSwap ? editingId : null);
      }
      cancelEdit();
    } catch (err: unknown) {
      // The type picker locks up front from `has_values` (#2202), but a value
      // can land after the definitions were loaded (another user, another
      // tab), so the server's `field_type` rejection stays the source of
      // truth. Explain it rather than showing the generic failure.
      const data = (err as { response?: { data?: Record<string, unknown> } })?.response?.data;
      if (confirmed) cancelSaveConfirm();
      setFormError(dimensionRefusal(data) ?? (data?.field_type ? TYPE_LOCKED_MESSAGE : "Couldn't save this field. Check the values and try again."));
    } finally {
      setSaving(false);
    }
  };

  // #2204: after a delete the modal's opener (the row ✕, or the editor's Delete field
  // button) is gone, so focus returns to "+ Add field" (list footer or empty state),
  // or to the tab heading when no enabled Add field button is rendered.
  const tabRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLParagraphElement>(null);
  const deleteFocusFallback = () =>
    tabRef.current?.querySelector<HTMLElement>("button[data-add-field]:not([disabled])") ?? headingRef.current;

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    // Deleting from inside the editor: close it on success, or the editor would stay open on a removed field.
    // Focus after the delete: the modal's restoreFocusTo fallback (#2204).
    const wasEditing = editingId === deleteTarget.id;
    const without = fields.filter((f) => f.id !== deleteTarget.id);
    setFields(without);
    try {
      await deleteCustomFieldDefinition(board.id, deleteTarget.id);
      // Close only once the DELETE succeeded, so a failure keeps unsaved edits.
      if (wasEditing) cancelEdit();
      commit(fieldsRef.current.filter((f) => f.id !== deleteTarget.id));
    } catch {
      // Put back only this row: other fields may have saved while the DELETE was out. The parent is told only
      // if one of those saves sent it a list without the row.
      const restored = fieldsRef.current.filter((f) => f.id !== deleteTarget.id).concat(deleteTarget).sort((a, b) => a.position - b.position);
      if (fieldsRef.current === without) setFields(restored);
      else commit(restored);
    } finally {
      setDeleteTarget(null);
      setDeleteInput("");
    }
  };

  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = fields.findIndex((f) => f.id === active.id);
    const newIndex = fields.findIndex((f) => f.id === over.id);
    if (oldIndex === -1 || newIndex === -1) return;
    const asked = fieldsRef.current;
    const busy = new Set(pinSaving.current);
    const reordered = arrayMove(fields, oldIndex, newIndex);
    setFields(reordered);
    try {
      const updated = await reorderCustomFields(board.id, reordered.map((f) => f.id));
      commit(mergeRead(updated, asked, fieldsRef.current, busy));
    } catch {
      // Matches reorderColumns' rollback-to-pre-drag-order semantics — there's
      // no concurrent-add race here (creation happens through this same tab,
      // serially), so a straight rollback is correct rather than a re-fetch.
      setFields([...fieldsRef.current].sort((a, b) => a.position - b.position));
    }
  };

  // #3675: the columns that lose an entry requirement with the field.
  const deleteImpact = deleteTarget ? deleteFieldImpact(board.columns, deleteTarget) : null;
  const setNameOfField = new Map((board.custom_field_sets ?? []).flatMap((s) => s.field_ids.map((id) => [id, s.name] as const)));

  if (!isAdmin) {
    return (
      <div>
        <p className="mb-2"><HelpLink topic="custom-fields" variant="text" /></p>
        <p className="text-sm text-fg-secondary mb-3">Only board admins can add or edit custom fields.</p>
        {fields.length === 0 ? (
          <EmptyState isAdmin={false} />
        ) : (
          <div>
            {fields.map((f) => (
              <div key={f.id} className="flex flex-wrap items-center gap-3 py-2.5 border-b border-line/60 last:border-0">
                <span className="w-5 text-center text-fg-tertiary shrink-0" aria-hidden="true">{TYPE_GLYPH[f.field_type]}</span>
                <span className="flex-1 min-w-[8ch] break-words text-sm text-fg" title={f.name}>{f.name}</span>
                {isDimensionField(f) ? <DimensionBadge /> : <span className="text-xs text-fg-muted capitalize w-20 whitespace-nowrap shrink-0">{TYPE_LABEL[f.field_type]}</span>}
                <FieldSetChip name={setNameOfField.get(f.id)} />
                {f.show_on_card && (
                  <span className="text-xs text-fg-secondary bg-surface-hover rounded px-2 py-0.5 shrink-0">Pinned</span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div ref={tabRef}>
      <p className="mb-2"><HelpLink topic="custom-fields" variant="text" /></p>
      <div className="flex items-center justify-between mb-2">
        <p ref={headingRef} tabIndex={-1} className="text-xs font-semibold uppercase tracking-wide text-fg-muted focus:outline-none">Custom fields</p>
        <span className={`text-xs ${fields.length >= FIELD_CAP - 2 ? "text-warning" : "text-fg-muted"}`}>
          {fields.length} of {FIELD_CAP} · {pinnedCount} of {PIN_CAP} pinned
        </span>
        <p className="text-xs text-fg-secondary">
          {dimensionPinnedCount} of {DIMENSION_PIN_CAP} checks pinned to the card.
          {dimensionPinnedCount >= DIMENSION_PIN_CAP && <span id="dimension-pin-cap-reason"> {DIMENSION_PIN_CAP_REASON}</span>}
        </p>
      </div>

      <p role="alert" className={swapError ? "text-xs text-danger mb-2" : "sr-only"}>{swapError}</p>

      {fields.length === 0 && editingId === null ? (
        <EmptyState isAdmin onAdd={startAdd} />
      ) : (
        <DndContext
          sensors={dragSensors}
          accessibility={fieldDrag.accessibility}
          onDragStart={fieldDrag.onDragStart}
          onDragCancel={fieldDrag.onDragCancel}
          onDragEnd={fieldDrag.wrapDragEnd((e) => void handleDragEnd(e))}
        >
          <SortableContext items={fields.map((f) => f.id)} strategy={verticalListSortingStrategy}>
            {fields.map((def) => (
              <FieldRow
                key={def.id}
                def={def}
                setName={setNameOfField.get(def.id)}
                editing={editingId === def.id}
                dragDisabled={editingId !== null}
                onEdit={() => startEdit(def)}
                onDelete={() => setDeleteTarget(def)}
                onPin={() => handlePin(def)}
                swapPromptOpen={swapPromptId === def.id}
                pinnedFields={fields.filter((f) => f.show_on_card && !isDimensionField(f))}
                dimensionPinnedCount={dimensionPinnedCount}
                onSwap={(replaceId) => void swapPin(replaceId, def.id)}
                onCancelSwap={() => setSwapPromptId(null)}
              >
                {editingId === def.id && (
                  <FieldEditPanel
                    form={form}
                    setForm={setForm}
                    userDateFormat={userDateFormat}
                    onTypeSelect={handleTypeSelect}
                    pendingTypeChange={pendingTypeChange}
                    onConfirmTypeChange={confirmTypeChange}
                    onCancelTypeChange={() => setPendingTypeChange(null)}
                    addChoice={addChoice}
                    removeChoice={removeChoice}
                    updateChoice={updateChoice}
                    moveChoice={moveChoice}
                    pasteListOpen={pasteListOpen}
                    setPasteListOpen={setPasteListOpen}
                    pasteListText={pasteListText}
                    setPasteListText={setPasteListText}
                    applyPastedChoices={applyPastedChoices}
                    pinnedCount={pinnedCount}
                    {...dimensionProps}
                    typeLocked={fieldHasValues(def)}
                    isNew={false}
                    renameOffer={(isDimensionDraft || (form.field_type === "dropdown" && def.id === board.class_of_service_field)) && (
                      <ChoiceRenameOffer
                        boardId={board.id}
                        fieldId={def.id}
                        kind={isDimensionDraft ? "check" : "class"}
                        {...choiceRenames(def.choices, form.choices, form.choice_origins)}
                        checked={form.update_cards}
                        onChange={(next) => setForm((f) => ({ ...f, update_cards: next }))}
                      />
                    )}
                    formError={formError}
                    saving={saving}
                    saveRef={saveRef}
                    saveConfirm={saveImpact !== null && (
                      <InlineConfirm
                        message={`Save ${form.name.trim()}? ${saveImpact}`}
                        actionLabel="Save field"
                        tone="warning"
                        busy={saving}
                        busyLabel="Saving…"
                        onCancel={cancelSaveConfirm}
                        onConfirm={() => void handleSave(true)}
                      />
                    )}
                    onSave={() => void handleSave()}
                    onCancel={cancelEdit}
                    onDelete={() => setDeleteTarget(def)}
                  />
                )}
              </FieldRow>
            ))}
          </SortableContext>
        </DndContext>
      )}

      {editingId === "new" && (
        <div className="bg-sunken border border-primary-soft rounded-lg p-3 my-1">
          <FieldEditPanel
            form={form}
            setForm={setForm}
            userDateFormat={userDateFormat}
            onTypeSelect={handleTypeSelect}
            pendingTypeChange={null}
            onConfirmTypeChange={confirmTypeChange}
            onCancelTypeChange={() => setPendingTypeChange(null)}
            addChoice={addChoice}
            removeChoice={removeChoice}
            updateChoice={updateChoice}
            moveChoice={moveChoice}
            pasteListOpen={pasteListOpen}
            setPasteListOpen={setPasteListOpen}
            pasteListText={pasteListText}
            setPasteListText={setPasteListText}
            applyPastedChoices={applyPastedChoices}
            pinnedCount={pinnedCount}
            {...dimensionProps}
            typeLocked={false}
            isNew
            formError={formError}
            saving={saving}
            onSave={() => void handleSave()}
            onCancel={cancelEdit}
          />
        </div>
      )}

      {fields.length > 0 && editingId === null && (
        <div className="pt-3 flex items-center gap-3">
          {fields.length >= FIELD_CAP ? (
            <button disabled className="text-xs px-3 py-1.5 rounded border border-line-strong bg-surface text-fg-muted disabled:opacity-40 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-primary-emphasis">
              + Add field
            </button>
          ) : (
            <button data-add-field onClick={startAdd} className="text-xs px-3 py-1.5 rounded bg-button-primary hover:bg-button-primary-hover text-on-primary font-medium focus:outline-none focus:ring-2 focus:ring-primary-emphasis">
              + Add field
            </button>
          )}
          {fields.length >= FIELD_CAP - 2 && fields.length < FIELD_CAP && (
            <span className="text-xs text-warning">{FIELD_CAP - fields.length} field{FIELD_CAP - fields.length === 1 ? "" : "s"} left on this board.</span>
          )}
        </div>
      )}
      {fields.length >= FIELD_CAP && editingId === null && (
        <p className="text-xs text-fg-muted mt-2">
          This board has reached its {FIELD_CAP}-field limit. Delete a field to add a new one.
        </p>
      )}

      {deleteTarget && (
        <ModalWrapper open onClose={() => { setDeleteTarget(null); setDeleteInput(""); }} title="Delete field?" maxWidth="max-w-sm" restoreFocusTo={deleteFocusFallback} noPadding
          // A landscape phone is shorter than the dialog: cap the panel, scroll the body, pin the buttons (#3460).
          panelClassName="max-h-[calc(100dvh-2rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))]">
          <div className="px-6 pt-0.5 pb-4 relative min-h-0 overflow-y-auto" data-testid="delete-field-body">
          <p className="text-fg-tertiary text-sm mb-1 break-words">
            <span className="text-fg font-medium">{deleteTarget.name}</span> will be permanently deleted.
          </p>
          <p className="text-danger text-sm mb-1">
            {/* Any dropdown can hold plans hidden since its Dimension switch was turned off (#3488). */}
            {deleteTarget.field_type === "dropdown"
              ? "This removes the field and any values and check plans stored on cards for it."
              : "This removes the field and any values stored on cards for it."}
          </p>
          {deleteImpact && <p id="delete-field-requirements" className="text-danger text-sm mb-1 break-words">{deleteImpact}</p>}
          <p className="text-fg-muted text-sm mb-5">This cannot be undone.</p>
          <div>
            <label htmlFor="delete-field-confirm-input" className="block text-xs text-fg-muted mb-1 break-words">
              Type <span className="text-fg-secondary font-mono">{deleteTarget.name}</span> to confirm deletion.
            </label>
            <input
              id="delete-field-confirm-input"
              aria-describedby={deleteImpact ? "delete-field-requirements" : undefined}
              type="text"
              autoFocus
              value={deleteInput}
              onChange={(e) => setDeleteInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !isImeComposing(e) && deleteInput === deleteTarget.name) { e.preventDefault(); void confirmDelete(); }
              }}
              placeholder={deleteTarget.name}
              className="w-full bg-surface border border-line rounded px-3 py-1.5 text-sm text-fg-secondary focus:outline-none focus:ring-2 focus:ring-danger-emphasis focus:border-transparent placeholder-fg-muted"
            />
          </div>
          </div>
          <div className="flex items-center justify-end gap-3 px-6 pt-1 pb-6">
            <button
              onClick={() => { setDeleteTarget(null); setDeleteInput(""); }}
              className="text-fg-secondary hover:text-fg hover:bg-surface-hover px-3 py-1.5 rounded text-sm focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
            >
              Cancel
            </button>
            <button
              onClick={() => void confirmDelete()}
              disabled={deleteInput !== deleteTarget.name}
              className="bg-danger-bg hover:bg-danger-bg-hover text-on-danger font-medium px-3 py-1.5 rounded text-sm disabled:opacity-40 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-danger-emphasis"
            >
              Delete
            </button>
          </div>
        </ModalWrapper>
      )}
    </div>
  );
}

function EmptyState({ isAdmin, onAdd }: { isAdmin: boolean; onAdd?: () => void }) {
  return (
    <div className="flex flex-col items-center text-center py-8 px-4">
      <svg className="w-6 h-6 text-fg-faint mb-2" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
        <rect x="3" y="5" width="18" height="14" rx="2" />
        <path d="M7 9h10M7 13h6" />
      </svg>
      <p className="text-sm text-fg-tertiary font-medium mb-1">No custom fields yet</p>
      <p className="text-sm text-fg-muted mb-4 max-w-xs">
        {isAdmin
          ? "Add fields to capture info specific to this board — sprint, budget, region, anything."
          : "This board has no custom fields."}
      </p>
      {isAdmin && onAdd && (
        <button data-add-field onClick={onAdd} className="text-sm px-3 py-1.5 rounded bg-button-primary hover:bg-button-primary-hover text-on-primary font-medium focus:outline-none focus:ring-2 focus:ring-primary-emphasis">
          + Add field
        </button>
      )}
    </div>
  );
}

interface FieldRowProps {
  setName?: string;
  def: CustomFieldDefinition;
  editing: boolean;
  dragDisabled: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onPin: () => void;
  swapPromptOpen: boolean;
  pinnedFields: CustomFieldDefinition[];
  /** #1922: pinned dimensions, a separate pool capped at DIMENSION_PIN_CAP. */
  dimensionPinnedCount?: number;
  onSwap: (replaceId: number) => void;
  onCancelSwap: () => void;
  children?: React.ReactNode;
}

function FieldRow({ def, setName, editing, dragDisabled, onEdit, onDelete, onPin, swapPromptOpen, pinnedFields, dimensionPinnedCount = 0, onSwap, onCancelSwap, children }: FieldRowProps) {
  const dimensionAtCap = dimensionPinnedCount >= DIMENSION_PIN_CAP;
  const { setNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({ id: def.id, disabled: dragDisabled });
  const style = { transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.5 : 1 };

  if (editing) {
    return (
      <div ref={setNodeRef} style={style}>
        {children}
      </div>
    );
  }

  return (
    <div ref={setNodeRef} style={style} className="group">
      <div className="flex flex-wrap items-center gap-3 py-2.5 border-b border-line/60 last:border-0">
        {/* A real button (#1739): dnd-kit's KeyboardSensor (Space/Enter to lift, arrows to
            move, Space to drop, Escape to cancel) is the keyboard reorder path, so the
            handle must be a named, ringed tab stop. `attributes` adds the sortable
            role description and the instructions via aria-describedby. */}
        <button
          type="button"
          {...attributes}
          {...listeners}
          className="w-4 inline-flex items-center justify-center [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 text-fg-tertiary hover:text-fg cursor-grab opacity-0 group-hover:opacity-100 focus:opacity-100 [@media(hover:none)]:opacity-100 transition shrink-0 rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          aria-label={`Drag to reorder ${def.name}`}
        >
          <span aria-hidden="true">⋮⋮</span>
        </button>
        <span className="w-5 text-center text-fg-tertiary shrink-0" aria-hidden="true">{TYPE_GLYPH[def.field_type]}</span>
        <span className="flex-1 min-w-[8ch] break-words text-sm text-fg" title={def.name}>{def.name}</span>
        {isDimensionField(def) ? <DimensionBadge /> : <span className="text-xs text-fg-muted capitalize w-20 whitespace-nowrap shrink-0">{TYPE_LABEL[def.field_type]}</span>}
        <FieldSetChip name={setName} />
        {isDimensionField(def) ? (
          <span className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={dimensionAtCap && !def.show_on_card ? undefined : onPin}
              aria-disabled={dimensionAtCap && !def.show_on_card ? true : undefined}
              aria-describedby={dimensionAtCap && !def.show_on_card ? "dimension-pin-cap-reason" : undefined}
              aria-label={def.show_on_card ? `Pinned, unpin ${def.name} from card face` : `Pin ${def.name} to card face`}
              className={`text-xs rounded px-2 py-0.5 max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 whitespace-nowrap focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${
                def.show_on_card
                  ? "text-info-on-tint bg-primary-emphasis/10 border border-primary-emphasis/25 font-medium"
                  : dimensionAtCap ? "text-fg-muted cursor-not-allowed" : "text-fg-muted hover:text-fg-secondary"
              }`}
            >
              {def.show_on_card ? "Pinned" : `Pin (${dimensionPinnedCount} of ${DIMENSION_PIN_CAP})`}
            </button>
          </span>
        ) : (
        <button
          onClick={onPin}
          aria-label={def.show_on_card ? `Pinned, unpin ${def.name} from card face` : `Pin ${def.name} to card face`}
          className={`text-xs rounded px-2 py-0.5 whitespace-nowrap shrink-0 focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${
            def.show_on_card
              ? "text-info-on-tint bg-primary-emphasis/10 border border-primary-emphasis/25 font-medium"
              : "text-fg-muted hover:text-fg-secondary"
          }`}
        >
          {def.show_on_card ? "Pinned" : `Pin (${pinnedFields.length} of ${PIN_CAP})`}
        </button>
        )}
        <span className="flex items-center gap-2 opacity-0 group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100 transition shrink-0">
          <button type="button" onClick={onEdit} className="inline-flex items-center justify-center [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 text-fg-tertiary hover:text-fg focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded" title={`Edit ${def.name}`} aria-label={`Edit ${def.name}`}><PencilIcon className="w-3.5 h-3.5" /></button>
          <button type="button" onClick={onDelete} className="inline-flex items-center justify-center [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 text-xs text-fg-tertiary hover:text-danger focus:outline-none focus:ring-2 focus:ring-danger-emphasis rounded" title={`Delete ${def.name}`} aria-label={`Delete ${def.name}`}>✕</button>
        </span>
      </div>
      {swapPromptOpen && (
        <div className="bg-sunken border border-primary-soft rounded p-2.5 mb-2 text-xs">
          <p className="font-semibold text-fg mb-1">The card face holds {PIN_CAP} fields.</p>
          <p className="text-fg-muted mb-2 break-words">Pin <span className="text-fg-secondary font-medium">{def.name}</span> by replacing one of these:</p>
          <div className="flex flex-col gap-1 mb-2">
            {pinnedFields.map((p) => (
              <button
                key={p.id}
                onClick={() => onSwap(p.id)}
                className="flex items-center justify-between gap-2 px-2 py-1 rounded hover:bg-surface-hover text-left focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
              >
                <span className="flex-1 min-w-[8ch] break-words text-fg-secondary">{p.name}</span>
                <span className="shrink-0 text-info">Replace</span>
              </button>
            ))}
          </div>
          <div className="flex items-center justify-between">
            <p className="text-fg-muted">Unpinned values stay on the card detail view and in the hover peek.</p>
            <button onClick={onCancelSwap} className="text-fg-secondary hover:text-fg hover:bg-surface-hover px-1 shrink-0 ml-2 focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded">Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}

interface FieldEditPanelProps {
  form: FormState;
  setForm: React.Dispatch<React.SetStateAction<FormState>>;
  userDateFormat: string;
  onTypeSelect: (t: CustomFieldType) => void;
  pendingTypeChange: CustomFieldType | null;
  onConfirmTypeChange: () => void;
  onCancelTypeChange: () => void;
  addChoice: () => void;
  removeChoice: (i: number) => void;
  updateChoice: (i: number, v: string) => void;
  moveChoice: (from: number, to: number) => void;
  pasteListOpen: boolean;
  setPasteListOpen: (open: boolean) => void;
  pasteListText: string;
  setPasteListText: (text: string) => void;
  applyPastedChoices: () => void;
  pinnedCount: number;
  /** #2730: the saved field is a dimension. */
  savedDimension: boolean;
  onDimensionChange: (next: boolean) => void;
  dimensionLock: string | null;
  /** The pin Save would send, whether a dimension may not set one here, and why a request is dropped. */
  pinChecked: boolean;
  pinLocked: boolean;
  pinNotice: string | null;
  /** The field has values, so every other type is disabled (#2202). */
  typeLocked: boolean;
  isNew: boolean;
  /** #3489: the offer to update cards that hold a renamed choice; saved dimensions only. */
  renameOffer?: ReactNode;
  formError: string | null;
  saving: boolean;
  /** #3675: the entry requirements confirm; it takes the place of the buttons while it is open. */
  saveConfirm?: ReactNode;
  saveRef?: React.Ref<HTMLButtonElement>;
  onSave: () => void;
  onCancel: () => void;
  /** Present only when editing an existing field (admin-only tab): opens the type-the-name delete confirmation. */
  onDelete?: () => void;
}

function FieldEditPanel({
  form, setForm, userDateFormat, onTypeSelect, pendingTypeChange, onConfirmTypeChange, onCancelTypeChange,
  addChoice, removeChoice, updateChoice, moveChoice,
  pasteListOpen, setPasteListOpen, pasteListText, setPasteListText, applyPastedChoices,
  pinnedCount, typeLocked, isNew, formError, saving, onSave, onCancel, onDelete,
  savedDimension, onDimensionChange, dimensionLock, pinChecked, pinLocked, pinNotice, renameOffer, saveConfirm, saveRef,
}: FieldEditPanelProps) {
  const isDimension = form.field_type === "dropdown" && form.is_dimension;
  // Only a dropdown can be a dimension, so the other types wait until it is off.
  const typeHeldByDimension = isDimension && !typeLocked;
  const pastedCount = pasteListOpen ? pastedChoicesToAdd(pasteListText, form.choices).length : 0;
  const inputClasses = "bg-surface border border-line rounded px-3 py-1.5 text-sm text-fg-secondary focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent placeholder-fg-muted w-full";
  const atPinCap = pinnedCount >= PIN_CAP && !pinChecked && !isDimension;
  // The type button that raised the "Change type" prompt is the trigger focus returns to (#1367).
  const typeTriggerRef = useConfirmFocusReturn(pendingTypeChange);
  useConfirmAnnouncement(
    pendingTypeChange
      ? "If cards already have values for this field, the save will be refused. To use a different type, add a new field of that type, then delete this one. Continue?"
      : null,
  );

  return (
    <div className={isNew ? "" : "bg-sunken border border-primary-soft rounded-lg p-3 my-1"}>
      <p className="text-xs font-semibold uppercase tracking-wide text-fg-muted mb-1.5">Field name</p>
      <input
        type="text"
        autoFocus
        value={form.name}
        onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
        className={`${inputClasses} mb-3`}
        placeholder="e.g. Sprint"
      />

      <p className="text-xs font-semibold uppercase tracking-wide text-fg-muted mb-1.5">Type</p>
      <div className="flex gap-1.5 flex-wrap mb-2" role="group" aria-label="Field type" aria-describedby={typeLocked ? "card-field-type-lock" : typeHeldByDimension ? "card-field-type-dimension" : undefined}>
        {FIELD_TYPE_OPTIONS.map((opt) => {
          const selected = form.field_type === opt.value;
          // Same lock as the swimlane tab (#2202): the server refuses the
          // change for every user, so the click is not offered at all.
          const locked = (typeLocked || typeHeldByDimension) && !selected;
          return (
            <button
              key={opt.value}
              ref={typeTriggerRef(opt.value)}
              disabled={locked}
              onClick={locked ? undefined : () => onTypeSelect(opt.value)}
              className={`border rounded px-2.5 py-1 text-xs flex items-center gap-1.5 focus:outline-none focus:ring-2 focus:ring-primary-emphasis disabled:opacity-40 disabled:cursor-not-allowed ${
                selected ? "border-primary-emphasis text-fg bg-primary/10 font-medium" : "border-line text-fg-secondary hover:border-line-strong"
              }`}
            >
              <span className="font-semibold">{opt.glyph}</span>{opt.label}
            </button>
          );
        })}
      </div>

      {form.field_type === "person" && (
        <p className="text-xs text-fg-muted mb-3 max-w-prose">Pick someone on this board. Naming a person doesn't assign or notify them.</p>
      )}

      {typeLocked && (
        <p id="card-field-type-lock" className="text-xs text-fg-muted mb-3 max-w-prose">
          {TYPE_LOCKED_MESSAGE}
        </p>
      )}

      {form.field_type === "dropdown" && (
        <DimensionSettings
          checked={form.is_dimension}
          onChange={onDimensionChange}
          saved={savedDimension}
          lockReason={dimensionLock}
          fieldName={form.name.trim() || "this field"}
        />
      )}

      {typeHeldByDimension && (
        <p id="card-field-type-dimension" className="text-xs text-fg-muted mb-3 max-w-prose">
          {dimensionLock
            ? "The type stays Dropdown while this field is a check."
            : "Only a dropdown can be a check. Turn off Use as a check to change the type."}
        </p>
      )}

      {form.field_type === "multi_select" && (
        <p className="text-xs text-fg-muted mb-3">People can pick more than one choice.</p>
      )}

      {pendingTypeChange && (
        <div className="mb-3 flex items-center gap-2 text-xs">
          <span className="text-warning">If cards already have values for this field, the save will be refused. To use a different type, add a new field of that type, then delete this one. Continue?</span>
          <button onClick={onConfirmTypeChange} className="text-warning hover:underline focus:outline-none focus:ring-2 focus:ring-warning rounded">Change type</button>
          <button onClick={onCancelTypeChange} className="text-fg-secondary hover:text-fg hover:bg-surface-hover px-1 focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded">Cancel</button>
        </div>
      )}

      <p className="text-xs font-semibold uppercase tracking-wide text-fg-muted mb-1.5">Help text</p>
      <input
        type="text"
        value={form.help_text}
        onChange={(e) => setForm((f) => ({ ...f, help_text: e.target.value }))}
        className={`${inputClasses} mb-3`}
        placeholder="Shown as hint text"
      />

      {form.field_type === "number" && (
        <NumberFormatFields
          draft={form.number_format}
          onChange={(next) => setForm((f) => ({ ...f, number_format: next }))}
        />
      )}

      {(form.field_type === "number" || form.field_type === "date") && (
        <ThresholdFields
          isDate={form.field_type === "date"}
          draft={form.thresholds}
          userDateFormat={userDateFormat}
          shownOn="cards"
          onChange={(next) => setForm((f) => ({ ...f, thresholds: next }))}
        />
      )}

      {hasChoices(form.field_type) && (
        <div className="mb-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-fg-muted mb-1.5">Choices</p>
          <div className="flex flex-col gap-1 mb-1.5">
            <SortableChoiceList
              choices={form.choices}
              onMove={moveChoice}
              renderRow={(choice, i) => {
                const nameInput = (
                  <input
                    type="text"
                    value={choice}
                    onChange={(e) => updateChoice(i, e.target.value)}
                    className={`bg-surface border border-line rounded px-2 py-1 text-xs text-fg-secondary min-w-0 focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${isDimension ? "w-full sm:flex-1" : "flex-1"}`}
                  />
                );
                return (
                <>
                  <ChoiceColorPicker
                    choice={choice}
                    colorKey={draftChoiceColor(form.choice_colors, choice)}
                    onChange={(key) => setForm((f) => ({
                      ...f,
                      choice_colors: withChoiceColor(f.choice_colors, choice, key),
                    }))}
                  />
                  {/* On a phone a dimension's resolution sits under the name, which would otherwise collapse (#2730). */}
                  {isDimension ? (
                    <div className="flex flex-1 min-w-0 flex-col gap-1 sm:flex-row sm:items-center sm:gap-2">
                      {nameInput}
                      <SelectDropdown<DimensionResolution>
                        size="xs"
                        className="w-full sm:w-36 shrink-0 [&>button]:w-full [&>button]:justify-between"
                        ariaLabel={choice.trim() ? `Resolution for ${choice.trim()}` : `Resolution for choice ${i + 1}`}
                        value={form.choice_states[i] ?? "open"}
                        options={RESOLUTION_OPTIONS}
                        onChange={(state) => setForm((f) => ({
                          ...f,
                          choice_states: f.choices.map((_, idx) => (idx === i ? state : f.choice_states[idx] ?? null)),
                        }))}
                      />
                    </div>
                  ) : nameInput}
                  <button type="button" onClick={() => removeChoice(i)} aria-label={choice.trim() ? `Remove choice ${choice.trim()}` : `Remove choice ${i + 1}`} className="text-fg-muted hover:text-danger text-xs shrink-0 focus:outline-none focus:ring-2 focus:ring-danger-emphasis rounded">✕</button>
                </>
                );
              }}
            />
          </div>
          {/* Shown only once a choice actually has a color to lose. */}
          {form.choices.some((c) => resolveChoiceColor(draftChoiceColor(form.choice_colors, c)) !== null) && (
            <p className="text-xs text-fg-muted mb-1.5">Renaming a choice resets its color.</p>
          )}
          {renameOffer}
          <div className="flex items-center gap-3">
            <button onClick={addChoice} className="text-xs text-fg-secondary hover:text-fg hover:bg-surface-hover px-2 py-1 rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis">+ Add choice</button>
            <button onClick={() => { if (pasteListOpen) { applyPastedChoices(); setPasteListOpen(false); setPasteListText(""); } else { setPasteListOpen(true); } }} className="text-xs text-info underline focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded">Paste a list</button>
            {pasteListOpen && <span className="text-xs text-fg-muted">one per line or cell</span>}
          </div>
          {pasteListOpen && (
            <div className="mt-2">
              <textarea
                value={pasteListText}
                onChange={(e) => setPasteListText(e.target.value)}
                placeholder="One choice per line"
                rows={4}
                className="bg-surface border border-line rounded px-2 py-1.5 text-xs text-fg-secondary placeholder-fg-muted w-full focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
              />
              {/* The count is what Add will actually add (#2192): before, it counted
                  raw lines, so a paste of already-listed choices said "Add 3" and
                  added nothing. */}
              {pasteListText.trim() && (pastedCount > 0 ? (
                <button onClick={applyPastedChoices} className="mt-1.5 text-xs text-fg-secondary hover:text-fg hover:bg-surface-hover px-2 py-1 rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis">
                  Add {pastedCount} {pastedCount === 1 ? "choice" : "choices"}
                </button>
              ) : (
                <p className="mt-1.5 text-xs text-fg-muted">Every pasted choice is already in the list.</p>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="flex items-center gap-2 mb-1 pt-2 border-t border-line">
        <Toggle checked={pinChecked} ariaDisabled={pinLocked} onChange={(v) => setForm((f) => ({ ...f, show_on_card: v, pin_chosen: true }))} aria-label="Pin to card face" aria-describedby={pinLocked ? "track-pin-reason-edit" : undefined} />
        <span className="text-xs text-fg-secondary">Pin to card face</span>
        {pinLocked && <span id="track-pin-reason-edit" className="text-xs text-fg-muted ml-1">{DIMENSION_EDITOR_PIN_REASON}</span>}
        {atPinCap && <span className="text-xs text-fg-muted ml-1">2 of 2 pinned — you'll pick a swap.</span>}
      </div>

      <p className="text-xs text-warning" role="status" aria-live="polite" aria-atomic="true">{pinNotice}</p>

      <p className="text-xs min-h-4 mt-2" role="status" aria-live="polite" aria-atomic="true">
        {formError && <span className="text-danger">{formError}</span>}
      </p>

      {saveConfirm || <div className="flex flex-wrap items-center justify-end gap-3 mt-1">
        {/* #2194: Delete lives in the editor too, since the row's ✕ is easy to
            miss. DOM-first so it sits at the far left, apart from Save, and so
            Tab reaches Delete -> Cancel -> Save (Cancel always sits between
            Delete and Save). It never takes default focus (the name input
            autofocuses) and only renders for an existing field. */}
        {onDelete && (
          <button
            type="button"
            onClick={onDelete}
            disabled={saving}
            className="mr-auto bg-danger-bg hover:bg-danger-bg-hover text-on-danger font-medium px-3 py-1.5 rounded text-sm disabled:opacity-40 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-danger-emphasis"
          >
            Delete field
          </button>
        )}
        <button
          onClick={onCancel}
          className="text-fg-secondary hover:text-fg hover:bg-surface-hover px-3 py-1.5 rounded text-sm focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
        >
          Cancel
        </button>
        <button
          ref={saveRef}
          onClick={onSave}
          disabled={saving}
          className="bg-button-primary hover:bg-button-primary-hover text-on-primary font-medium px-3 py-1.5 rounded text-sm disabled:opacity-40 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
        >
          Save field
        </button>
      </div>}
    </div>
  );
}
