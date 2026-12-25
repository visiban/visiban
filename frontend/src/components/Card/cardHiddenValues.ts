import type { Card, CardSections } from "../../types";
import { formatDateStr } from "../../utils/date";
import { PRIORITY_OPTIONS } from "../Board/filterOptions";
import { CARD_SECTION_ROWS, type CardSectionKey } from "../Board/cardSections";

/**
 * The values this card holds in sections the board switched off (#2891), as "<Section> <value>".
 * Only sections whose value the card payload can tell (`hasValue` in `CARD_SECTION_ROWS`); Child cards
 * and Relations are left out (Child cards is its own setting; relations are not on the card payload).
 */
export function hiddenCardValues(card: Card, sections: CardSections, dimensionIds: Set<number>, userDateFormat = "MM/DD/YYYY"): { key: CardSectionKey; text: string }[] {
  const out: { key: CardSectionKey; text: string }[] = [];
  for (const row of CARD_SECTION_ROWS) {
    if (row.key === "child_cards" || sections[row.key] || !row.hasValue?.(card, dimensionIds)) continue;
    // "To finish" is a phrase, so it takes a colon before its value; the section names read on without one.
    out.push({ key: row.key, text: `${row.cardName ? `${row.cardName}:` : row.name} ${hiddenValueText(row.key, card, dimensionIds, userDateFormat)}`.trim() });
  }
  return out;
}

function hiddenValueText(key: CardSectionKey, card: Card, dimensionIds: Set<number>, userDateFormat: string): string {
  switch (key) {
    case "priority": return PRIORITY_OPTIONS.find((p) => p.value === card.priority)?.label ?? card.priority;
    case "due_date": return card.due_date ? formatDateStr(card.due_date, userDateFormat) : "";
    case "weight": return String(card.weight);
    case "checklist": return `${card.checklist_done}/${card.checklist_total}`;
    case "pull_requests": return card.external_ref?.ref ?? "";
    case "dimensions": {
      const n = (card.custom_field_values ?? []).filter((v) => dimensionIds.has(v.field_definition) && v.value !== "").length;
      return `${n} set`;
    }
    default: return "";
  }
}
