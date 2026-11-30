import type { Card, CustomFieldDefinition, Swimlane } from "../types";
import { ownResolution } from "./choiceResolution";

/**
 * Dimension filters (#2653): a dimension field's Resolution, Unassigned and
 * Stale filters, carried on its `choice` filter entry as `resolutions`,
 * `unassigned` and `stale`. Pure derivations, no React.
 *
 * Unlike the track-state filter (#2367) and the card-face chips, which count an
 * unset dimension as open, the Resolution filter keeps "not set" apart: the
 * matrix asks "where is nobody started" as a separate question from "what is
 * still open".
 */
export type DimensionFilterResolution = "open" | "not_set" | "done" | "not_applicable";

/** Mirrored in `SavedFilterSerializer._CF_DIMENSION_RESOLUTIONS` (pinned by filter_state_keys.json). */
export const DIMENSION_FILTER_RESOLUTIONS: readonly DimensionFilterResolution[] = ["open", "not_set", "done", "not_applicable"];

/** Resolution checkbox labels, in display order. UI copy says "Done" where the API enum says `satisfied`. */
export const DIMENSION_RESOLUTION_OPTIONS: { value: DimensionFilterResolution; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "not_set", label: "Not set" },
  { value: "done", label: "Done" },
  { value: "not_applicable", label: "Not applicable" },
];

/** The dimension keys of a choice filter entry. */
export interface DimensionFilterKeys {
  resolutions?: DimensionFilterResolution[];
  unassigned?: boolean;
  stale?: boolean;
}

/** What the dimension keys need from the board. Absent means no dimension key can resolve a card. */
export interface DimensionFilterContext {
  definitions: Pick<CustomFieldDefinition, "id" | "choice_resolutions">[];
  swimlanes: Pick<Swimlane, "id" | "not_applicable_field_ids">[];
  /** The board's `staleness_threshold_days`. */
  stalenessThresholdDays: number;
  /** Epoch ms "now"; tests pin it. */
  now: number;
}

export function isDimensionResolution(v: unknown): v is DimensionFilterResolution {
  return typeof v === "string" && (DIMENSION_FILTER_RESOLUTIONS as readonly string[]).includes(v);
}

/** Whether any dimension key on an entry filters anything. */
export function isDimensionFilterActive(v: DimensionFilterKeys): boolean {
  return (v.resolutions?.length ?? 0) > 0 || v.unassigned === true || v.stale === true;
}

/**
 * Same per-key check as the serializer, for a stored or saved entry the client
 * loads (localStorage, a saved filter): absent keys are valid (a pre-1.3 entry),
 * a malformed one drops the entry.
 */
export function isValidDimensionFilterKeys(obj: Record<string, unknown>): boolean {
  if (obj.resolutions !== undefined && !(Array.isArray(obj.resolutions) && obj.resolutions.every(isDimensionResolution))) return false;
  if (obj.unassigned !== undefined && typeof obj.unassigned !== "boolean") return false;
  if (obj.stale !== undefined && typeof obj.stale !== "boolean") return false;
  return true;
}

/**
 * A card's resolution on one dimension. The lane exception comes first: a
 * swimlane marked not applicable for the field makes every card in it not
 * applicable, whatever the card holds. A value whose choice has no mapped
 * resolution (or a choice since removed) counts as open, like the track chips.
 */
export function dimensionFilterResolution(
  card: Pick<Card, "custom_field_values" | "swimlane">,
  fieldId: number,
  ctx: Pick<DimensionFilterContext, "definitions" | "swimlanes">,
): DimensionFilterResolution {
  const lane = ctx.swimlanes.find((s) => s.id === card.swimlane);
  if (lane?.not_applicable_field_ids?.includes(fieldId)) return "not_applicable";
  const value = card.custom_field_values.find((v) => v.field_definition === fieldId)?.value ?? "";
  if (value === "") return "not_set";
  const mapped = ownResolution(ctx.definitions.find((d) => d.id === fieldId)?.choice_resolutions, value);
  return mapped === "satisfied" ? "done" : mapped === "not_applicable" ? "not_applicable" : "open";
}

const DAY_MS = 86_400_000;

/**
 * Whether a dimension has been unchanged for the board's threshold or more.
 * A dimension with a value ages from its `changed_at` (#2651). An unknown
 * `changed_at` means the value is older than the card's column visit, so the
 * visit start is a safe lower bound; a cleared dimension ("not set") ages from
 * the visit start too. With neither time there is no evidence of age, so the
 * card is not stale.
 */
export function isDimensionStale(
  card: Pick<Card, "dimension_states" | "column_entered_at">,
  fieldId: number,
  stalenessThresholdDays: number,
  now: number,
): boolean {
  const changed = card.dimension_states?.find((s) => s.field_id === fieldId)?.changed_at ?? card.column_entered_at ?? null;
  if (!changed) return false;
  const at = Date.parse(changed);
  if (!Number.isFinite(at)) return false;
  return now - at >= stalenessThresholdDays * DAY_MS;
}

/**
 * Whether a card passes a choice entry that carries dimension keys. The
 * Resolution checkboxes and the exact choices (`exactMatch`, computed by the
 * caller) are OR-ed, since both answer "which states"; Unassigned and Stale
 * are AND-ed on top and narrow that set. Unassigned and Stale each mean "open or not set, and …", so
 * a done or not-applicable dimension never matches them. `ctx` absent: an
 * active dimension key matches nothing (#1075, deny on absent input).
 */
export function matchesDimensionFilter(
  card: Pick<Card, "custom_field_values" | "swimlane" | "dimension_plans" | "dimension_states" | "column_entered_at">,
  fieldId: number,
  v: DimensionFilterKeys & { values: string[] },
  exactMatch: boolean,
  ctx: DimensionFilterContext | undefined,
): boolean {
  if (!ctx) return false;
  const resolution = dimensionFilterResolution(card, fieldId, ctx);
  const resolutions = v.resolutions ?? [];
  if ((v.values.length > 0 || resolutions.length > 0) && !exactMatch && !resolutions.includes(resolution)) return false;
  const pending = resolution === "open" || resolution === "not_set";
  if (v.unassigned === true) {
    const owner = card.dimension_plans?.find((p) => p.field_id === fieldId)?.owner ?? null;
    if (!pending || owner !== null) return false;
  }
  if (v.stale === true && !(pending && isDimensionStale(card, fieldId, ctx.stalenessThresholdDays, ctx.now))) return false;
  return true;
}

/**
 * Chip and row text parts for a choice entry: the states (Resolution words in
 * display order, then exact choices), then "unassigned", then "stale". Each
 * part is its own chip so each can be dismissed alone.
 */
export function dimensionFilterParts(
  v: DimensionFilterKeys & { values: string[] },
): { states: string[]; unassigned: boolean; stale: boolean } {
  const picked = v.resolutions ?? [];
  const words = DIMENSION_RESOLUTION_OPTIONS.filter((o) => picked.includes(o.value)).map((o) => o.label.toLowerCase());
  return { states: [...words, ...v.values], unassigned: v.unassigned === true, stale: v.stale === true };
}

/** One-line summary: "open, not set · unassigned · stale". */
export function dimensionFilterSummary(v: DimensionFilterKeys & { values: string[] }): string {
  const p = dimensionFilterParts(v);
  return [p.states.join(", "), p.unassigned ? "unassigned" : "", p.stale ? "stale" : ""].filter(Boolean).join(" · ");
}
