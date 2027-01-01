import type { Column, CustomFieldDefinition, DimensionMatrixCell, DimensionMatrixCounts, DimensionMatrixGroup, DimensionMatrixResolution, DimensionMatrixRow } from "../types";
import { entryMode } from "./entryRequirements";

/**
 * The dimension matrix (#1924): the pure rules behind `DimensionMatrixView`, kept out of the component so they stay
 * fast-refresh clean and unit-testable. Every count, sort and page comes from `GET /boards/{id}/dimension-matrix/`
 * (#2652); nothing here re-derives a resolution or re-sorts rows (Rule 19, #449). Wording follows #2617: "done" is
 * the only resolution word, "Unassigned" the only empty-owner word.
 */

export type MatrixGroup = "none" | "column" | "lane";

export type MatrixSort =
  | { kind: "board" }
  | { kind: "attention" }
  | { kind: "sitting" }
  | { kind: "dim"; fieldId: number; by: "age" | "state" };

export interface MatrixQuery {
  /** Shown dimension columns, in order. Absent means every dimension field. */
  dims?: number[];
  sort: MatrixSort;
  group: MatrixGroup;
  /** Resolution segments per dimension field: the header count buttons. */
  seg: Record<number, DimensionMatrixResolution[]>;
  /** #2746: dimension field ids whose Unassigned / Stale shared filter is on (the Filter panel's #2653 keys). */
  unassigned?: number[];
  stale?: number[];
  /** #2746: only cards with a shown dimension open or not set. */
  outstanding?: boolean;
  search?: string;
  /** Member ids; the Filter panel stores Unassigned as -1, which goes out as `none` (the endpoint's spelling). */
  assignees?: number[];
  labels?: number[];
  /** #3075: how `labels` match; the endpoint's default is "any", so the Filter panel's default (all) is sent. */
  labelMatch?: "any" | "all";
  priorities?: string[];
  /** #3075: the Filter panel's Due date preset and Custom range (YYYY-MM-DD bounds). */
  due?: "overdue" | "today" | "this_week" | "none" | null;
  dueFrom?: string;
  dueTo?: string;
  blocked?: boolean;
  planned?: "hide" | "only";
  /** #3075: the Filter panel's Match filters with (#1309); "and" is the endpoint default and is not sent. */
  join?: "and" | "or";
  /** #3075: the lanes the lane filter keeps; an empty list means it hides every lane. */
  lanes?: number[];
}

/** The server pages 50 rows; "Show 50 more" reads the next cursor (#1924 "Large boards"). */
export const MATRIX_PAGE_SIZE = 50;

export const BOARD_ORDER: MatrixSort = { kind: "board" };

/** The header's count buttons, in display order, with the counts key each reads. */
export const COUNT_SEGMENTS: { res: DimensionMatrixResolution; key: keyof DimensionMatrixCounts; word: string }[] = [
  { res: "open", key: "open", word: "open" },
  { res: "done", key: "done", word: "done" },
  { res: "not_applicable", key: "na", word: "n/a" },
  { res: "not_set", key: "unset", word: "not set" },
];

export const RESOLUTION_WORD: Record<DimensionMatrixResolution, string> = {
  open: "open",
  done: "done",
  not_applicable: "not applicable",
  not_set: "not set",
};

export function sortParam(sort: MatrixSort): string | null {
  if (sort.kind === "board") return null;
  if (sort.kind === "dim") return `${sort.fieldId}:${sort.by}`;
  return sort.kind;
}

