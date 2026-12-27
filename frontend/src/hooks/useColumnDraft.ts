import { useCallback, useEffect, useMemo, useReducer } from "react";
import type { Column, ColumnPolicy, ColumnPolicyMode } from "../types";
import type { CriterionDraft } from "../components/Board/ColumnPolicyEditor";
import { policyFromDraft } from "../utils/columnPolicy";
import { savedColumnStaleness } from "../utils/stalenessSettings";
import { activeWipLimit } from "../utils/wipLimit";
import { classLimitDraft, classLimitsFromDraft, type ClassLimitDraft } from "../utils/classLimits";

/** The sections of Column settings saved by its one footer Save (#3115). Sub-columns, tracks and exceptions join the
 *  same save from the Stage panel (#3116); "stage" here is only the column's own field shown in that section. */
export type DraftSection = "general" | "limits" | "entering" | "completion" | "stage";
export const DRAFT_SECTIONS: DraftSection[] = ["general", "limits", "entering", "completion", "stage"];

export interface ColumnDraftSections {
  general: { name: string; color: string; allowCardCreation: boolean };
  limits: { wipLimit: string; weightLimit: string; staleDays: string; neverStale: boolean; classLimits: ClassLimitDraft };
  /** Guidance (the policy's entry criteria and its show-or-confirm mode). Not enforced. */
  entering: { entry: CriterionDraft[]; mode: ColumnPolicyMode };
  /** Count as completed plus the policy's Definition of done. */
  completion: { isDone: boolean; done: CriterionDraft[] };
  /** What time in the last sub-column counts as (#3493): work, else waiting. */
  stage: { lastSubColumnIsWork: boolean };
}

export interface ColumnDraftState {
  /** What the column held when last seen (the mount, or the latest board update). Dirty is measured against it. */
  base: ColumnDraftSections;
  draft: ColumnDraftSections;
  /** A board update changed this column while the draft was dirty ("This column changed elsewhere"). */
  conflict: boolean;
}

export type ColumnDraftAction =
  | { type: "edit"; section: "general"; patch: Partial<ColumnDraftSections["general"]> }
  | { type: "edit"; section: "limits"; patch: Partial<ColumnDraftSections["limits"]> }
  | { type: "edit"; section: "entering"; patch: Partial<ColumnDraftSections["entering"]> }
  | { type: "edit"; section: "completion"; patch: Partial<ColumnDraftSections["completion"]> }
  | { type: "edit"; section: "stage"; patch: Partial<ColumnDraftSections["stage"]> }
  | { type: "columnChanged"; column: Column }
  /** `sent`: the draft the save sent. A field edited since (while the save was in flight) keeps its edit (#3116). */
  | { type: "rebase"; column: Column; sent?: ColumnDraftSections };

let criterionSeq = 0;
/** A client-only key for a new criterion row; module-wide so rows from different seeds never collide. */
export const nextCriterionKey = () => ++criterionSeq;

const toDrafts = (texts: string[] | undefined): CriterionDraft[] => (texts ?? []).map((text) => ({ key: nextCriterionKey(), text }));

export function sectionsFromColumn(column: Column): ColumnDraftSections {
  const stale = savedColumnStaleness(column);
  return {
    general: { name: column.name, color: column.color, allowCardCreation: column.allow_card_creation },
    limits: {
      // A stored 0 is no limit (#3245), so it opens as an empty field.
      wipLimit: activeWipLimit(column.wip_limit)?.toString() ?? "",
      weightLimit: column.weight_limit?.toString() ?? "",
      staleDays: stale.days,
      neverStale: stale.never,
      classLimits: classLimitDraft(column.class_wip_limits),
    },
    entering: { entry: toDrafts(column.policy?.entry), mode: column.policy?.mode ?? "advisory" },
    completion: { isDone: column.is_done, done: toDrafts(column.policy?.done) },
    stage: { lastSubColumnIsWork: column.last_sub_column_is_work ?? false },
  };
}

// Criteria compare by what would be saved (trimmed, blanks dropped), never by their client keys.
const texts = (items: CriterionDraft[]) => items.map((c) => String(c.text ?? "").trim()).filter(Boolean);
const sameList = (a: CriterionDraft[], b: CriterionDraft[]) => JSON.stringify(texts(a)) === JSON.stringify(texts(b));

/** The fields of one section that differ from the base, by name. Their count is the footer's change count. */
export function changedFields(section: DraftSection, draft: ColumnDraftSections, base: ColumnDraftSections): string[] {
  const out: string[] = [];
  if (section === "general") {
    if (draft.general.name.trim() !== base.general.name.trim()) out.push("name");
    if (draft.general.color !== base.general.color) out.push("color");
    if (draft.general.allowCardCreation !== base.general.allowCardCreation) out.push("allowCardCreation");
  } else if (section === "limits") {
    if (draft.limits.wipLimit !== base.limits.wipLimit) out.push("wipLimit");
    if (draft.limits.weightLimit !== base.limits.weightLimit) out.push("weightLimit");
    if (draft.limits.staleDays.trim() !== base.limits.staleDays || draft.limits.neverStale !== base.limits.neverStale) out.push("stale");
    if (JSON.stringify(classLimitsFromDraft(draft.limits.classLimits)) !== JSON.stringify(classLimitsFromDraft(base.limits.classLimits))) out.push("classLimits");
  } else if (section === "entering") {
    if (!sameList(draft.entering.entry, base.entering.entry)) out.push("entry");
    if (draft.entering.mode !== base.entering.mode) out.push("mode");
  } else if (section === "stage") {
    if (draft.stage.lastSubColumnIsWork !== base.stage.lastSubColumnIsWork) out.push("lastSubColumnIsWork");
  } else {
    if (draft.completion.isDone !== base.completion.isDone) out.push("isDone");
    if (!sameList(draft.completion.done, base.completion.done)) out.push("done");
  }
  return out;
}

