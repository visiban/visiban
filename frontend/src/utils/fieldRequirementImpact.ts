/**
 * What a card field's delete or edit does to the entry requirements that use it (#3675).
 *
 * Worked out from the board on screen, so the warning is there with the confirm and has no request
 * to fail. Mirrors `requirement_problem` and `requirements_affected_by_change` in
 * `backend/boards/services/entry_requirements.py`; API callers get the same rows from `?dry_run=true`.
 */
import type { Column, ColumnEntryRequirement, CustomFieldDefinition, CustomFieldSet, EntryRequirementProblem } from "../types";
import { ownResolution } from "./choiceResolution";
import { CUSTOM_FIELD_TYPE_LABEL } from "./customFieldValue";
import { OPERATOR_LABEL, operatorsFor } from "./entryRequirementsEditor";

/** Escape for the field editor's save confirm: above the settings modal (40), below the "Stop using as a check" confirm (40.75). */
export const FIELD_SAVE_CONFIRM_ESCAPE_PRIORITY = 40.64;

/** The parts of a definition that decide whether a condition on it can be met. */
export type FieldShape = Pick<CustomFieldDefinition, "field_type" | "choices" | "is_dimension" | "choice_resolutions">;
type Condition = Pick<ColumnEntryRequirement, "operator" | "operand">;

/** Why no card could be filled in to meet this condition, or null. About the field, never a card's value. */
export function requirementProblem(req: Condition, field: FieldShape): EntryRequirementProblem | null {
  if (!operatorsFor(field).includes(req.operator)) return "field_type";
  if (req.operator === "min_count" && !(field.choices.length >= Number(req.operand ?? NaN))) return "too_few_choices";
  if (req.operator === "satisfied" && !field.choices.some((c) => ["satisfied", "not_applicable"].includes(ownResolution(field.choice_resolutions, c) ?? "open"))) {
    return "no_done_choice";
  }
  return null;
}

/** "Proposal", or "Proposal (off)" when the column keeps its requirements but doesn't check them. */
const columnLabel = (c: Column) => (c.entry_enforcement == null ? `${c.name} (off)` : c.name);

function uses(columns: Column[], match: (r: ColumnEntryRequirement) => boolean) {
  return [...columns].sort((a, b) => a.position - b.position)
    .flatMap((column) => (column.entry_requirements ?? []).filter((r) => match(r)).map((req) => ({ column, req })));
}

const columnNames = (found: { column: Column }[]) => [...new Set(found.map((u) => columnLabel(u.column)))].join(", ");
const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);
const isOff = (u: { column: Column }) => u.column.entry_enforcement == null;

/** What the delete confirm adds when columns require the field, or null. */
export function deleteFieldImpact(columns: Column[], field: Pick<CustomFieldDefinition, "uid">): string | null {
  const found = uses(columns, (r) => r.field_uid === field.uid);
  if (found.length === 0) return null;
  return `This also removes the entry ${plural(found.length, "requirement", "requirements")} that ${plural(found.length, "uses", "use")} it on ${columnNames(found)}.${found.every((u) => isOff(u)) ? "" : " Cards will no longer need it to enter."}`;
}

/** The same for a field set's own "whole set complete" requirements, which go with the set. */
export function deleteSetImpact(columns: Column[], set: Pick<CustomFieldSet, "uid">): string | null {
  const found = uses(columns, (r) => r.field_set_uid === set.uid);
  if (found.length === 0) return null;
  return `This also removes the whole-set entry ${plural(found.length, "requirement", "requirements")} on ${columnNames(found)}.`;
}

/** Ends "No card can meet the entry requirement on …": the reason, in the field's own terms. */
function reason(problem: EntryRequirementProblem, req: Condition, after: FieldShape): string {
  if (problem === "too_few_choices") {
    const left = after.choices.length;
    return `needs at least ${req.operand} choices, and the field will have ${left}`;
  }
  if (problem === "no_done_choice") return "needs this check to be done, and no choice will count as done";
  return `"${OPERATOR_LABEL[req.operator]}" doesn't work with a ${CUSTOM_FIELD_TYPE_LABEL[after.field_type]} field`;
}

/**
 * What Save asks about first, or null when the edit leaves every requirement on the field alone.
 * `droppedChoice` is read from the editor's rows, which know a rename from a remove.
 */
export function saveFieldImpact(
  columns: Column[], uid: string, before: FieldShape, after: FieldShape, droppedChoice: boolean,
): string | null {
  const found = uses(columns, (r) => r.field_uid === uid).map((u) => ({ ...u, problem: requirementProblem(u.req, after) }))
    .filter((u) => droppedChoice || (u.problem !== null && u.problem !== requirementProblem(u.req, before)));
  if (found.length === 0) return null;
  const broken = found.flatMap((u) => (u.problem ? [`${columnLabel(u.column)} (${reason(u.problem, u.req, after)})`] : []));
  const brokenColumns = new Set(found.filter((u) => u.problem).map((u) => u.column.id));
  const others = found.filter((u) => !brokenColumns.has(u.column.id));
  // With checking off on every broken column no card is affected, so say nothing about cards.
  const allOff = found.filter((u) => u.problem).every((u) => isOff(u));
  const noun = plural(broken.length, "requirement", "requirements");
  const fix = `Change ${plural(broken.length, "it", "them")} in Rules & limits.`;
  return [
    broken.length > 0 && (allOff
      ? `The entry ${noun} on ${broken.join("; ")} can no longer be met. ${fix}`
      : `No card can meet the entry ${noun} on ${broken.join("; ")}. ${fix}`),
    others.length > 0 && `Entry requirements on ${columnNames(others)} ${broken.length > 0 ? "also " : ""}use this field and stay as they are.`,
  ].filter(Boolean).join(" ");
}

/** The editor's note under a condition no card can meet, or null. */
export function conditionWarning(req: Condition, field: FieldShape & Pick<CustomFieldDefinition, "name">): string | null {
  // A number still being typed is the editor's own error, not this one.
  if (req.operator === "min_count" && !(Number(req.operand) >= 1)) return null;
  const problem = requirementProblem(req, field);
  if (problem === null) return null;
  const n = field.choices.length;
  if (problem === "too_few_choices") return `${field.name} has only ${n} ${plural(n, "choice", "choices")}, so no card can meet this.`;
  if (problem === "no_done_choice") return `No choice of ${field.name} counts as done, so no card can meet this.`;
  return `This condition doesn't work with a ${CUSTOM_FIELD_TYPE_LABEL[field.field_type]} field, so no card can meet this.`;
}
