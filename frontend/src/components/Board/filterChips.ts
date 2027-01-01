// Active-filter chip derivation shared by FilterBar's chip row and the Filter
// panel's "Active" rows (#2315, #2692), so both dismiss exactly the same way.
import { NEEDS_REASSIGNMENT_ASSIGNEE, NEEDS_REASSIGNMENT_LABEL } from "./needsReassignment";
import { dueRangeLabel } from "../../utils/dueRangeFilter";
import type { BoardFull, BoardUser } from "../../types";
import { userDisplayName } from "../../types";
import { formatCustomFieldValue } from "../../utils/customFieldValue";
import { formatGroupedExact, parseFiniteExact } from "../../utils/exactNumber";
import type { LaneValueFormatter } from "../../utils/laneFilter";
import { customFieldFilterText } from "../../utils/customFieldFilter";
import { buildPeople, personTokenLabel, type PeopleDirectory } from "../../utils/people";
import { stageSubColumns } from "../../utils/stages";
import { parentFilterLabel, parentLaneFilterLabel } from "../../utils/parentFilter";
import { plannedFilterChipLabel } from "../../utils/plannedFilter";
import { entryFilterChipLabel } from "../../utils/entryFilter";
import { dimensionFilterParts, isDimensionFilterActive } from "../../utils/dimensionFilter";
import { DUE_DATE_OPTIONS, TRACK_STATE_OPTIONS, PRIORITY_OPTIONS, emptyCustomFieldFilterValue, isCustomFieldFilterActive } from "./filterOptions";
import type { FilterState } from "./FilterBar";

export interface FilterChipItem {
  key: string;
  label: string;
  /** What a saved board order records instead of `label`, when the label names people (#1392). */
  recordLabel?: string;
  colorDot?: string;
  avatarUser?: BoardUser;
  onDismiss: () => void;
}

/** Formats a swimlane custom-field value for a lane chip or rule summary. */
export function makeLaneValueFormatter(
  swimlaneDefs: (Parameters<typeof formatCustomFieldValue>[0] & { id: number })[] | undefined,
  userDateFormat: string,
  people?: PeopleDirectory,
): LaneValueFormatter {
  return (field, raw) => {
    // A built-in field (#2336, string id) has no definition and shows as stored.
    const def = (swimlaneDefs ?? []).find((d) => d.id === field.id);
    if (!def) return raw;
    if (def.field_type === "person") return personTokenLabel(people, raw);
    const shown = formatCustomFieldValue(def, raw, userDateFormat);
    // A number with no display format comes back as typed; group its
    // thousands so "Deal value 50,000 or more" reads at a glance.
    if (def.field_type === "number" && shown === raw && parseFiniteExact(raw) !== null) {
      return formatGroupedExact(raw, 10);
    }
    return shown;
  };
}

/**
 * One chip per active filter value (search and lane rules excluded: the search
 * input already shows its state and lane chips carry their own join logic).
 * Dismissing a chip clears only that value; a custom field keeps its control
 * visible (visibleCustomFieldFilterIds is untouched).
 */
