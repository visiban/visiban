// Board settings → Cards (#2891, slice 5a of #2887): which card sections this board uses.
//
// Display only. Turning a section off hides it on the card face, the summary and
// the opened card; it never deletes, refuses or rewrites a saved value, and the
// signals (Overdue, Due soon, Blocked) still derive from the stored fields.
// Child cards is not a switch here: it *is* `cards_can_have_children`, with its
// own turn-off confirm (#2446), and this row links to it.
import { useEffect, useId, useRef, useState } from "react";
import type { BoardFull, CardSections, WeightLimitItem, WeightLimitsAction } from "../../types";
import { joinNames, limitName, mergedRows, outcomeMessage, switchSummary } from "./weightLimitsCopy";
import { applyWeightLimits, getWeightLimits } from "../../api/boards";
import { useConfirmAnnouncement } from "../../hooks/useConfirmAnnouncement";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { columnLimitModes, swimlaneLimitModes, weightLimitsSuspended } from "../../utils/placementLimits";
import { buttonClasses } from "../Page/buttonClasses";
import {
  CARD_SECTION_ROWS, CARD_SECTION_SETUPS, dimensionsLockReason, matchSetup, resolveCardSections, setupPatch,
} from "./cardSections";
import ActiveMark from "../Common/ActiveMark";
import { Toggle } from "../Common/Toggle";
import { CheckIcon } from "../Common/StatusIcons";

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

const SETUP_SELECTED = "border-primary-emphasis bg-primary-emphasis/10";

// #2894: the inline choice under the Weight switch sits with the inline
// confirmations (useEscapeStack's 20): above the settings modal, below menus.
export const WEIGHT_CHOICE_ESCAPE_PRIORITY = 20;


interface Props {
  board: BoardFull;
  isAdmin: boolean;
  /** PATCHes `{card_sections: patch}`; resolves to an error message, or null/undefined on success. */
  onUpdate?: (patch: { card_sections: Partial<CardSections> }) => void | Promise<unknown>;
  /** Opens Child cards settings (Rules & limits) and moves focus to that setting. */
  onOpenChildCards?: () => void;
  /** #2894: merges the board fields a weight-limits outcome changed. */
  onMergeBoardFields?: (patch: Partial<BoardFull>) => void;
}

