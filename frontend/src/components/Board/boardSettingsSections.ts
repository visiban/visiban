// Section model and "Find a setting" index for Board settings (#2436).
// Kept out of BoardSettingsModal.tsx so adding a setting is one line here and the
// modal shell stays small.

export type SettingsSection =
  | "members"
  | "display"
  | "cards"
  | "rules"
  | "fields"
  | "field-sets"
  | "swimlane-fields"
  | "swimlane-values"
  | "summary-widgets"
  | "sharing"
  | "webhooks"
  | "lens"
  | "export"
  | "danger";

/** Deep-link values accepted by `initialTab`. `data` predates the split (#2436) and maps to Export. */
export type SettingsInitialSection = SettingsSection | "data";

export function resolveInitialSection(t: SettingsInitialSection | undefined): SettingsSection | undefined {
  return t === "data" ? "export" : t;
}

export const SECTION_GROUPS: { label: string; sections: SettingsSection[] }[] = [
  { label: "Board", sections: ["display", "cards", "rules"] },
  { label: "Fields", sections: ["fields", "field-sets", "swimlane-fields", "swimlane-values", "summary-widgets"] },
  { label: "Access", sections: ["members", "sharing"] },
  { label: "Integrations", sections: ["webhooks", "lens"] },
  { label: "Data", sections: ["export", "danger"] },
];

export const SECTION_LABELS: Record<SettingsSection, string> = {
  display: "Display",
  cards: "Cards",
  rules: "Rules & limits",
  fields: "Card fields",
  "field-sets": "Field sets",
  "swimlane-fields": "Swimlane fields",
  "swimlane-values": "Swimlane values",
  "summary-widgets": "Summary widgets",
  members: "Members",
  sharing: "Sharing",
  webhooks: "Webhooks",
  lens: "Issue lens",
  export: "Export",
  danger: "Danger zone",
};

export interface SettingEntry {
  section: SettingsSection;
  label: string;
  /** Extra words that should find this setting. */
  keywords: string;
  /** What to scroll to and highlight inside the section: an exact `aria-label`, or the start of a heading/label's text. Omitted: the top of the section. */
  target?: string;
}

