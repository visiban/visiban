// #1309 — a FROZEN copy of filterCards from before the per-dimension join
// refactor, the oracle filterCardsJoin1309.test.ts compares the "and" path
// against. Do not edit it to follow filterCards: it pins the old behavior.
// Delete it (and its property test) once the refactor has been stable for a
// release.
import type { Card } from "../types";
import type { FilterState } from "../components/Board/FilterBar";
import { parseMultiSelect } from "../utils/customFieldValue";
import { isOverdue } from "../utils/cardUrgency";
import { isCardBlocked } from "../utils/blockedState";
import { matchesStageFilters, type StageFilterContext } from "../utils/stageFilter";
import { isNumberFilterActive, matchesNumberFilter } from "../utils/numberFilter";
import { matchesParentFilter, matchesParentLaneFilter } from "../utils/parentFilter";
import { activeDueDate } from "../utils/plannedFields";
import { matchesPlannedFilter } from "../utils/plannedFilter";
import { matchesEntryFilter } from "../utils/entryFilter";
import { matchesDueRange } from "../utils/dueRangeFilter";
import { isDimensionFilterActive, matchesDimensionFilter, type DimensionFilterContext } from "../utils/dimensionFilter";
import { cardMatchesCustomFieldSearch, customFieldDefsById, cardMatchesSearch, type CustomFieldSearchContext } from "../utils/filterCards";

