import type { Card, CustomFieldDefinition } from "../types";
import type { CardTrackState, TrackState } from "./stages";
import { isDimensionField, trackStateLabel } from "./stages";
import { ownResolution } from "./choiceResolution";

/**
 * Dimension chips on the card face (#1922): pure derivations, no React.
 *
 * Pinned dimensions (`show_on_card` on a dimension field) render as state
 * chips in the track-chip visual language, capped by the server at
 * `DIMENSION_PIN_CAP`. A dimension needs attention when it is open (an unset
 * or unmapped value counts as open) AND its plan's target date is before
 * today, so a card nobody has planned never reads as needing attention.
 */
export const DIMENSION_PIN_CAP = 3;
/** Most ordinary (not dimension) fields a board pins to the card face, as the server enforces. */
export const FIELD_PIN_CAP = 2;

export function dimensionState(card: Pick<Card, "custom_field_values">, def: CustomFieldDefinition): TrackState {
  return checkStateOf(def, card.custom_field_values.find((v) => v.field_definition === def.id)?.value ?? "");
}

/** The state one value of a check counts as. Unset and unmapped values are open. */
export function checkStateOf(def: Pick<CustomFieldDefinition, "choice_resolutions">, value: string): TrackState {
  const resolution = value ? ownResolution(def.choice_resolutions, value) ?? "open" : "open";
  return resolution === "satisfied" ? "done" : resolution === "not_applicable" ? "not_applicable" : "open";
}

/** Pinned dimensions in field order, minus those already drawn as track chips. The lane's not-applicable mark wins over the card's own value (#3092). */
export function pinnedDimensionStates(
  card: Pick<Card, "custom_field_values">,
  definitions: CustomFieldDefinition[],
  trackStates: Pick<CardTrackState, "id">[] = [],
  laneNotApplicableIds: readonly number[] = [],
): CardTrackState[] {
  const shown = new Set(trackStates.map((t) => t.id));
  return definitions
    .filter((d) => isDimensionField(d) && d.show_on_card && !shown.has(d.id))
    .sort((a, b) => a.position - b.position)
    .slice(0, DIMENSION_PIN_CAP)
    .map((d) => {
      const fromLane = laneNotApplicableIds.includes(d.id);
      const notSet = !fromLane && !card.custom_field_values.some((v) => v.field_definition === d.id && v.value);
      return { id: d.id, name: d.name, state: fromLane ? "not_applicable" as const : dimensionState(card, d), fromLane, ...(notSet ? { notSet } : {}) };
    });
}

/** Names of open dimensions past their plan's target date, in field order. A lane-N/A track never counts (#2617: the lane rule wins). */
export function dimensionsNeedingAttention(
  card: Pick<Card, "custom_field_values" | "dimension_plans">,
  definitions: CustomFieldDefinition[],
  today: string,
  laneNotApplicableIds: readonly number[] = [],
): string[] {
  const plans = card.dimension_plans ?? [];
  if (plans.length === 0) return [];
  return definitions
    .filter((d) => isDimensionField(d) && !laneNotApplicableIds.includes(d.id))
    .sort((a, b) => a.position - b.position)
    .filter((d) => {
      const target = plans.find((p) => p.field_id === d.id)?.target_date;
      return !!target && target < today && dimensionState(card, d) === "open";
    })
    .map((d) => d.name);
}

/** "1 needs attention" / "N need attention"; `""` for zero. */
export function attentionText(count: number): string {
  if (count <= 0) return "";
  return count === 1 ? "1 needs attention" : `${count} need attention`;
}

/** Fill and border per state, shared by track and dimension chips so they never drift. */
export function trackToneClass(state: TrackState, notSet = false): string {
  return state === "done"
    ? "bg-success/20 [.card-aging-body_&]:bg-surface text-success-on-tint border-transparent"
    : state === "open"
      ? `bg-transparent text-fg-secondary border-line-boundary${notSet ? " border-dashed" : ""}`
      : "bg-surface-hover text-fg-secondary border-transparent";
}

/** One row of a check's value picker (#3491), on the card face and in the card sheet alike. */
export interface CheckOption {
  /** `""` clears the value (Not set). */
  value: string;
  label: string;
  state: TrackState;
  notSet?: boolean;
  /** What the choice counts as, when its own text does not already say so. */
  description?: string;
}

/**
 * The values a person can pick for a check: Not set, then the field's choices. A `stored` value that is no
 * longer a choice is offered last, so a picker never shows a value the card does not have.
 */
export function checkOptions(def: Pick<CustomFieldDefinition, "choices" | "choice_resolutions">, stored = ""): CheckOption[] {
  const option = (value: string): CheckOption => {
    const state = checkStateOf(def, value);
    const word = trackStateLabel(state);
    return { value, label: value, state, ...(value.trim().toLowerCase() === word ? {} : { description: `Counts as ${word}` }) };
  };
  const options: CheckOption[] = [
    { value: "", label: "Not set", state: "open", notSet: true, description: "Counts as open" },
    ...def.choices.map((choice) => option(choice)),
  ];
  if (stored && !def.choices.includes(stored)) {
    const state = checkStateOf(def, stored);
    options.push({ value: stored, label: stored, state, description: `No longer a choice. Counts as ${trackStateLabel(state)}.` });
  }
  return options;
}