export function buildFilterChips(
  board: BoardFull,
  filters: FilterState,
  onChange: (next: FilterState) => void,
  userDateFormat: string,
): FilterChipItem[] {
  const chips: FilterChipItem[] = [];

  // Assignee choices: the board's members, then any assignee on a card who is
  // not in the member list. The list omits users with all-content access for
  // readers who are not site admins (#1714), and their cards stay filterable.
  const assigneeUsers = new Map<number, BoardUser>(board.members.map((m) => [m.user.id, m.user]));
  for (const card of board.cards) {
    if (card.assignee && !assigneeUsers.has(card.assignee.id)) assigneeUsers.set(card.assignee.id, card.assignee);
  }

  for (const assigneeId of filters.assigneeIds) {
    if (assigneeId === -1) {
      chips.push({
        key: "assignee:-1",
        label: "Unassigned",
        onDismiss: () => onChange({ ...filters, assigneeIds: filters.assigneeIds.filter((id) => id !== -1) }),
      });
    } else if (assigneeId === NEEDS_REASSIGNMENT_ASSIGNEE) {
      chips.push({
        key: `assignee:${NEEDS_REASSIGNMENT_ASSIGNEE}`,
        label: NEEDS_REASSIGNMENT_LABEL,
        onDismiss: () => onChange({ ...filters, assigneeIds: filters.assigneeIds.filter((id) => id !== NEEDS_REASSIGNMENT_ASSIGNEE) }),
      });
    } else {
      const assignee = assigneeUsers.get(assigneeId);
      if (assignee) {
        chips.push({
          key: `assignee:${assigneeId}`,
          label: userDisplayName(assignee),
          avatarUser: assignee,
          onDismiss: () => onChange({ ...filters, assigneeIds: filters.assigneeIds.filter((id) => id !== assigneeId) }),
        });
      }
    }
  }

  for (const labelId of filters.labelIds) {
    const label = board.labels.find((l) => l.id === labelId);
    if (label) {
      chips.push({
        key: `label:${labelId}`,
        label: label.name,
        colorDot: label.color,
        onDismiss: () => {
          const { labelJoin, ...rest } = filters;
          const labelIds = filters.labelIds.filter((id) => id !== labelId);
          // Removing the last label removes its All / Any choice too, so it never lingers hidden (#3048).
          onChange({ ...rest, labelIds, ...(labelJoin && labelIds.length > 0 ? { labelJoin } : {}) });
        },
      });
    }
  }

  for (const priority of filters.priorities) {
    const option = PRIORITY_OPTIONS.find((o) => o.value === priority);
    if (option) {
      chips.push({
        key: `priority:${priority}`,
        label: option.label,
        colorDot: option.color,
        onDismiss: () => onChange({ ...filters, priorities: filters.priorities.filter((p) => p !== priority) }),
      });
    }
  }

  if (filters.dueDate !== null) {
    const option = DUE_DATE_OPTIONS.find((o) => o.value === filters.dueDate);
    if (option) {
      chips.push({
        key: `due:${filters.dueDate}`,
        label: option.label,
        onDismiss: () => onChange({ ...filters, dueDate: null }),
      });
    }
  }

  // #2742 — one chip for the Custom range; dismissing it drops the range.
  const rangeLabel = dueRangeLabel(filters.dueRange);
  if (rangeLabel !== null) {
    chips.push({
      key: "due:range",
      label: `Due ${rangeLabel}`,
      onDismiss: () => {
        const { dueRange: _dropped, ...rest } = filters;
        onChange(rest);
      },
    });
  }

  // #2209 — one chip for the Parent filter; dismissing it returns to Any.
  const parentLabel = parentFilterLabel(filters.parentFilter, board.cards);
  if (parentLabel !== null) {
    chips.push({
      key: "parent",
      label: `Parent: ${parentLabel}`,
      onDismiss: () => {
        const { parentFilter: _dropped, ...rest } = filters;
        onChange(rest);
      },
    });
  }

  // #2370 — "Parent lane: Acme Corp"; dismissing it returns to Any.
  const parentLaneLabel = parentLaneFilterLabel(filters.parentLaneFilter, board.cards);
  if (parentLaneLabel !== null) {
    chips.push({
      key: "parent-lane",
      label: `Parent lane: ${parentLaneLabel}`,
      onDismiss: () => {
        const { parentLaneFilter: _dropped, ...rest } = filters;
        onChange(rest);
      },
    });
  }

  // #2656 — "Entry: unmet" / "Entry: overridden"; removing it is Any again.
  if (filters.entryFilter !== undefined) {
    chips.push({
      key: "entry",
      label: entryFilterChipLabel(filters.entryFilter),
      onDismiss: () => {
        const { entryFilter: _dropped, ...rest } = filters;
        onChange(rest);
      },
    });
  }

  // #2550 — "Planned: hidden" / "Planned: only"; removing it is Any again.
  if (filters.plannedFilter !== undefined) {
    chips.push({
      key: "planned",
      label: plannedFilterChipLabel(filters.plannedFilter),
      onDismiss: () => {
        const { plannedFilter: _dropped, ...rest } = filters;
        onChange(rest);
      },
    });
  }

  if (filters.blockedOnly) {
    chips.push({
      key: "blocked-only",
      label: "Blocked only",
      onDismiss: () => onChange({ ...filters, blockedOnly: false }),
    });
  }

  // #2367 — one chip per picked sub-column ("Review: Doing") and per track state.
  // An id that no longer resolves (a removed sub-column) has no chip; BoardView prunes such ids before they reach here (pruneStaleSubColumnIds).
  for (const id of filters.subColumnIds ?? []) {
    for (const col of board.columns) {
      const sub = stageSubColumns(col).find((s) => s.id === id);
      if (!sub) continue;
      chips.push({
        key: `sub:${id}`,
        label: `${col.name}: ${sub.name}`,
        onDismiss: () => {
          const rest = (filters.subColumnIds ?? []).filter((x) => x !== id);
          onChange({ ...filters, subColumnIds: rest.length > 0 ? rest : undefined });
        },
      });
    }
  }
  for (const state of filters.trackStates ?? []) {
    const option = TRACK_STATE_OPTIONS.find((o) => o.value === state);
    if (!option) continue;
    chips.push({
      key: `track:${state}`,
      label: `Any column check ${option.label.toLowerCase()}`,
      onDismiss: () => {
        const rest = (filters.trackStates ?? []).filter((x) => x !== state);
        onChange({ ...filters, trackStates: rest.length > 0 ? rest : undefined });
      },
    });
  }

  // #371 — custom field filter chips. Dismissing clears the value but keeps
  // the field in visibleCustomFieldFilterIds so its (now-empty) control
  // doesn't disappear mid-interaction.
  const people = buildPeople(board.members);
  for (const def of board.custom_field_definitions) {
    const v = filters.customFields[def.id];
    if (!v || !isCustomFieldFilterActive(v)) continue;
    // #2653 — a dimension entry: one chip for its states (Resolution words, then
    // exact choices), one for Unassigned, one for Stale, each dismissed alone.
    if (v.kind === "choice" && isDimensionFilterActive(v)) {
      chips.push(...dimensionFilterChips(def, v, (next) => onChange({ ...filters, customFields: { ...filters.customFields, [def.id]: next } })));
      continue;
    }
    // #1850 — the one formatter the panel row and the toolbar summary read too.
    const displayValue = customFieldFilterText(def, v, userDateFormat, people);
    chips.push({
      key: `cf:${def.id}`,
      label: `${def.name}: ${displayValue}`,
      // #1392 — a saved board order reaches every member and webhook: never record a name there,
      // nor "Me", which each reader would take to mean themselves.
      ...(def.field_type === "person" && v.kind === "choice" && v.operands?.length
        ? { recordLabel: `${def.name}: ${v.op === "not_in" ? "not " : ""}specific people` }
        : {}),
      onDismiss: () => onChange({ ...filters, customFields: { ...filters.customFields, [def.id]: emptyCustomFieldFilterValue(def) } }),
    });
  }

  return chips;
}