export function oracleFilterCards(
  cards: Card[],
  filters: FilterState,
  searchResults?: number[] | null, // card IDs from server-side search, null means no search active
  todayOverride?: string, // YYYY-MM-DD; when provided overrides the local clock (timezone-aware callers pass this)
  // #1848 — board field definitions, so a checkbox filter can treat a card with
  // no stored row as "false". Optional: omitted means no field is a checkbox.
  customFieldDefs?: ReadonlyArray<{ id: number; field_type: string }>,
  // #2313 — ids of done columns, so the Overdue filter skips finished cards like the
  // Show chip and the server do. Omitted means no column is done.
  doneColumnIds?: ReadonlySet<number>,
  // #2367 — stage structure for the sub-column and track-state filters. Omitted
  // means neither filter can resolve a card, so an active one matches nothing.
  stageContext?: StageFilterContext,
  // #2653 — the board's staleness threshold and "now" for a dimension's Stale
  // filter; with stageContext it resolves the Resolution and Unassigned filters
  // too. Omitted means an active dimension key matches nothing.
  dimensionClock?: { stalenessThresholdDays: number; now: number },
  // #2656 — unmet entry-requirement counts per card id (BoardView computes them
  // once per board revision). Omitted means an active Entry filter matches nothing.
  entryUnmetByCard?: ReadonlyMap<number, number>,
  // #1849 — lets the client-side search (no server result) match custom-field values.
  // Omitted means the search reads title, description, assignee and labels only.
  customFieldSearch?: CustomFieldSearchContext,
): number[] {
  const todayStr = todayOverride ?? oracleTodayStr();
  const nextWeekStr = oracleNextWeekStr(todayStr);

  const checkboxFieldIds = new Set(
    (customFieldDefs ?? []).filter((d) => d.field_type === "checkbox").map((d) => d.id)
  );

  const searchResultSet = searchResults != null ? new Set(searchResults) : null;
  const searchDefsById = customFieldSearch ? customFieldDefsById(customFieldSearch) : undefined;

  const dimensionContext: DimensionFilterContext | undefined =
    stageContext && dimensionClock ? { definitions: stageContext.definitions, swimlanes: stageContext.swimlanes, ...dimensionClock } : undefined;

  return cards
    .filter((card) => {
      // Server-side search intersection
      if (searchResultSet !== null && !searchResultSet.has(card.id)) return false;

      // Client-side full-text search (only when no server search is active)
      if (searchResultSet === null && filters.search) {
        if (
          !cardMatchesSearch(card, filters.search) &&
          !(customFieldSearch && cardMatchesCustomFieldSearch(card, filters.search, customFieldSearch, searchDefsById))
        ) {
          return false;
        }
      }

      if (filters.assigneeIds.length > 0) {
        const matches = filters.assigneeIds.some((id) =>
          id === -1 ? card.assignee === null : card.assignee?.id === id
        );
        if (!matches) return false;
      }

      if (filters.labelIds.length > 0 && !filters.labelIds.every((id) => card.labels.some((l) => l.id === id))) {
        return false;
      }

      if (filters.priorities.length > 0 && !filters.priorities.includes(card.priority)) {
        return false;
      }

      // #1149 — manual or relation block, the same union the card face shows.
      if (filters.blockedOnly && !isCardBlocked(card)) return false;
      // #2550 — the Planned filter, on the card's own planned state.
      if (!matchesPlannedFilter(card, filters.plannedFilter)) return false;
      // #2656 — the Entry requirements facet.
      if (!matchesEntryFilter(card, filters.entryFilter, entryUnmetByCard)) return false;

      if (filters.dueDate !== null) {
        if (filters.dueDate === "none" && card.due_date !== null) return false;
        if (filters.dueDate === "overdue") {
          // The one overdue rule (#2313): instance time zone, open cards only; not the
          // browser's or the user's date.
          if (!isOverdue(activeDueDate(card), !!card.archived_at || !!doneColumnIds?.has(card.column))) return false;
        }
        if (filters.dueDate === "today") {
          if (card.due_date !== todayStr) return false;
        }
        if (filters.dueDate === "this_week") {
          if (!card.due_date || card.due_date < todayStr || card.due_date >= nextWeekStr) return false;
        }
      }

      // #2742 — the Custom range, on the card's own due date like Today / This week.
      if (!matchesDueRange(card.due_date, filters.dueRange)) return false;

      // #2367 — sub-column and track state, AND-combined like every other dimension.
      if (!matchesStageFilters(card, filters.subColumnIds, filters.trackStates, stageContext)) return false;

      // #2209 — the Parent filter, on the card's own `parent` (#1104).
      if (!matchesParentFilter(card, filters.parentFilter)) return false;
      // #2370 — the Parent lane filter, on the same `parent`.
      if (!matchesParentLaneFilter(card, filters.parentLaneFilter)) return false;

      // #371 — custom field filters, AND-combined with everything above like
      // every other dimension. Equality-only for date; number (#2357) also
      // has between / is empty / has a value, compared with Number() (never
      // lexicographically) in matchesNumberFilter. A card with no
      // CustomFieldValue row for a filtered field never matches a specific-value
      // or numeric filter on that field — only number's "is empty" — matching every other
      // "no value = doesn't match a specific-value filter" dimension above.
      // Exception (#1848): a checkbox field treats a missing row as "false",
      // since unchecking deletes the row.
      for (const [idStr, cf] of Object.entries(filters.customFields)) {
        if (cf.kind === "text" && cf.query === "") continue;
        if (cf.kind === "number" && !isNumberFilterActive(cf)) continue;
        if (cf.kind === "date" && cf.equals === "") continue;
        if (cf.kind === "multi_choice" && cf.values.length === 0) continue;
        if (cf.kind === "choice" && cf.values.length === 0 && !isDimensionFilterActive(cf)) continue;

        const fieldId = Number(idStr);
        let cardValue = card.custom_field_values.find((v) => v.field_definition === fieldId)?.value;
        // #1848 — a checkbox row is only stored when set and clearing deletes it
        // (CustomFieldValue docstring), so a missing row means unchecked: it must
        // match a "No" ("false") filter rather than nothing.
        if (cardValue === undefined && cf.kind === "choice" && checkboxFieldIds.has(fieldId)) {
          cardValue = "false";
        }

        if (cf.kind === "text") {
          if (!cardValue || !cardValue.toLowerCase().includes(cf.query.toLowerCase())) return false;
        } else if (cf.kind === "number") {
          if (!matchesNumberFilter(cf, cardValue)) return false;
        } else if (cf.kind === "date") {
          if (cardValue !== cf.equals) return false;
        } else if (cf.kind === "choice") {
          const exactMatch = cardValue !== undefined && cf.values.includes(cardValue);
          // #2653 — a dimension's Resolution (OR-ed with the exact choices),
          // Unassigned and Stale filters; see matchesDimensionFilter.
          if (isDimensionFilterActive(cf)) {
            if (!matchesDimensionFilter(card, fieldId, cf, exactMatch, dimensionContext)) return false;
          } else if (!exactMatch) return false;
        } else if (cf.kind === "multi_choice") {
          // #1391 — exact membership in the parsed array, never a substring
          // test on the JSON text ("web" must not match "webhooks"). OR within
          // the field; an empty or unparseable value matches nothing.
          const entries = parseMultiSelect(cardValue);
          if (!cf.values.some((v) => entries.includes(v))) return false;
        }
      }

      return true;
    })
    .map((c) => c.id);
}

function oracleTodayStr(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function oracleNextWeekStr(todayStr: string): string {
  const nextWeekMs = new Date(todayStr + "T00:00:00Z").getTime() + 7 * 86_400_000;
  const nw = new Date(nextWeekMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${nw.getUTCFullYear()}-${pad(nw.getUTCMonth() + 1)}-${pad(nw.getUTCDate())}`;
}
