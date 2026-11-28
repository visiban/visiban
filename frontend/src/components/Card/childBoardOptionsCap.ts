import type { ChildBoardOptions, UnavailableChildBoard } from "../../types";
/**
 * "Showing 100 of 240 boards" (#2449): the child board options lists are capped at 100 by name, and the
 * server says how many qualify in all. Null when the list is complete, or from a server that sends no total.
 */
export function boardsCapLine(shown: number, total: number | undefined): string | null {
  if (typeof total !== "number" || total <= shown) return null;
  return `Showing ${shown} of ${total} boards, by name.`;
}

/**
 * "Showing 100 of 130 boards that can't take children yet, by name." (#2720): the `unavailable` list is capped like
 * `boards`, and `unavailable_total` counts it all. Same wording rule as `boardsCapLine`; null when the list is
 * complete or the server sends no total.
 */
export function unavailableCapLine(shown: number, total: number | undefined): string | null {
  if (typeof total !== "number" || total <= shown) return null;
  return `Showing ${shown} of ${total} boards that can't take children yet, by name.`;
}

/**
 * The boards Link existing offers when the parent has no fixed child board and no default (#2721). Linking an
 * existing card creates nothing, so the link write (`resolve_link_child_board`) checks only the tier and the viewer's
 * role, never the first column. `unavailable` holds the same tier and role (member or higher) as `boards`, so a
 * `first_column_closed` board there is one the link write accepts. A board with no column or no swimlane is left
 * out: a card needs both, so it holds nothing to link. The server enforces access on every link either way; this
 * only stops the chooser hiding a board the write would take. By name, as the server sorts.
 */
export function linkableChildBoards(o: Pick<ChildBoardOptions, "boards" | "unavailable">): { id: number; name: string }[] {
  const rows = [
    ...o.boards.map((b) => ({ id: b.id, name: b.name })),
    ...(o.unavailable ?? []).filter((u) => u.reason === "first_column_closed").map((u) => ({ id: u.id, name: u.name })),
  ];
  return rows.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.id - b.id);
}

/**
 * Link existing's cap line (#2724). Its list is built from two capped lists (`boards` and the `first_column_closed`
 * rows of `unavailable`), so when either was cut the list may miss a board the link write would accept. The hidden
 * rows may be ones linking can't use (no column, no swimlane), so the line never claims an exact count. Null when
 * neither list was cut, or the server sends no totals.
 */
export function linkableCapLine(o: Pick<ChildBoardOptions, "boards" | "boards_total" | "unavailable" | "unavailable_total">): string | null {
  const boardsCut = boardsCapLine(o.boards.length, o.boards_total);
  const unavailableCut = unavailableCapLine((o.unavailable ?? []).length, o.unavailable_total);
  if (!boardsCut && !unavailableCut) return null;
  // Count-free: the chooser merges both lists, so no N-of-M here would match what the select shows (ux-review #2724).
  return "This list may be incomplete. Boards you can link from may be missing.";
}

/**
 * Why a board the viewer may add cards to cannot take a child yet (#2719), in plain words. The server's rule
 * (`_child_rule_failure`): a board with no columns, a board with no swimlanes (a card needs one), or a first column
 * that doesn't allow new cards (Add child puts the card there). An unknown reason from a newer server still reads.
 */
export function unavailableReasonCopy(reason: string): string {
  switch (reason) {
    case "no_swimlane":
      return "add a swimlane first";
    case "first_column_closed":
      return "its first column doesn't allow new cards";
    case "no_column":
      return "add a column first";
    default:
      return "it can't take children yet";
  }
}

/**
 * A board that can't take a child yet as a disabled `SelectDropdown` option (#2719, owner decision 2026-11-27): it
 * stays in the chooser, muted, with what to fix as its second line, after the boards that can be picked (#1692).
 */
export function unavailableOption(board: UnavailableChildBoard): { value: string; label: string; disabled: true; description: string } {
  const why = unavailableReasonCopy(board.reason);
  return { value: String(board.id), label: board.name, disabled: true, description: why.charAt(0).toUpperCase() + why.slice(1) };
}
