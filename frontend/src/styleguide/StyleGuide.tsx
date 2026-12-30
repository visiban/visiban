/**
 * The living style guide (#1220): a contributor page, not part of the app bundle.
 * It renders the app's own components and class helpers. Never copy a primitive into this
 * folder; see docs/development/style-guide.md.
 */
import { useState, type ReactNode } from "react";
import { BUTTON_VARIANT_CLASSES, buttonClasses, type ButtonVariant } from "../components/Page/buttonClasses";
import { Button, EmptyState } from "../components/Page/parts";
import SingleSelectDropdown from "../components/Common/SingleSelectDropdown";
import SelectDropdown from "../components/Common/SelectDropdown";
import SectionEmptyState from "../components/Common/SectionEmptyState";
import { MENU_ITEM_FOCUS_RING, MENU_ITEM_FOCUS_RING_DANGER } from "../components/Common/menuItemFocusRing";
import { ChoiceBadge } from "../components/Card/ChoiceValue";
import CustomFieldValueDisplay from "../components/Card/CustomFieldValueDisplay";
import { CHOICE_COLOR_KEYS } from "../constants/choiceColors";
import { PALETTE_COLORS, PRIORITY_COLORS, colorForPriority, colorName, readableTextOn } from "../constants/colors";
import { colorChipStyle } from "../utils/colorContrast";
import { ENTRIES, type Entry } from "./entries";
import { INLINE_MARKUP } from "./inlineMarkup";
import { forceFocus } from "./forceFocus";

const REPO_BLOB = "https://gitlab.com/visiban/visiban/-/blob/main/frontend";

/** GitLab's heading anchor: lowercase, punctuation dropped, spaces to hyphens. */
function anchor(heading: string): string {
  return heading.toLowerCase().replace(/[^\w\s-]/g, "").trim().replace(/\s+/g, "-");
}

const VARIANTS = Object.keys(BUTTON_VARIANT_CLASSES) as ButtonVariant[];
const RING_VARIANTS = ["primary", "danger", "warning"] as const;

function Section({ entry, children }: { entry: Entry; children: ReactNode }) {
  return (
    <section id={entry.id} aria-labelledby={`${entry.id}-title`} className="bg-surface border border-line rounded-lg p-4 space-y-4">
      <div className="space-y-1">
        <h2 id={`${entry.id}-title`} className="text-base font-semibold text-fg">{entry.title}</h2>
        <p className="text-sm text-fg-secondary">{entry.rule}</p>
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          {entry.links.map((l) => (
            <li key={`${l.file}#${l.heading}`}>
              <a
                href={`${REPO_BLOB}/${l.file}#${anchor(l.heading)}`}
                className="inline-block text-info underline rounded break-words focus:outline-none focus:ring-2 focus:ring-primary-emphasis max-sm:py-3 [@media(pointer:coarse)]:py-3"
              >
                frontend/{l.file} § {l.heading}
              </a>
            </li>
          ))}
        </ul>
      </div>
      {children}
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-2">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-tertiary">{label}</h3>
      <div className="flex flex-wrap items-center gap-3">{children}</div>
    </div>
  );
}

const PlusIcon = (
  <svg aria-hidden="true" className="w-4 h-4" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
    <path d="M8 3v10M3 8h10" />
  </svg>
);

function ButtonExample({ variant, disabled }: { variant: ButtonVariant; disabled?: boolean }) {
  const name = disabled ? `${variant}, disabled` : variant;
  return variant === "icon" ? (
    <Button variant="icon" disabled={disabled} aria-label={`Add (${name})`}>{PlusIcon}</Button>
  ) : (
    <Button variant={variant} disabled={disabled}>{name}</Button>
  );
}

function Buttons() {
  return (
    <>
      <Row label="At rest">{VARIANTS.map((v) => <ButtonExample key={v} variant={v} />)}</Row>
      <Row label="Disabled">{VARIANTS.map((v) => <ButtonExample key={v} variant={v} disabled />)}</Row>
    </>
  );
}

function FocusRings() {
  return (
    <>
      <Row label="Live: Tab through these">
        {RING_VARIANTS.map((v) => <Button key={v} variant={v}>{v} ring</Button>)}
        <button type="button" className={`px-3 py-1.5 max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 text-sm text-fg-secondary rounded ${MENU_ITEM_FOCUS_RING}`}>menu item ring</button>
        <button type="button" className={`px-3 py-1.5 max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 text-sm text-danger rounded ${MENU_ITEM_FOCUS_RING_DANGER}`}>destructive menu item ring</button>
      </Row>
      <Row label="Forced, for screenshots (not focusable)">
        {RING_VARIANTS.map((v) => (
          <span key={v} data-testid={`forced-${v}`} className={forceFocus(buttonClasses(v))}>{v} ring</span>
        ))}
        <span className={`px-3 py-1.5 text-sm text-fg-secondary rounded ${forceFocus(MENU_ITEM_FOCUS_RING)}`}>menu item ring</span>
        <span className={`px-3 py-1.5 text-sm text-danger rounded ${forceFocus(MENU_ITEM_FOCUS_RING_DANGER)}`}>destructive menu item ring</span>
      </Row>
    </>
  );
}

