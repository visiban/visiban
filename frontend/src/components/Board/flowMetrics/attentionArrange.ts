/**
 * #3109: how the reader orders and groups the list. The service's order (#1358: in progress first,
 * oldest first) stays the default and is never changed: sorting and grouping re-arrange the rows
 * already returned, on this list only, so every other surface reusing that order is unaffected.
 * Not persisted: no nearby Analytics control keeps a choice like this between visits.
 */
export type AttentionSort = "default" | "oldest" | "newest";
export type AttentionGroup = "none" | "column" | "swimlane" | "owner";
export const SORT_OPTIONS: { value: AttentionSort; label: string }[] = [
  { value: "default", label: "Default order" },
  { value: "oldest", label: "Oldest first" },
  { value: "newest", label: "Newest first" },
];
// The trigger reads "Group by: Column" (triggerPrefix), so the options are the bare nouns.
export const GROUP_OPTIONS: { value: AttentionGroup; label: string }[] = [
  { value: "none", label: "None" },
  { value: "column", label: "Column" },
  { value: "swimlane", label: "Swimlane" },
  { value: "owner", label: "Owner" },
];

/** A row's group: `key` is the column uid, swimlane id or owner id, never the name (names are not unique). */
export interface AttentionGroupId {
  key: string;
  label: string;
  /** Where the group stands among others of the same name; it numbers them whatever the sort. */
  order: number;
}

/**
 * #3109: the items in display order, each with its group (null ungrouped). A stable sort, so equal
 * ages keep the service's order. Groups appear in the order of their first row under the chosen
 * sort (the group holding the oldest card first under Oldest first), rows keep that sort inside a
 * group, and a page cuts the grouped order, so a group can continue on the next page. Groups are
 * keyed by id, so two columns (or owners) that share a name stay two groups; their labels then get
 * their position among that name by `order`, "Backend (2)", so a sort never renumbers them (#3133).
 * Swimlane labels arrive already numbered as the lane filter's Lane menu numbers them.
 */
export function arrangeAttention<T>(
  items: readonly T[],
  sort: AttentionSort,
  group: AttentionGroup,
  ageOf: (item: T) => number,
  groupOf: (item: T, group: Exclude<AttentionGroup, "none">) => AttentionGroupId,
): { item: T; group: AttentionGroupId | null }[] {
  const sorted = sort === "default" ? [...items] : [...items].sort((a, b) => (sort === "oldest" ? ageOf(b) - ageOf(a) : ageOf(a) - ageOf(b)));
  if (group === "none") return sorted.map((item) => ({ item, group: null }));
  const groups = new Map<string, { id: AttentionGroupId; list: T[] }>();
  for (const item of sorted) {
    const id = groupOf(item, group);
    const entry = groups.get(id.key) ?? { id, list: [] };
    entry.list.push(item);
    groups.set(id.key, entry);
  }
  const named = new Map<string, number>();
  for (const { id } of groups.values()) named.set(id.label, (named.get(id.label) ?? 0) + 1);
  const seen = new Map<string, number>();
  const nthOf = new Map<string, number>();
  for (const { id } of [...groups.values()].sort((a, b) => a.id.order - b.id.order)) {
    const nth = (seen.get(id.label) ?? 0) + 1;
    seen.set(id.label, nth);
    nthOf.set(id.key, nth);
  }
  return [...groups.values()].flatMap(({ id, list }) => {
    const shown = (named.get(id.label) ?? 0) > 1 ? { ...id, label: `${id.label} (${nthOf.get(id.key)})` } : id;
    return list.map((item) => ({ item, group: shown }));
  });
}
