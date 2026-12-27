/**
 * One record per style guide entry (#1220): the rule it renders and where that rule is written.
 * `file` is relative to `frontend/`, `heading` is the exact heading text.
 * `src/test/styleGuide1220.test.tsx` fails when either stops existing.
 */
export interface RuleLink {
  file: string;
  heading: string;
}

export interface Entry {
  id: "buttons" | "focus-rings" | "dropdown-menus" | "badges" | "empty-state";
  title: string;
  rule: string;
  links: RuleLink[];
}

const INDEX = "CLAUDE.md";
const MENUS = "ui-conventions/overlays-and-menus.md";
const STATUS = "ui-conventions/status-and-feedback.md";

export const ENTRIES: Entry[] = [
  {
    id: "buttons",
    title: "Buttons",
    rule: "Use one of the seven variants and no others. Every Cancel is Quiet. Disabled is 40% opacity with a not-allowed cursor.",
    links: [{ file: INDEX, heading: "Buttons" }],
  },
  {
    id: "focus-rings",
    title: "Focus rings",
    rule: "Use focus:ring-2: the primary color by default, danger for destructive actions, warning for amber confirms. focus-visible: is allowed only where drag-and-drop moves focus, such as a card mid-drag.",
    links: [{ file: INDEX, heading: "Focus ring consistency" }],
  },
  {
    id: "dropdown-menus",
    title: "Dropdown menus",
    rule: "Bordered trigger, bordered surface panel with a shadow, engraved separators between items. A disabled dropdown says why.",
    links: [
      { file: INDEX, heading: "Dropdown menus" },
      { file: MENUS, heading: "Common dropdown primitives" },
    ],
  },
  {
    id: "badges",
    title: "Badges and pills",
    rule: "Priority pills are filled, with readableTextOn() picking the text color. Label chips are tinted. Color never stands alone: every badge carries text.",
    links: [{ file: STATUS, heading: "Badges and labels" }],
  },
  {
    id: "empty-state",
    title: "Empty state",
    rule: "A page or card state that offers an action uses EmptyState from components/Page: a title, an optional sentence and the action. A section-level state uses SectionEmptyState: a muted decorative icon, a heading and an optional sentence. Card detail sub-sections use the one-line form instead.",
    links: [
      { file: STATUS, heading: "Empty states" },
      { file: "ui-conventions/shell-and-navigation.md", heading: "Shared page layouts and parts (#2475)" },
    ],
  },
];
