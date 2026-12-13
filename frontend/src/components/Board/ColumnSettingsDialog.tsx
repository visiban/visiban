import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import StageSettingsPanel from "./StageSettingsPanel";
import { useOptionalBoardContext } from "../../contexts/BoardContext";
import type { BoardColor } from "../../utils/boardColors";
import { updateColumn } from "../../api/boards";
import type { Card, Column, CustomFieldDefinition, Swimlane } from "../../types";
import { COLUMN_COLORS } from "../../constants/colors";
import ColorSwatchPicker from "../Common/ColorSwatchPicker";
import ModalWrapper from "../shared/ModalWrapper";
import IntakeColumnCallout, { DoneColumnMore } from "./IntakeColumnCallout";
import ColumnPolicyEditor from "./ColumnPolicyEditor";
import HelpLink from "../Common/HelpLink";
import { InlineConfirm } from "../Page";
import { isImeComposing } from "../../utils/imeComposition";
import ColumnStalenessField from "./ColumnStalenessField";
import { fieldMessage, parseStaleDays, staleTag } from "../../utils/stalenessSettings";
import { boardStaleDays as resolveBoardStaleDays, effectiveStaleDays } from "../../utils/staleness";
import { stageSubColumns } from "../../utils/stages";
import { entryHeaderLine } from "../../utils/entryRequirements";
import { entryRequirementsSummary } from "../../utils/columnSettings";
import type { StageRemap } from "../../hooks/useBoard";
import { draftPolicy, nextCriterionKey, useColumnDraft, type DraftSection } from "../../hooks/useColumnDraft";
import { useDiscardGuard } from "../../hooks/useDiscardGuard";
import { useIsPhoneViewport } from "../../hooks/useIsPhoneViewport";
import { useOverflowFade } from "../../hooks/useOverflowFade";

/** Column settings' sections (#3115). Deep links open on one: the policy popover's Edit policy opens Entering. */
export type ColumnSettingsSection = DraftSection | "stage";

const SECTIONS: { id: ColumnSettingsSection; label: string }[] = [
  { id: "general", label: "General" },
  { id: "limits", label: "Limits & aging" },
  { id: "entering", label: "Entering this column" },
  { id: "completion", label: "Completion" },
  // Stage settings (#2278): sub-columns, tracks and lane exceptions. Phase 1 keeps its own Save stage (#3116).
  { id: "stage", label: "Stage" },
];

const MODE_TEXT = { advisory: "Shown", confirm: "Mover confirms" } as const;

interface Props {
  boardId: number;
  column: Column;
  /** A stage save adds `remapped` (#1102); the board applies it with `applyStageRemap`. */
  onUpdated: (column: Column & { remapped?: StageRemap[] }) => void;
  onClose: () => void;
  /** Open on this section. Unset opens on General (on a phone, on the section list). */
  initialSection?: ColumnSettingsSection;
  /**
   * The member's read-only form (#2913 AC-14, #3115): every value as text, no edit controls, no Save, no Board
   * settings link, and no Stage panel, so it makes no admin-only call (no `getStageCardCounts`). The serializer
   * already sends these fields to members, so nothing new is exposed. Share links render a static header and never
   * reach this dialog.
   */
  readOnly?: boolean;
  /** Colors in use on the board, offered in the custom color popover (#2098). */
  boardColors?: BoardColor[];
  /** True when this is the board's first not-done column (#2298). */
  isIntakeColumn?: boolean;
  /** The board's full swimlane and field lists for the Stage section (#2278), hidden lanes included. Absent, the
   *  board context is used; with neither, Stage says it cannot load rather than saving a partial view. */
  swimlanes?: Swimlane[];
  customFieldDefinitions?: CustomFieldDefinition[];
  /** This column's cards, for the Stage section's "N cards will move" summary. */
  cards?: Pick<Card, "column" | "gates_passed">[];
  /** The board's default staleness days (#2913), shown for a column with none of its own. */
  boardStaleDays?: number;
  /** The column's entry requirements in one line ("Block · every swimlane"), or null with none. Read-only here:
   *  requirements are edited in Board settings › Rules (#1923), and #2975 may merge them with Guidance. */
  requirementsSummary?: string | null;
  /** Admins: opens Board settings › Rules for this column. Leaving with unsaved edits asks first. */
  onOpenBoardRules?: () => void;
}

const INPUT = "w-full bg-surface border border-line rounded px-3 py-1.5 max-sm:min-h-11 text-sm text-fg-secondary focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent placeholder-fg-muted";
// The panel goes full screen below 640px (#3115 phones): fixed to the viewport edges, no rounding or border.
const PHONE_SHEET = "max-sm:fixed max-sm:inset-0 max-sm:h-auto max-sm:max-h-none max-sm:max-w-none max-sm:rounded-none max-sm:border-0";

