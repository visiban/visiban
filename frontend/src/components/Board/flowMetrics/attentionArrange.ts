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
export const GROUP_OPTIONS: { value: AttentionGroup; label: string }[] = [
  { value: "none", label: "No grouping" },
  { value: "column", label: "Group by column" },
  { value: "swimlane", label: "Group by swimlane" },
  { value: "owner", label: "Group by owner" },
];

/**
 * #3109: the items in display order, each with its group's label (null ungrouped). A stable sort,
 * so equal ages keep the service's order. Groups appear in the order of their first row under the
 * chosen sort (the group holding the oldest card first under Oldest first), rows keep that sort
 * inside a group, and a page cuts the grouped order, so a group can continue on the next page.
 */
export function arrangeAttention<T>(
  items: readonly T[],
  sort: AttentionSort,
  group: AttentionGroup,
  ageOf: (item: T) => number,
  groupOf: (item: T, group: Exclude<AttentionGroup, "none">) => string,
): { item: T; group: string | null }[] {
  const sorted = sort === "default" ? [...items] : [...items].sort((a, b) => (sort === "oldest" ? ageOf(b) - ageOf(a) : ageOf(a) - ageOf(b)));
  if (group === "none") return sorted.map((item) => ({ item, group: null }));
  const groups = new Map<string, T[]>();
  for (const item of sorted) {
    const key = groupOf(item, group);
    const list = groups.get(key) ?? [];
    list.push(item);
    groups.set(key, list);
  }
  return [...groups].flatMap(([key, list]) => list.map((item) => ({ item, group: key })));
}
