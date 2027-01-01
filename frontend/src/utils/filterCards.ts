import type { Card } from "../types";
import { userDisplayName } from "../types";
import type { FilterState } from "../components/Board/FilterBar";
import { isCustomFieldFilterActive } from "../components/Board/FilterBar";
import { formatCustomFieldValue, isValidForType, parseMultiSelect } from "./customFieldValue";
import type { CustomFieldDefinition } from "../types";
import { isOverdue } from "./cardUrgency";
import { personFor, personName, type PeopleDirectory } from "./people";
import { isCardBlocked } from "./blockedState";
import { matchesStageFilters, type StageFilterContext } from "./stageFilter";
import { hasChoiceOperator, matchesCustomFieldFilter } from "./customFieldFilter";
import { matchesParentFilter, matchesParentLaneFilter } from "./parentFilter";
import { activeDueDate } from "./plannedFields";
import { matchesPlannedFilter } from "./plannedFilter";
import { matchesEntryFilter } from "./entryFilter";
import { isDueRangeActive, matchesDueRange } from "./dueRangeFilter";
import { isDimensionFilterActive, matchesDimensionFilter, type DimensionFilterContext } from "./dimensionFilter";

/**
 * Whether any *client-side* filter dimension is active — everything
 * `filterCards` applies except `search`, which `BoardView` handles via a
 * separate server-side path (`useCardSearch` → `searchMatchIds`) and
 * intersects with this function's result rather than filtering through it.
 *
 * Extracted as its own export (#371) after a real bug: adding the
 * custom-fields dimension required updating this exact "what counts as
 * active" check in two places — `FilterBar`'s `countActiveFilters` (which
 * *was* updated) and this one, inline in `BoardView.tsx` (which briefly
 * wasn't) — and the drift meant a custom-field-only filter left the board
 * completely unfiltered while the toolbar chip claimed one was active. A
 * shared, exported, directly-testable function is the fix that actually
 * prevents a repeat, not just this one instance of it.
 */
export function hasActiveClientFilters(filters: FilterState): boolean {
  return (
    filters.assigneeIds.length > 0 ||
    filters.labelIds.length > 0 ||
    filters.priorities.length > 0 ||
    filters.dueDate !== null ||
    Object.values(filters.customFields).some((element) => isCustomFieldFilterActive(element)) ||
    !!filters.blockedOnly ||
    (filters.subColumnIds?.length ?? 0) > 0 ||
    (filters.trackStates?.length ?? 0) > 0 ||
    filters.parentFilter !== undefined ||
    filters.parentLaneFilter !== undefined ||
    filters.plannedFilter !== undefined ||
    filters.entryFilter !== undefined ||
    isDueRangeActive(filters.dueRange)
  );
}

/**
 * #1309 — how many card filter dimensions the join combines: the same list
 * filterCards builds a predicate for (search excluded; it always narrows). The
 * And / Or switch and the "Matching any" chip only mean something at 2 or more.
 */
export function cardJoinDimensionCount(filters: FilterState): number {
  return [
    filters.assigneeIds.length > 0,
    filters.labelIds.length > 0,
    filters.priorities.length > 0,
    !!filters.blockedOnly,
    filters.plannedFilter !== undefined,
    filters.entryFilter !== undefined,
    filters.dueDate !== null || isDueRangeActive(filters.dueRange),
    (filters.subColumnIds?.length ?? 0) > 0,
    (filters.trackStates?.length ?? 0) > 0,
    filters.parentFilter !== undefined,
    filters.parentLaneFilter !== undefined,
  ].filter(Boolean).length + Object.values(filters.customFields).filter((cf) => isCustomFieldFilterActive(cf)).length;
}

/**
 * Drop label ids that no longer exist on the board from a filter (#1888).
 * A saved/persisted/URL filter can name a deleted label; it would match no
 * card, and FilterBar shows no chip for it, so the board looks empty with
 * nothing to dismiss. Returns the same object when nothing needs pruning so
 * callers can detect a change by identity.
 */
