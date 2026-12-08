/** The opened card's Card-tab sections, in order (#2905, spec #2893). */
export const CARD_SECTION_KEYS = ["about", "progress", "links", "connected"] as const;
export type CardSectionKey = (typeof CARD_SECTION_KEYS)[number];
