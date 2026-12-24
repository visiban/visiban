/**
 * The opened card's "Next action" (#2893): which value it shows, and why.
 *
 * First match wins:
 *  1. the value the owner typed (`Card.next_action`);
 *  2. the first open checklist item, items assigned to the card's owner first, then by due date;
 *  3. the first open child card, on this board or on another board, by due date.
 *
 * Computed here, in the opened card only, never on board load: the board payload
 * carries no checklist rows or children, and fetching them per card would multiply
 * the board's cost. The child step reads only the viewer-scoped children endpoint
 * (`children_for_viewer`, security invariant 10). When that endpoint says the
 * children sit on a board the viewer cannot open (`visible: false`), the panel reads
 * exactly `LINKED_CARD_HIDDEN` and never a title: guards on absent input deny (#1075),
 * so a missing or forbidden child is never treated as "no child" and never leaks.
 * Per-dimension next actions (`CardDimensionPlan.next_action`) are not part of the chain.
 */
import type { CardChecklistItem, CardChildRow, CardChildrenRead } from "../../types";
import { LINKED_CARD_HIDDEN } from "./cardParent";

export const NEXT_ACTION_LABEL = "Next action";

export const NEXT_ACTION_RULE =
  "First match wins: a next action the owner typed · the first open checklist item (assigned to the owner first, then by due date) · the first open child card, on this board or on another board, by due date.";

/** The same rule without the child-card step, for a board whose cards cannot have children and a card with none (#3287). */
export const NEXT_ACTION_RULE_NO_CHILDREN =
  "First match wins: a next action the owner typed · the first open checklist item (assigned to the owner first, then by due date).";

export type NextAction =
  | { kind: "typed"; text: string }
  | { kind: "checklist"; text: string; item: CardChecklistItem; index: number; total: number }
  | { kind: "child"; text: string; child: CardChildRow }
  | { kind: "hidden-child"; text: typeof LINKED_CARD_HIDDEN }
  | { kind: "none" };

/** A null due date sorts after every date; equal dates keep the list order. */
function byDue(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a < b ? -1 : 1;
}

export function firstOpenChecklistItem(
  items: readonly CardChecklistItem[],
  ownerId: number | null | undefined,
): CardChecklistItem | null {
  const open = items.filter((i) => !i.is_checked);
  if (open.length === 0) return null;
  const isOwners = (i: CardChecklistItem) => ownerId != null && i.assignee?.id === ownerId;
  return [...open].sort(
    (a, b) =>
      Number(isOwners(b)) - Number(isOwners(a)) || byDue(a.due_date, b.due_date) || a.position - b.position,
  )[0];
}

/** Open = not archived and not in a done column of the child board. */
export function firstOpenChild(children: CardChildrenRead): CardChildRow | null {
  const doneColumns = new Set((children.board?.columns ?? []).filter((c) => c.is_done).map((c) => c.id));
  const open = children.results.filter((c) => !c.archived && !doneColumns.has(c.column_id));
  if (open.length === 0) return null;
  return [...open].sort((a, b) => byDue(a.due_date, b.due_date) || a.position - b.position)[0];
}

export function resolveNextAction(input: {
  typed: string | null | undefined;
  checklist: readonly CardChecklistItem[];
  ownerId: number | null | undefined;
  children: CardChildrenRead | null | undefined;
}): NextAction {
  const typed = (input.typed ?? "").trim();
  if (typed) return { kind: "typed", text: typed };
  const item = firstOpenChecklistItem(input.checklist, input.ownerId);
  if (item) {
    const ordered = [...input.checklist].sort((a, b) => a.position - b.position);
    return { kind: "checklist", text: item.text, item, index: ordered.indexOf(item) + 1, total: ordered.length };
  }
  const children = input.children;
  if (!children || children.count === 0) return { kind: "none" };
  // The endpoint withholds every row on a board the viewer cannot open: say so, name nothing.
  if (!children.visible) return { kind: "hidden-child", text: LINKED_CARD_HIDDEN };
  const child = firstOpenChild(children);
  return child ? { kind: "child", text: child.title, child } : { kind: "none" };
}

function shortDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00`);
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** The line under the value that says where it came from. */
export function nextActionSourceLine(action: NextAction): string | null {
  switch (action.kind) {
    case "typed":
      return "typed on this card";
    case "checklist": {
      const parts = [`checklist item ${action.index} of ${action.total}`];
      if (action.item.assignee) parts.push(action.item.assignee.display_name || action.item.assignee.username);
      if (action.item.due_date) parts.push(`due ${shortDate(action.item.due_date)}`);
      return parts.join(" · ");
    }
    case "child": {
      const parts = [`child card · ${action.child.column_name}`];
      if (action.child.due_date) parts.push(`due ${shortDate(action.child.due_date)}`);
      return parts.join(" · ");
    }
    case "hidden-child":
      // The value already says it all; a source line would add nothing.
      return null;
    default:
      return null;
  }
}