export function pruneStaleLabelIds(filters: FilterState, labels: { id: number }[]): FilterState {
  if (filters.labelIds.length === 0) return filters;
  const live = new Set(labels.map((l) => l.id));
  if (filters.labelIds.every((id) => live.has(id))) return filters;
  return { ...filters, labelIds: filters.labelIds.filter((id) => live.has(id)) };
}

/**
 * Drop custom-field filter entries (and their visible-control ids) whose field
 * no longer exists on the board (#1928). Same shape as pruneStaleLabelIds: a
 * persisted/saved filter naming a deleted field matches no card and
 * FilterBar renders no chip for it. Returns the same object when nothing is
 * stale so callers can detect a change by identity.
 */
export function pruneStaleCustomFields(filters: FilterState, definitions: { id: number }[]): FilterState {
  const keys = Object.keys(filters.customFields);
  if (keys.length === 0 && filters.visibleCustomFieldFilterIds.length === 0) return filters;
  const live = new Set(definitions.map((d) => d.id));
  const staleKey = keys.some((k) => !live.has(Number(k)));
  const staleVisible = filters.visibleCustomFieldFilterIds.some((id) => !live.has(id));
  if (!staleKey && !staleVisible) return filters;
  return {
    ...filters,
    customFields: Object.fromEntries(Object.entries(filters.customFields).filter(([k]) => live.has(Number(k)))),
    visibleCustomFieldFilterIds: filters.visibleCustomFieldFilterIds.filter((id) => live.has(id)),
  };
}

/**
 * Drop sub-column ids that no longer exist on any of the board's stages (#2367).
 * Saving a stage's settings replaces its sub-columns, so a saved or remembered
 * filter can outlive the sub-column it names; it would hide every card and show
 * no chip (same failure as #1888). A pruned-empty list becomes an absent key so
 * the filter is not "active". Returns the same object when nothing is stale.
 */
export function pruneStaleSubColumnIds(
  filters: FilterState,
  columns: { sub_columns?: { id: number }[] }[],
): FilterState {
  const ids = filters.subColumnIds;
  if (!ids || ids.length === 0) return filters;
  const live = new Set(columns.flatMap((c) => (c.sub_columns ?? []).map((s) => s.id)));
  if (ids.every((id) => live.has(id))) return filters;
  const kept = ids.filter((id) => live.has(id));
  const { subColumnIds: _dropped, ...rest } = filters;
  return kept.length > 0 ? { ...rest, subColumnIds: kept } : rest;
}

/**
 * Drop `trackStates` when no stage on the board has tracks any more (#3246). The Track state
 * row is only shown while the board has tracks, so a URL, saved or remembered filter that
 * outlives the last track would reject every card with no row to clear it. Same contract as
 * `pruneStaleSubColumnIds`: an absent key, the same object when nothing is stale.
 */
export function pruneStaleTrackStates(
  filters: FilterState,
  columns: { tracks?: unknown[] }[],
): FilterState {
  if ((filters.trackStates?.length ?? 0) === 0) return filters;
  if (columns.some((c) => (c.tracks?.length ?? 0) > 0)) return filters;
  const { trackStates: _dropped, ...rest } = filters;
  return rest;
}

/** The stale-reference prunes (labels #1888, custom fields #1928, sub-columns #2367, track states #3246) for a board. */
export function pruneStaleFilters(
  filters: FilterState,
  board: {
    labels: { id: number }[];
    custom_field_definitions: { id: number }[];
    columns: { sub_columns?: { id: number }[]; tracks?: unknown[] }[];
  },
): FilterState {
  const pruned = pruneStaleCustomFields(pruneStaleLabelIds(filters, board.labels), board.custom_field_definitions);
  return pruneStaleTrackStates(pruneStaleSubColumnIds(pruned, board.columns), board.columns);
}

/**
 * The client-side search predicate: title, description, assignee name and label
 * names, used by `filterCards` (custom-field values are `cardMatchesCustomFieldSearch`, #1849). The Filter panel's "Title contains" count does
 * not use it: it counts title and description, like the server search.
 */