// changedFields names that cover more than one draft key; every other name is the key itself.
const FIELD_KEYS: Record<DraftSection, Record<string, string[]>> = {
  general: {}, limits: { stale: ["staleDays", "neverStale"] }, entering: {}, completion: {}, stage: {},
};

export function dirtySectionsOf(state: Pick<ColumnDraftState, "draft" | "base">): DraftSection[] {
  return DRAFT_SECTIONS.filter((s) => changedFields(s, state.draft, state.base).length > 0);
}

export function changeCountOf(state: Pick<ColumnDraftState, "draft" | "base">): number {
  return DRAFT_SECTIONS.reduce((n, s) => n + changedFields(s, state.draft, state.base).length, 0);
}

/**
 * WHY the "changed elsewhere" merge: the dialog is seeded once, so a live update from another admin must neither be
 * lost nor overwrite what this admin is typing. Sections the admin has not edited take the new values; edited
 * sections keep the draft and the dialog says the column changed. The base moves to the new column either way, so
 * dirty and the PATCH are measured against what the server now holds.
 */
export function columnDraftReducer(state: ColumnDraftState, action: ColumnDraftAction): ColumnDraftState {
  if (action.type === "edit") {
    const section = action.section;
    return { ...state, draft: { ...state.draft, [section]: { ...state.draft[section], ...action.patch } } };
  }
  const incoming = sectionsFromColumn(action.column);
  // A save this dialog made and is holding (the footer Save while Stage has unsaved edits, #3115): the saved column
  // is the new base and the new draft, with no conflict to report. Only what the save sent is replaced: a field the
  // admin edited while it was in flight differs from `sent` and keeps that edit, now dirty against the new base (#3116).
  if (action.type === "rebase") {
    const draft: ColumnDraftSections = {
      general: { ...incoming.general }, limits: { ...incoming.limits }, entering: { ...incoming.entering }, completion: { ...incoming.completion },
      stage: { ...incoming.stage },
    };
    if (action.sent) {
      for (const s of DRAFT_SECTIONS) {
        for (const f of changedFields(s, state.draft, action.sent)) {
          for (const k of FIELD_KEYS[s][f] ?? [f]) (draft[s] as Record<string, unknown>)[k] = (state.draft[s] as Record<string, unknown>)[k];
        }
      }
    }
    return { base: incoming, draft, conflict: false };
  }
  const changed = DRAFT_SECTIONS.filter((s) => changedFields(s, incoming, state.base).length > 0);
  if (changed.length === 0) return state;
  const dirty = new Set(dirtySectionsOf(state));
  // Merged per field, not per section: a dirty section keeps only the fields this admin changed and takes every
  // other field from the update. Keeping a whole section would make its untouched fields look like edits against the
  // new base, and Save would send them back over the other admin's change (a Definition of done beside an edited
  // Count as completed, stale days beside an edited WIP limit).
  const draft: ColumnDraftSections = {
    general: { ...incoming.general }, limits: { ...incoming.limits }, entering: { ...incoming.entering }, completion: { ...incoming.completion },
    stage: { ...incoming.stage },
  };
  for (const s of dirty) {
    for (const f of changedFields(s, state.draft, state.base)) {
      const keys = FIELD_KEYS[s][f] ?? [f];
      for (const k of keys) (draft[s] as Record<string, unknown>)[k] = (state.draft[s] as Record<string, unknown>)[k];
    }
  }
  return { base: incoming, draft, conflict: state.conflict || dirty.size > 0 };
}

export function initColumnDraft(column: Column): ColumnDraftState {
  const base = sectionsFromColumn(column);
  return { base, draft: base, conflict: false };
}

/** The `policy` to send: trimmed, blanks dropped, null when both lists are empty. */
export function draftPolicy(draft: ColumnDraftSections): ColumnPolicy | null {
  return policyFromDraft(texts(draft.entering.entry), texts(draft.completion.done), draft.entering.mode);
}

/**
 * Column settings' draft (#3115): one slice per section, `dirtySections`, `changeCount`, and the "changed
 * elsewhere" merge when `column` changes while the dialog is open.
 */
export function useColumnDraft(column: Column) {
  const [state, dispatch] = useReducer(columnDraftReducer, column, initColumnDraft);
  useEffect(() => { dispatch({ type: "columnChanged", column }); }, [column]);
  const dirtySections = useMemo(() => dirtySectionsOf(state), [state]);
  const changeCount = useMemo(() => changeCountOf(state), [state]);
  const edit = useCallback(<S extends DraftSection>(section: S, patch: Partial<ColumnDraftSections[S]>) => {
    dispatch({ type: "edit", section, patch } as ColumnDraftAction);
  }, []);
  const rebase = useCallback((saved: Column, sent?: ColumnDraftSections) => { dispatch({ type: "rebase", column: saved, sent }); }, []);
  return { ...state, dirtySections, changeCount, edit, rebase };
}