/** The endpoint's query string. `seg` repeats once per field, so this builds the params by hand (axios would write `seg[]`). */
export function matrixQueryParams(q: MatrixQuery, cursor?: string | null, pageSize = MATRIX_PAGE_SIZE): URLSearchParams {
  const p = new URLSearchParams();
  if (q.dims) p.set("dims", q.dims.join(","));
  const sort = sortParam(q.sort);
  if (sort) p.set("sort", sort);
  p.set("group", q.group);
  for (const [fid, res] of Object.entries(q.seg)) {
    if (res.length) p.append("seg", `${fid}:${res.join(",")}`);
  }
  if (q.unassigned?.length) p.set("unassigned", q.unassigned.join(","));
  if (q.stale?.length) p.set("stale", q.stale.join(","));
  if (q.outstanding) p.set("outstanding", "true");
  if (q.search?.trim()) p.set("search", q.search.trim());
  if (q.assignees?.length) p.set("assignee", q.assignees.map((n) => (n < 0 ? "none" : String(n))).join(","));
  if (q.labels?.length) p.set("label", q.labels.join(","));
  if (q.labels?.length && q.labelMatch === "all") p.set("label_match", "all");
  if (q.priorities?.length) p.set("priority", q.priorities.join(","));
  if (q.due) p.set("due", q.due);
  if (q.dueFrom) p.set("due_from", q.dueFrom);
  if (q.dueTo) p.set("due_to", q.dueTo);
  if (q.blocked) p.set("blocked", "true");
  if (q.planned) p.set("planned", q.planned);
  if (q.join === "or") p.set("join", "or");
  // Lane ids are positive, so 0 matches no lane: the lane filter hid them all.
  if (q.lanes) p.set("lane", q.lanes.length ? q.lanes.join(",") : "0");
  if (cursor) p.set("cursor", cursor);
  p.set("page_size", String(pageSize));
  return p;
}

/** The header sort button: Oldest in state, then State, then off. One dimension sorts at a time. */
export function cycleDimSort(sort: MatrixSort, fieldId: number): MatrixSort {
  if (sort.kind === "dim" && sort.fieldId === fieldId) {
    return sort.by === "age" ? { kind: "dim", fieldId, by: "state" } : BOARD_ORDER;
  }
  return { kind: "dim", fieldId, by: "age" };
}

/** A count button: adds that resolution to the field's segment, or removes it when it is already there. */
export function toggleSeg(
  seg: Record<number, DimensionMatrixResolution[]>,
  fieldId: number,
  res: DimensionMatrixResolution,
): Record<number, DimensionMatrixResolution[]> {
  const cur = seg[fieldId] ?? [];
  const next = cur.includes(res) ? cur.filter((r) => r !== res) : [...cur, res];
  const out = { ...seg };
  if (next.length) out[fieldId] = next;
  else delete out[fieldId];
  return out;
}

const DAY_MS = 86_400_000;

/** Whole days in the cell's state: since its last change, or since column entry when not set. Null when unknown. */
export function cellAgeDays(cell: DimensionMatrixCell, row: Pick<DimensionMatrixRow, "column_entered_at">, now: number): number | null {
  const since = cell.resolution === "not_set" ? cell.changed_at ?? row.column_entered_at : cell.changed_at;
  if (!since) return null;
  const t = Date.parse(since);
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.floor((now - t) / DAY_MS));
}

/** "Today", "3 d", or "Age unknown" when the server has no change time. */
export function ageText(days: number | null): string {
  if (days == null) return "Age unknown";
  return days === 0 ? "Today" : `${days} d`;
}

/** Open or not set and unchanged for the board's threshold or more. Done and not applicable never go stale. */
export function isCellStale(cell: DimensionMatrixCell, days: number | null, threshold: number): boolean {
  if (cell.resolution !== "open" && cell.resolution !== "not_set") return false;
  return days != null && days >= threshold;
}

/** The lock: the next column's entry requirements include this dimension, and the cell does not meet them. */
export function cellLocks(cell: DimensionMatrixCell): boolean {
  return cell.blocks_column_id != null && (cell.resolution === "open" || cell.resolution === "not_set");
}

/** Open and not set show the owner; done hides it; not applicable has none. */
export function cellShowsOwner(cell: DimensionMatrixCell): boolean {
  return cell.resolution === "open" || cell.resolution === "not_set";
}

export interface CellLabelParts {
  dimension: string;
  cell: DimensionMatrixCell;
  days: number | null;
  stale: boolean;
  /** The initials the cell shows for its owner; null when it shows "Unassigned". */
  ownerInitials: string | null;
  owner: string | null;
  blocksColumn: string | null;
  card: string;
}

/** The state name shown in the cell's first line. */
export function cellStateName(cell: DimensionMatrixCell): string {
  if (cell.lane_rule) return "Not applicable";
  if (cell.resolution === "not_set" || !cell.value) return "Not set";
  return cell.value;
}

/**
 * Name order (#1924 "Keyboard and screen reader"): dimension, state, age or "Lane rule", owner initials, resolution,
 * age in words, stale, owner, what it blocks, card. State, age and initials are exactly what the cell shows, in that
 * order, so the name contains the visible text (WCAG 2.5.3, #3313). A word the two readings share is said once.
 */