export function cardMatchesSearch(card: Card, search: string): boolean {
  const q = search.toLowerCase();
  return (
    card.title.toLowerCase().includes(q) ||
    card.description.toLowerCase().includes(q) ||
    (card.assignee !== null && userDisplayName(card.assignee).toLowerCase().includes(q)) ||
    card.labels.some((l) => l.name.toLowerCase().includes(q))
  );
}

/** What custom-field search needs: the board's definitions and the viewer's date format (#1849). */
export interface CustomFieldSearchContext {
  definitions: ReadonlyArray<CustomFieldDefinition>;
  userDateFormat: string;
  /** #1392 — so a person field is matched by name; absent, it matches nothing. */
  people?: PeopleDirectory;
}

/** The id -> definition map `cardMatchesCustomFieldSearch` looks fields up in (#1849). */
export function customFieldDefsById(ctx: CustomFieldSearchContext): ReadonlyMap<number, CustomFieldDefinition> {
  return new Map(ctx.definitions.map((d) => [d.id, d]));
}

/**
 * Whether any of the card's custom-field values contains `search` (#1849), matched
 * against what the viewer sees: dropdown choice text, each multi-select entry on its
 * own (never the stored JSON, so "[" or a quote matches nothing), a number as
 * formatted (`$33,000`) or as stored, and a date as formatted for the viewer or as
 * stored (ISO). Checkbox fields are skipped: "Yes"/"No" would match nearly every
 * card. Only values of fields the board still defines are searched, so an orphaned
 * value (deleted field) never matches, and a value that no longer parses for its
 * field's type is matched as its raw text, as the display falls back to it.
 */
export function cardMatchesCustomFieldSearch(
  card: Card,
  search: string,
  ctx: CustomFieldSearchContext,
  // Prebuilt id -> definition map: callers that test many cards build it once
  // (customFieldDefsById) instead of paying for a new Map per card.
  byId: ReadonlyMap<number, CustomFieldDefinition> = customFieldDefsById(ctx),
): boolean {
  const q = search.trim().toLowerCase();
  if (q === "") return false;
  for (const row of card.custom_field_values) {
    const def = byId.get(row.field_definition);
    if (!def || def.field_type === "checkbox" || row.value === "") continue;
    const texts: string[] =
      def.field_type === "person"
        // The name only: never the stored id, nor the "Former member" fallback.
        ? (personFor(ctx.people, row.value) ? [personName(ctx.people, row.value)] : [])
        : def.field_type === "multi_select"
        ? parseMultiSelect(row.value)
        : isValidForType(def, row.value)
          ? [row.value, formatCustomFieldValue(def, row.value, ctx.userDateFormat)]
          : [row.value];
    if (texts.some((t) => t.toLowerCase().includes(q))) return true;
  }
  return false;
}

/** Ids of the cards whose custom-field values match `search` (#1849). */
export function customFieldSearchIds(cards: readonly Card[], search: string, ctx: CustomFieldSearchContext): number[] {
  if (search.trim() === "") return [];
  const byId = customFieldDefsById(ctx);
  return cards.filter((c) => cardMatchesCustomFieldSearch(c, search, ctx, byId)).map((c) => c.id);
}

/**
 * The card ids the board's search shows (#1849): the server's title/description matches
 * plus cards matched only by a custom-field value (client-side, from the loaded cards).
 * `serverIds` null means no server result (empty query or search error): null comes back,
 * and `filterCards` then matches custom-field values itself via its context. Returns
 * `serverIds` itself when no field-only match adds anything.
 */
export function unionSearchIds(
  serverIds: Set<number> | null,
  cards: readonly Card[],
  search: string,
  ctx: CustomFieldSearchContext,
): Set<number> | null {
  if (serverIds === null) return null;
  const cfIds = customFieldSearchIds(cards, search, ctx);
  return cfIds.length > 0 ? new Set([...serverIds, ...cfIds]) : serverIds;
}