/** What the Stage panel seeds from on the column itself: a change here from elsewhere re-seeds a clean panel. */
function stageSignature(c: Column) {
  return JSON.stringify([c.sub_columns ?? [], c.tracks ?? []]);
}

function plural(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

export default function ColumnSettingsDialog({ boardId, column, onUpdated, onClose, initialSection, readOnly = false, boardColors, isIntakeColumn, swimlanes, customFieldDefinitions, cards, boardStaleDays, requirementsSummary: requirementsProp, onOpenBoardRules }: Props) {
  const isPhone = useIsPhoneViewport();
  const boardCtx = useOptionalBoardContext()?.board;
  // Absent, the summary is derived from the board context the way the column header derives its entry line.
  const requirementsSummary = useMemo(() => {
    if (requirementsProp !== undefined) return requirementsProp;
    const line = entryHeaderLine(column, swimlanes ?? boardCtx?.swimlanes ?? [], {
      customFieldDefinitions: customFieldDefinitions ?? boardCtx?.custom_field_definitions ?? [],
      customFieldSets: boardCtx?.custom_field_sets,
    });
    return line ? entryRequirementsSummary(line) : null;
  }, [requirementsProp, column, swimlanes, customFieldDefinitions, boardCtx]);
  const [section, setSection] = useState<ColumnSettingsSection>(initialSection ?? "general");
  // Phones show the section list first, then one section at a time; a deep link opens straight on its section.
  const [phoneView, setPhoneView] = useState<"list" | "section">(initialSection ? "section" : "list");
  const showRail = !isPhone || phoneView === "list";
  const showPanel = !isPhone || phoneView === "section";
  // The panel mounts on first view and then stays mounted (hidden) on a phone's section list, so a section's own
  // state (the Stage panel's drafts) survives "‹ Sections" the way it survives a switch between sections.
  const [panelVisited, setPanelVisited] = useState(showPanel);
  if (showPanel && !panelVisited) setPanelVisited(true);
  // The Stage section mounts on first visit and then stays mounted (hidden) so its drafts survive section switches.
  const [stageMounted, setStageMounted] = useState(section === "stage" && !readOnly);
  if (section === "stage" && !stageMounted && !readOnly) setStageMounted(true);
  const [stageFooter, setStageFooter] = useState<HTMLDivElement | null>(null);
  const [stageDirty, setStageDirty] = useState(false);
  const onStageDirtyChange = useCallback((d: boolean) => setStageDirty(d), []);

  const { draft, base, conflict, dirtySections, changeCount, edit, rebase } = useColumnDraft(column);
  const { general, limits, entering, completion } = draft;
  const isDone = completion.isDone;
  const draftDirty = changeCount > 0;
  const [staleError, setStaleError] = useState<string | null>(null);
  const staleInputRef = useRef<HTMLInputElement>(null);
  const [focusStale, setFocusStale] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A stage saved while other sections hold unsaved edits (#2368): the dialog stays open so those edits are not
  // lost, and the saved column (with every `remapped` entry so far) reaches the board when the dialog closes or the
  // footer Save lands. The Stage panel remounts on it (`stageKey`), so a second Save stage sends the new ids.
  // The footer Save while Stage holds unsaved edits holds its saved column here too, so the Stage edits survive.
  const [pendingStage, setPendingStage] = useState<(Column & { remapped?: StageRemap[] }) | null>(null);
  const [stageSaved, setStageSaved] = useState(false);
  const [fieldsSaved, setFieldsSaved] = useState(false);
  const [stageKey, setStageKey] = useState(0);
  const focusStageOnRemountRef = useRef(false);
  // Stage changed elsewhere while its panel held unsaved edits: the panel keeps them and the banner says so, since
  // Save stage would replace the other change.
  const [stageConflict, setStageConflict] = useState(false);

  const uid = useId();
  const tabRefs = useRef(new Map<ColumnSettingsSection, HTMLButtonElement>());
  const panelRef = useRef<HTMLDivElement>(null);
  const { moreBelow, onScroll: onPanelScroll } = useOverflowFade(panelRef, [section, phoneView, entering.entry.length, completion.done.length]);
  // The Name field takes focus when the dialog opens on General on a wide screen, never on a later visit.
  const autoFocusNameRef = useRef(!readOnly && !isPhone && (!initialSection || initialSection === "general"));
  useEffect(() => { autoFocusNameRef.current = false; }, []);

  // Every way out hands a pending stage save to the board first.
  const finish = useCallback(() => {
    if (pendingStage) onUpdated(pendingStage);
    onClose();
  }, [pendingStage, onUpdated, onClose]);
  // Escape, the backdrop, Close, Cancel and the Board settings link ask before discarding (#3115, #3096).
  const focusPanel = useCallback(() => panelRef.current, []);
  const guard = useDiscardGuard({ dirty: !readOnly && (draftDirty || stageDirty), onDiscard: finish, escapeLevel: 40.63, fallbackFocus: focusPanel });
  const requestClose = guard.request;
  const close = useCallback(() => { requestClose(); }, [requestClose]);
  const openBoardRules = onOpenBoardRules
    ? () => { requestClose(() => { finish(); onOpenBoardRules(); }); }
    : undefined;

  // Deep link onto a section (frontend/CLAUDE.md § Deep-link into a tabbed modal): focus its rail entry after
  // ModalWrapper has focused the panel, and only if nothing deeper already took focus.
  useEffect(() => {
    if (!initialSection || isPhone) return;
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement;
      const dialog = panelRef.current?.closest('[role="dialog"]');
      if (active === null || active === document.body || active === dialog) tabRefs.current.get(initialSection)?.focus();
    });
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only by design: a deep link applies to the first open
  }, []);

  // A phone swaps the section list and one section in place: focus follows the swap (the panel going in, the
  // section's rail entry coming back) instead of dropping to the page body with the control that held it.
  const prevPhoneViewRef = useRef(phoneView);
  useLayoutEffect(() => {
    if (prevPhoneViewRef.current === phoneView) return;
    prevPhoneViewRef.current = phoneView;
    if (!isPhone) return;
    if (phoneView === "section") panelRef.current?.focus();
    else tabRefs.current.get(section)?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs on the swap only; isPhone and section are read, not watched
  }, [phoneView]);

  // "Changed elsewhere" for the Stage panel, which seeds once: a clean panel re-seeds from the new column; a dirty
  // one keeps its edits and raises the conflict banner. A held save gives way to the board's newer copy, keeping its
  // `remapped` entries for the board.
  const prevColumnRef = useRef(column);
  useEffect(() => {
    const prev = prevColumnRef.current;
    if (prev === column) return;
    prevColumnRef.current = column;
    const shown = pendingStage ?? prev;
    setPendingStage((p) => (p ? { ...column, remapped: p.remapped } : p));
    if (!stageMounted || stageSignature(shown) === stageSignature(column)) return;
    if (stageDirty) setStageConflict(true);
    else setStageKey((k) => k + 1);
  }, [column, pendingStage, stageMounted, stageDirty]);

  const choose = (id: ColumnSettingsSection) => {
    setSection(id);
    if (isPhone) setPhoneView("section");
  };
  // The rail: arrows, Home and End move focus; Enter or Space (the button's click) opens the section.
  const onRailKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    const current = SECTIONS.findIndex((s) => tabRefs.current.get(s.id) === e.currentTarget);
    let next: number | null = null;
    if (e.key === "ArrowDown") next = (current + 1) % SECTIONS.length;
    else if (e.key === "ArrowUp") next = (current - 1 + SECTIONS.length) % SECTIONS.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = SECTIONS.length - 1;
    if (next === null) return;
    e.preventDefault();
    tabRefs.current.get(SECTIONS[next].id)?.focus();
  };

  const onStageSaved = (saved: Column & { remapped?: StageRemap[] }) => {
    if (!draftDirty) {
      onUpdated(pendingStage ? { ...saved, remapped: [...(pendingStage.remapped ?? []), ...(saved.remapped ?? [])] } : saved);
      onClose();
      return;
    }
    setPendingStage((prev) => ({ ...saved, remapped: [...(prev?.remapped ?? []), ...(saved.remapped ?? [])] }));
    setStageSaved(true);
    focusStageOnRemountRef.current = true;
    setStageKey((k) => k + 1);
  };
  const stageSavedNote = stageSaved && draftDirty ? "Stage saved. Your other changes are not saved yet." : "";
  // The remount after Save stage destroys the focused Save stage button: put focus on the Stage rail entry in the
  // same commit (#2608). A re-seed from a change elsewhere moves no focus.
  useLayoutEffect(() => {
    setStageConflict(false);
    if (stageKey > 0 && focusStageOnRemountRef.current) {
      focusStageOnRemountRef.current = false;
      tabRefs.current.get("stage")?.focus();
    }
  }, [stageKey]);

  const validateStale = () => (isDone ? null : parseStaleDays(limits.staleDays, true).error);
  const showStaleError = (message: string) => {
    setStaleError(message);
    choose("limits");
    setFocusStale((n) => n + 1);
  };

  const handleSave = async () => {
    if (!general.name.trim() || saving) return;
    const staleChanged = limits.staleDays.trim() !== base.limits.staleDays;
    const invalid = staleChanged ? validateStale() : null;
    if (invalid) { showStaleError(invalid); return; }
    const patch: Partial<Column> = {
      name: general.name.trim(),
      color: general.color,
      wip_limit: limits.wipLimit ? parseInt(limits.wipLimit) : null,
      weight_limit: limits.weightLimit ? parseInt(limits.weightLimit) : null,
      allow_card_creation: general.allowCardCreation,
      is_done: isDone,
    };
    // `policy` and staleness are sent only when changed, so saving never clobbers what another admin set meanwhile.
    if (draftPolicyDiffers()) patch.policy = draftPolicy(draft);
    if (limits.neverStale !== base.limits.neverStale) patch.never_stale = limits.neverStale;
    if (!isDone && staleChanged) patch.staleness_threshold_days = parseStaleDays(limits.staleDays, true).days;
    setSaving(true);
    setError(null);
    try {
      // One PATCH for General, Limits & aging, Entering and Completion: atomic, as before #3115.
      const updated = await updateColumn(boardId, column.id, patch);
      if (stageDirty) {
        // Stage still holds unsaved edits and closing would drop them (the header closes the dialog on onUpdated):
        // hold the saved column like a stage save, re-base the draft on it, and stay open.
        // This PATCH never writes Stage, so a different Stage in the response is another admin's: say so, since the
        // board update that would have raised the warning now matches the held column.
        if (stageSignature(updated) !== stageSignature(pendingStage ?? column)) setStageConflict(true);
        setPendingStage((prev) => ({ ...updated, remapped: prev?.remapped ?? [] }));
        rebase(updated);
        setFieldsSaved(true);
        return;
      }
      onUpdated(pendingStage ? { ...updated, remapped: pendingStage.remapped } : updated);
      onClose();
    } catch (err) {
      const serverMessage = fieldMessage(err, "staleness_threshold_days");
      if (serverMessage) showStaleError(serverMessage);
      else setError("Failed to save column. Please try again.");
    } finally {
      setSaving(false);
    }
  };
  // Entering and Completion share the column's one `policy`: it is sent when what it would save changed.
  function draftPolicyDiffers() {
    return JSON.stringify(draftPolicy(draft)) !== JSON.stringify(draftPolicy(base));
  }

  useEffect(() => {
    if (focusStale > 0) staleInputRef.current?.focus();
  }, [focusStale]);

  // ---- Rail values: each entry shows its current value. ----
  const staleText = (() => {
    if (isDone) return "Board default (done column)";
    if (limits.neverStale) return "Never stale";
    const d = limits.staleDays.trim();
    return d ? `Stale after ${plural(Number(d) || 0, "day")}` : "Board default";
  })();
  const railValue: Record<ColumnSettingsSection, string> = {
    general: general.name.trim() || "No name",
    limits: `${limits.wipLimit ? `WIP ${limits.wipLimit}` : "No WIP limit"} · ${staleText}`,
    entering: `${entering.entry.some((c) => c.text.trim()) ? plural(entering.entry.filter((c) => c.text.trim()).length, "criterion", "criteria") : "No guidance"}${requirementsSummary ? " · requirements" : ""}`,
    completion: isDone ? "Counts as completed" : "Not completed",
    stage: (() => {
      const n = stageSubColumns(pendingStage ?? column).length;
      return n ? plural(n, "sub-column") : "No sub-columns";
    })(),
  };
  const edited = (id: ColumnSettingsSection) => !readOnly && (id === "stage" ? stageDirty : dirtySections.includes(id));

  const rail = (
    <div className={`${isPhone ? "flex-1" : "w-56 shrink-0 border-r border-line"} overflow-y-auto py-3 px-3`}>
      <div role="tablist" aria-orientation="vertical" aria-label="Column settings sections" className="flex flex-col gap-0.5">
        {SECTIONS.map((s) => {
          const selected = !isPhone && section === s.id;
          return (
            <button
              key={s.id}
              ref={(el) => { if (el) tabRefs.current.set(s.id, el); else tabRefs.current.delete(s.id); }}
              type="button"
              role="tab"
              id={`${uid}-tab-${s.id}`}
              data-testid={`column-settings-tab-${s.id}`}
              aria-selected={selected}
              // Named by all its visible text, in reading order (WCAG 2.5.3 label in name, axe): section label,
              // "Edited", current value.
              aria-labelledby={`${uid}-label-${s.id}${edited(s.id) ? ` ${uid}-edited-${s.id}` : ""} ${uid}-value-${s.id}`}
              aria-controls={isPhone ? undefined : `${uid}-panel`}
              tabIndex={(isPhone ? s.id === SECTIONS[0].id : section === s.id) ? 0 : -1}
              onClick={() => choose(s.id)}
              onKeyDown={onRailKeyDown}
              // `group`: the value line lifts to fg-secondary on the selected and hovered fills, where fg-tertiary
              // falls under 4.5:1 in the dark theme.
              className={`group w-full text-left rounded px-3 py-2 max-sm:min-h-11 transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${selected ? "bg-surface-active text-fg" : "text-fg-secondary hover:bg-surface-hover hover:text-fg"}`}
            >
              <span className="flex items-center gap-2">
                <span id={`${uid}-label-${s.id}`} className="text-sm font-medium flex-1 min-w-0 truncate">{s.label}</span>{" "}
                {/* Text, not a color-only dot (#3115 AC). */}
                {edited(s.id) && <span id={`${uid}-edited-${s.id}`} data-testid={`column-settings-edited-${s.id}`} className="shrink-0 rounded px-1 bg-surface text-xs font-medium text-warning-on-tint">Edited</span>}{" "}
                {isPhone && <span aria-hidden="true" className="text-fg-tertiary group-hover:text-fg-secondary">›</span>}
              </span>
              {/* The spaces keep the visible text's words apart, as the accessible name has them (axe). */}{" "}
              <span id={`${uid}-value-${s.id}`} className={`block text-xs truncate ${selected ? "text-fg-secondary" : "text-fg-tertiary group-hover:text-fg-secondary"}`} data-testid={`column-settings-value-${s.id}`}>{railValue[s.id]}</span>
            </button>
          );
        })}
      </div>
    </div>
  );

  const readOnlyRow = (label: string, value: React.ReactNode) => (
    <div key={label} className="flex justify-between gap-3">
      <dt className="text-xs text-fg-tertiary">{label}</dt>
      <dd className="text-sm text-fg-secondary text-right break-words min-w-0">{value}</dd>
    </div>
  );
  const criteriaList = (items: { key: number; text: string }[], empty: string) => {
    const shown = items.filter((c) => c.text.trim());
    return shown.length === 0
      ? <p className="text-sm text-fg-tertiary">{empty}</p>
      : <ul className="list-disc pl-5 text-sm text-fg-secondary flex flex-col gap-1">{shown.map((c) => <li key={c.key}>{c.text}</li>)}</ul>;
  };
  const readOnlyStale = (() => {
    if (column.is_done) return "Board default (done column)";
    if (column.never_stale) return "Never";
    const days = column.effective_staleness_threshold_days === undefined && boardStaleDays === undefined
      ? null
      : effectiveStaleDays(column, resolveBoardStaleDays(boardStaleDays ?? 1));
    return days === null ? "Board default" : `${plural(days, "day")} · ${staleTag(column.staleness_threshold_days, false)}`;
  })();

  const requirementsBlock = (
    <section aria-labelledby={`${uid}-req`} className="flex flex-col gap-1.5 border-t border-line pt-4">
      <h4 id={`${uid}-req`} className="text-sm font-semibold text-fg">Requirements</h4>
      <p className="text-sm text-fg-secondary" data-testid="column-settings-requirements">{requirementsSummary ?? "No entry requirements."}</p>
      <p className="text-xs text-fg-tertiary">Requirements are set for every column together in Board settings › Rules.</p>
      {!readOnly && openBoardRules && (
        <button type="button" onClick={openBoardRules} className="self-start text-sm text-info hover:underline rounded px-1 -mx-1 focus:outline-none focus:ring-2 focus:ring-primary-emphasis">
          Edit in Board settings › Rules
        </button>
      )}
    </section>
  );

  const body = (() => {
    if (section === "general") {
      return readOnly ? (
        <dl className="flex flex-col gap-2">
          {readOnlyRow("Name", column.name)}
          {readOnlyRow("Color", <span className="inline-flex items-center gap-1.5"><span aria-hidden="true" className="w-2.5 h-2.5 rounded-full color-dot" style={{ backgroundColor: column.color }} />{column.color}</span>)}
          {readOnlyRow("Card creation", column.allow_card_creation ? "Allowed" : "Not allowed")}
        </dl>
      ) : (
        <div className="flex flex-col gap-4">
          <div>
            <label htmlFor={`${uid}-name`} className="text-xs text-fg-tertiary mb-1 block">Name *</label>
            <input
              id={`${uid}-name`}
              autoFocus={autoFocusNameRef.current}
              value={general.name}
              onChange={(e) => edit("general", { name: e.target.value })}
              onKeyDown={(e) => { if (e.key === "Enter" && !isImeComposing(e)) void handleSave(); }} // handleSave manages its own state and never rejects
              className={INPUT}
            />
          </div>
          <div>
            <span className="text-xs text-fg-tertiary mb-1 block">Color</span>
            <ColorSwatchPicker colors={COLUMN_COLORS} value={general.color} onChange={(color) => edit("general", { color })} allowCustom boardColors={boardColors} />
          </div>
          <label className="flex items-center gap-2 cursor-pointer select-none max-sm:min-h-11">
            <input type="checkbox" checked={general.allowCardCreation} onChange={(e) => edit("general", { allowCardCreation: e.target.checked })} className="w-4 h-4 rounded accent-primary" />
            <span className="text-sm text-fg-secondary">Allow card creation</span>
          </label>
        </div>
      );
    }
    if (section === "limits") {
      return readOnly ? (
        <>
        <dl className="flex flex-col gap-2">
          {readOnlyRow("WIP limit", column.wip_limit?.toString() ?? "None")}
          {readOnlyRow("Weight limit", column.weight_limit?.toString() ?? "None")}
          {readOnlyRow("Stale after", readOnlyStale)}
        </dl>
        <p className="mt-3 text-xs text-fg-muted" data-testid="column-settings-stale-note">
          {column.is_done
            ? "Cards in a done column are not flagged stale, and are left out of the stale digest, board health and Needs attention."
            : "Counts the days since a card entered this column. Moving between swimlanes doesn't restart it."}
        </p>
        </>
      ) : (
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-2">
            <div>
              <div className="mb-1 flex items-center gap-1.5">
                <label htmlFor={`${uid}-wip`} className="text-xs text-fg-tertiary">WIP limit</label>
                <HelpLink topic="wip-limit" />
              </div>
              <input id={`${uid}-wip`} value={limits.wipLimit} onChange={(e) => edit("limits", { wipLimit: e.target.value.replace(/\D/g, "") })} placeholder="None" className={INPUT} />
            </div>
            <div>
              <label htmlFor={`${uid}-weight`} className="text-xs text-fg-tertiary mb-1 block">Weight limit</label>
              <input id={`${uid}-weight`} value={limits.weightLimit} onChange={(e) => edit("limits", { weightLimit: e.target.value.replace(/\D/g, "") })} placeholder="None" className={INPUT} />
            </div>
          </div>
          <ColumnStalenessField
            idPrefix={uid}
            inputRef={staleInputRef}
            days={limits.staleDays}
            never={limits.neverStale}
            isDone={isDone}
            boardDays={boardStaleDays}
            error={isDone ? null : staleError}
            onDaysChange={(v) => { edit("limits", { staleDays: v }); setStaleError(null); }}
            onNeverChange={(v) => { edit("limits", { neverStale: v }); setStaleError(null); }}
            onBlur={(next) => setStaleError(next === base.limits.staleDays || isDone ? null : parseStaleDays(next, true).error)}
            onEnter={() => void handleSave()}
          />
        </div>
      );
    }
    if (section === "entering") {
      return (
        <div className="flex flex-col gap-4">
          <section aria-labelledby={`${uid}-guidance`} className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <h4 id={`${uid}-guidance`} className="text-sm font-semibold text-fg">Guidance</h4>
              <span className="text-xs px-1.5 py-0.5 rounded border border-line text-fg-tertiary">Not enforced</span>
              <HelpLink topic="column-policies" />
            </div>
            <p className="text-xs text-fg-tertiary">Entry criteria shown to whoever moves a card in. They never block a move.</p>
            {readOnly ? (
              <>
                {criteriaList(entering.entry, "No entry criteria.")}
                <dl className="flex flex-col gap-2 mt-1">{readOnlyRow("When a card enters", MODE_TEXT[entering.mode])}</dl>
              </>
            ) : (
              <ColumnPolicyEditor
                show="entry"
                entry={entering.entry}
                done={completion.done}
                mode={entering.mode}
                onEntryChange={(entry) => edit("entering", { entry })}
                onDoneChange={(done) => edit("completion", { done })}
                onModeChange={(mode) => edit("entering", { mode })}
                nextKey={nextCriterionKey}
              />
            )}
          </section>
          {requirementsBlock}
        </div>
      );
    }
    if (section === "completion") {
      return (
        <div className="flex flex-col gap-4">
          {readOnly ? (
            <dl className="flex flex-col gap-2">{readOnlyRow("Counts as completed", column.is_done ? "Yes" : "No")}</dl>
          ) : (
            <label className="flex flex-col gap-0.5 cursor-pointer select-none">
              <span className="flex items-center gap-2">
                <input type="checkbox" checked={isDone} aria-describedby={`${uid}-done-help`} onChange={(e) => edit("completion", { isDone: e.target.checked })} className="w-4 h-4 rounded accent-primary" />
                <span className="text-sm text-fg-secondary">Count as completed</span>
              </span>
            </label>
          )}
          {/* The member's form on a not-done column says nothing about counting as completed. */}
          {(!readOnly || column.is_done) && (
            <p id={`${uid}-done-help`} className="text-xs text-fg-muted" data-testid="column-settings-done-help">
              Cards moved into this column count as completed in analytics. Changing this recalculates past cycle time, lead time, throughput and the flow chart.
            </p>
          )}
          {/* Saved is_done, not the draft checkbox, so toggling it does not flicker the note. */}
          {!readOnly && column.is_done && <DoneColumnMore idPrefix={uid} />}
          {!readOnly && isIntakeColumn && !column.is_done && <IntakeColumnCallout idPrefix={uid} />}
          <section aria-labelledby={readOnly ? `${uid}-dod` : undefined} className="border-t border-line pt-4">
            {readOnly ? (
              <>
                <h4 id={`${uid}-dod`} className="text-sm font-semibold text-fg mb-2">Definition of done</h4>
                {criteriaList(completion.done, "No definition of done.")}
              </>
            ) : (
              <ColumnPolicyEditor
                show="done"
                entry={entering.entry}
                done={completion.done}
                mode={entering.mode}
                onEntryChange={(entry) => edit("entering", { entry })}
                onDoneChange={(done) => edit("completion", { done })}
                onModeChange={(mode) => edit("entering", { mode })}
                nextKey={nextCriterionKey}
              />
            )}
          </section>
        </div>
      );
    }
    // Stage: read-only for members, without the panel (and its card-count request).
    if (readOnly) {
      const subs = stageSubColumns(column);
      return (
        <dl className="flex flex-col gap-2">
          {readOnlyRow("Sub-columns", subs.length ? subs.map((s) => s.name).join(", ") : "None")}
          {readOnlyRow("Tracks", (column.tracks ?? []).length ? [...(column.tracks ?? [])].sort((a, b) => a.position - b.position).map((t) => t.name).join(", ") : "None")}
        </dl>
      );
    }
    return null;
  })();

  const sectionLabel = SECTIONS.find((s) => s.id === section)?.label ?? "";
  const panel = (
    <div hidden={!showPanel} className={`${showPanel ? "flex" : "hidden"} flex-1 min-w-0 min-h-0 flex-col`}>
      {isPhone && (
        <div className="px-4 pt-2 shrink-0">
          <button type="button" onClick={() => setPhoneView("list")} className="min-h-11 px-2 -ml-2 inline-flex items-center text-sm text-fg-secondary hover:text-fg rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis">
            <span aria-hidden="true" className="mr-1">‹</span>Sections
          </button>
        </div>
      )}
      {/* One focusable scroll region (#1455), with a bottom fade while more is below (#2180); scroll-pb keeps the
          focused control clear of it. */}
      <div className="relative flex-1 min-h-0 flex flex-col">
      <div
        ref={panelRef}
        role={isPhone ? "region" : "tabpanel"}
        id={`${uid}-panel`}
        aria-labelledby={isPhone ? undefined : `${uid}-label-${section}`}
        aria-label={isPhone ? sectionLabel : undefined}
        tabIndex={0}
        onScroll={onPanelScroll}
        className="flex-1 min-h-0 overflow-y-auto scroll-pb-8 px-6 max-sm:px-4 py-4 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis"
      >
        <h3 className="text-base font-semibold text-fg mb-3">{sectionLabel}</h3>
        {body}
        {stageMounted && (
          // `hidden` alone loses to the `flex` utility under Tailwind 3's preflight, so the class switches too.
          <div hidden={section !== "stage"} className={`${section === "stage" ? "flex" : "hidden"} flex-col gap-3`}>
            <p className="text-sm text-fg-secondary" data-testid="stage-saves-alone">
              Stage saves on its own for now. Save stage saves only this section; the dialog's Save doesn't include it.
            </p>
            <StageTab
              boardId={boardId}
              swimlanes={swimlanes}
              definitions={customFieldDefinitions}
              cards={cards}
              footerTarget={section === "stage" ? stageFooter : null}
              key={stageKey}
              column={pendingStage ?? column}
              onSaved={onStageSaved}
              onCancel={close}
              onDirtyChange={onStageDirtyChange}
            />
            <div className="flex flex-col gap-2 border-t border-line pt-3" data-testid="stage-footer">
              <p className="text-xs text-success-on-tint" role="status" aria-live="polite" aria-atomic="true" data-testid="stage-saved-note">{stageSavedNote}</p>
              <div ref={setStageFooter} className="flex items-center gap-2" />
            </div>
          </div>
        )}
      </div>
      {moreBelow && (
        <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-surface to-transparent" />
      )}
      </div>
    </div>
  );

  // The footer's status line: why Save is off, a save error, the stage-only note, or the change count.
  const status = error
    ?? (!general.name.trim() ? "Name is required."
      : stageDirty && !draftDirty ? `${fieldsSaved ? "Saved. " : ""}Save doesn't include Stage. Use Save stage in the Stage section.`
        : draftDirty ? `${plural(changeCount, "unsaved change")}${stageDirty ? ". Stage saves separately." : ""}` : "");
  const statusIsError = !!error || !general.name.trim();

  return (
    <ModalWrapper
      open={true}
      onClose={close}
      title={readOnly ? "Column details" : "Column settings"}
      subtitle={column.name}
      maxWidth="max-w-3xl"
      labelId="column-settings-title"
      // Fixed-height dialog (frontend/CLAUDE.md § Modals and dialogs): the panel does not jump between sections,
      // and the body scrolls under a fixed footer. Full screen on a phone.
      panelClassName={`h-[85vh] max-h-[640px] min-h-0 flex flex-col ${PHONE_SHEET}`}
      noPadding
      headerBorder
      phoneBack
    >
      {guard.confirming && (
        <div className="px-4 pt-3 shrink-0" data-testid="column-settings-discard">
          <InlineConfirm tone="warning" message="Discard unsaved changes?" actionLabel="Discard" cancelLabel="Keep editing" onCancel={guard.cancel} onConfirm={guard.confirm} />
        </div>
      )}
      {/* The live region is always mounted and filled on the change, so screen readers announce it. */}
      <div role="status" aria-live="polite" aria-atomic="true" className="shrink-0" data-testid="column-settings-conflict-region">
        {(conflict || stageConflict) && (
          <p data-testid="column-settings-conflict" className="mx-4 mt-3 rounded border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-fg">
            This column changed elsewhere. Sections you haven't edited show the new values; your edits are kept.
            {stageConflict && " Save stage would replace the other change to Stage."}
          </p>
        )}
      </div>
      {readOnly && <p className="px-6 max-sm:px-4 pt-3 text-xs text-fg-muted shrink-0">View only. Only board admins can change this.</p>}
      <div className="flex flex-1 min-h-0">
        {showRail && rail}
        {panelVisited && panel}
      </div>
      {/* The member's form has no footer: ModalWrapper's Close is its one way out, so no second "Close" button. */}
      {!readOnly && (
      <div className="flex gap-3 px-6 max-sm:px-4 py-3 border-t border-line items-center justify-end shrink-0">
        <p id={`${uid}-status`} className="text-xs flex-1 min-w-0" role="status" aria-live="polite" aria-atomic="true" data-testid="column-settings-status">
          <span className={statusIsError ? "text-danger" : "text-fg-tertiary"}>{status}</span>
        </p>
        <button type="button" onClick={close} className="text-sm text-fg-secondary hover:text-fg hover:bg-surface-hover px-3 py-1.5 max-sm:min-h-11 rounded transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis">Cancel</button>
        <button
          type="button"
          onClick={() => void handleSave()}
          disabled={!general.name.trim() || saving}
          aria-describedby={general.name.trim() ? undefined : `${uid}-status`}
          className="text-sm bg-button-primary text-on-primary px-4 py-1.5 max-sm:min-h-11 rounded hover:bg-button-primary-hover disabled:opacity-40 transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis font-medium"
        >
          {saving ? "Saving…" : "Save"}
        </button>
      </div>
      )}
    </ModalWrapper>
  );
}

