/**
 * Helpers for EntryResolveDialog (#2571), kept out of the component file so
 * React fast refresh keeps working (a component module exports only components).
 */
import type { Card, CustomFieldDefinition, CustomFieldSet, EntryUnmetItem } from "../../types";
import { formatComparisonOperand } from "../../utils/entryRequirementsEditor";

/** What "Fill in" on the Move popover or the peek's Move form hands the board's EntryResolveDialog (#2571). */
export interface EntryFillTarget {
  cardId: number;
  /** The move the surface was refused: "Save and move" sends exactly this, never the toast's pending move. */
  columnId: number;
  swimlaneId: number;
  position: number;
  gatesPassed?: number;
  /** The refused target column, whose requirements the dialog lists (never the card's current column). */
  columnName: string;
  unmet: EntryUnmetItem[];
}

/** Inside the dialog (Escape 40), its editors' menus close first (frontend/CLAUDE.md § Escape priorities). */
export const ENTRY_RESOLVE_EDITOR_ESCAPE = 44;

/** The short rule under an unmet field's editor: "Must be more than 50,000" (#2571). */
export function requirementHint(item: EntryUnmetItem, field?: CustomFieldDefinition): string {
  const bound = () => formatComparisonOperand(item.operand, field);
  switch (item.operator) {
    case "gt": return `Must be more than ${bound()}`;
    case "gte": return `Must be at least ${bound()}`;
    case "lt": return `Must be less than ${bound()}`;
    case "lte": return `Must be at most ${bound()}`;
    case "min_count": {
      const n = Number(item.operand);
      return `Choose at least ${item.operand ?? ""} option${n === 1 ? "" : "s"}`;
    }
    case "satisfied": return "Must be done";
    default: return "Required";
  }
}

export interface UnmetEditor {
  item: EntryUnmetItem;
  /** The fields to fill: one for a field rule, a set's empty fields for `set_complete`. */
  fields: CustomFieldDefinition[];
}

/**
 * The editors for the unmet requirements, in the server's order. A field the
 * board no longer defines is dropped from the editors (the label still lists it).
 */
export function unmetEditors(
  unmet: EntryUnmetItem[], card: Pick<Card, "custom_field_values">,
  definitions: CustomFieldDefinition[], sets: CustomFieldSet[] = [],
): UnmetEditor[] {
  const filled = new Set(card.custom_field_values.filter((v) => v.value !== "").map((v) => v.field_definition));
  return unmet.map((item) => {
    if (item.operator === "set_complete") {
      const set = sets.find((s) => s.uid === item.field_set_uid);
      const fields = set ? definitions.filter((d) => d.field_set === set.id && !filled.has(d.id)) : [];
      return { item, fields };
    }
    const field = definitions.find((d) => d.uid === item.field_uid);
    return { item, fields: field ? [field] : [] };
  });
}

/**
 * Window event telling BoardView that the viewer saved a card outside it: App hosts "Fill in" (#2571), and the lane
 * order has to know the save is the viewer's own (#3508). `detail: { cardId, version }`, the version being the saved
 * card's, which its socket frame carries too; fire it after applying the card.
 */
export const OWN_CARD_SAVED_EVENT = "visiban:own-card-saved";

export function announceOwnCardSaved(card: { id: number; version: number }): void {
  window.dispatchEvent(new CustomEvent(OWN_CARD_SAVED_EVENT, { detail: { cardId: card.id, version: card.version } }));
}
