import { useId, useState } from "react";
import type { ComputedValueInput } from "../../api/computedValues";
import type {
  BoardFull, ComputedValueAggregate, ComputedValueCardScope, ComputedValueDefinition, ComputedValueFilterMode,
  ComputedValueGroupBy, ComputedValuePlacement,
} from "../../types";
import {
  AGGREGATE_LABELS, CARD_SCOPE_LABELS, COMPUTED_VALUE_LABEL_MAX, defaultComputedValueLabel,
  formatComputedValue, previewComputedValue, previewGroups,
} from "../../utils/computedValues";
import ActiveMark from "../Common/ActiveMark";
import { WarningIcon } from "../Common/StatusIcons";
import { segmentPadding } from "../Common/segmentPadding";
import SelectDropdown from "../Common/SelectDropdown";

const FILTER_MODES: { value: ComputedValueFilterMode; label: string; description: string }[] = [
  { value: "follow", label: "Follow the filter (default)", description: "Count only the cards people can see. Bands add “of shown” while a filter is on." },
  { value: "whole_lane", label: "Whole swimlane", description: "Always count every card in the lane. Bands add “whole lane” while a filter is on." },
];

/** Summary widgets (#2664): the API value stays `whole_lane`, but a widget's "lane" is the whole board. */
const SUMMARY_FILTER_MODES: typeof FILTER_MODES = [
  { value: "follow", label: "Follow the filter (default)", description: "Count only the cards people can see. Summary adds “of shown” while a filter is on." },
  { value: "whole_lane", label: "Whole board", description: "Always count every card on the board. Summary adds “whole board” while a filter is on." },
];

const GROUP_BY_LABELS: Record<ComputedValueGroupBy, string> = { column: "Column", swimlane: "Swimlane", field: "Dropdown field" };
const GROUP_FIELD_GONE = "The field this widget grouped by is no longer a dropdown. Choose a dropdown field, or group by column or swimlane.";
/** The server's own string for a field grouping with no field. */
const GROUP_FIELD_MISSING = "Choose a dropdown field to group by.";

const FIELD_GONE = "The field this value counted is no longer a number field. Choose a number field, or None to count every card.";

const CAPTION = "block text-xs font-semibold uppercase tracking-wide text-fg-muted mb-1.5";

interface Props {
  board: BoardFull;
  /** The value being edited; omitted for a new one. */
  initial?: ComputedValueDefinition;
  saving: boolean;
  error: string | null;
  onSave: (data: ComputedValueInput) => void;
  onCancel: () => void;
  /** False inside the phone editor, whose dialog title already names the form. */
  showHeading?: boolean;
  /** Which list the form belongs to: a swimlane value (default) or a Summary widget (#2664). Fixed by the section. */
  placement?: ComputedValuePlacement;
}

/**
 * Add or edit one swimlane value (#1851), with a preview on the board's first swimlane, or one
 * Summary widget (#2664), with a Group by control and a preview of its first groups.
 */