export const SETTINGS_INDEX: SettingEntry[] = [
  // #2891: Board settings → Cards, one entry per row (targets are the row names).
  { section: "cards", label: "Card sections", keywords: "card sections hide show priority due weight checklist", target: "Card sections" },
  { section: "cards", label: "Card sections: preview", keywords: "card sections preview face opened card hidden", target: "Preview" },
  { section: "cards", label: "Card sections: start from a setup", keywords: "setup preset dates checklist everything minimal custom card sections", target: "Start from a setup" },
  { section: "cards", label: "Card sections: Priority", keywords: "card section priority hide show", target: "Priority" },
  { section: "cards", label: "Card sections: Due date", keywords: "card section due date hide show", target: "Due date" },
  { section: "cards", label: "Card sections: Weight", keywords: "card section weight size points hide show", target: "Weight" },
  { section: "cards", label: "Card sections: Checklist", keywords: "card section checklist items next action hide show", target: "Checklist" },
  { section: "cards", label: "Card sections: Child cards", keywords: "card section child cards children parent", target: "Child cards" },
  { section: "cards", label: "Card sections: Relations", keywords: "card section relations blocks blocked relates hide show", target: "Relations" },
  { section: "cards", label: "Card sections: Pull / merge requests", keywords: "card section pull merge request pr mr reference hide show", target: "Pull / merge requests" },
  { section: "cards", label: "Card sections: Checks", keywords: "card section checks dimensions tracks readiness hide show", target: "Checks" },
  { section: "cards", label: "Card sections: Image on the card face", keywords: "cover image picture strip", target: "Image on the card face" },
  { section: "display", label: "Card density", keywords: "compact comfortable spacing", target: "Card density" },
  { section: "display", label: "Use my own density", keywords: "personal density override my view browser", target: "Use my own density" },
  { section: "display", label: "Your personal density override", keywords: "density personal", target: "Your personal density override" },
  { section: "display", label: "Board default preset", keywords: "preset layout default", target: "Board default preset" },
  { section: "display", label: "Columns", keywords: "hide show column visibility", target: "Columns" },
  { section: "display", label: "Swimlanes", keywords: "hide show lane visibility", target: "Swimlanes" },
  { section: "display", label: "Lane order", keywords: "swimlane board order my view personal who changed last", target: "Lane order" },
  { section: "rules", label: "Enforce WIP limits", keywords: "wip work in progress limit block", target: "Enforce WIP limits" },
  { section: "rules", label: "Hard mode (no admin override)", keywords: "wip strict override", target: "Hard mode (no admin override)" },
  { section: "rules", label: "Let a card's assignee move it anyway", keywords: "assignee override wip weight limit bypass", target: "Let a card's assignee move it anyway" },
  { section: "rules", label: "Enforce weight limits", keywords: "weight limit points", target: "Enforce weight limits" },
  { section: "rules", label: "Show at-limit WIP indicator", keywords: "wip indicator at limit", target: "Show at-limit WIP indicator" },
  { section: "rules", label: "Limit enforcement", keywords: "wip weight limits enforce block", target: "Limit enforcement" },
  { section: "rules", label: "Class of service", keywords: "class expedite fixed date standard wip limit dropdown", target: "Class of service" },
  { section: "rules", label: "Swimlane rollup", keywords: "lane rollup total number field", target: "Swimlane rollup" },
  { section: "rules", label: "Stale card threshold", keywords: "stale aging days old", target: "Stale card threshold" },
  { section: "rules", label: "Stale threshold by column", keywords: "column stale after never goes stale per column", target: "By column" },
  { section: "rules", label: "Column rules", keywords: "always show column rules lock stale threshold entry requirements members", target: "Always show column rules on this board" },
  { section: "rules", label: "Column rules heading", keywords: "column rules", target: "Column rules" },
  { section: "rules", label: "Card aging", keywords: "stale heatmap age", target: "Card aging settings" },
  { section: "rules", label: "Heatmap warning percentage", keywords: "heatmap aging warning", target: "Heatmap warning percentage" },
  { section: "rules", label: "Flow metrics: cycle time starts at", keywords: "cycle time commitment point column lead time", target: "Cycle time starts at" },
  { section: "rules", label: "Flow metrics: time zone for days and weeks", keywords: "time zone timezone utc throughput days weeks calendar", target: "Time zone for days and weeks" },
  { section: "rules", label: "Flow metrics", keywords: "cycle time lead time commitment point time zone", target: "Flow metrics" },
  { section: "rules", label: "Column policies", keywords: "policy policies entry criteria definition of done column guidance", target: "Column policies" },
  { section: "rules", label: "Entry requirements", keywords: "entry requirements required fields gate block warn hard column conditions", target: "Entry requirements" },
  { section: "rules", label: "Entry requirements: column to edit", keywords: "entry requirements column stage", target: "Column to edit" },
  { section: "rules", label: "Entry requirements on", keywords: "entry requirements enable disable off", target: "Requirements on" },
  { section: "rules", label: "Entry requirements: when a card doesn't meet them", keywords: "entry requirements mode warn block hard override", target: "When a card doesn’t meet them" },
  { section: "rules", label: "Child cards", keywords: "parent children subtasks", target: "Child cards" },
  { section: "rules", label: "Cards on this board can have children", keywords: "parent children subtasks hierarchy child cards switch", target: "Cards on this board can have children" },
  { section: "rules", label: "Parent card name", keywords: "parent name initiative opportunity release terminology what do you call", target: "What do you call a parent card on this board?" },
  { section: "rules", label: "Parent card name: singular", keywords: "parent name singular initiative opportunity release", target: "Singular" },
  { section: "rules", label: "Parent card name: plural", keywords: "parent name plural initiatives opportunities releases", target: "Plural" },
  { section: "rules", label: "Where new child cards go", keywords: "add child default child board preference", target: "Where new child cards go" },
  { section: "rules", label: "Health status", keywords: "health review off track", target: "Health status" },
  { section: "rules", label: "Calculate health status automatically", keywords: "health automatic nightly rating", target: "Calculate health status automatically" },
  { section: "rules", label: "Off track at", keywords: "health flagged cards threshold", target: "Off track at" },
  { section: "rules", label: "Recompute now", keywords: "health refresh recalculate rating", target: "Recompute now" },
  { section: "rules", label: "Review status every", keywords: "health review reminder days", target: "Review status every" },
  { section: "fields", label: "Card fields", keywords: "custom field definitions add edit", target: undefined },
  { section: "fields", label: "Add card field", keywords: "new custom field create", target: "+ Add field" },
  { section: "field-sets", label: "Field sets", keywords: "group custom fields blocks meddic", target: "Field sets" },
  { section: "field-sets", label: "New field set", keywords: "add create group of fields", target: "New field set" },
  { section: "field-sets", label: "Copy a field set from another board", keywords: "copy import field set", target: "Copy from another board" },
  { section: "swimlane-fields", label: "Swimlane fields", keywords: "lane custom field definitions", target: undefined },
  { section: "swimlane-fields", label: "Add swimlane field", keywords: "new lane custom field create", target: "+ Add field" },
  { section: "swimlane-fields", label: "Show field names on row chips", keywords: "lane chips names", target: "Show field names on row chips" },
  { section: "swimlane-fields", label: "In lane details up to", keywords: "swimlane details limit cap fields", target: "In lane details up to" },
  { section: "swimlane-fields", label: "Same for all swimlanes", keywords: "swimlane field order per lane own order", target: "Same for all swimlanes" },
  { section: "swimlane-fields", label: "Field order for", keywords: "swimlane lane own order reorder fields reset board order", target: "Field order for" },
  { section: "swimlane-values", label: "Swimlane values", keywords: "computed total average minimum maximum count sum lane band", target: "Swimlane values" },
  { section: "swimlane-values", label: "Values, in band order", keywords: "reorder computed lane values", target: "Values, in band order" },
  { section: "swimlane-values", label: "Add swimlane value", keywords: "new computed total average create", target: "Add value" },
  { section: "summary-widgets", label: "Summary widgets", keywords: "widget table totals report group by column swimlane dropdown computed values", target: "Summary widgets" },
  { section: "summary-widgets", label: "Widgets, in Summary order", keywords: "reorder summary widgets order", target: "Widgets, in Summary order" },
  { section: "summary-widgets", label: "Add widget", keywords: "new summary widget", target: "Add widget" },
  { section: "members", label: "Members and roles", keywords: "invite people role access link", target: undefined },
  { section: "members", label: "Role descriptions", keywords: "roles permissions viewer member admin", target: "Role descriptions" },
  { section: "members", label: "Moderator", keywords: "moderator entitlement role member", target: "Moderator" },
  { section: "members", label: "Invite by email", keywords: "invite email address people add", target: "Invite by email" },
  { section: "members", label: "Invite email address", keywords: "invite email address", target: "Email address" },
  { section: "members", label: "Pending invites", keywords: "invite link outstanding expires revoke", target: "Pending invites" },
  { section: "sharing", label: "Public sharing", keywords: "share link read-only anonymous", target: "Public sharing" },
  { section: "sharing", label: "Enable public share link", keywords: "share link public anonymous turn on", target: "Enable public share link" },
  { section: "sharing", label: "Share link expires in", keywords: "share link expiry ttl expires in", target: "Expires in" },
  { section: "webhooks", label: "Webhooks", keywords: "integration endpoint secret notify", target: "Webhooks" },
  { section: "webhooks", label: "Add webhook", keywords: "integration endpoint new create", target: "Add webhook" },
  { section: "lens", label: "Issue board lens", keywords: "github gitlab repository issues read-only", target: "Issue board lens" },
  { section: "lens", label: "Connect a repository", keywords: "github gitlab repository issues lens", target: "Connect a repository" },
  { section: "export", label: "Export board", keywords: "download json csv backup", target: "Export board" },
  { section: "export", label: "Export format", keywords: "json csv download type", target: "Export format" },
  { section: "export", label: "Who can export", keywords: "permission role threshold", target: "Who can export" },
  { section: "export", label: "Export permission", keywords: "who can export role", target: "Export permission" },
  { section: "export", label: "Export history", keywords: "past exports audit who downloaded", target: "Export history" },
  { section: "danger", label: "Delete board", keywords: "remove permanently danger", target: "Danger zone" },
];

