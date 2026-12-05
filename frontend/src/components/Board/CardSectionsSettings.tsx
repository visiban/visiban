// Board settings → Cards (#2891, slice 5a of #2887): which card sections this board uses.
//
// Display only. Turning a section off hides it on the card face, the summary and
// the opened card; it never deletes, refuses or rewrites a saved value, and the
// signals (Overdue, Due soon, Blocked) still derive from the stored fields.
// Child cards is not a switch here: it *is* `cards_can_have_children`, with its
// own turn-off confirm (#2446), and this row links to it.
import { useEffect, useId, useState } from "react";
import type { BoardFull, CardSections } from "../../types";
import {
  CARD_SECTION_ROWS, CARD_SECTION_SETUPS, dimensionsLockReason, matchSetup, resolveCardSections, setupPatch,
} from "./cardSections";

/** The save's error text, or null: a string result, or an axios-shaped error from the board PATCH. */
function saveErrorMessage(result: unknown): string | null {
  if (typeof result === "string") return result || null;
  if (result instanceof Error) {
    const data = (result as Error & { response?: { data?: { card_sections?: unknown; detail?: unknown } } }).response?.data;
    const first = Array.isArray(data?.card_sections) ? data.card_sections[0] : data?.card_sections;
    if (typeof first === "string") return first;
    if (typeof data?.detail === "string") return data.detail;
    return "Couldn't save the card sections. Try again.";
  }
  return null;
}

interface Props {
  board: BoardFull;
  isAdmin: boolean;
  /** PATCHes `{card_sections: patch}`; resolves to an error message, or null/undefined on success. */
  onUpdate?: (patch: { card_sections: Partial<CardSections> }) => void | Promise<unknown>;
  /** Opens Child cards settings (Rules & limits). */
  onOpenChildCards?: () => void;
}

function Switch({ checked, disabled, labelId, describedBy, onToggle, testId }: { checked: boolean; disabled: boolean; labelId: string; describedBy: string; onToggle: () => void; testId: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-disabled={disabled ? true : undefined}
      aria-labelledby={labelId}
      aria-describedby={describedBy}
      data-testid={testId}
      onClick={() => { if (!disabled) onToggle(); }}
      className={`relative inline-flex h-8 w-[52px] shrink-0 items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${checked ? "bg-primary" : "bg-surface-active"} ${disabled ? "cursor-not-allowed opacity-40" : ""}`}
    >
      <span aria-hidden="true" className={`inline-block h-6 w-6 rounded-full bg-fg shadow transition-transform ${checked ? "translate-x-[24px]" : "translate-x-[4px]"}`} />
    </button>
  );
}

