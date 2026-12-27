import type { ClassWipLimits, Column, EntryEnforcement, Swimlane } from "../types";
import type { StageRemapEntry } from "../api/boards";
import { classLimitsText } from "./classLimits";
import { stageSubColumns } from "./stages";
import { ENTRY_MODE_LABEL } from "./entryRequirementsEditor";

/**
 * Column settings' read-only Requirements summary (#3115), from the header's entry line: the enforcement mode and
 * where it applies, as the header's sr-only sentence says it. Requirements are edited in Board settings › Rules.
 */
export function entryRequirementsSummary(line: { mode: EntryEnforcement; laneNames: string[] }): string {
  return `${ENTRY_MODE_LABEL[line.mode]}${line.laneNames.length > 0 ? `, in ${line.laneNames.join(", ")}` : ", every swimlane"}`;
}

/** "2 cards and 1 archived card", leaving out a zero part (#3116). */
export function movedCardsPhrase(active: number, archived: number): string {
  const parts: string[] = [];
  if (active > 0 || archived === 0) parts.push(`${active} ${active === 1 ? "card" : "cards"}`);
  if (archived > 0) parts.push(`${archived} archived ${archived === 1 ? "card" : "cards"}`);
  return parts.join(" and ");
}

/**
 * The footer after a configuration save (#3116), from the server's `remapped`: "Saved · 3 cards and 1 archived card
 * moved to Doing". A card's sub-column is its `gates_passed`, clamped as the board places it; a column the save made
 * plain names the column. Several targets are listed in sub-column order. Only cards that changed sub-column count:
 * a reorder re-indexes every card behind it (`moved: false`) without moving any.
 */
export function savedMovesLine(
  remapped: StageRemapEntry[],
  column: Pick<Column, "name" | "sub_columns">,
): string {
  // An older server sends no `moved`; every entry then counts, as before.
  const moved = remapped.filter((r) => r.moved !== false);
  if (moved.length === 0) return "Saved";
  const subs = stageSubColumns(column);
  const groups = new Map<number, { active: number; archived: number }>();
  for (const r of moved) {
    const i = subs.length ? Math.max(0, Math.min(subs.length - 1, r.gates_passed)) : -1;
    const g = groups.get(i) ?? { active: 0, archived: 0 };
    if (r.archived) g.archived += 1; else g.active += 1;
    groups.set(i, g);
  }
  const parts = [...groups.entries()].sort(([a], [b]) => a - b)
    .map(([i, g]) => `${movedCardsPhrase(g.active, g.archived)} moved to ${i < 0 ? column.name : subs[i].name}`);
  return `Saved · ${parts.join("; ")}`;
}

/**
 * The stage's lane exceptions as a configuration save's `base.stage.not_applicable` (#3116): every lane's
 * not-applicable mark on one of the column's tracks, sorted by lane then field as the server compares them.
 */
export function stageExceptionsSeen(
  column: Pick<Column, "tracks">,
  lanes: Pick<Swimlane, "id" | "not_applicable_field_ids">[] | undefined,
): { swimlane_id: number; field_id: number }[] {
  const tracked = new Set((column.tracks ?? []).map((t) => t.field_id));
  return (lanes ?? [])
    .flatMap((l) => (l.not_applicable_field_ids ?? []).filter((f) => tracked.has(f)).map((f) => ({ swimlane_id: l.id, field_id: f })))
    .sort((a, b) => a.swimlane_id - b.swimlane_id || a.field_id - b.field_id);
}

/** A configuration field's label in the 409 message (#3116). */
export const CONFIGURATION_FIELD_LABEL: Record<string, string> = {
  name: "Name",
  color: "Color",
  allow_card_creation: "Allow card creation",
  wip_limit: "WIP limit",
  class_wip_limits: "Class limits",
  weight_limit: "Weight limit",
  never_stale: "Never goes stale",
  staleness_threshold_days: "Stale after (days)",
  is_done: "Count as completed",
  policy: "Guidance or definition of done",
  sub_columns: "Sub-columns",
  last_sub_column_is_work: "Time in the last sub-column",
  tracks: "Checks",
  not_applicable: "Lane exceptions",
};

/** A saved value as the 409 message shows it: "none", "Yes" / "No" ("Work" / "Waiting" for the last sub-column), names for sub-columns and tracks. */
export function configurationValueText(field: string, value: unknown, fieldName: (id: number) => string | undefined = () => undefined): string {
  if (value === null || value === undefined || value === "") return "none";
  if (typeof value === "boolean") {
    // #3493: the control says Waiting / Work, so the message does too.
    if (field === "last_sub_column_is_work") return value ? "Work" : "Waiting";
    return value ? "Yes" : "No";
  }
  if (field === "sub_columns" && Array.isArray(value)) {
    return value.length ? value.map((s) => (s as { name?: string }).name ?? "").join(", ") : "none";
  }
  if (field === "not_applicable" && Array.isArray(value)) {
    return value.length ? `${value.length} ${value.length === 1 ? "exception" : "exceptions"}` : "none";
  }
  if (field === "tracks" && Array.isArray(value)) {
    return value.length ? value.map((v) => (typeof v === "number" ? fieldName(v) ?? `field ${v}` : String(v))).join(", ") : "none";
  }
  if (field === "class_wip_limits") return classLimitsText(value as ClassWipLimits);
  if (field === "policy" && typeof value === "object") {
    const p = value as { entry?: string[]; done?: string[]; mode?: string };
    const n = (k: number, one: string) => `${k} ${one} ${k === 1 ? "criterion" : "criteria"}`;
    const quoted = [...(p.entry ?? []), ...(p.done ?? [])].map((t) => `"${t}"`).join(", ");
    return `${n((p.entry ?? []).length, "entry")}, ${n((p.done ?? []).length, "done")}${quoted ? ` (${quoted})` : ""}${p.mode === "confirm" ? ", mover confirms" : ""}`;
  }
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}
