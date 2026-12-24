// Per-board card section switches (#2891, slice 5a of #2887).
//
// Display only: a section that is off is hidden on the card face, the summary
// and the opened card. Nothing is deleted, and signals (Overdue, Due soon,
// Blocked) still derive from the stored fields. A missing map (an older server
// or a cached payload) or a missing key reads as on, so absent input can only
// ever show more, never hide.
import { createContext, useContext, useMemo } from "react";
import type { BoardFull, Card, CardSections } from "../../types";

export const CARD_SECTION_KEYS = [
  "priority",
  "due_date",
  "weight",
  "checklist",
  "child_cards",
  "relations",
  "pull_requests",
  "dimensions",
] as const satisfies readonly (keyof CardSections)[];

export type CardSectionKey = (typeof CARD_SECTION_KEYS)[number];

export const ALL_SECTIONS_ON: CardSections = {
  priority: true,
  due_date: true,
  weight: true,
  checklist: true,
  child_cards: true,
  relations: true,
  pull_requests: true,
  dimensions: true,
};

/** The full switch map for whatever the server sent; anything missing or non-boolean is on. */
export function resolveCardSections(value: Partial<CardSections> | null | undefined): CardSections {
  const out: CardSections = { ...ALL_SECTIONS_ON };
  if (value && typeof value === "object") {
    for (const key of CARD_SECTION_KEYS) {
      if (typeof value[key] === "boolean") out[key] = value[key] as boolean;
    }
  }
  return out;
}

/**
 * Starting setups (#2891): client-side lists that only set switches. Stored
 * nowhere and carrying no meaning of their own (#1146). Child cards is its own
 * setting (`cards_can_have_children`), so a setup never touches it.
 */
export interface CardSectionSetup {
  id: "dates-and-checklist" | "everything" | "minimal";
  name: string;
  description: string;
  on: CardSectionKey[];
}

export const SETUP_KEYS: CardSectionKey[] = CARD_SECTION_KEYS.filter((k) => k !== "child_cards");

export const CARD_SECTION_SETUPS: CardSectionSetup[] = [
  { id: "dates-and-checklist", name: "Dates and checklist", description: "A due date and a checklist; nothing else to fill in.", on: ["due_date", "checklist"] },
  { id: "everything", name: "Everything", description: "Every section, for teams that size, prioritize and link work.", on: SETUP_KEYS },
  { id: "minimal", name: "Minimal", description: "Just a due date. The card is mostly its title.", on: ["due_date"] },
];

/** The switches a setup sets (every setup key, on or off). */
export function setupPatch(setup: CardSectionSetup): Partial<CardSections> {
  return Object.fromEntries(SETUP_KEYS.map((k) => [k, setup.on.includes(k)])) as Partial<CardSections>;
}

/** The setup the switches match exactly, or "custom". */
export function matchSetup(sections: CardSections): CardSectionSetup["id"] | "custom" {
  const match = CARD_SECTION_SETUPS.find((s) => SETUP_KEYS.every((k) => sections[k] === s.on.includes(k)));
  return match ? match.id : "custom";
}

/** One row of Board settings → Cards: name, description and where it shows (the #2891 table). */
export interface RowSpec {
  key: CardSectionKey;
  name: string;
  /** What the card itself calls the section, when that is not `name` (#2974). */
  cardName?: string;
  description: string;
  where: string;
  /** Noun for the "N cards have … values" warning. */
  noun: string;
  /** Whether a card has a saved value in this section; omitted when the board payload cannot tell. */
  hasValue?: (card: Card, dimensionIds: Set<number>) => boolean;
}

export const CARD_SECTION_ROWS: RowSpec[] = [
  { key: "priority", name: "Priority", description: "Low to Urgent.", where: "Face: only High and Urgent · Card: About", noun: "priority", hasValue: (c) => c.priority !== "medium" },
  { key: "due_date", name: "Due date", description: "One date the work is due by. Drives Overdue and Due soon.", where: "Face: footer, or the lead signal · Card: first screen", noun: "due date", hasValue: (c) => !!c.due_date },
  { key: "weight", name: "Weight", description: "A size number. Can drive column and swimlane limits.", where: "Face: before the due date, only when limits use weight · Card: first screen when limits use it, else About", noun: "weight", hasValue: (c) => c.weight > 1 },
  { key: "checklist", name: "Checklist", description: "Items with an optional owner and date. The first open item is the Next action.", where: "Face: count · Card: Progress", noun: "checklist", hasValue: (c) => c.checklist_total > 0 },
  { key: "child_cards", name: "Child cards", description: "Same setting as Child cards settings, with its own turn-off rules.", where: "Face: rollup count · Card: first screen and the Children tab", noun: "child card" },
  { key: "relations", name: "Relations", description: "Blocks, blocked by, relates to.", where: "Face: never; blocking shows as Blocked · Card: Connected", noun: "relation" },
  { key: "pull_requests", name: "Pull / merge requests", description: "Links recognized as pull or merge requests show their reference.", where: "Face: first one's reference · Card: Links and files", noun: "pull / merge request", hasValue: (c) => !!c.external_ref },
  { key: "dimensions", name: "Checks", cardName: "To finish", description: "The same checks on every card, each with an owner, next action and target date. For one card's to-dos, use its checklist.", where: "Face: pinned chips · Card: About, under To finish", noun: "check", hasValue: (c, ids) => (c.custom_field_values ?? []).some((v) => ids.has(v.field_definition) && v.value !== "") },
];

/**
 * Why turning Dimensions off is refused, or null: the server's own rules. An
 * entry requirement that needs a dimension to be done (#2831), or a stage that
 * tracks a dimension (owner ruling 2026-12-05).
 */
export function dimensionsLockReason(board: BoardFull): string | null {
  const columns = (board.columns ?? []).filter((c) => c.entry_requirements?.some((r) => r.operator === "satisfied")).map((c) => c.name);
  if (columns.length > 0) {
    return `Entry requirements on ${columns.join(", ")} need a check to be done. Change them in Rules & limits first.`;
  }
  const stages = (board.columns ?? []).filter((c) => (c.tracks?.length ?? 0) > 0).map((c) => c.name);
  return stages.length > 0
    ? `${stages.join(", ")} ${stages.length === 1 ? "shows" : "show"} a check. Remove it in Column settings first.`
    : null;
}

/**
 * `resolveCardSections`, memoized on the map: the same server map gives the same
 * object, so a context value built from it does not change on every render and
 * re-render every memoized CardItem (#2891).
 */
export function useResolvedCardSections(value: Partial<CardSections> | null | undefined): CardSections {
  return useMemo(() => resolveCardSections(value), [value]);
}

/** The board's switches for the card face, provided by BoardView; all on when no provider. */
export const CardSectionsContext = createContext<CardSections>(ALL_SECTIONS_ON);

export function useCardSections(): CardSections {
  return useContext(CardSectionsContext);
}

/**
 * Whether an enforced weight limit exists on the board (`hasActiveWeightLimit`, #2887): a card shows its weight
 * only then. Provided by BoardView; false (no weight) when no provider.
 */
export const WeightLimitActiveContext = createContext<boolean>(false);

export function useWeightLimitActive(): boolean {
  return useContext(WeightLimitActiveContext);
}
