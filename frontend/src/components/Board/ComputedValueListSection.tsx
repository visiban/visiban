import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { DndContext, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, arrayMove, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  createComputedValue, deleteComputedValue, reorderComputedValues, updateComputedValue,
  type ComputedValueInput,
} from "../../api/computedValues";
import { removeComputedValue, upsertComputedValue, type ComputedValueDefinitionsState } from "../../hooks/useComputedValueDefinitions";
import { useDragSensors } from "../../hooks/useDragSensors";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { useIsPhoneViewport } from "../../hooks/useIsPhoneViewport";
import { useSortableFieldDrag } from "../../hooks/useSortableFieldDrag";
import type { BoardFull, ComputedValueDefinition, ComputedValuePlacement } from "../../types";
import {
  COMPUTED_VALUE_BAND_VISIBLE, COMPUTED_VALUE_MAX_PER_BOARD, COMPUTED_VALUE_MAX_SUMMARY_PER_BOARD, computedValueMeta,
  formatComputedValue, previewComputedValue, summaryWidgetMeta,
} from "../../utils/computedValues";
import OverflowMenu from "../Layout/OverflowMenu";
import ModalWrapper from "../shared/ModalWrapper";
import ComputedValueForm from "./ComputedValueForm";
import { GripIcon } from "../Layout/shellIcons";

/** Above ModalWrapper (40) and the form's own Escape (40.5): Escape closes the row menu alone. */
const ROW_MENU_ESCAPE_PRIORITY = 45;

const ACTION = "min-h-9 min-w-9 max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 max-sm:min-w-11 [@media(pointer:coarse)]:min-w-11 px-2 text-xs rounded text-fg-secondary hover:text-fg hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis aria-disabled:opacity-40 aria-disabled:cursor-not-allowed";

/** The server's `detail` or first field error, else the fallback. */
function errorText(err: unknown, fallback: string): string {
  const data = (err as { response?: { data?: unknown } })?.response?.data;
  if (data && typeof data === "object") {
    const first = Object.values(data as Record<string, unknown>)[0];
    const text = Array.isArray(first) ? first[0] : first;
    if (typeof text === "string" && text) return text;
  }
  return fallback;
}

/** The words of one placement's list. */
export interface ComputedValueListCopy {
  title: string;
  intro: string;
  memberNote: string;
  loadFailed: string;
  loading: string;
  listHeading: string;
  empty: string;
  removed: (label: string) => string;
  reorderFailed: string;
  /** The save failure when the server sends no reason. */
  saveFailed: string;
  helper: string;
  addButton: string;
  atLimit: (cap: number) => string;
  /** Named in "Someone else removed … while you were editing it." when the label is unknown. */
  fallbackName: string;
}

interface Props {
  board: BoardFull;
  isAdmin: boolean;
  values: ComputedValueDefinitionsState;
  /** Which definitions this list shows, counts, reorders and creates. */
  placement: ComputedValuePlacement;
  copy: ComputedValueListCopy;
  /** Rendered between the member note and the list (the swimlane list's "Open total" row). */
  before?: ReactNode;
  /** Open the Add form on mount (Summary's "Add a widget", #2664). */
  openAdd?: boolean;
  /** Open this definition's Edit form on mount (Summary's "Edit {label}", #2664). */
  openEditId?: number;
  /** Called with a definition's id just before this list deletes it, so its socket echo is not announced again; the function it may return is called if the delete fails. */
  onSelfRemove?: (id: number) => (() => void) | void;
}

/**
 * One placement's ordered definition list with a limit (#1851, #2664): Board settings' Swimlane
 * values and Summary widgets are thin wrappers over it.
 */