export function cellLabel({ dimension, cell, days, stale, ownerInitials, owner, blocksColumn, card }: CellLabelParts): string {
  const state = cellStateName(cell);
  const showsOwner = cellShowsOwner(cell) && !cell.lane_rule;
  const parts = [dimension, state, cell.lane_rule ? "Lane rule" : ageText(days)];
  if (showsOwner) parts.push(ownerInitials ?? "Unassigned");
  if (!cell.lane_rule) {
    if (!(cell.resolution === "not_set" && state === "Not set")) parts.push(RESOLUTION_WORD[cell.resolution]);
    // "Today" and "Age unknown" already read in words; "3 d" gets spelled out.
    if (days != null && days > 0) parts.push(`${days} ${days === 1 ? "day" : "days"}`);
  }
  if (stale) parts.push("stale");
  if (showsOwner && owner) parts.push(owner);
  if (blocksColumn && cellLocks(cell)) parts.push(`blocks entry to ${blocksColumn}`);
  parts.push(card);
  return parts.join(", ");
}

export type RowHealth = { tone: "warning"; text: string } | { tone: "sitting"; text: string } | { tone: "moving"; text: string };

/** The card column's health: needs attention, else sitting for `threshold` days or more (null: never), else moving. */
export function rowHealth(row: Pick<DimensionMatrixRow, "needs_attention" | "sitting_days">, threshold: number | null): RowHealth {
  if (row.needs_attention > 0) {
    return { tone: "warning", text: `${row.needs_attention} ${row.needs_attention === 1 ? "needs" : "need"} attention` };
  }
  if (threshold != null && row.sitting_days != null && row.sitting_days >= threshold) return { tone: "sitting", text: `Sitting ${row.sitting_days} d` };
  return { tone: "moving", text: "Moving" };
}

/** "12 open · 20 done · 5 n/a · 3 not set": the header counts as one line, for the group's accessible name. */
export function countsLine(c: DimensionMatrixCounts | undefined): string {
  if (!c) return "";
  return COUNT_SEGMENTS.map((s) => `${c[s.key]} ${s.word}`).join(" · ");
}

/** "Entry to Demo, Ship" or "No entry requirement": the columns whose entry requirements name this dimension.
 *  A column whose requirements are off keeps them saved but never checks them, so it is not named (#3519). */
export function entryText(def: Pick<CustomFieldDefinition, "uid">, columns: Pick<Column, "name" | "entry_enforcement" | "entry_requirements">[]): string {
  const names = columns.filter((c) => entryMode(c) !== null && c.entry_requirements?.some((r) => r.field_uid === def.uid)).map((c) => c.name);
  return names.length ? `Entry to ${names.join(", ")}` : "No entry requirement";
}

/** " · needs Technical fit, Security" (#2746): names the dimensions behind "not ready"; four or more show two and "+N more". */
export function needsText(fieldIds: number[], fieldName: (id: number) => string): string {
  if (fieldIds.length === 0) return "";
  const names = fieldIds.map((id) => fieldName(id));
  const shown = names.length >= 4 ? `${names.slice(0, 2).join(", ")} +${names.length - 2} more` : names.join(", ");
  return ` · needs ${shown}`;
}

/** A group header row's text, and whether it carries the warning tone. */
export function groupHeader(
  g: DimensionMatrixGroup,
  group: MatrixGroup,
  names: { column: (id: number) => string; lane: (id: number) => string; field: (id: number) => string },
): { title: string; note: string | null; warning: boolean } {
  const cards = `${g.total} ${g.total === 1 ? "card" : "cards"}`;
  if (group === "lane") {
    const na = (g.not_applicable_field_ids ?? []).map((id) => names.field(id));
    return { title: `${names.lane(g.key)} · ${cards}`, note: na.length ? `Not applicable here: ${na.join(", ")}` : null, warning: false };
  }
  const next = g.next_column_id != null ? names.column(g.next_column_id) : null;
  return {
    title: `${names.column(g.key)} · ${cards}`,
    note: next ? `Entry to ${next}: ${g.not_ready} of ${g.total} not ready${needsText(g.not_ready_field_ids ?? [], names.field)}` : null,
    warning: g.not_ready > 0 && next != null,
  };
}