type DimensionChoiceEntry = Extract<FilterState["customFields"][number], { kind: "choice" }>;

/**
 * #2653 — a dimension entry's chips: one for its states (Resolution words, then exact choices), one for Unassigned,
 * one for Stale, each dismissed alone through `set`. The FilterBar row and the matrix toolbar (#2746) both build them
 * here, so a chip dismisses the same part wherever it shows.
 */
export function dimensionFilterChips(
  def: { id: number; name: string },
  v: DimensionChoiceEntry,
  set: (next: DimensionChoiceEntry) => void,
): FilterChipItem[] {
  const parts = dimensionFilterParts(v);
  const chips: FilterChipItem[] = [];
  if (parts.states.length > 0) {
    chips.push({ key: `cf:${def.id}`, label: `${def.name}: ${parts.states.join(", ")}`, onDismiss: () => set({ ...v, values: [], resolutions: undefined }) });
  }
  if (parts.unassigned) {
    chips.push({ key: `cf:${def.id}:unassigned`, label: `${def.name}: unassigned`, onDismiss: () => set({ ...v, unassigned: undefined }) });
  }
  if (parts.stale) {
    chips.push({ key: `cf:${def.id}:stale`, label: `${def.name}: stale`, onDismiss: () => set({ ...v, stale: undefined }) });
  }
  return chips;
}

