import type { Card, CustomFieldDefinition } from "../types";
import type { CardTrackState, TrackState } from "./stages";
import { isDimensionField } from "./stages";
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

export function dimensionState(card: Pick<Card, "custom_field_values">, def: CustomFieldDefinition): TrackState {
  const value = card.custom_field_values.find((v) => v.field_definition === def.id)?.value ?? "";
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
    ? "bg-success/20 text-success-on-tint border-transparent"
    : state === "open"
      ? `bg-transparent text-fg-secondary border-line-boundary${notSet ? " border-dashed" : ""}`
      : "bg-surface-hover text-fg-secondary border-transparent";
}