export default function ComputedValueListSection({ board, isAdmin, values, placement, copy, before, openAdd = false, openEditId, onSelfRemove }: Props) {
  const { definitions, failed, reload, apply } = values;
  const isPhone = useIsPhoneViewport();
  const sensors = useDragSensors();
  const limitId = useId();
  // Its own heading id: the default ("modal-title") is Board settings' too, which would name this dialog.
  const editorTitleId = useId();
  // null: no form. "new": adding. A number: editing that definition.
  const [editing, setEditing] = useState<number | "new" | null>(() => (!isAdmin ? null : openAdd ? "new" : openEditId ?? null));
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [removed, setRemoved] = useState<{ def: ComputedValueDefinition; index: number } | null>(null);
  // Said in the status line when the value being edited was removed elsewhere.
  const [lostEdit, setLostEdit] = useState<string | null>(null);
  const busy = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  // A selector to focus after the next render (a row, its Edit button, or Add).
  const [focusTarget, setFocusTarget] = useState<string | null>(null);
  useEffect(() => {
    if (!focusTarget) return;
    rootRef.current?.querySelector<HTMLElement>(focusTarget)?.focus();
    setFocusTarget(null);
  }, [focusTarget, definitions]);

  // Only this placement's definitions: the other placement shares the list but neither shows nor counts here (#2664).
  const list = useMemo(() => (definitions ?? []).filter((d) => d.placement === placement), [definitions, placement]);
  const cap = placement === "summary" ? COMPUTED_VALUE_MAX_SUMMARY_PER_BOARD : COMPUTED_VALUE_MAX_PER_BOARD;
  const fields = board.custom_field_definitions ?? [];
  const drag = useSortableFieldDrag(list.map((d) => ({ id: d.id, name: d.label })), "value");
  const atLimit = list.length >= cap;
  const editingDef = typeof editing === "number" ? list.find((d) => d.id === editing) : undefined;
  // Another admin removed the value being edited: there is nothing left to save to.
  const formOpen = isAdmin && (editing === "new" || editingDef !== undefined);
  // The label of the value being edited, kept so its removal elsewhere can be named.
  const editingLabel = useRef<string | null>(null);
  const fallbackName = useRef(copy.fallbackName);
  fallbackName.current = copy.fallbackName;
  if (editingDef) editingLabel.current = editingDef.label;
  const editingGone = typeof editing === "number" && definitions !== null && editingDef === undefined;
  useEffect(() => {
    if (!editingGone) return;
    // The form has already unmounted with the draft. Say why, and put focus on a named control
    // instead of letting it fall to <body>.
    setLostEdit(`Someone else removed ${editingLabel.current ?? fallbackName.current} while you were editing it. Your changes were not saved.`);
    setRemoved(null);
    setEditing(null);
    setFormError(null);
    setFocusTarget("[data-add]");
  }, [editingGone]);

  const closeForm = () => {
    // On a phone, Edit lives in the row menu: focus returns to its trigger.
    setFocusTarget(typeof editing === "number" ? (isPhone ? `[data-testid="value-row-menu-${editing}"]` : `[data-edit="${editing}"]`) : "[data-add]");
    setEditing(null);
    setFormError(null);
  };
  // Escape closes the form before it can close Board settings (ModalWrapper is 40). On a phone the
  // form is its own ModalWrapper, also at 40 and registered after Board settings, so on an equal
  // priority Board settings would win: this handler closes the editor alone on every width.
  useEscapeStack(() => {
    if (!formOpen) return false;
    closeForm();
  }, 40.5);

  const save = async (data: ComputedValueInput) => {
    setSaving(true);
    setFormError(null);
    try {
      const saved = editingDef
        ? await updateComputedValue(board.id, editingDef.id, data)
        : await createComputedValue(board.id, data);
      apply(upsertComputedValue(saved));
      closeForm();
    } catch (err) {
      setFormError(errorText(err, copy.saveFailed));
    } finally {
      setSaving(false);
    }
  };

  /** One list write at a time: a second one would be built on a stale order. */
  const write = async (run: () => Promise<void>, fallback: string) => {
    if (busy.current) return;
    busy.current = true;
    setListError(null);
    try {
      await run();
    } catch (err) {
      setListError(errorText(err, fallback));
      reload();
    } finally {
      busy.current = false;
    }
  };

  const move = (from: number, to: number) => {
    if (to < 0 || to >= list.length || from === to) return;
    void write(async () => {
      // Optimistic: renumber so the band-order sort keeps the new arrangement.
      const next = arrayMove(list, from, to).map((d, position) => ({ ...d, position }));
      apply((prev) => [...next, ...(prev ?? []).filter((d) => d.placement !== placement)]);
      const saved = await reorderComputedValues(board.id, next.map((d) => d.id));
      apply(() => saved);
    }, copy.reorderFailed);
  };

  const remove = (def: ComputedValueDefinition, index: number) => {
    void write(async () => {
      // Before the request, since its socket frame can arrive first; forgotten again if the delete fails.
      const forget = onSelfRemove?.(def.id);
      try {
        await deleteComputedValue(board.id, def.id);
      } catch (err) {
        forget?.();
        throw err;
      }
      const neighbor = list[index + 1] ?? list[index - 1];
      apply(removeComputedValue(def.id));
      setRemoved({ def, index });
      setFocusTarget(neighbor ? `[data-row="${neighbor.id}"]` : "[data-add]");
    }, `Couldn't remove ${def.label}.`);
  };

  const undo = () => {
    if (!removed) return;
    const { def, index } = removed;
    void write(async () => {
      const created = await createComputedValue(board.id, {
        label: def.label,
        aggregate: def.aggregate,
        field: def.field,
        card_scope: def.card_scope,
        scope_label: def.scope_label,
        // A column deleted since would be refused by the server.
        scope_column_ids: def.scope_column_ids.filter((id) => board.columns.some((c) => c.id === id)),
        filter_mode: def.filter_mode,
        // A widget comes back as a widget, grouped as it was; a swimlane value sends what it always did.
        ...(placement === "summary" ? { placement, group_by: def.group_by, group_field: def.group_field } : {}),
      });
      apply(upsertComputedValue(created));
      setRemoved(null);
      const order = list.filter((d) => d.id !== created.id && d.id !== def.id).map((d) => d.id);
      order.splice(index, 0, created.id);
      setFocusTarget(`[data-row="${created.id}"]`);
      try {
        const saved = await reorderComputedValues(board.id, order);
        apply(() => saved);
      } catch (err) {
        // The value is back (the server put it last), so "Couldn't restore" would be untrue: say where
        // it is, and re-read so the list shows the server's order.
        const detail = errorText(err, "");
        setListError(`Restored ${def.label} at the end of the list, but couldn't move it back to its place.${detail ? ` ${detail}` : ""}`);
        reload();
      }
    }, `Couldn't restore ${def.label}.`);
  };

  const lane = board.swimlanes[0];

  const form = formOpen && (
    <ComputedValueForm
      key={editing}
      board={board}
      placement={placement}
      initial={editingDef}
      saving={saving}
      error={formError}
      onSave={save}
      onCancel={closeForm}
      showHeading={!isPhone}
    />
  );

  return (
    <div ref={rootRef} className="flex flex-col gap-3">
      <div>
        <h3 className="text-sm font-semibold text-fg">{copy.title}</h3>
        <p className="text-xs text-fg-muted mt-1 max-w-prose">{copy.intro}</p>
      </div>

      {!isAdmin && (
        <p role="note" className="rounded border border-line bg-sunken px-3 py-2 text-sm text-fg-secondary">
          {copy.memberNote}
        </p>
      )}

      {before}

      {definitions === null ? (
        failed ? (
          <div role="alert" className="flex items-center gap-2 text-sm text-danger">
            {copy.loadFailed}
            <button type="button" onClick={reload} className={ACTION}>Retry</button>
          </div>
        ) : (
          <p role="status" className="text-sm text-fg-muted">{copy.loading}</p>
        )
      ) : (
        <>
          <div className="flex items-baseline justify-between gap-2">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">{copy.listHeading}</h4>
            <span data-testid="computed-value-count" className={`text-xs ${atLimit ? "text-warning-on-tint" : "text-fg-secondary"}`}>
              {list.length} of {cap}{atLimit ? ", at the limit" : ""}
            </span>
          </div>

          {list.length === 0 ? (
            <p className="text-sm text-fg-muted">{copy.empty}</p>
          ) : (
            <DndContext
              sensors={sensors}
              accessibility={drag.accessibility}
              onDragStart={drag.onDragStart}
              onDragCancel={drag.onDragCancel}
              onDragEnd={drag.wrapDragEnd(({ active, over }: DragEndEvent) => {
                if (over) move(list.findIndex((d) => d.id === active.id), list.findIndex((d) => d.id === over.id));
              })}
            >
              <SortableContext items={list.map((d) => d.id)} strategy={verticalListSortingStrategy}>
                <ol className="bg-sunken border border-line rounded-lg divide-y divide-line">
                  {list.map((def, index) => (
                    <ValueRow
                      key={def.id}
                      def={def}
                      index={index}
                      count={list.length}
                      isAdmin={isAdmin}
                      isPhone={isPhone}
                      meta={placement === "summary"
                        ? `${summaryWidgetMeta(def, fields)} · ${def.filter_mode === "follow" ? "follows the board filter" : "whole board"}`
                        : computedValueMeta(def, fields, board.labels, board.columns)}
                      bandOrder={placement === "swimlane"}
                      sample={lane && placement === "swimlane"
                        ? formatComputedValue(
                          previewComputedValue(def, lane.id, board.cards, board.columns, fields).value,
                          def.aggregate,
                          fields.find((f) => f.id === def.field),
                        )
                        : null}
                      sampleLane={lane?.name ?? ""}
                      onMove={(to) => move(index, to)}
                      onEdit={() => { setFormError(null); setLostEdit(null); setEditing(def.id); }}
                      onRemove={() => remove(def, index)}
                    />
                  ))}
                </ol>
              </SortableContext>
            </DndContext>
          )}

          {/* Always mounted so the text is announced when it arrives. */}
          <div className="flex items-center gap-2">
            <p role="status" className="text-sm text-fg-secondary">
              {removed ? copy.removed(removed.def.label) : lostEdit ?? ""}
            </p>
            {removed && isAdmin && <button type="button" onClick={undo} className={ACTION}>Undo</button>}
          </div>
          <p role="alert" className={listError ? "text-xs text-danger" : "sr-only"}>{listError}</p>

          {isAdmin && (
            <>
              {list.length > 1 && (
                <p className="text-xs text-fg-muted">{copy.helper}</p>
              )}
              <div>
                <button
                  type="button"
                  data-add
                  disabled={atLimit}
                  aria-describedby={atLimit ? limitId : undefined}
                  onClick={() => { setFormError(null); setLostEdit(null); setEditing("new"); }}
                  className="min-h-9 px-3 py-1.5 text-sm rounded border border-line text-fg-secondary hover:text-fg hover:bg-surface-hover disabled:opacity-40 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
                >
                  {copy.addButton}
                </button>
                {atLimit && (
                  <p id={limitId} className="text-xs text-fg-muted mt-1">
                    {copy.atLimit(cap)}
                  </p>
                )}
              </div>
            </>
          )}
        </>
      )}

      {isPhone && formOpen ? (
        <ModalWrapper
          open
          onClose={closeForm}
          labelId={editorTitleId}
          title={editingDef ? `Edit ${editingDef.label}` : placement === "summary" ? "Add a Summary widget" : "Add a swimlane value"}
          // Full screen on a phone: the panel covers the backdrop's padding, with no rounded frame.
          panelClassName="max-sm:fixed max-sm:inset-0 max-sm:!max-w-none max-sm:!h-dvh max-sm:!max-h-dvh max-sm:rounded-none max-sm:border-0 overflow-y-auto"
        >
          {form}
        </ModalWrapper>
      ) : form}
    </div>
  );
}

