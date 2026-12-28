import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import StageSettingsPanel, { type StageDraft } from "./StageSettingsPanel";
import { useOptionalBoardContext } from "../../contexts/BoardContext";
import type { BoardColor } from "../../utils/boardColors";
import { saveColumnConfiguration, type ColumnConfigurationBody, type ColumnConfigurationConflict } from "../../api/boards";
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
import { parseStaleDays, staleTag } from "../../utils/stalenessSettings";
import { boardStaleDays as resolveBoardStaleDays, effectiveStaleDays, staleClockColumnNote } from "../../utils/staleness";
import { stageSubColumns, waitSubColumnIndex } from "../../utils/stages";
import { entryHeaderLine } from "../../utils/entryRequirements";
import { CONFIGURATION_FIELD_LABEL, configurationValueText, entryRequirementsSummary, savedMovesLine, stageExceptionsSeen } from "../../utils/columnSettings";
import { stageErrorMessage } from "../../utils/stageSettings";
import type { StageRemap } from "../../hooks/useBoard";
import { draftPolicy, nextCriterionKey, useColumnDraft, type ColumnDraftSections, type DraftSection } from "../../hooks/useColumnDraft";
import { useDiscardGuard } from "../../hooks/useDiscardGuard";
import { activeClassLimits, CLASS_LIMITS_SHOWN_ONLY, classFieldOf, classLimitsFromDraft, classLimitsText, classLimitText, editClassLimit } from "../../utils/classLimits";
import { useIsPhoneViewport } from "../../hooks/useIsPhoneViewport";
import { useOverflowFade } from "../../hooks/useOverflowFade";
import { activeWipLimit } from "../../utils/wipLimit";
import { CHECKS_EXPLAINED, SUB_COLUMNS_EXPLAINED } from "../../utils/firstMeetCopy";

/** Column settings' sections (#3115). Deep links open on one: the policy popover's Edit policy opens Entering. */
export type ColumnSettingsSection = DraftSection;

