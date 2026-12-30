/**
 * A whole field list read from the server (a re-read, a reorder reply) can predate a save made while it was
 * out (#3524). Takes the server's row, except for a field that was saving when the list was asked for (`busy`)
 * or whose local row changed since (`asked` against `now`): that one keeps the local row, at the server's position.
 */
export function mergeRead<T extends { id: number; position: number }>(read: T[], asked: T[], now: T[], busy: ReadonlySet<number>): T[] {
  const askedIds = new Set(asked.map((f) => f.id));
  const merged = read.flatMap((r) => {
    const local = now.find((f) => f.id === r.id);
    if (!local) return askedIds.has(r.id) ? [] : [r];
    return busy.has(r.id) || !asked.includes(local) ? [{ ...local, position: r.position }] : [r];
  });
  // Created here since the list was asked for.
  return [...merged, ...now.filter((f) => !askedIds.has(f.id) && !read.some((r) => r.id === f.id))];
}