interface RowProps {
  def: ComputedValueDefinition;
  index: number;
  count: number;
  isAdmin: boolean;
  isPhone: boolean;
  meta: string;
  sample: string | null;
  sampleLane: string;
  /** Swimlane values only: the first two show on the band, the rest behind +N. */
  bandOrder: boolean;
  onMove: (to: number) => void;
  onEdit: () => void;
  onRemove: () => void;
}

function ValueRow({ def, index, count, isAdmin, isPhone, meta, sample, sampleLane, bandOrder, onMove, onEdit, onRemove }: RowProps) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition } = useSortable({ id: def.id, disabled: !isAdmin || isPhone });
  const first = index === 0;
  const last = index === count - 1;
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      data-row={def.id}
      tabIndex={-1}
      className="flex flex-wrap items-center gap-2 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
    >
      {isAdmin && !isPhone && (
        <button
          type="button"
          ref={setActivatorNodeRef}
          {...attributes}
          {...listeners}
          aria-label={`Drag to reorder ${def.label}`}
          className="inline-flex items-center justify-center min-h-9 min-w-6 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 cursor-grab text-fg-muted rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
        >
          <GripIcon />
        </button>
      )}
      <span aria-hidden="true" className="w-4 text-xs text-fg-muted tabular-nums">{index + 1}</span>
      <span className="flex-1 min-w-[10rem]">
        <span className="block text-sm text-fg break-words">{def.label}</span>
        <span className="block text-xs text-fg-muted break-words">{meta}</span>
        {/* #3224: what is public, at a glance. Swimlane values only, never a Summary row. */}
        {def.placement === "swimlane" && def.show_on_share_link && (
          <span className="block text-xs font-medium text-fg-secondary break-words">On share link</span>
        )}
      </span>
      {sample !== null && (
        <span className="text-xs text-fg-secondary tabular-nums" title={`Value on ${sampleLane}`}>
          <span className="sr-only">Value on {sampleLane}: </span>{sample}
        </span>
      )}
      {bandOrder && index >= COMPUTED_VALUE_BAND_VISIBLE && <span className="text-xs text-fg-tertiary whitespace-nowrap">behind +N</span>}
      {isAdmin && (
        <span className="flex items-center gap-1">
          {/* aria-disabled, not disabled: focus stays put when a move reaches an end. */}
          <button type="button" aria-disabled={first} aria-label={first ? `Move ${def.label} up (already first)` : `Move ${def.label} up`} onClick={() => onMove(index - 1)} className={ACTION}>
            <span aria-hidden="true">↑</span>
          </button>
          {isPhone ? (
            <OverflowMenu
              triggerAriaLabel={last ? `More for ${def.label}: edit, remove` : `More for ${def.label}: move down, edit, remove`}
              ariaLabel={`More for ${def.label}`}
              triggerTestId={`value-row-menu-${def.id}`}
              triggerClassName={`${ACTION} inline-flex items-center justify-center`}
              escapePriority={ROW_MENU_ESCAPE_PRIORITY}
              items={[
                ...(last ? [] : [{ id: "down", label: "Move down", onSelect: () => onMove(index + 1) }]),
                { id: "edit", label: "Edit", onSelect: onEdit },
                { id: "remove", label: "Remove", onSelect: onRemove },
              ]}
            />
          ) : (
            <>
              <button type="button" aria-disabled={last} aria-label={last ? `Move ${def.label} down (already last)` : `Move ${def.label} down`} onClick={() => onMove(index + 1)} className={ACTION}>
                <span aria-hidden="true">↓</span>
              </button>
              <button type="button" data-edit={def.id} aria-label={`Edit ${def.label}`} onClick={onEdit} className={ACTION}>Edit</button>
              <button type="button" aria-label={`Remove ${def.label}`} onClick={onRemove} className={ACTION}>Remove</button>
            </>
          )}
        </span>
      )}
    </li>
  );
}