/**
 * The Stage section body (#2278). Lanes and fields come from the caller, else the board context. With neither it
 * renders a can't-load state and no Save: Save stage replaces every lane exception it sends, so a panel seeded from
 * an empty list would wipe them (frontend/CLAUDE.md § Gated stages and tracks).
 */
function StageTab({ boardId, column, swimlanes, definitions, cards, footerTarget, onSaved, onCancel, onDirtyChange }: {
  boardId: number;
  column: Column;
  swimlanes?: Swimlane[];
  definitions?: CustomFieldDefinition[];
  cards?: Pick<Card, "column" | "gates_passed">[];
  footerTarget: HTMLElement | null;
  onSaved: (c: Column & { remapped?: StageRemap[] }) => void;
  onCancel: () => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const board = useOptionalBoardContext()?.board;
  const lanes = swimlanes ?? board?.swimlanes;
  const defs = definitions ?? board?.custom_field_definitions;
  const stageCards = cards ?? board?.cards;
  if (!lanes || !defs) {
    return (
      <>
        <p role="alert" data-testid="stage-settings-unavailable" className="text-sm text-fg-secondary">
          Stage settings can't load this board's swimlanes and fields here, so they can't be edited. Close this dialog, reload the board and try again.
        </p>
        {footerTarget && createPortal(
          <div className="flex flex-1 justify-end">
            <button type="button" onClick={onCancel} className="text-sm px-3 py-1.5 max-sm:min-h-11 rounded text-fg-secondary hover:text-fg hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis">Close</button>
          </div>,
          footerTarget,
        )}
      </>
    );
  }
  return (
    <StageSettingsPanel
      boardId={boardId}
      column={column}
      swimlanes={lanes}
      definitions={defs}
      columns={board?.columns}
      fieldSets={board?.custom_field_sets}
      cards={stageCards}
      footerTarget={footerTarget}
      onSaved={onSaved}
      onCancel={onCancel}
      onDirtyChange={onDirtyChange}
      // The dialog's footer holds the one Cancel; the section keeps only its own Save stage (#3115 phase 1).
      showCancel={false}
    />
  );
}