const SECTIONS: { id: ColumnSettingsSection; label: string }[] = [
  { id: "general", label: "General" },
  { id: "limits", label: "Limits & aging" },
  { id: "entering", label: "Entering this column" },
  { id: "completion", label: "Completion" },
  // Stage settings (#2278): sub-columns, tracks and lane exceptions, saved with the rest by the one Save (#3116).
  { id: "stage", label: "Sub-columns & checks" },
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

/** What the Stage panel seeds from, the column and its tracks' lane exceptions: a change here from elsewhere re-seeds
 *  a clean panel or raises the conflict banner over a dirty one. */
function stageSignature(c: Column, lanes: Swimlane[] | undefined) {
  return JSON.stringify([c.sub_columns ?? [], c.tracks ?? [], stageExceptionsSeen(c, lanes)]);
}

function plural(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

/** Which sections a configuration field belongs to, for the "Not saved" marks after a 409 (#3116). */
const FIELD_SECTIONS: Record<string, ColumnSettingsSection[]> = {
  name: ["general"], color: ["general"], allow_card_creation: ["general"],
  wip_limit: ["limits"], class_wip_limits: ["limits"], weight_limit: ["limits"], never_stale: ["limits"], staleness_threshold_days: ["limits"],
  is_done: ["completion"], policy: ["entering", "completion"], last_sub_column_is_work: ["stage"],
};

/** The column fields a draft would save. Compared draft against base, the difference is what the user changed. */
function columnFields(d: ColumnDraftSections): Partial<Column> {
  return {
    name: d.general.name.trim(),
    color: d.general.color,
    allow_card_creation: d.general.allowCardCreation,
    // 0 is no limit (#3245): saved as null, as the server stores it.
    wip_limit: activeWipLimit(parseInt(d.limits.wipLimit)),
    weight_limit: d.limits.weightLimit ? parseInt(d.limits.weightLimit) : null,
    class_wip_limits: classLimitsFromDraft(d.limits.classLimits),
    never_stale: d.limits.neverStale,
    staleness_threshold_days: parseStaleDays(d.limits.staleDays, true).days,
    is_done: d.completion.isDone,
    policy: draftPolicy(d),
    last_sub_column_is_work: d.stage.lastSubColumnIsWork,
  };
}

/** The first message in a section-keyed 400 (`{column: {field: [..]}, stage: {...}}`), lists throughout. */
function firstMessage(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    for (const v of value) { const m = firstMessage(v); if (m) return m; }
    return null;
  }
  if (value && typeof value === "object") {
    for (const v of Object.values(value)) { const m = firstMessage(v); if (m) return m; }
  }
  return null;
}

type ConflictMap = ColumnConfigurationConflict["conflicts"];

export default function ColumnSettingsDialog({ boardId, column, onUpdated, onClose, initialSection, readOnly = false, boardColors, isIntakeColumn, swimlanes, customFieldDefinitions, cards, boardStaleDays, requirementsSummary: requirementsProp, onOpenBoardRules }: Props) {
  const isPhone = useIsPhoneViewport();
  const boardCtx = useOptionalBoardContext()?.board;
  // #1103: class limits are offered only while the board names a class of service field.
  const classField = classFieldOf(boardCtx);
  const classLimitsEnforced = !!boardCtx && (boardCtx.enforce_wip_limits || boardCtx.enforce_wip_hard);
  // Absent, the summary is derived from the board context the way the column header derives its entry line.
  const requirementsSummary = useMemo(() => {
    if (requirementsProp !== undefined) return requirementsProp;
    const line = entryHeaderLine(column, swimlanes ?? boardCtx?.swimlanes ?? [], {
      customFieldDefinitions: customFieldDefinitions ?? boardCtx?.custom_field_definitions ?? [],
      customFieldSets: boardCtx?.custom_field_sets,
    });
    return line ? entryRequirementsSummary(line) : null;
  }, [requirementsProp, column, swimlanes, customFieldDefinitions, boardCtx]);
  // #3289: a member's Stage section has nothing to read on a column with no sub-columns and no tracks, so the nav
  // leaves it out. Admins always keep it (it is where they set stages up). Checked on the saved column, like the rest.
  const hideStage = readOnly && stageSubColumns(column).length === 0 && (column.tracks ?? []).length === 0;
  const sections = hideStage ? SECTIONS.filter((s) => s.id !== "stage") : SECTIONS;
  const [section, setSection] = useState<ColumnSettingsSection>(initialSection === "stage" && hideStage ? "general" : initialSection ?? "general");
  // Phones show the section list first, then one section at a time; a deep link opens straight on its section.
  const [phoneView, setPhoneView] = useState<"list" | "section">(initialSection ? "section" : "list");
  // A live update that removes the last sub-column or track while a member sits on Stage drops the section; land on General.
  if (section === "stage" && hideStage) setSection("general");
  const showRail = !isPhone || phoneView === "list";
  const showPanel = !isPhone || phoneView === "section";
  // The panel mounts on first view and then stays mounted (hidden) on a phone's section list, so a section's own
  // state (the Stage panel's drafts) survives "‹ Sections" the way it survives a switch between sections.
  const [panelVisited, setPanelVisited] = useState(showPanel);
  if (showPanel && !panelVisited) setPanelVisited(true);
  // The Stage section mounts on first visit and then stays mounted (hidden) so its drafts survive section switches.
  const [stageMounted, setStageMounted] = useState(section === "stage" && !readOnly);
  if (section === "stage" && !stageMounted && !readOnly) setStageMounted(true);
  const [stageDirty, setStageDirty] = useState(false);
  const onStageDirtyChange = useCallback((d: boolean) => setStageDirty(d), []);
  // The embedded Stage panel's draft (#3116): the configuration body's `stage` and `tracks_fields`.
  const [stageDraft, setStageDraft] = useState<StageDraft | null>(null);

  const { draft, base, conflict, dirtySections, changeCount, edit, rebase } = useColumnDraft(column);
  const { general, limits, entering, completion } = draft;
  const isDone = completion.isDone;
  const draftDirty = changeCount > 0;
  const [staleError, setStaleError] = useState<string | null>(null);
  const staleInputRef = useRef<HTMLInputElement>(null);
  const [focusStale, setFocusStale] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The column the last save returned (#3116), with every `remapped` entry so far. The dialog stays open after a
  // save, so this reaches the board when it closes. It is also what the next save's `base` is read from, and the
  // Stage panel remounts on it (`stageKey`) so a second save sends the new sub-column and field ids.
  const [pendingStage, setPendingStage] = useState<(Column & { remapped?: StageRemap[] }) | null>(null);
  const [stageKey, setStageKey] = useState(0);
  // Stage changed elsewhere while its panel held unsaved edits: the panel keeps them and the banner says so, since
  // Save would replace the other change.
  const [stageConflict, setStageConflict] = useState(false);
  // After a failed save (#3116): the sections that hold edits nothing saved, the 409's values, and the footer line a
  // successful save leaves ("Saved · 3 cards moved to Doing").
  const [notSaved, setNotSaved] = useState<ColumnSettingsSection[]>([]);
  const [conflictLines, setConflictLines] = useState<string[] | null>(null);
  // A 409's server values become the next save's `base`: Save again means "replace theirs with mine".
  const [baseOverride, setBaseOverride] = useState<ConflictMap | null>(null);
  const [savedLine, setSavedLine] = useState<string | null>(null);
  // Optimistic-concurrency base, captured when it was seen, never re-read from live props at save time (#3116): a
  // board update that lands after an edit must not become that edit's `base`, or Save would overwrite the other
  // admin's value instead of answering 409. Column fields are captured at their first edit; the stage when the panel
  // was seeded (mount, a save, or a re-seed of a clean panel).
  const latestColumnRef = useRef<Column>(column);
  latestColumnRef.current = pendingStage ?? column;
  const editBaseRef = useRef<Record<string, unknown>>({});
  const stageSeedRef = useRef<Column>(column);
  // The lanes the Stage panel seeded its exceptions from, captured with `stageSeedRef` (#3116): the save's
  // `base.stage.not_applicable`.
  const stageLanes = swimlanes ?? boardCtx?.swimlanes;
  const latestLanesRef = useRef(stageLanes);
  latestLanesRef.current = stageLanes;
  const stageSeedLanesRef = useRef(stageLanes);
  // The edit signature at the last failed save: the next edit clears "Nothing was saved" and the Not saved marks.
  const failSigRef = useRef<string | null>(null);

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
  const prevLanesRef = useRef(stageLanes);
  useEffect(() => {
    const prev = prevColumnRef.current;
    const prevLanes = prevLanesRef.current;
    if (prev === column && prevLanes === stageLanes) return;
    prevColumnRef.current = column;
    prevLanesRef.current = stageLanes;
    const shown = pendingStage ?? prev;
    if (prev !== column) setPendingStage((p) => (p ? { ...column, remapped: p.remapped } : p));
    // Lanes alone changed (a lane exception edited elsewhere): compare the column already shown against itself.
    const next = prev === column ? shown : column;
    if (!stageMounted || stageSignature(shown, prevLanes) === stageSignature(next, stageLanes)) return;
    if (stageDirty) setStageConflict(true);
    else setStageKey((k) => k + 1);
  }, [column, stageLanes, pendingStage, stageMounted, stageDirty]);

  const choose = (id: ColumnSettingsSection) => {
    setSection(id);
    if (isPhone) setPhoneView("section");
  };
  // The rail: arrows, Home and End move focus; Enter or Space (the button's click) opens the section.
  const onRailKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    const current = sections.findIndex((s) => tabRefs.current.get(s.id) === e.currentTarget);
    let next: number | null = null;
    if (e.key === "ArrowDown") next = (current + 1) % sections.length;
    else if (e.key === "ArrowUp") next = (current - 1 + sections.length) % sections.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = sections.length - 1;
    if (next === null) return;
    e.preventDefault();
    tabRefs.current.get(sections[next].id)?.focus();
  };

  // A remount (after a save, or a re-seed from a change elsewhere) clears the stage's changed-elsewhere warning.
  useLayoutEffect(() => {
    setStageConflict(false);
    if (stageKey > 0) {
      stageSeedRef.current = latestColumnRef.current;
      stageSeedLanesRef.current = latestLanesRef.current;
    }
  }, [stageKey]);

  const validateStale = () => (isDone ? null : parseStaleDays(limits.staleDays, true).error);
  const showStaleError = (message: string) => {
    setStaleError(message);
    choose("limits");
    setFocusStale((n) => n + 1);
  };

  const stageInvalid = stageDirty && stageDraft !== null && !stageDraft.valid;

  /** The column fields the user changed: the draft's saved values against the base's. */
  function changedPatch(): Partial<Column> {
    const next = columnFields(draft);
    const prev = columnFields(base);
    const patch: Partial<Column> = {};
    for (const key of Object.keys(next) as (keyof Column)[]) {
      if (JSON.stringify(next[key]) !== JSON.stringify(prev[key])) (patch as Record<string, unknown>)[key] = next[key];
    }
    // A done column keeps its staleness days unsent: the field is hidden and its value is not the user's edit.
    if (isDone || limits.staleDays.trim() === base.limits.staleDays) delete patch.staleness_threshold_days;
    return patch;
  }
  const changedKeys = Object.keys(changedPatch()).join(",");
  // First edit of a field: remember the value the user edited from (the column as shown then).
  useEffect(() => {
    const keys = changedKeys ? changedKeys.split(",") : [];
    const seen = editBaseRef.current;
    for (const k of Object.keys(seen)) if (!keys.includes(k)) delete seen[k];
    for (const k of keys) if (!(k in seen)) seen[k] = (latestColumnRef.current as unknown as Record<string, unknown>)[k] ?? null;
  }, [changedKeys]);
  // After a failed save, the next edit clears its message and marks: they describe the draft that failed.
  const editSig = JSON.stringify([columnFields(draft), stageDraft?.stage ?? null, stageDraft?.tracks_fields ?? null]);
  useEffect(() => {
    if (failSigRef.current === null || failSigRef.current === editSig) return;
    failSigRef.current = null;
    setError(null);
    setConflictLines(null);
    setNotSaved([]);
  }, [editSig]);

  /**
   * The one Save (#3116): every edited section in one all-or-nothing `PUT .../configuration/`. Only changed column
   * fields are sent, each with the value it was edited from as `base`, so saving never clobbers what another admin
   * set meanwhile: the server answers 409 instead and nothing is saved. The dialog stays open either way.
   */
  const handleSave = async () => {
    if (!general.name.trim() || saving) return;
    if (stageInvalid) { choose("stage"); return; }
    const staleChanged = limits.staleDays.trim() !== base.limits.staleDays;
    const invalid = staleChanged ? validateStale() : null;
    if (invalid) { showStaleError(invalid); return; }
    const patch = changedPatch();
    const sendStage = stageDirty && stageDraft !== null;
    if (Object.keys(patch).length === 0 && !sendStage) { finish(); return; }
    const current = pendingStage ?? column;
    const seed = stageSeedRef.current;
    // What this save sends from the draft: fields edited while it is in flight keep their edits on rebase.
    const sentDraft = draft;
    const baseColumn: Record<string, unknown> = {};
    for (const key of Object.keys(patch)) {
      baseColumn[key] = baseOverride?.column && key in baseOverride.column
        ? baseOverride.column[key].current
        : key in editBaseRef.current ? editBaseRef.current[key] : (current as unknown as Record<string, unknown>)[key] ?? null;
    }
    const body: ColumnConfigurationBody = { column: patch, base: { column: baseColumn as Partial<Column> } };
    if (sendStage) {
      body.stage = stageDraft.stage;
      if (stageDraft.tracks_fields.length) body.tracks_fields = stageDraft.tracks_fields;
      const seen = {
        sub_columns: stageSubColumns(seed).map((sc) => ({ id: sc.id, name: sc.name })),
        tracks: [...(seed.tracks ?? [])].sort((a, b) => a.position - b.position).map((t) => t.field_id),
        not_applicable: stageExceptionsSeen(seed, stageSeedLanesRef.current),
      };
      body.base!.stage = {
        sub_columns: (baseOverride?.stage?.sub_columns?.current as typeof seen.sub_columns | undefined) ?? seen.sub_columns,
        tracks: (baseOverride?.stage?.tracks?.current as number[] | undefined) ?? seen.tracks,
        not_applicable: (baseOverride?.stage?.not_applicable?.current as typeof seen.not_applicable | undefined) ?? seen.not_applicable,
      };
    }
    const editedSections: ColumnSettingsSection[] = [...new Set([...dirtySections, ...(sendStage ? ["stage" as const] : [])])];
    setSaving(true);
    setError(null);
    setConflictLines(null);
    setSavedLine(null);
    try {
      const res = await saveColumnConfiguration(boardId, column.id, body);
      setPendingStage((p) => ({ ...res.column, remapped: [...(p?.remapped ?? []), ...(res.remapped ?? [])] }));
      rebase(res.column, sentDraft);
      // The Stage panel re-seeds from the saved column: new sub-columns and tracks now have ids.
      if (sendStage || stageSignature(res.column, stageLanes) !== stageSignature(current, stageLanes)) setStageKey((k) => k + 1);
      setNotSaved([]);
      setBaseOverride(null);
      editBaseRef.current = {};
      setSavedLine(savedMovesLine(res.remapped ?? [], res.column));
    } catch (err) {
      const response = (err as { response?: { status?: number; data?: unknown } })?.response;
      const data = response?.data as Partial<ColumnConfigurationConflict> & Record<string, unknown> | undefined;
      if (response?.status === 409 && data?.code === "configuration_conflict" && data.conflicts) {
        const lines: string[] = [];
        const sections = new Set<ColumnSettingsSection>();
        const fieldName = (id: number) => (customFieldDefinitions ?? boardCtx?.custom_field_definitions)?.find((d) => d.id === id)?.name;
        // Yours, by the names the panel shows: a new track's ref and a renamed track's id resolve through tracks_fields.
        const draftName = (v: number | string) => stageDraft?.tracks_fields.find((f) => ("ref" in f ? f.ref === v : f.id === v))?.name
          ?? (typeof v === "number" ? fieldName(v) ?? `field ${v}` : String(v));
        for (const [field, v] of Object.entries(data.conflicts.column ?? {})) {
          (FIELD_SECTIONS[field] ?? []).forEach((sec) => { if (editedSections.includes(sec)) sections.add(sec); });
          lines.push(`${CONFIGURATION_FIELD_LABEL[field] ?? field}: theirs ${configurationValueText(field, v.current)}, yours ${configurationValueText(field, (patch as Record<string, unknown>)[field])}.`);
        }
        for (const [field, v] of Object.entries(data.conflicts.stage ?? {})) {
          sections.add("stage");
          const mine = field === "sub_columns" ? stageDraft?.stage.sub_columns
            : field === "not_applicable" ? stageDraft?.stage.not_applicable
              : stageDraft?.stage.tracks?.map((v) => draftName(v));
          lines.push(`${CONFIGURATION_FIELD_LABEL[field] ?? field}: theirs ${configurationValueText(field, v.current, fieldName)}, yours ${configurationValueText(field, mine, fieldName)}.`);
        }
        setConflictLines(lines);
        setNotSaved([...sections]);
        setBaseOverride(data.conflicts);
        failSigRef.current = editSig;
        return;
      }
      setNotSaved(editedSections);
      failSigRef.current = editSig;
      const stale = firstMessage((data?.column as Record<string, unknown> | undefined)?.staleness_threshold_days);
      if (stale) showStaleError(stale);
      const detail = response?.status === 400 ? firstMessage(data) : null;
      const why = detail ?? (data?.code ? stageErrorMessage(err) : response ? "Something went wrong. Try again." : "Check your connection and try again.");
      setError(`Nothing was saved. ${why} Your edits are kept.`);
    } finally {
      setSaving(false);
    }
  };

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
    limits: `${activeWipLimit(parseInt(limits.wipLimit)) !== null ? `WIP ${limits.wipLimit}` : "No WIP limit"} · ${staleText}`,
    entering: `${entering.entry.some((c) => c.text.trim()) ? plural(entering.entry.filter((c) => c.text.trim()).length, "criterion", "criteria") : "No guidance"}${requirementsSummary ? " · requirements" : ""}`,
    completion: isDone ? "Counts as completed" : "Not completed",
    stage: (() => {
      const n = stageSubColumns(pendingStage ?? column).length;
      return n ? plural(n, "sub-column") : "No sub-columns";
    })(),
  };
  const edited = (id: ColumnSettingsSection) => !readOnly && (notSaved.includes(id) || dirtySections.includes(id) || (id === "stage" && stageDirty));

  const rail = (
    <div className={`${isPhone ? "flex-1" : "w-56 shrink-0 border-r border-line"} relative overflow-y-auto py-3 px-3`}>
      <div role="tablist" aria-orientation="vertical" aria-label="Column settings sections" className="flex flex-col gap-0.5">
        {sections.map((s) => {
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
              tabIndex={(isPhone ? s.id === sections[0].id : section === s.id) ? 0 : -1}
              onClick={() => choose(s.id)}
              onKeyDown={onRailKeyDown}
              // `group`: the value line lifts to fg-secondary on the selected and hovered fills, where fg-tertiary
              // falls under 4.5:1 in the dark theme.
              className={`group w-full text-left rounded px-3 py-2 max-sm:min-h-11 transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${selected ? "bg-surface-active text-fg" : "text-fg-secondary hover:bg-surface-hover hover:text-fg"}`}
            >
              <span className="flex items-center gap-2">
                <span id={`${uid}-label-${s.id}`} className="text-sm font-medium flex-1 min-w-0 truncate">{s.label}</span>{" "}
                {/* Text, not a color-only dot (#3115 AC). */}
                {edited(s.id) && (notSaved.includes(s.id)
                  ? <span id={`${uid}-edited-${s.id}`} data-testid={`column-settings-not-saved-${s.id}`} className="shrink-0 rounded px-1 bg-surface text-xs font-medium text-danger">Not saved</span>
                  : <span id={`${uid}-edited-${s.id}`} data-testid={`column-settings-edited-${s.id}`} className="shrink-0 rounded px-1 bg-surface text-xs font-medium text-warning-on-tint">Edited</span>)}{" "}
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

  const readOnlyRow = (label: string, value: React.ReactNode, help?: string) => (
    <div key={label} className={help ? "grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5" : "flex justify-between gap-3"}>
      <dt className="text-xs text-fg-tertiary">{label}</dt>
      <dd className="text-sm text-fg-secondary text-right break-words min-w-0">{value}</dd>
      {help && <dd className="col-span-2 text-xs text-fg-tertiary">{help}</dd>}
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
          {readOnlyRow("WIP limit", activeWipLimit(column.wip_limit)?.toString() ?? "None")}
          {classField && readOnlyRow("Class limits", activeClassLimits(column, classField.id).size > 0 ? classLimitsText(column.class_wip_limits) : "None")}
          {readOnlyRow("Weight limit", column.weight_limit?.toString() ?? "None")}
          {readOnlyRow("Stale after", readOnlyStale)}
        </dl>
        {classField && !classLimitsEnforced && activeClassLimits(column, classField.id).size > 0 && <p className="mt-3 text-xs text-fg-muted">{CLASS_LIMITS_SHOWN_ONLY}</p>}
        <p className="mt-3 text-xs text-fg-muted" data-testid="column-settings-stale-note">
          {column.is_done
            ? "Cards in a done column are not flagged stale, and are left out of the stale digest, board health and Needs attention."
            : staleClockColumnNote()}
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
          {classField && (
            <fieldset aria-describedby={`${uid}-class-help`} data-testid="column-settings-class-limits" className="min-w-0">
              <legend className="text-xs text-fg-tertiary mb-1 break-words">Class limits</legend>
              <div className="grid grid-cols-2 gap-2">
                {classField.choices.map((name, i) => (
                  <div key={name} className="min-w-0 flex flex-col justify-end">
                    <label htmlFor={`${uid}-class-${i}`} className="text-xs text-fg-tertiary mb-1 block break-words">{name}</label>
                    <input
                      id={`${uid}-class-${i}`}
                      inputMode="numeric"
                      // Nine digits stay under the server's largest limit.
                      maxLength={9}
                      value={classLimitText(limits.classLimits, classField.id, name)}
                      onChange={(e) => edit("limits", { classLimits: editClassLimit(limits.classLimits, base.limits.classLimits, classField.id, name, e.target.value.replace(/\D/g, "")) })}
                      placeholder="None"
                      className={INPUT}
                    />
                  </div>
                ))}
              </div>
              <p id={`${uid}-class-help`} className="mt-1 text-xs text-fg-muted">
                The most cards of each class this column holds, over all swimlanes. These apply as well as the WIP limit.
                {!classLimitsEnforced && ` ${CLASS_LIMITS_SHOWN_ONLY}`}
              </p>
            </fieldset>
          )}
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
      const checks = [...(column.tracks ?? [])].sort((a, b) => a.position - b.position);
      return (
        <>
          <dl className="flex flex-col gap-2">
            {readOnlyRow("Sub-columns", subs.length ? subs.map((s) => s.name).join(", ") : "None", subs.length ? SUB_COLUMNS_EXPLAINED : undefined)}
            {subs.length > 0 && readOnlyRow("Time in the last sub-column", waitSubColumnIndex(column) === null ? "Counts as work" : "Counts as waiting")}
            {readOnlyRow("Checks", checks.length ? checks.map((t) => t.name).join(", ") : "None", checks.length ? CHECKS_EXPLAINED : undefined)}
          </dl>
          {(subs.length > 0 || checks.length > 0) && (
            <p className="mt-3"><HelpLink topic="stage.sub-columns" variant="text" className="text-xs" /></p>
          )}
        </>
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
        className="flex-1 min-h-0 relative overflow-y-auto scroll-pb-8 px-6 max-sm:px-4 py-4 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis"
      >
        <h3 className="text-base font-semibold text-fg mb-3">{sectionLabel}</h3>
        {body}
        {stageMounted && (
          // `hidden` alone loses to the `flex` utility under Tailwind 3's preflight, so the class switches too.
          <div hidden={section !== "stage"} className={`${section === "stage" ? "flex" : "hidden"} flex-col gap-3`} data-testid="stage-section">
            <StageTab
              boardId={boardId}
              swimlanes={swimlanes}
              definitions={customFieldDefinitions}
              cards={cards}
              key={stageKey}
              column={pendingStage ?? column}
              busy={saving}
              onDraftChange={setStageDraft}
              onDirtyChange={onStageDirtyChange}
              lastIsWork={draft.stage.lastSubColumnIsWork}
              onLastIsWorkChange={(lastSubColumnIsWork) => edit("stage", { lastSubColumnIsWork })}
            />
          </div>
        )}
      </div>
      {moreBelow && (
        <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-surface to-transparent" />
      )}
      </div>
    </div>
  );

  // The footer's status line (#3116): saving, a save error or 409, why Save is off, the change count, or what the
  // last save moved. One live region, so each is announced.
  const unsaved = changeCount + (stageDirty ? 1 : 0);
  const conflictStatus = conflictLines ? `Nothing was saved: someone else changed the same setting. ${conflictLines.join(" ")} Your edits are kept.` : null;
  const status = saving ? "Saving…"
    : error ?? conflictStatus
      ?? (!general.name.trim() ? "Name is required."
        : stageInvalid ? `Sub-columns & checks: ${stageDraft?.error ?? "check the highlighted settings."}`
          : unsaved > 0 ? plural(unsaved, "unsaved change") : savedLine ?? "");
  const statusIsError = !saving && (!!error || !!conflictStatus || !general.name.trim() || stageInvalid);
  const stageMoves = stageDirty && stageDraft ? stageDraft.moving + stageDraft.movingArchived : 0;
  // After a 409, Save replaces their value with yours until a save lands: the label says so, with the card count.
  const saveLabel = saving ? "Saving…"
    : `${baseOverride ? "Save again" : "Save"}${stageMoves > 0 ? ` and move ${plural(stageMoves, "card")}` : ""}`;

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
            {stageConflict && " Save would replace the other change to Sub-columns & checks."}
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
      <div className="flex max-sm:flex-wrap gap-3 max-sm:gap-y-2 px-6 max-sm:px-4 py-3 border-t border-line items-center justify-end shrink-0">
        {/* On a phone the status takes its own row above the buttons, so a long 409 line is never squeezed. */}
        <p id={`${uid}-status`} className="text-xs flex-1 min-w-0 max-sm:basis-full break-words" role="status" aria-live="polite" aria-atomic="true" data-testid="column-settings-status">
          <span className={statusIsError ? "text-danger" : "text-fg-tertiary"}>{status}</span>
        </p>
        <button type="button" onClick={close} className="text-sm text-fg-secondary hover:text-fg hover:bg-surface-hover px-3 py-1.5 max-sm:min-h-11 rounded transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis">Cancel</button>
        <button
          type="button"
          onClick={() => void handleSave()}
          // Busy, not disabled, while saving: a disabled button drops focus to the page, and the result is read from
          // the status line next to it (#3116).
          disabled={!general.name.trim() || stageInvalid}
          aria-busy={saving || undefined}
          aria-disabled={saving || undefined}
          aria-describedby={general.name.trim() && !stageInvalid && !conflictStatus && !error ? undefined : `${uid}-status`}
          className="text-sm bg-button-primary text-on-primary px-4 py-1.5 max-sm:min-h-11 rounded hover:bg-button-primary-hover disabled:opacity-40 aria-disabled:opacity-60 aria-disabled:cursor-progress transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis font-medium"
        >
          {saveLabel}
        </button>
      </div>
      )}
    </ModalWrapper>
  );
}

/**
 * The Stage section body (#2278). Lanes and fields come from the caller, else the board context. With neither it
 * renders a can't-load state and reports no draft: the stage save replaces every lane exception it sends, so a panel
 * seeded from an empty list would wipe them (frontend/CLAUDE.md § Gated stages and tracks).
 */
function StageTab({ boardId, column, swimlanes, definitions, cards, busy, onDraftChange, onDirtyChange, lastIsWork, onLastIsWorkChange }: {
  boardId: number;
  column: Column;
  swimlanes?: Swimlane[];
  definitions?: CustomFieldDefinition[];
  cards?: Pick<Card, "column" | "gates_passed">[];
  busy: boolean;
  onDraftChange: (draft: StageDraft) => void;
  onDirtyChange: (dirty: boolean) => void;
  lastIsWork: boolean;
  onLastIsWorkChange: (isWork: boolean) => void;
}) {
  const board = useOptionalBoardContext()?.board;
  const lanes = swimlanes ?? board?.swimlanes;
  const defs = definitions ?? board?.custom_field_definitions;
  const stageCards = cards ?? board?.cards;
  if (!lanes || !defs) {
    return (
      <p role="alert" data-testid="stage-settings-unavailable" className="text-sm text-fg-secondary">
        Sub-columns and checks can't be edited here, because this board's swimlanes and fields didn't load. Close this dialog, reload the board and try again.
      </p>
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
      // Embedded (#3116): the dialog's one Save sends the stage with every other section.
      onDraftChange={onDraftChange}
      onDirtyChange={onDirtyChange}
      lastIsWork={lastIsWork}
      onLastIsWorkChange={onLastIsWorkChange}
      busy={busy}
    />
  );
}