/**
 * #2696 — the Filter panel row a chip belongs to, so a click on the chip (or "+N more") can open that row's
 * editor. Several chips can share a row (two labels are both the Label row); a lane chip is the Lanes row.
 */
export function chipRowId(key: string): string {
  if (key.startsWith("lane:")) return "lanes";
  if (key.startsWith("cf:")) return `cf:${key.split(":")[1]}`;
  if (key.startsWith("assignee:")) return "assignee";
  if (key.startsWith("label:")) return "label";
  if (key.startsWith("priority:")) return "priority";
  if (key.startsWith("due:")) return "dueDate";
  if (key.startsWith("sub:")) return "subColumn";
  if (key.startsWith("track:")) return "trackState";
  if (key === "parent-lane") return "parentLane";
  if (key === "parent") return "parent";
  if (key === "planned") return "planned";
  if (key === "blocked-only") return "blocked";
  return key;
}

/** #2696 — the field name a chip is announced under ("Assignee: Jane"); a custom-field chip's label already starts with it. */
export function chipFieldName(key: string): string {
  if (key.startsWith("assignee:")) return "Assignee";
  if (key.startsWith("label:")) return "Label";
  if (key.startsWith("priority:")) return "Priority";
  if (key.startsWith("due:")) return "Due date";
  if (key.startsWith("sub:")) return "Sub-column";
  if (key.startsWith("track:")) return "Column checks";
  if (key === "parent-lane") return "Parent lane";
  if (key === "parent") return "Parent";
  if (key === "planned") return "Planned";
  if (key === "blocked-only") return "Blocked";
  if (key.startsWith("lane:")) return "Lane filters";
  return "";
}

/** Server limits on `board_order.card_filters` (backend/boards/services/board_order.py). */
export const BOARD_ORDER_MAX_FILTERS = 20;
export const BOARD_ORDER_MAX_FILTER_LENGTH = 200;

/**
 * #2699 — the card filters a "Save as board order" names: `shown` in the admin's dialog, `sent` in the
 * saved record. The record reaches every board member and webhook in the `swimlane.reordered` payload,
 * so a chip that names something on another board (a parent card's title, a parent lane or board name)
 * is sent as generic text (docs/development/security-invariants.md, Rule 8). `sent` also fits the server
 * limits, so a long chip or a long filter list never makes the save fail.
 */
export function boardOrderFilterLabels(
  chips: readonly Pick<FilterChipItem, "key" | "label" | "recordLabel">[],
  parentFilter: FilterState["parentFilter"],
): { shown: string[]; sent: string[] } {
  const shown: string[] = [];
  const sent: string[] = [];
  for (const c of chips) {
    if (c.key.startsWith("lane:")) continue;
    const field = chipFieldName(c.key);
    const label = field && !c.label.startsWith(`${field}: `) ? `${field}: ${c.label}` : c.label;
    shown.push(label);
    let record = c.recordLabel ?? label;
    if (c.key === "parent" && typeof parentFilter === "number") record = "Parent: a specific card";
    else if (c.key === "parent-lane") record = "Parent lane: a specific lane";
    // eslint-disable-next-line no-control-regex -- the server refuses a NUL in a label
    record = record.replace(/\u0000/g, "").slice(0, BOARD_ORDER_MAX_FILTER_LENGTH).trim();
    if (record && sent.length < BOARD_ORDER_MAX_FILTERS) sent.push(record);
  }
  return { shown, sent };
}