export default function CardSectionsSettings({ board, isAdmin, onUpdate, onOpenChildCards }: Props) {
  const baseId = useId();
  const [sections, setSections] = useState<CardSections>(() => resolveCardSections(board.card_sections));
  const [error, setError] = useState<string | null>(null);
  // Follow the server's value (a save, or another admin's change over the socket).
  useEffect(() => { setSections(resolveCardSections(board.card_sections)); }, [board.card_sections]);

  const setup = matchSetup(sections);
  const lockReason = dimensionsLockReason(board);
  const dimensionIds = new Set((board.custom_field_definitions ?? []).filter((d) => d.is_dimension === true).map((d) => d.id));
  const childCardsOn = board.cards_can_have_children;
  const readOnly = !isAdmin || !onUpdate;

  const save = async (patch: Partial<CardSections>) => {
    const before = sections;
    setSections({ ...sections, ...patch });
    setError(null);
    // The full map, not just the patch: the board's optimistic write is a shallow
    // merge, and a partial map would read every unsent key as on until the echo.
    const result = await onUpdate?.({ card_sections: { ...sections, ...patch } });
    const message = saveErrorMessage(result);
    if (message) {
      setSections(before);
      setError(message);
    }
  };

  const hiddenWithValues = CARD_SECTION_ROWS.filter((r) => r.key !== "child_cards" && !sections[r.key]).map((r) => r.name);

  return (
    <div className="flex flex-col gap-6 lg:flex-row" data-testid="card-sections-settings">
      <div className="flex min-w-0 flex-1 flex-col gap-6">
        <p className="text-sm text-fg-secondary">
          Choose what cards on this board can hold. Turning a section off hides it; it never deletes what is already saved.
        </p>

        <fieldset>
          <legend className="mb-2 text-xs font-semibold uppercase tracking-wide text-fg-tertiary">Start from a setup</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {CARD_SECTION_SETUPS.map((s) => {
              const checked = setup === s.id;
              return (
                <label key={s.id} className={`relative flex flex-col gap-1 rounded border p-3 text-sm focus-within:ring-2 focus-within:ring-primary-emphasis ${checked ? "border-primary bg-surface-hover" : "border-line"} ${readOnly ? "cursor-not-allowed" : "cursor-pointer"}`}>
                  <input
                    type="radio"
                    name={`${baseId}-setup`}
                    value={s.id}
                    checked={checked}
                    disabled={readOnly}
                    onChange={() => { void save(setupPatch(s)); }}
                    className="sr-only"
                  />
                  <span className="font-medium text-fg">{s.name}</span>
                  <span className="text-fg-muted">{s.description}</span>
                  <span className="text-xs text-fg-tertiary">On: {s.on.map((k) => CARD_SECTION_ROWS.find((r) => r.key === k)!.name).join(", ")}</span>
                </label>
              );
            })}
            <label className={`relative flex flex-col gap-1 rounded border p-3 text-sm ${setup === "custom" ? "border-primary bg-surface-hover" : "border-line"} cursor-not-allowed`}>
              <input type="radio" name={`${baseId}-setup`} value="custom" checked={setup === "custom"} disabled readOnly className="sr-only" />
              <span className="font-medium text-fg">Custom</span>
              <span className="text-fg-muted">Your own mix. Changing any switch below makes it Custom.</span>
            </label>
          </div>
        </fieldset>

        <section aria-labelledby={`${baseId}-sections`}>
          <h3 id={`${baseId}-sections`} className="mb-2 text-xs font-semibold uppercase tracking-wide text-fg-tertiary">Card sections</h3>
          {error && <p role="alert" className="mb-2 text-sm text-danger">{error}</p>}
          <ul className="flex flex-col divide-y divide-line">
            {CARD_SECTION_ROWS.map((row) => {
              const labelId = `${baseId}-${row.key}-label`;
              const descId = `${baseId}-${row.key}-desc`;
              const reasonId = `${baseId}-${row.key}-reason`;
              if (row.key === "child_cards") {
                return (
                  <li key={row.key} className="flex items-center justify-between gap-4 py-3" data-testid="card-section-child_cards">
                    <div className="min-w-0 flex-1">
                      <span id={labelId} className="block text-sm text-fg-secondary">{row.name}</span>
                      <span id={descId} className="block text-sm text-fg-muted">{row.description}</span>
                      <span className="block text-xs text-fg-tertiary">{row.where}</span>
                      <span className="block text-xs text-fg-muted">{childCardsOn ? "On." : "Off."}</span>
                    </div>
                    {onOpenChildCards && (
                      <button type="button" onClick={onOpenChildCards} className="shrink-0 min-h-11 rounded px-2 text-sm text-primary-emphasis hover:underline focus:outline-none focus:ring-2 focus:ring-primary-emphasis">
                        Child cards settings
                      </button>
                    )}
                  </li>
                );
              }
              const refused = row.key === "dimensions" && sections.dimensions && lockReason !== null;
              const count = !sections[row.key] && row.hasValue ? (board.cards ?? []).filter((c) => row.hasValue!(c, dimensionIds)).length : 0;
              return (
                <li key={row.key} className="flex items-center justify-between gap-4 py-3" data-testid={`card-section-${row.key}`}>
                  <div className="min-w-0 flex-1">
                    <span id={labelId} className="block text-sm text-fg-secondary">{row.name}</span>
                    <span id={descId} className="block text-sm text-fg-muted">{row.description}</span>
                    <span className="block text-xs text-fg-tertiary">{row.where}</span>
                    {refused && <span id={reasonId} className="block text-xs text-warning-on-tint">{lockReason}</span>}
                    {count > 0 && (
                      <span className="block text-xs text-warning-on-tint" data-testid={`card-section-${row.key}-warning`}>
                        {count} {count === 1 ? "card has" : "cards have"} {row.noun} values. They stay saved and show as Hidden on this board.
                      </span>
                    )}
                  </div>
                  <Switch
                    checked={sections[row.key]}
                    disabled={readOnly || refused}
                    labelId={labelId}
                    describedBy={refused ? `${descId} ${reasonId}` : descId}
                    onToggle={() => { void save({ [row.key]: !sections[row.key] }); }}
                    testId={`card-section-switch-${row.key}`}
                  />
                </li>
              );
            })}
            <li className="flex items-center justify-between gap-4 py-3 opacity-60" data-testid="card-section-cover-image">
              <div className="min-w-0 flex-1">
                <span id={`${baseId}-cover-label`} className="block text-sm text-fg-secondary">Image on the card face</span>
                <span id={`${baseId}-cover-desc`} className="block text-sm text-fg-muted">Planned after 1.3: show a card&apos;s first pinned image as a strip at Comfortable and Standard density.</span>
              </div>
              <Switch checked={false} disabled labelId={`${baseId}-cover-label`} describedBy={`${baseId}-cover-desc`} onToggle={() => {}} testId="card-section-switch-cover-image" />
            </li>
          </ul>
        </section>
      </div>

      <aside aria-labelledby={`${baseId}-preview`} className="flex w-full shrink-0 flex-col gap-4 lg:w-72" data-testid="card-sections-preview">
        <h3 id={`${baseId}-preview`} className="text-xs font-semibold uppercase tracking-wide text-fg-tertiary">Preview</h3>
        <div className="rounded border border-line bg-surface p-3 text-sm" data-testid="preview-card-face">
          <p className="text-fg">Update the onboarding guide</p>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-fg-muted">
            {sections.priority && <span className="rounded bg-surface-active px-1.5 py-0.5 text-fg-secondary">High</span>}
            {sections.weight && <span>Weight 3</span>}
            {sections.due_date && <span>Due Jan 15</span>}
            {sections.checklist && <span>✓2/5</span>}
            {sections.pull_requests && <span>!128</span>}
          </div>
        </div>
        <div className="text-sm" data-testid="preview-opened-card">
          <p className="mb-1 text-xs font-semibold text-fg-tertiary">Opened card</p>
          <ul className="flex flex-col gap-1 text-fg-secondary">
            <li>About: {[sections.priority && "Priority", sections.weight && "Weight", sections.dimensions && "Dimensions", "Labels"].filter(Boolean).join(", ")}</li>
            <li>Progress: {sections.checklist ? "Checklist" : "Nothing"}</li>
            <li>Links and files: {[sections.pull_requests && "Pull / merge requests", "Attachments"].filter(Boolean).join(", ")}</li>
            <li>Connected: {[sections.relations && "Relations", childCardsOn && "Child cards"].filter(Boolean).join(", ") || "Nothing"}</li>
          </ul>
        </div>
        <div className="text-sm" data-testid="preview-hidden-values">
          <p className="mb-1 text-xs font-semibold text-fg-tertiary">A card that already had values in a hidden section</p>
          <p className="text-fg-muted">{hiddenWithValues.length > 0 ? `Hidden on this board: ${hiddenWithValues.join(", ")}` : "Nothing is hidden on this board."}</p>
        </div>
      </aside>
    </div>
  );
}