export default function ComputedValueForm({ board, initial, saving, error, onSave, onCancel, showHeading = true, placement = "swimlane" }: Props) {
  const id = useId();
  const isSummary = placement === "summary";
  const dropdownFields = (board.custom_field_definitions ?? []).filter((f) => f.field_type === "dropdown");
  const [groupBy, setGroupBy] = useState<ComputedValueGroupBy>(isSummary ? initial?.group_by ?? "column" : "swimlane");
  const [groupField, setGroupField] = useState<number | null>(initial?.group_field ?? null);
  const numberFields = (board.custom_field_definitions ?? []).filter((f) => f.field_type === "number");
  const [aggregate, setAggregate] = useState<ComputedValueAggregate>(initial?.aggregate ?? (numberFields.length > 0 ? "sum" : "count"));
  const [field, setField] = useState<number | null>(initial ? initial.field : numberFields[0]?.id ?? null);
  const [scope, setScope] = useState<ComputedValueCardScope>(initial?.card_scope ?? "all");
  const [scopeLabel, setScopeLabel] = useState<number | null>(initial?.scope_label ?? null);
  const [columnIds, setColumnIds] = useState<number[]>(() =>
    (initial?.scope_column_ids ?? []).filter((c) => board.columns.some((col) => col.id === c)));
  const [filterMode, setFilterMode] = useState<ComputedValueFilterMode>(initial?.filter_mode ?? "follow");
  // #3224: off for a new value; anyone with the share link sees an opted-in one.
  const [showOnShare, setShowOnShare] = useState<boolean>(initial?.show_on_share_link ?? false);
  // Null: the label follows the calculation and field until the admin types one. Clearing the
  // box keeps it empty ("" saves as the default), so a label can be retyped from scratch.
  const [typedLabel, setTypedLabel] = useState<string | null>(() => {
    if (!initial) return null;
    const name = (board.custom_field_definitions ?? []).find((f) => f.id === initial.field)?.name ?? null;
    return initial.label === defaultComputedValueLabel(initial.aggregate, name) ? null : initial.label;
  });

  const selectedField = numberFields.find((f) => f.id === field) ?? null;
  // The saved field was deleted or is no longer a number field. A Count over it would otherwise save
  // as "count every card" without anyone choosing that, even for a label rename: until the admin
  // picks a field or None, the form says so and refuses to save.
  const fieldGone = field !== null && selectedField === null;
  // #3471: a picked label or column that has since been removed counts as not picked.
  const pickedLabel = board.labels.some((l) => l.id === scopeLabel) ? scopeLabel : null;
  const pickedColumns = columnIds.filter((id) => board.columns.some((c) => c.id === id));
  const defaultLabel = defaultComputedValueLabel(aggregate, selectedField?.name ?? null);
  const label = typedLabel ?? defaultLabel;
  const data: ComputedValueInput = {
    label: typedLabel?.trim() ?? "",
    aggregate,
    field: selectedField?.id ?? null,
    card_scope: scope,
    scope_label: scope === "label" ? pickedLabel : null,
    scope_column_ids: scope === "columns" ? pickedColumns : [],
    filter_mode: filterMode,
  };
  const selectedGroupField = dropdownFields.find((f) => f.id === groupField) ?? null;
  // Edit, where the saved grouping field was deleted or is no longer a dropdown.
  const groupFieldGone = isSummary && initial?.group_by === "field" && groupBy === "field" && groupField === initial.group_field && selectedGroupField === null;
  // Swimlane values only: a Summary widget is never shown on a share link (#3224).
  if (!isSummary) data.show_on_share_link = showOnShare;
  if (isSummary) {
    data.group_by = groupBy;
    data.group_field = groupBy === "field" ? selectedGroupField?.id ?? null : null;
    // Placement is fixed at create: an edit never sends it (the server refuses a change).
    if (!initial) data.placement = "summary";
  }
  const missing =
    aggregate === "count" && fieldGone ? FIELD_GONE
    : aggregate !== "count" && !selectedField ? "Choose a number field."
    : scope === "label" && pickedLabel === null ? "Choose a label."
    : scope === "columns" && pickedColumns.length === 0 ? "Choose at least one column."
    : isSummary && groupBy === "field" && !selectedGroupField ? GROUP_FIELD_MISSING
    : null;

  const lane = isSummary ? undefined : board.swimlanes[0];
  const groups = isSummary && !missing ? previewGroups({ ...data, group_by: groupBy, group_field: data.group_field ?? null }, board) : null;
  const preview = lane && !missing
    ? previewComputedValue(data, lane.id, board.cards, board.columns, board.custom_field_definitions ?? [])
    : null;

  return (
    <form
      aria-label={initial ? `Edit ${initial.label}` : isSummary ? "Add a Summary widget" : "Add a swimlane value"}
      onSubmit={(e) => { e.preventDefault(); if (!missing && !saving) onSave(data); }}
      className="bg-sunken border border-primary-soft rounded-lg p-3 flex flex-col gap-3"
    >
      {showHeading && <h4 className="text-sm font-semibold text-fg">{initial ? `Edit ${initial.label}` : isSummary ? "Add a Summary widget" : "Add a swimlane value"}</h4>}

      <fieldset>
        <legend className={CAPTION}>Calculation</legend>
        <div className="flex flex-wrap gap-1.5">
          {(Object.keys(AGGREGATE_LABELS) as ComputedValueAggregate[]).map((a) => (
            <label
              key={a}
              className={`inline-flex items-center justify-center gap-1 min-h-9 max-sm:min-h-11 rounded-full border text-xs cursor-pointer transition-colors duration-150 focus-within:ring-2 focus-within:ring-primary-emphasis ${segmentPadding(aggregate === a, "px-3")} ${
                aggregate === a ? "border-primary-emphasis bg-primary-emphasis/10 text-fg font-medium" : "border-line-strong text-fg-secondary hover:bg-surface-hover/40"
              }`}
            >
              <input type="radio" name={`${id}-aggregate`} className="sr-only" autoFocus={a === aggregate} checked={aggregate === a} onChange={() => setAggregate(a)} />
              {aggregate === a && <ActiveMark active />}
              {AGGREGATE_LABELS[a]}
            </label>
          ))}
        </div>
      </fieldset>

      <div>
        {/* A Count over a gone field keeps the dropdown, even with no number fields left, so None can be chosen. */}
        {numberFields.length === 0 && !(fieldGone && aggregate === "count") ? <p className={CAPTION}>Number field</p> : <label htmlFor={`${id}-field`} className={CAPTION}>Number field</label>}
        {numberFields.length === 0 && !(fieldGone && aggregate === "count") ? (
          // No empty dropdown: say why there is nothing to pick, and what still works.
          <p data-testid="computed-value-no-number-fields" className="text-sm text-fg-secondary">
            This board has no number fields, so only Count works. Add a number field in Card fields to total,
            average or find the smallest or largest value.
          </p>
        ) : (
          <>
            <SelectDropdown
              id={`${id}-field`}
              size="sm"
              ariaDescribedBy={`${id}-field-hint`}
              // A gone field matches no option, so the placeholder shows rather than a None nobody chose.
              value={selectedField ? String(selectedField.id) : fieldGone ? "gone" : ""}
              placeholder="Choose a number field"
              onChange={(v) => setField(v === "" ? null : Number(v))}
              options={[
                ...(aggregate === "count" ? [{ value: "", label: "None (count cards)" }] : []),
                ...numberFields.map((f) => ({ value: String(f.id), label: f.name })),
              ]}
            />
            <p id={`${id}-field-hint`} className="text-xs text-fg-muted mt-1">
              Only number fields are listed. Cards with no number are left out and counted separately.
            </p>
          </>
        )}
      </div>

      {isSummary && (
        <fieldset>
          <legend className={CAPTION}>Group by</legend>
          <div className="flex flex-wrap gap-1.5">
            {(Object.keys(GROUP_BY_LABELS) as ComputedValueGroupBy[]).map((g) => {
              // No dropdown fields: the choice stays visible and says why it is blocked.
              const blocked = g === "field" && dropdownFields.length === 0;
              return (
                <label
                  key={g}
                  className={`inline-flex items-center justify-center gap-1 min-h-9 max-sm:min-h-11 rounded-full border text-xs transition-colors duration-150 focus-within:ring-2 focus-within:ring-primary-emphasis ${segmentPadding(groupBy === g, "px-3")} ${
                    blocked ? "opacity-40 cursor-not-allowed border-line-strong text-fg-secondary"
                    : groupBy === g ? "cursor-pointer border-primary-emphasis bg-primary-emphasis/10 text-fg font-medium" : "cursor-pointer border-line-strong text-fg-secondary hover:bg-surface-hover/40"
                  }`}
                >
                  <input
                    type="radio"
                    name={`${id}-group`}
                    className="sr-only"
                    checked={groupBy === g}
                    aria-disabled={blocked || undefined}
                    aria-describedby={blocked ? `${id}-no-dropdowns` : undefined}
                    onChange={() => { if (!blocked) setGroupBy(g); }}
                  />
                  {groupBy === g && <ActiveMark active />}
                  {GROUP_BY_LABELS[g]}
                </label>
              );
            })}
          </div>
          {dropdownFields.length === 0 && (
            <p id={`${id}-no-dropdowns`} className="text-xs text-fg-muted mt-1">This board has no dropdown fields. Add one in Card fields to group by its values.</p>
          )}
          {groupBy === "field" && (
            <SelectDropdown
              size="sm"
              className="mt-2"
              ariaLabel="Dropdown field to group by"
              value={selectedGroupField ? String(selectedGroupField.id) : ""}
              placeholder="Choose a dropdown field"
              onChange={(v) => setGroupField(v === "" ? null : Number(v))}
              options={dropdownFields.map((f) => ({ value: String(f.id), label: f.name }))}
            />
          )}
          <p role="alert" className={groupFieldGone ? "text-xs text-warning-on-tint mt-1" : "sr-only"}>{groupFieldGone ? GROUP_FIELD_GONE : null}</p>
        </fieldset>
      )}

      <div>
        <label htmlFor={`${id}-label`} className={CAPTION}>{isSummary ? "Label on Summary" : "Label on the band"}</label>
        <input
          id={`${id}-label`}
          type="text"
          maxLength={COMPUTED_VALUE_LABEL_MAX}
          value={label}
          placeholder={defaultLabel}
          onChange={(e) => setTypedLabel(e.target.value)}
          className="w-full bg-surface border border-line rounded px-3 py-1.5 min-h-9 text-sm text-fg-secondary placeholder-fg-muted focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent"
        />
      </div>

      <div>
        <label htmlFor={`${id}-scope`} className={CAPTION}>Cards included (optional)</label>
        <SelectDropdown
          id={`${id}-scope`}
          size="sm"
          value={scope}
          onChange={setScope}
          options={(Object.keys(CARD_SCOPE_LABELS) as ComputedValueCardScope[]).map((s) => ({ value: s, label: CARD_SCOPE_LABELS[s] }))}
        />
        {scope === "label" && (
          <SelectDropdown
            ariaLabel="Label to include"
            size="sm"
            className="mt-2"
            value={pickedLabel === null ? "" : String(pickedLabel)}
            placeholder={board.labels.length === 0 ? "This board has no labels" : "Choose a label"}
            onChange={(v) => setScopeLabel(Number(v))}
            options={board.labels.map((l) => ({ value: String(l.id), label: l.name }))}
          />
        )}
        {scope === "columns" && (
          <fieldset className="mt-2 min-w-0 flex flex-col gap-1">
            <legend className="sr-only">Columns to include</legend>
            {board.columns.map((c) => (
              <label key={c.id} className="flex items-center gap-2 min-h-9 max-sm:min-h-11 text-sm text-fg-secondary cursor-pointer">
                <input
                  type="checkbox"
                  checked={columnIds.includes(c.id)}
                  onChange={(e) => setColumnIds((prev) => (e.target.checked ? [...prev, c.id] : prev.filter((x) => x !== c.id)))}
                  className="shrink-0 rounded border-line-strong accent-primary focus:ring-2 focus:ring-primary-emphasis"
                />
                <span className="min-w-0 break-words">{c.name}</span>
              </label>
            ))}
          </fieldset>
        )}
      </div>

      <fieldset>
        <legend className={CAPTION}>When someone filters the board</legend>
        <div className="flex flex-col gap-1.5">
          {(isSummary ? SUMMARY_FILTER_MODES : FILTER_MODES).map((m) => (
            <label
              key={m.value}
              className={`block rounded-lg border px-3 py-2 cursor-pointer transition-colors duration-150 focus-within:ring-2 focus-within:ring-primary-emphasis ${
                filterMode === m.value ? "border-primary-emphasis bg-primary-emphasis/10" : "border-line-strong hover:bg-surface-hover/40"
              }`}
            >
              <input type="radio" name={`${id}-filter`} className="sr-only" aria-label={m.label} aria-describedby={`${id}-${m.value}`} checked={filterMode === m.value} onChange={() => setFilterMode(m.value)} />
              <span className="flex items-center gap-1 text-sm text-fg font-medium"><ActiveMark active={filterMode === m.value} />{m.label}</span>
              <span id={`${id}-${m.value}`} className="block text-xs text-fg-tertiary mt-0.5">{m.description}</span>
            </label>
          ))}
        </div>
      </fieldset>

      {!isSummary && (
        <fieldset>
          <legend className={CAPTION}>Public share link</legend>
          <label className="flex items-center gap-2 min-h-9 max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 text-sm text-fg cursor-pointer">
            <input
              type="checkbox"
              checked={showOnShare}
              onChange={(e) => setShowOnShare(e.target.checked)}
              aria-describedby={`${id}-share-warning`}
              className="rounded border-line-strong accent-primary focus:ring-2 focus:ring-primary-emphasis"
            />
            Show on public share links
          </label>
          {/* Always shown, never dismissible (#3224, owner decision 2): only its tone follows the checkbox. */}
          <div
            id={`${id}-share-warning`}
            data-testid="computed-value-share-warning"
            data-checked={showOnShare || undefined}
            className={`mt-1.5 flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${showOnShare ? "border-warning/30 bg-warning/10 text-warning-on-tint" : "border-line bg-sunken text-fg-secondary"}`}
          >
            <WarningIcon className={`mt-0.5 ${showOnShare ? "" : "text-fg-tertiary"}`} />
            <p>
              Anyone with the board&apos;s public share link sees this value and its label, counted over the whole swimlane (only the cards included above), whatever the board filter.
              A minimum, a maximum, or a swimlane with one card shows that card&apos;s exact number.
            </p>
          </div>
        </fieldset>
      )}

      {lane && (
        <p data-testid="computed-value-preview" className="text-xs text-fg-tertiary">
          Preview on {lane.name}:{" "}
          {preview ? (
            <>
              <span>{label.trim() || defaultLabel} </span>
              <span className="text-fg-secondary tabular-nums">{formatComputedValue(preview.value, aggregate, selectedField)}</span>
              {preview.without_number > 0 && ` (${preview.without_number} ${preview.without_number === 1 ? "card has" : "cards have"} no number)`}
            </>
          ) : <span id={`${id}-missing`}>{missing}</span>}
        </p>
      )}

      {isSummary && (
        <p data-testid="computed-value-preview" className="text-xs text-fg-tertiary">
          {missing ? null : board.cards.length === 0 ? "Preview: no cards on this board yet." : groups && (() => {
            const shown = groups.slice(0, 3).map((g) => `${g.name} ${formatComputedValue(g.value, aggregate, selectedField)}`);
            const without = aggregate === "count" ? 0 : groups.reduce((n, g) => n + g.withoutNumber, 0);
            return `Preview: ${shown.join(", ")}${groups.length > 3 ? `, and ${groups.length - 3} more` : ""}${without > 0 ? ` (${without} ${without === 1 ? "card has" : "cards have"} no number)` : ""}`;
          })()}
        </p>
      )}

      <p role="alert" className={error ? "text-xs text-danger" : "sr-only"}>{error}</p>
      {/* The preview already says what is missing; without a lane to preview on, say it here. */}
      {missing && !lane && <p id={`${id}-missing`} className="text-xs text-fg-muted">{missing}</p>}
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={missing !== null || saving}
          aria-describedby={missing ? `${id}-missing` : undefined}
          className="min-h-9 px-3 py-1.5 text-sm font-medium rounded bg-button-primary hover:bg-button-primary-hover text-on-primary disabled:opacity-40 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
        >
          {isSummary ? "Save widget" : "Save value"}
        </button>
        <button type="button" onClick={onCancel} className="min-h-9 px-3 py-1.5 text-sm rounded text-fg-secondary hover:text-fg hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis">
          Cancel
        </button>
      </div>
    </form>
  );
}