/** The React key and identity of a result: one per section and label. */
export function settingKey(e: Pick<SettingEntry, "section" | "label">): string {
  return `${e.section}-${e.label.toLowerCase()}`;
}

/** Entries whose section is available to this viewer, matching every typed word against label, section name and keywords. */
export function findSettings(query: string, available: ReadonlySet<SettingsSection>): SettingEntry[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  // A section that already has an index entry under its own name (Card fields, Swimlane fields,
  // Webhooks) gets no second, synthetic one: the pair would list the same row twice and share a key.
  const indexed = new Set(SETTINGS_INDEX.map((element) => settingKey(element)));
  const sectionEntries: SettingEntry[] = Array.from(available)
    .map((section) => ({ section, label: SECTION_LABELS[section], keywords: "section" }))
    .filter((e) => !indexed.has(settingKey(e)));
  return [...sectionEntries, ...SETTINGS_INDEX]
    .filter((e) => available.has(e.section))
    .filter((e) => {
      const hay = `${e.label} ${SECTION_LABELS[e.section]} ${e.keywords}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    })
    .slice(0, 8);
}

/** Finds the control a search result points at. */
export function locateSettingTarget(root: HTMLElement, target: string | undefined): HTMLElement | null {
  if (!target) return null;
  const byLabel = Array.from(root.querySelectorAll<HTMLElement>("[aria-label]")).find((el) => {
    const name = el.getAttribute("aria-label");
    // A select's trigger is named "<selected value>, <label>" (#3067, label in name), or still
    // "<label>: <selected value>" (a prefix match) on a control that has not moved to that form.
    return name === target || (name !== null && (name.startsWith(`${target}: `) || name.endsWith(`, ${target}`)));
  });
  if (byLabel) return byLabel;
  const lower = target.toLowerCase();
  // Buttons and h4s are searched too, so an action ("Recompute now") or a sub-heading ("Invite by email") can be a target.
  const textual = Array.from(root.querySelectorAll<HTMLElement>("h3, h4, legend, label, button, span")).find((el) =>
    (el.textContent ?? "").trim().toLowerCase().startsWith(lower),
  );
  if (!textual) return null;
  return textual.tagName === "LEGEND" ? (textual.parentElement ?? textual) : textual;
}