const SORTS = [
  { value: "manual", label: "Manual" },
  { value: "due", label: "Due date" },
  { value: "priority", label: "Priority" },
];

function Dropdowns() {
  const [sort, setSort] = useState<string | null>(null);
  const [role, setRole] = useState("member");
  const roles = [
    { value: "member", label: "Member" },
    { value: "admin", label: "Admin" },
    { value: "owner", label: "Owner", disabled: true, description: "Transfer ownership instead" },
  ];
  return (
    <>
      <Row label="SingleSelectDropdown (a filter: pick again to clear)">
        <SingleSelectDropdown label="Sort" options={SORTS} selected={sort} onChange={setSort} />
      </Row>
      <Row label="SelectDropdown (a value, with a disabled option)">
        <SelectDropdown value={role} onChange={setRole} options={roles} size="sm" ariaLabel="Role" />
      </Row>
      <Row label="Disabled: the reason is in its tooltip and accessible name, “Only admins can change roles”">
        <SelectDropdown value="member" onChange={setRole} options={roles} size="sm" ariaLabel="Role (disabled)" disabled disabledReason="Only admins can change roles" />
      </Row>
    </>
  );
}

const FIELD = { field_type: "dropdown" as const, name: "Stage", choices: ["Qualified"], help_text: "", choice_colors: { Qualified: "green" } };

function Badges() {
  return (
    <>
      <Row label="Priority">
        {Object.keys(PRIORITY_COLORS).map((p) => (
          <span key={p} className={INLINE_MARKUP.priorityPill.className} style={{ backgroundColor: colorForPriority(p), color: readableTextOn(colorForPriority(p)) }}>
            {p}
          </span>
        ))}
      </Row>
      <Row label="Label">
        {PALETTE_COLORS.map((color) => (
          <span key={color} className={INLINE_MARKUP.labelChip.className} style={colorChipStyle(color)}>{colorName(color)}</span>
        ))}
      </Row>
      <Row label="Custom field choice (ChoiceBadge)">
        {CHOICE_COLOR_KEYS.map((k) => <ChoiceBadge key={k} colorKey={k}>{k}</ChoiceBadge>)}
      </Row>
      <Row label="Custom field chip (CustomFieldValueDisplay)">
        <CustomFieldValueDisplay definition={FIELD} value="Qualified" variant="row-chip" />
      </Row>
      <p className="text-xs text-fg-muted">
        Priority pills and label chips have no shared component. Their classes are repeated from{" "}
        {INLINE_MARKUP.priorityPill.source} and {INLINE_MARKUP.labelChip.source}, and a test fails if they drift.
      </p>
    </>
  );
}

const InboxIcon = (
  <svg className="w-8 h-8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
    <path d="M3 13l3-8h12l3 8v6H3zM3 13h5l1 3h6l1-3h5" />
  </svg>
);

function EmptyStates() {
  return (
    <>
      <Row label="EmptyState (a page or card, with an action)">
        <div className="w-full">
          <EmptyState headingLevel="h4" icon={InboxIcon} title="No boards yet" description="Create one to start tracking work." action={<Button variant="primary">Create a board</Button>} />
        </div>
      </Row>
      <Row label="SectionEmptyState (a section of a page)">
        <div className="w-full">
          <SectionEmptyState icon={InboxIcon} heading="No webhooks yet" description="Add one to send board events to another system." />
        </div>
      </Row>
    </>
  );
}

const EXAMPLES: Record<Entry["id"], () => ReactNode> = {
  buttons: Buttons,
  "focus-rings": FocusRings,
  "dropdown-menus": Dropdowns,
  badges: Badges,
  "empty-state": EmptyStates,
};

type Theme = "light" | "dark";

/** Same two switches as `ThemeContext`, without writing the viewer's stored preference. */
function applyTheme(theme: Theme) {
  document.documentElement.classList.toggle("dark", theme === "dark");
  document.documentElement.dataset.theme = theme;
}

export default function StyleGuide() {
  const [theme, setTheme] = useState<Theme>(() => (document.documentElement.dataset.theme === "light" ? "light" : "dark"));
  const choose = (next: Theme) => {
    applyTheme(next);
    setTheme(next);
  };
  return (
    <main className="min-h-screen bg-sunken text-fg">
      <div className="max-w-3xl mx-auto p-4 space-y-4">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-xl font-semibold">Visiban style guide</h1>
          <div role="group" aria-label="Theme" className="flex gap-2">
            {(["light", "dark"] as const).map((t) => (
              // A selected state, not a Primary button: Primary is for a page's one main action.
              <button
                key={t}
                type="button"
                aria-pressed={theme === t}
                onClick={() => choose(t)}
                className={`h-9 max-sm:h-11 [@media(pointer:coarse)]:min-h-11 px-3 rounded border border-line-strong text-sm transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${
                  theme === t ? "bg-primary-emphasis/20 text-info-on-tint" : "text-fg-secondary hover:bg-surface-hover"
                }`}
              >
                {t === "light" ? "Light" : "Dark"}
              </button>
            ))}
          </div>
        </header>
        {ENTRIES.map((entry) => {
          const Example = EXAMPLES[entry.id];
          return (
            <Section key={entry.id} entry={entry}>
              <Example />
            </Section>
          );
        })}
      </div>
    </main>
  );
}