export default function CardSectionsSettings({ board, isAdmin, onUpdate, onOpenChildCards, onMergeBoardFields }: Props) {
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

  // #2894: turning Weight off while a weight limit is enforced, or back on
  // after the limits were switched to card counts, asks first (inline, no dialog).
  const [weightPrompt, setWeightPrompt] = useState<{ kind: "off" | "restore"; limits: WeightLimitItem[] } | null>(null);
  const [weightStatus, setWeightStatus] = useState<string | null>(null);
  // The action whose request is running, or null: only that button shows progress.
  const [weightBusy, setWeightBusy] = useState<WeightLimitsAction | "keep_counts" | null>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const weightSwitchId = `${baseId}-weight-switch`;
  const promptTitleId = `${baseId}-weight-prompt-title`;
  const switchDescId = `${baseId}-weight-prompt-switch`;
  const removeDescId = `${baseId}-weight-prompt-remove`;
  const columns = board.columns ?? [];
  const lanes = board.swimlanes ?? [];
  const activeWeightLimit = (columnLimitModes(board).weight !== null && columns.some((c) => c.weight_limit != null))
    || lanes.some((l) => l.weight_limit != null && swimlaneLimitModes(board, l).weight !== null);
  const restorable = weightLimitsSuspended(board) && (columns.some((c) => c.weight_limit != null) || lanes.some((l) => l.weight_limit != null));

  const closeWeightPrompt = (status: string | null) => {
    setWeightPrompt(null);
    setWeightStatus(status);
    // A failure belongs to the closed choice; it must not resurface as the section's error.
    setError(null);
    // Focus returns to the switch that opened the choice.
    requestAnimationFrame(() => document.getElementById(weightSwitchId)?.focus());
  };
  useEscapeStack(() => {
    if (!weightPrompt) return false;
    // Swallowed while a request runs: closing would read as a cancel (#2054).
    if (weightBusy) return true;
    closeWeightPrompt(weightPrompt.kind === "off" ? outcomeMessage("keep_weight", weightPrompt.limits) : null);
    return true;
  }, WEIGHT_CHOICE_ESCAPE_PRIORITY);
  useConfirmAnnouncement(weightPrompt
    ? (weightPrompt.kind === "off" ? "This board limits work by weight." : `Restore the ${weightPrompt.limits.length} weight limits?`)
    : weightStatus);
  useEffect(() => { if (weightPrompt) primaryRef.current?.focus(); }, [weightPrompt]);

  const openWeightPrompt = async (kind: "off" | "restore") => {
    setError(null);
    setWeightStatus(null);
    try {
      const state = await getWeightLimits(board.id);
      if (kind === "off" && !state.active) return false;
      if (kind === "restore" && !state.restorable) return false;
      setWeightPrompt({ kind, limits: state.limits });
    } catch {
      setError("Failed to load the weight limits. Please try again.");
    }
    return true;
  };

  const chooseWeight = async (action: WeightLimitsAction) => {
    if (!weightPrompt || weightBusy) return;
    setWeightBusy(action);
    // Emptying the slot first lets an identical second failure be announced again.
    setError(null);
    try {
      const result = await applyWeightLimits(board.id, action);
      const nextSections = resolveCardSections(result.board.card_sections);
      setSections(nextSections);
      onMergeBoardFields?.({
        enforce_weight_limits: result.board.enforce_weight_limits,
        weight_limits_suspended: result.board.weight_limits_suspended,
        card_sections: nextSections,
        ...mergedRows(board, result),
      });
      closeWeightPrompt(outcomeMessage(action, result.limits));
    } catch {
      setError("Failed to change the weight limits. Please try again.");
    } finally {
      setWeightBusy(null);
    }
  };

  const keepCardCounts = async () => {
    if (!weightPrompt || weightBusy) return;
    const limits = weightPrompt.limits;
    // A Keep that writes follows the same rule as the other outcomes: progress on
    // the clicked button, close only on success, the error stays in the group.
    setWeightBusy("keep_counts");
    const ok = await saveSections({ weight: true });
    setWeightBusy(null);
    if (ok) closeWeightPrompt(outcomeMessage("keep_counts", limits));
  };

  const save = async (patch: Partial<CardSections>) => {
    if (isAdmin && patch.weight === false && sections.weight && activeWeightLimit) {
      const { weight: _weight, ...rest } = patch;
      if (Object.keys(rest).length > 0) await saveSections(rest);
      if (await openWeightPrompt("off")) return;
      return saveSections({ weight: false });
    }
    if (isAdmin && patch.weight === true && !sections.weight && restorable) {
      const { weight: _weight, ...rest } = patch;
      if (Object.keys(rest).length > 0) await saveSections(rest);
      if (await openWeightPrompt("restore")) return;
      return saveSections({ weight: true });
    }
    return saveSections(patch);
  };

  const saveSections = async (patch: Partial<CardSections>) => {
    const before = sections;
    setSections((current) => ({ ...current, ...patch }));
    setError(null);
    // Only the keys this action sets: the server merges them, so another admin's
    // change to a different switch is never overwritten (useBoard deep-merges too).
    const result = await onUpdate?.({ card_sections: patch });
    const message = saveErrorMessage(result);
    if (!message) return true;
    const reverted = Object.fromEntries(Object.keys(patch).map((k) => [k, before[k as keyof CardSections]]));
    setSections((current) => ({ ...current, ...reverted }));
    setError(message);
    return false;
  };

  const hiddenWithValues = CARD_SECTION_ROWS.filter((r) => r.key !== "child_cards" && !sections[r.key]).map((r) => r.name);

  return (
    <div className="flex flex-col gap-6 lg:flex-row" data-testid="card-sections-settings">
      <div className="flex min-w-0 flex-1 flex-col gap-6">
        <p className="text-sm text-fg-secondary">
          Choose what cards on this board can hold. Turning a section off hides it; it never deletes what is already saved.
        </p>

        {readOnly ? (
          <section aria-labelledby={`${baseId}-setups`}>
            <h3 id={`${baseId}-setups`} className="mb-2 text-xs font-semibold uppercase tracking-wide text-fg-tertiary">Start from a setup</h3>
            <p className="text-sm text-fg-secondary">Setup: {CARD_SECTION_SETUPS.find((s) => s.id === setup)?.name ?? "Custom"}</p>
          </section>
        ) : (
          <fieldset>
            <legend className="mb-2 text-xs font-semibold uppercase tracking-wide text-fg-tertiary">Start from a setup</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {CARD_SECTION_SETUPS.map((s) => {
                const checked = setup === s.id;
                return (
                  <label key={s.id} className={`relative flex cursor-pointer flex-col rounded-lg border p-3 transition-colors duration-150 focus-within:ring-2 focus-within:ring-primary-emphasis ${checked ? SETUP_SELECTED : "border-line-strong hover:bg-surface-hover/40"}`}>
                    <input
                      type="radio"
                      name={`${baseId}-setup`}
                      value={s.id}
                      checked={checked}
                      onChange={() => { void save(setupPatch(s)); }}
                      className="sr-only"
                    />
                    <span className="flex items-center gap-1 text-sm font-medium text-fg"><ActiveMark active={checked} />{s.name}</span>
                    <span className="mt-0.5 text-xs text-fg-muted">{s.description}</span>
                    <span className="mt-1 text-xs text-fg-tertiary">On: {s.on.map((k) => CARD_SECTION_ROWS.find((r) => r.key === k)!.name).join(", ")}</span>
                  </label>
                );
              })}
              {/* Never chosen by hand: it only reports that the switches match no setup. */}
              <label className={`relative flex cursor-default flex-col rounded-lg border p-3 ${setup === "custom" ? SETUP_SELECTED : "border-line-strong"}`}>
                <input type="radio" name={`${baseId}-setup`} value="custom" checked={setup === "custom"} disabled readOnly className="sr-only" />
                <span className="flex items-center gap-1 text-sm font-medium text-fg"><ActiveMark active={setup === "custom"} />Custom</span>
                <span className="mt-0.5 text-xs text-fg-muted">Your own mix. Changing any switch below makes it Custom.</span>
              </label>
            </div>
          </fieldset>
        )}

        <section aria-labelledby={`${baseId}-sections`}>
          <h3 id={`${baseId}-sections`} className="mb-2 text-xs font-semibold uppercase tracking-wide text-fg-tertiary">Card sections</h3>
          {error && !weightPrompt && <p role="alert" className="mb-2 text-sm text-danger">{error}</p>}
          <ul className="flex flex-col divide-y divide-line">
            {CARD_SECTION_ROWS.map((row) => {
              const labelId = `${baseId}-${row.key}-label`;
              const switchId = row.key === "weight" ? weightSwitchId : `${baseId}-${row.key}-switch`;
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
                      <button type="button" onClick={onOpenChildCards} className="shrink-0 min-h-11 rounded px-2 text-sm text-info hover:underline focus:outline-none focus:ring-2 focus:ring-primary-emphasis">
                        Child cards settings
                      </button>
                    )}
                  </li>
                );
              }
              const refused = !readOnly && row.key === "dimensions" && sections.dimensions && lockReason !== null;
              const count = !sections[row.key] && row.hasValue ? (board.cards ?? []).filter((c) => row.hasValue!(c, dimensionIds)).length : 0;
              return (
                <li key={row.key} className="flex flex-wrap items-center justify-between gap-4 py-3" data-testid={`card-section-${row.key}`}>
                  <div className="min-w-0 flex-1">
                    {readOnly
                      ? <span className="block text-sm text-fg-secondary">{row.name}: {sections[row.key] ? "shown" : "hidden"}</span>
                      : <label id={labelId} htmlFor={switchId} className="block cursor-pointer text-sm text-fg-secondary">{row.name}</label>}
                    <span id={descId} className="block text-sm text-fg-muted">{row.description}</span>
                    <span className="block text-xs text-fg-tertiary">{row.where}</span>
                    {refused && <span id={reasonId} className="block text-xs text-warning-on-tint">{lockReason}</span>}
                    {count > 0 && (
                      <span className="block text-xs text-warning-on-tint" data-testid={`card-section-${row.key}-warning`}>
                        {count} {count === 1 ? "card has" : "cards have"} {row.noun} values. They stay saved and show as Hidden on this board.
                      </span>
                    )}
                  </div>
                  {!readOnly && (
                    <Toggle
                      size="lg"
                      id={switchId}
                      checked={sections[row.key]}
                      ariaDisabled={refused || (row.key === "weight" && weightPrompt !== null)}
                      aria-labelledby={labelId}
                      aria-describedby={refused ? `${descId} ${reasonId}` : descId}
                      onChange={(next) => { void save({ [row.key]: next }); }}
                      data-testid={`card-section-switch-${row.key}`}
                    />
                  )}
                  {row.key === "weight" && weightPrompt && (
                    <WeightPrompt
                      prompt={weightPrompt}
                      busy={weightBusy}
                      error={error}
                      primaryRef={primaryRef}
                      titleId={promptTitleId}
                      switchDescId={switchDescId}
                      removeDescId={removeDescId}
                      onChoose={(a) => { void chooseWeight(a); }}
                      onKeepWeight={() => { if (!weightBusy) closeWeightPrompt(outcomeMessage("keep_weight", weightPrompt.limits)); }}
                      onKeepCounts={() => { void keepCardCounts(); }}
                    />
                  )}
                  {row.key === "weight" && !weightPrompt && weightStatus && (
                    <p className="basis-full text-sm text-fg-secondary" data-testid="weight-limits-status">{weightStatus}</p>
                  )}
                </li>
              );
            })}
            <li className="flex items-center justify-between gap-4 py-3" data-testid="card-section-cover-image">
              <div className="min-w-0 flex-1">
                <span id={`${baseId}-cover-label`} className="block text-sm text-fg-secondary">Image on the card face</span>
                <span id={`${baseId}-cover-desc`} className="block text-sm text-fg-muted">Planned after 1.3: show a card&apos;s first pinned image as a strip at Comfortable and Standard density.</span>
              </div>
              {!readOnly && <Toggle size="lg" checked={false} ariaDisabled aria-labelledby={`${baseId}-cover-label`} aria-describedby={`${baseId}-cover-desc`} onChange={() => {}} data-testid="card-section-switch-cover-image" />}
            </li>
          </ul>
        </section>
      </div>

      <aside aria-labelledby={`${baseId}-preview`} className="flex w-full shrink-0 flex-col gap-4 lg:w-72" data-testid="card-sections-preview">
        <h3 id={`${baseId}-preview`} className="text-xs font-semibold uppercase tracking-wide text-fg-tertiary">Preview</h3>
        {/* What CardItem draws at Standard: no priority chip, a bare weight number after the due date. */}
        <div className="rounded border border-line bg-surface p-3 text-sm" data-testid="preview-card-face">
          <p className="text-fg">Update the onboarding guide</p>
          {sections.dimensions && (
            <span className="mt-1 inline-flex items-center rounded border border-line px-1.5 py-px text-xs font-semibold text-fg-secondary">Sign-off</span>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-fg-tertiary">
            {sections.pull_requests && <span>!128</span>}
            {sections.checklist && <span><span className="sr-only">Checklist </span><CheckIcon size={12} />2/5</span>}
            {sections.due_date && <span>Due Jan 15</span>}
            {sections.weight && <span className="font-medium text-fg-secondary" title="Weight: 3">3</span>}
          </div>
        </div>
        <div className="text-sm" data-testid="preview-opened-card">
          <p className="mb-1 text-xs font-semibold text-fg-tertiary">Opened card</p>
          <ul className="flex flex-col gap-1 text-fg-secondary">
            <li>First screen: {sections.due_date ? "Due date" : "Nothing"}</li>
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

interface WeightPromptProps {
  prompt: { kind: "off" | "restore"; limits: WeightLimitItem[] };
  busy: WeightLimitsAction | "keep_counts" | null;
  error: string | null;
  primaryRef: React.RefObject<HTMLButtonElement | null>;
  titleId: string;
  switchDescId: string;
  removeDescId: string;
  onChoose: (action: WeightLimitsAction) => void;
  onKeepWeight: () => void;
  onKeepCounts: () => void;
}

/**
 * #2894: the inline choice under the Weight switch (no dialog). A confirm whose
 * answer is a choice names each outcome on its button and describes it in a
 * paragraph the button points to (#2054, ui-conventions/overlays-and-menus.md).
 */
function WeightPrompt({ prompt, busy, error, primaryRef, titleId, switchDescId, removeDescId, onChoose, onKeepWeight, onKeepCounts }: WeightPromptProps) {
  const n = prompt.limits.length;
  const box = "basis-full rounded border border-line-strong bg-surface p-3 text-sm";
  if (prompt.kind === "restore") {
    return (
      <div role="group" aria-labelledby={titleId} className={box} data-testid="weight-restore-prompt">
        <p id={titleId} className="font-medium text-fg">Restore the {n} weight {n === 1 ? "limit" : "limits"}?</p>
        <p id={switchDescId} className="mt-1 text-fg-secondary">
          Restore turns weight limits back on: {joinNames(prompt.limits.map((l) => `${limitName(l)} ${l.weight_limit}`))}. The card-count limits stay; change them in column and lane settings.
        </p>
        {/* Always-mounted failure slot (#2232): only the text changes. */}
        <p role="alert" className={error ? "mt-2 text-sm text-danger" : "sr-only"}>{error ?? ""}</p>
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          <button type="button" aria-disabled={busy !== null} onClick={onKeepCounts} className={buttonClasses("quiet")}>
            {busy === "keep_counts" ? "Keeping…" : "Keep card counts"}
          </button>
          <button ref={primaryRef} type="button" aria-disabled={busy !== null} aria-describedby={switchDescId} onClick={() => onChoose("restore")} className={buttonClasses("primary")}>
            {busy === "restore" ? "Restoring…" : "Restore"}
          </button>
        </div>
      </div>
    );
  }
  return (
    <div role="group" aria-labelledby={titleId} className={box} data-testid="weight-off-prompt">
      <p id={titleId} className="font-medium text-fg">This board limits work by weight</p>
      <p id={switchDescId} className="mt-1 text-fg-secondary">{switchSummary(prompt.limits)}</p>
      <p id={removeDescId} className="mt-1 text-fg-secondary">
        Remove: the {n} weight {n === 1 ? "limit is" : "limits are"} deleted and cannot be restored. Card weights are kept either way.
      </p>
      <p role="alert" className={error ? "mt-2 text-sm text-danger" : "sr-only"}>{error ?? ""}</p>
      {/* #2054 order: Cancel (Quiet), the outcome that can break something (Danger), the one that can't (Primary, focused). */}
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        <button type="button" aria-disabled={busy !== null} onClick={onKeepWeight} className={buttonClasses("quiet")}>Keep weight on</button>
        <button type="button" aria-disabled={busy !== null} aria-describedby={removeDescId} onClick={() => onChoose("remove")} className={buttonClasses("danger")}>
          {busy === "remove" ? "Removing…" : "Remove these limits"}
        </button>
        <button ref={primaryRef} type="button" aria-disabled={busy !== null} aria-describedby={switchDescId} onClick={() => onChoose("card_counts")} className={buttonClasses("primary")}>
          {busy === "card_counts" ? "Switching…" : "Switch these limits to card counts"}
        </button>
      </div>
    </div>
  );
}