/** The group key a row belongs to under this grouping, or null with no grouping. */
export function rowGroupKey(row: Pick<DimensionMatrixRow, "column" | "swimlane">, group: MatrixGroup): number | null {
  if (group === "column") return row.column;
  if (group === "lane") return row.swimlane;
  return null;
}

/** "Showing 12 of 40 cards". */
export function showingText(shown: number, total: number): string {
  return `Showing ${shown} of ${total} ${total === 1 ? "card" : "cards"}`;
}

/** The roving-focus move for one key in a `rows × cols` grid, or null when the key is not a grid move. */
export function gridMove(
  key: string,
  ctrl: boolean,
  pos: { row: number; col: number },
  size: { rows: number; cols: number },
): { row: number; col: number } | null {
  const lastRow = size.rows - 1;
  const lastCol = size.cols - 1;
  const clamp = (r: number, c: number) => ({ row: Math.max(0, Math.min(lastRow, r)), col: Math.max(0, Math.min(lastCol, c)) });
  switch (key) {
    case "ArrowRight": return clamp(pos.row, pos.col + 1);
    case "ArrowLeft": return clamp(pos.row, pos.col - 1);
    case "ArrowDown": return clamp(pos.row + 1, pos.col);
    case "ArrowUp": return clamp(pos.row - 1, pos.col);
    case "Home": return ctrl ? clamp(0, 0) : clamp(pos.row, 0);
    case "End": return ctrl ? clamp(lastRow, lastCol) : clamp(pos.row, lastCol);
    case "PageDown": return clamp(pos.row + 10, pos.col);
    case "PageUp": return clamp(pos.row - 10, pos.col);
    default: return null;
  }
}

/** The matrix view's own remembered choices, per board and browser (#2746). Filters are not part of it: they are the shared Filter panel's. */
export interface MatrixViewSettings {
  sort: MatrixSort;
  group: MatrixGroup;
  /** Shown dimension ids in order; null = every dimension. */
  shownIds: number[] | null;
  /** The default scope: only cards with an outstanding check. */
  outstanding: boolean;
}

export const DEFAULT_MATRIX_VIEW: MatrixViewSettings = { sort: BOARD_ORDER, group: "column", shownIds: null, outstanding: true };

const viewKey = (boardId: number) => `board:${boardId}:matrix-view`;

function isSort(v: unknown): v is MatrixSort {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  if (o.kind === "board" || o.kind === "attention" || o.kind === "sitting") return true;
  return o.kind === "dim" && Number.isInteger(o.fieldId) && (o.by === "age" || o.by === "state");
}

/** A stored value this build cannot read falls back to the default for that key, never throws. */
export function loadMatrixView(boardId: number): MatrixViewSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(viewKey(boardId)) ?? "null") as Record<string, unknown> | null;
    if (!raw || typeof raw !== "object") return DEFAULT_MATRIX_VIEW;
    return {
      sort: isSort(raw.sort) ? raw.sort : BOARD_ORDER,
      group: raw.group === "none" || raw.group === "lane" || raw.group === "column" ? raw.group : "column",
      shownIds: Array.isArray(raw.shownIds) && raw.shownIds.length > 0 && raw.shownIds.every((n) => Number.isInteger(n)) ? (raw.shownIds as number[]) : null,
      outstanding: raw.outstanding !== false,
    };
  } catch {
    return DEFAULT_MATRIX_VIEW;
  }
}

export function saveMatrixView(boardId: number, v: MatrixViewSettings): void {
  try {
    localStorage.setItem(viewKey(boardId), JSON.stringify(v));
  } catch {
    // Storage unavailable: the choice lasts for this visit only.
  }
}

/** Whether sort, group or the shown dimensions differ from the defaults ("Reset view" shows). The scope toggle is its own control. */
export function matrixViewIsCustom(v: MatrixViewSettings): boolean {
  return v.sort.kind !== "board" || v.group !== "column" || v.shownIds !== null;
}

/** The dimension keys of the shared filter that the endpoint can apply: resolutions as `seg`, plus Unassigned and Stale. Entries with exact choices (`values`) or naming a non-live field are left to the "not applied" note. */
export interface MatrixDimensionFilter { resolutions: DimensionMatrixResolution[]; unassigned: boolean; stale: boolean }
