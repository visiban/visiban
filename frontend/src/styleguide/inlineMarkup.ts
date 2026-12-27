/**
 * Pills with no shared component: the app writes this markup inline. The classes are repeated
 * here, and `src/test/styleGuide1220.test.tsx` fails when `source` no longer contains them.
 */
export const INLINE_MARKUP = {
  priorityPill: {
    source: "components/Card/CardItem.tsx",
    className: "text-xs font-semibold shrink-0 capitalize px-1.5 py-0.5 rounded leading-none",
  },
  labelChip: {
    source: "components/Card/CardPeekPopover.tsx",
    className: "cf-choice-badge border text-xs font-semibold px-1 py-0.5 rounded leading-none max-w-full truncate",
  },
} as const;
