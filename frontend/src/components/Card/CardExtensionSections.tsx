import { useId } from "react";
import type { CardExtensionField, CardExtensionGroup, CardExtensionSection } from "../../types";
import { formatDateStr } from "../../utils/date";
import { useCardExtensionSections } from "./useCardExtensionSections";

interface Props {
  boardId: number;
  cardId: number;
  userDateFormat?: string;
}

function readValue(field: CardExtensionField, userDateFormat: string): string | null {
  if (field.display) return field.display;
  if (field.value === null || field.value === "") return null;
  if (field.type === "date" && typeof field.value === "string") return formatDateStr(field.value, userDateFormat);
  return String(field.value);
}

function ExtensionSection({ section, userDateFormat }: { section: CardExtensionSection; userDateFormat: string }) {
  const headingId = useId();
  return (
    <>
      <section role="region" aria-labelledby={headingId} data-testid="card-extension-section" className="flex flex-col gap-2">
        <h3 id={headingId} className="text-xs font-semibold uppercase tracking-wide text-fg-muted">{section.title}</h3>
        <dl className="flex flex-col gap-2">
          {section.fields.map((field) => {
            const shown = readValue(field, userDateFormat);
            return (
              <div key={field.key} className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-x-3 max-sm:grid-cols-1 max-sm:gap-y-0.5">
                <dt className="text-xs font-semibold uppercase tracking-wide text-fg-muted">{field.label}</dt>
                <dd className={`text-sm whitespace-pre-wrap break-words ${shown === null ? "text-fg-muted" : "text-fg-secondary"}`}>
                  {shown ?? "Not set"}
                </dd>
              </div>
            );
          })}
        </dl>
      </section>
      <div className="border-t border-line" />
    </>
  );
}

/**
 * The sections of one `group` (#2905): About, Progress or Connected, each placed last in that Card-tab
 * section. Without `group`, every section. Renders nothing when there are none.
 */
export function CardExtensionSectionList({ sections, group, userDateFormat = "MM/DD/YYYY" }: {
  sections: CardExtensionSection[];
  group?: CardExtensionGroup;
  userDateFormat?: string;
}) {
  const shown = group ? sections.filter((s) => s.group === group) : sections;
  if (shown.length === 0) return null;
  return (
    <div data-testid={group ? `card-extension-group-${group}` : undefined} className="contents">
      {shown.map((s) => <ExtensionSection key={s.id} section={s} userDateFormat={userDateFormat} />)}
    </div>
  );
}

/**
 * The failed read of the extension sections (#2905): one line for all of them, since which groups they
 * belong to is unknown. Fixed copy, because the error text may carry extension content.
 */
export function CardExtensionFailure({ onRetry }: { onRetry: () => void }) {
  return (
    <p className="flex flex-wrap items-center gap-2 text-xs">
      <span role="alert" className="text-danger">Failed to load extension details. Please try again.</span>
      <button
        type="button"
        onClick={onRetry}
        className="inline-flex items-center rounded border border-line-strong px-2 py-0.5 text-xs font-medium text-fg hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11"
      >
        Retry
      </button>
    </p>
  );
}

/**
 * Card-detail extension sections (#2212, experimental): read-only records an in-process extension
 * attaches to a card. Plain text only, no colors of its own. While loading and when there are no
 * sections, NOTHING renders: no heading, placeholder, skeleton or reserved space. A failed read shows
 * `CardExtensionFailure`. The opened card uses `useCardExtensionSections` once, a
 * `CardExtensionSectionList` per group and the failure line last in About.
 */
export default function CardExtensionSections({ boardId, cardId, userDateFormat = "MM/DD/YYYY" }: Props) {
  const { sections, failed, retry } = useCardExtensionSections(boardId, cardId);
  if (failed) return <CardExtensionFailure onRetry={retry} />;
  return <CardExtensionSectionList sections={sections} userDateFormat={userDateFormat} />;
}