/**
 * Pure client-side card filter. Applies assignee, label, priority, due-date,
 * custom-field and the other card filter dimensions, joined by
 * `filters.cardJoin` (#1309, "and" by default), and the optional full-text
 * search, which always narrows.
 *
 * The `searchResults` parameter integrates server-side search results:
 * - null/undefined  → no server search active; search field is ignored here
 * - number[]        → card IDs returned by the server trigram search; this
 *                     function intersects them with the client-side criteria
 *
 * Note: server search matches title+description only (via trigram indexes in
 * migration 0030). When searchResults is null the local `filters.search` field
 * is used instead, matching against title, description, assignee name, and
 * label name — the client has richer context than the server search endpoint.
 * Custom-field values (#1849) are client-only: BoardView unions their matches into
 * the server ids, and this function matches them itself when given `customFieldSearch`.
 */
export function filterCards(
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
  // #3203 — the board admin's Needs reassignment cue (card id -> reason). The Assignee value -2
  // matches a flagged card; omitted (not a board admin) means -2 is ignored, so a shared link or
  // saved filter that carries it never empties a non-admin's board.
  needsReassignment?: ReadonlyMap<number, unknown> | null,
  // #1392 — resolves a person filter's "Me" and "Former member". Omitted means neither matches.
  people?: PeopleDirectory,
): number[] {
  const todayStr = todayOverride ?? getTodayStr();
  const nextWeekStr = getNextWeekStr(todayStr);

  const checkboxFieldIds = new Set(
    (customFieldDefs ?? []).filter((d) => d.field_type === "checkbox").map((d) => d.id)
  );

  const searchResultSet = searchResults != null ? new Set(searchResults) : null;
  const searchDefsById = customFieldSearch ? customFieldDefsById(customFieldSearch) : undefined;

  const dimensionContext: DimensionFilterContext | undefined =
    stageContext && dimensionClock ? { definitions: stageContext.definitions, swimlanes: stageContext.swimlanes, ...dimensionClock } : undefined;

  // #1309 — one predicate per ACTIVE filter dimension, built once per call.
  // "and" (the default) needs every one to pass; "or" needs any one. An
  // inactive dimension adds no predicate, so under "or" it can never make a
  // card match. Search (server ids and the client-side text match) is not a
  // dimension: it always narrows, whatever the join. Lane filters are applied
  // elsewhere (BoardView) and also always AND.
  const tests: Array<(card: Card) => boolean> = [];

  const assigneeIds = needsReassignment ? filters.assigneeIds : filters.assigneeIds.filter((id) => id !== -2);
  if (assigneeIds.length > 0) {
    tests.push((card) => assigneeIds.some((id) => (
      id === -1 ? card.assignee === null : id === -2 ? !!needsReassignment?.has(card.id) : card.assignee?.id === id
    )));
  }
  if (filters.labelIds.length > 0) {
    // #3048 — "and" (the default, also absent) needs every picked label; "or" any one.
    const hasLabel = (card: Card, id: number) => card.labels.some((l) => l.id === id);
    tests.push(filters.labelJoin === "or"
      ? (card) => filters.labelIds.some((id) => hasLabel(card, id))
      : (card) => filters.labelIds.every((id) => hasLabel(card, id)));
  }
  if (filters.priorities.length > 0) {
    tests.push((card) => filters.priorities.includes(card.priority));
  }
  // #1149 — manual or relation block, the same union the card face shows.
  if (filters.blockedOnly) tests.push((card) => isCardBlocked(card));
  // #2550 — the Planned filter, on the card's own planned state.
  if (filters.plannedFilter !== undefined) tests.push((card) => matchesPlannedFilter(card, filters.plannedFilter));
  // #2656 — the Entry requirements facet.
  if (filters.entryFilter !== undefined) tests.push((card) => matchesEntryFilter(card, filters.entryFilter, entryUnmetByCard));

  // The Due date preset and its #2742 Custom range are one dimension (the panel
  // keeps them mutually exclusive); both on the card's own due date.
  if (filters.dueDate !== null || isDueRangeActive(filters.dueRange)) {
    const dueDate = filters.dueDate;
    tests.push((card) => {
      if (dueDate === "none" && card.due_date !== null) return false;
      // The one overdue rule (#2313): instance time zone, open cards only; not the
      // browser's or the user's date.
      if (dueDate === "overdue" && !isOverdue(activeDueDate(card), !!card.archived_at || !!doneColumnIds?.has(card.column))) return false;
      if (dueDate === "today" && card.due_date !== todayStr) return false;
      if (dueDate === "this_week" && (!card.due_date || card.due_date < todayStr || card.due_date >= nextWeekStr)) return false;
      return matchesDueRange(card.due_date, filters.dueRange);
    });
  }

  // #2367 — sub-column and track state, each its own dimension.
  if ((filters.subColumnIds?.length ?? 0) > 0) {
    tests.push((card) => matchesStageFilters(card, filters.subColumnIds, undefined, stageContext));
  }
  if ((filters.trackStates?.length ?? 0) > 0) {
    tests.push((card) => matchesStageFilters(card, undefined, filters.trackStates, stageContext));
  }

  // #2209 — the Parent filter, on the card's own `parent` (#1104).
  if (filters.parentFilter !== undefined) tests.push((card) => matchesParentFilter(card, filters.parentFilter));
  // #2370 — the Parent lane filter, on the same `parent`.
  if (filters.parentLaneFilter !== undefined) tests.push((card) => matchesParentLaneFilter(card, filters.parentLaneFilter));

  // #371 — each active custom field is its own dimension. A card with no
  // CustomFieldValue row for a field never matches a specific-value filter on
  // it, only the "is empty" / "is none of" / "has none of" operators (#1847,
  // utils/customFieldFilter.ts). Exception (#1848): a checkbox field treats a
  // missing row as "false", since unchecking deletes the row.
  // #1392 — only a person field is given the directory, so a dropdown choice named "me" stays a choice.
  const personFieldIds = new Set((customFieldDefs ?? []).filter((d) => d.field_type === "person").map((d) => d.id));
  for (const [idStr, cf] of Object.entries(filters.customFields)) {
    if (!isCustomFieldFilterActive(cf)) continue;
    const fieldId = Number(idStr);
    const isCheckbox = checkboxFieldIds.has(fieldId);
    tests.push((card) => {
      let cardValue = card.custom_field_values.find((v) => v.field_definition === fieldId)?.value;
      // #1848 — a checkbox row is only stored when set and clearing deletes it
      // (CustomFieldValue docstring), so a missing row means unchecked: it must
      // match a "No" ("false") filter rather than nothing.
      if (cardValue === undefined && cf.kind === "choice" && isCheckbox) cardValue = "false";
      // #2653 — a dimension's Resolution (OR-ed with the exact choices),
      // Unassigned and Stale filters ride on the legacy "is any of" entry.
      if (cf.kind === "choice" && !hasChoiceOperator(cf) && isDimensionFilterActive(cf)) {
        const exactMatch = cardValue !== undefined && cf.values.includes(cardValue);
        return matchesDimensionFilter(card, fieldId, cf, exactMatch, dimensionContext);
      }
      return matchesCustomFieldFilter(cf, cardValue, todayStr, personFieldIds.has(fieldId) ? people : undefined);
    });
  }

  const matchAny = filters.cardJoin === "or";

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

      if (tests.length === 0) return true;
      return matchAny ? tests.some((t) => t(card)) : tests.every((t) => t(card));
    })
    .map((c) => c.id);
}

function getTodayStr(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function getNextWeekStr(todayStr: string): string {
  const nextWeekMs = new Date(todayStr + "T00:00:00Z").getTime() + 7 * 86_400_000;
  const nw = new Date(nextWeekMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${nw.getUTCFullYear()}-${pad(nw.getUTCMonth() + 1)}-${pad(nw.getUTCDate())}`;
}
