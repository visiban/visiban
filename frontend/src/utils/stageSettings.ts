// Stage settings constants and error mapping (#2278), kept out of the panel so it exports only a component.
import type { Column, CustomFieldDefinition, CustomFieldSet, Swimlane } from "../types";
import { appliesInLane, requirementLaneIds } from "./entryRequirements";

export const SUB_COLUMN_MIN = 2;
export const SUB_COLUMN_MAX = 4;
/** The most card fields a board can have (checks included). */
export const CARD_FIELD_CAP = 30;
/** "Create and add" creates a dimension dropdown with these choices (#1921). */
export const NEW_TRACK_CHOICES = ["Done", "Not applicable"] as const;
export const NEW_TRACK_RESOLUTIONS = { Done: "satisfied", "Not applicable": "not_applicable" } as const;

/** A server refusal, by string code first; field messages second (#2278). */
export function stageErrorMessage(err: unknown): string {
  const data = (err as { response?: { status?: number; data?: unknown } })?.response?.data as
    | { code?: string; detail?: string } & Record<string, unknown>
    | undefined;
  const status = (err as { response?: { status?: number } })?.response?.status;
  if (data?.code === "version_conflict") return "Someone changed this column or its cards while you were editing. Close and try again.";
  if (data?.code === "column_not_found") return "This column was deleted.";
  if (status === 403) return "Only board admins can change column settings.";
  if (data && typeof data === "object") {
    // name / choices / field_type come from creating a new track's field first.
    for (const key of ["sub_columns", "tracks", "not_applicable", "name", "choices", "field_type", "non_field_errors", "detail"]) {
      const v = data[key];
      const msg = typeof v === "string" ? v : Array.isArray(v) && typeof v[0] === "string" ? v[0] : null;
      if (msg) return key === "name" ? `Check name: ${msg}` : msg;
    }
    if (status !== undefined && status >= 400 && status < 500) return "The column didn't save. Check the settings and try again.";
  }
  return "The column didn't save. Check your connection and try again.";
}

/** A field whose last stage track a save or column delete removes, with what that re-applies (#2836). */
export interface ReappliedRequirementWarning {
  fieldId: number;
  fieldName: string;
  /** Marked swimlanes where a reapplying requirement is in scope. The server deletes the mark on every marked lane with the last track (#2832); only these lanes gain an enforced requirement. */
  lanes: string[];
  /** Stages whose Block or Hard "is satisfied" requirement on the field then applies in those lanes. */
  stages: string[];
}

/**
 * Which entry requirements start to apply to swimlanes marked "not applicable"
 * when `column` keeps only `keptFieldIds` as tracks, or is deleted (#2836).
 *
 * Mirrors the server (#2832): a field's lane exceptions are deleted with its
 * last stage track, and an exception is what exempts a lane from a
 * `satisfied` requirement on the field. Only Block and Hard requirements are
 * named: a Warn one never stops a card. Computed from the board payload, so a
 * column list or a lane's `not_applicable_field_ids` the client lacks (a
 * public share) simply yields no warning; the server stays the authority.
 */
export function requirementsReappliedByTrackRemoval({ column, columns, swimlanes, keptFieldIds, deleting = false, fieldName, definitions, fieldSets }: {
  column: Column;
  columns: Column[];
  swimlanes: Swimlane[];
  keptFieldIds: ReadonlySet<number>;
  /** The column is being deleted: its own requirements go with it. */
  deleting?: boolean;
  /** The field's live name (a rename reaches the definitions, not the track copy). */
  fieldName?: (fieldId: number) => string | undefined;
  /** With `fieldSets`, resolve a requirement's field-set lane scope; without them every requirement applies in every lane. */
  definitions?: CustomFieldDefinition[];
  fieldSets?: CustomFieldSet[];
}): ReappliedRequirementWarning[] {
  const board = [...columns.map((c) => (c.id === column.id ? column : c))].sort((a, b) => a.position - b.position);
  const out: ReappliedRequirementWarning[] = [];
  for (const track of [...(column.tracks ?? [])].sort((a, b) => a.position - b.position)) {
    if (keptFieldIds.has(track.field_id)) continue;
    if (board.some((c) => c.id !== column.id && (c.tracks ?? []).some((t) => t.field_id === track.field_id))) continue;
    const marked = [...swimlanes]
      .sort((a, b) => a.position - b.position)
      .filter((l) => (l.not_applicable_field_ids ?? []).includes(track.field_id));
    if (marked.length === 0) continue;
    // A requirement applies in a lane only when its field set's scope says so (server `applies_in_lane`).
    const ctx = { customFieldDefinitions: definitions ?? [], customFieldSets: fieldSets ?? [] };
    const reapplyingStages = board
      .filter((c) => !(deleting && c.id === column.id))
      .filter((c) => c.entry_enforcement === "block" || c.entry_enforcement === "hard")
      .map((c) => {
        const reqs = (c.entry_requirements ?? []).filter((r) => r.operator === "satisfied" && r.field_uid === track.field_uid);
        const stageLanes = marked.filter((l) => reqs.some((r) => {
          const laneIds = requirementLaneIds(r, ctx);
          return appliesInLane({ set_scope: laneIds === null ? null : "swimlanes", set_lane_ids: laneIds ?? [], lane_id: l.id });
        }));
        return { name: c.name, lanes: stageLanes };
      })
      .filter((st) => st.lanes.length > 0);
    if (reapplyingStages.length === 0) continue;
    const laneIds = new Set(reapplyingStages.flatMap((st) => st.lanes.map((l) => l.id)));
    const lanes = marked.filter((l) => laneIds.has(l.id)).map((l) => l.name);
    const stages = reapplyingStages.map((st) => st.name);
    out.push({ fieldId: track.field_id, fieldName: fieldName?.(track.field_id) ?? track.name, lanes, stages });
  }
  return out;
}

/** "A", "A and B", "A, B and C". */
function joinNames(names: string[]): string {
  return names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** One sentence per field, for the Stage tab and the column delete confirmation (#2836). */
export function reappliedRequirementLine(w: ReappliedRequirementWarning): string {
  const one = w.lanes.length === 1;
  const marks = one ? `mark on swimlane ${w.lanes[0]} will be` : `marks on swimlanes ${joinNames(w.lanes)} will be`;
  return `No column will show ${w.fieldName}, so its "not applicable" ${marks} removed. `
    + `The entry requirements on ${joinNames(w.stages)} that need ${w.fieldName} done will then apply to cards in ${one ? "that swimlane" : "those swimlanes"}.`;
}
