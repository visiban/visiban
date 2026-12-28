import { useEffect, useId, useMemo, useRef, useState } from "react";
import SelectDropdown from "../Common/SelectDropdown";
import { createPortal } from "react-dom";
import type { Card, Column, CustomFieldDefinition, CustomFieldSet, Swimlane } from "../../types";
import { createCustomFieldDefinition, getStageCardCounts, saveColumnStage, updateCustomFieldDefinition, type ColumnConfigurationStage, type ColumnConfigurationTrackField, type StageSettingsBody, type StageSubColumnCardCount } from "../../api/boards";
import { cardSubColumnIndex, stageSubColumns } from "../../utils/stages";
import HelpLink from "../Common/HelpLink";
import { CARD_FIELD_CAP, NEW_TRACK_RESOLUTIONS, NEW_TRACK_CHOICES, SUB_COLUMN_MAX, SUB_COLUMN_MIN, reappliedRequirementLine, requirementsReappliedByTrackRemoval, stageErrorMessage } from "../../utils/stageSettings";
import { WarningIcon } from "../Common/StatusIcons";
import { movedCardsPhrase } from "../../utils/columnSettings";

/**
 * Stage settings (#2278, spec § Stage settings): sub-columns in order, tracks
 * in any order, and per-lane "not applicable" marks, saved together through
 * `PUT .../columns/{id}/stage/`. Board admins only: the caller renders it
 * only for them, and the server refuses everyone else (403).
 *
 * The save always sends `not_applicable`, which REPLACES the lane exceptions
 * for this stage's tracks. So the panel must only ever be rendered with the
 * board's full, loaded swimlane and field lists: an empty fallback would wipe
 * every lane exception on Save (frontend/CLAUDE.md § Gated stages and tracks).
 *
 * Phase 1 is warn-and-record (#1102): the "Every track must be done" rule is
 * deferred, so there is no rule checkbox here.
 *
 * Sub-columns can be reordered with ↑ / ↓ (#2368). The server moves each card
 * with its own sub-column, so a reorder alone moves no card out of the
 * sub-column it is in and needs no consequence line. A track's name is its
 * dimension field's name (#2382): renaming one PATCHes the field before the
 * stage save, so card values and lane exceptions, keyed by field id, keep.
 *
 * Embedded (#3116, `onDraftChange` set): Column settings saves the stage with
 * every other section in one all-or-nothing `PUT .../configuration/`. The
 * panel then saves nothing and renders no footer; it reports its draft as the
 * configuration body's `stage` and `tracks_fields` sections instead. A new
 * track is a `tracks_fields` ref (its row key) the server creates inside the
 * same transaction, and a renamed one an `{id, name}` entry, so no field is
 * created or renamed unless the whole save lands.
 */

/** What an embedded panel reports (#3116): the configuration body's sections and the cards Save moves. */
export interface StageDraft {
  stage: ColumnConfigurationStage;
  tracks_fields: ColumnConfigurationTrackField[];
  /** Active cards the save moves out of a removed sub-column. */
  moving: number;
  /** Archived cards it moves (the server remaps them too, #2368). */
  movingArchived: number;
  /** False while a message below a section blocks the save. */
  valid: boolean;
  /** The first blocking message, for the host's footer. */
  error: string | null;
}

interface SubRow { key: string; id?: number; name: string }
/** `savedName` is the field's name on the server; a row whose `name` differs is renamed on Save (#2382). */
interface TrackRow { key: string; fieldId?: number; name: string; savedName?: string }
interface ExceptionRow { swimlaneId: number; fieldKey: string }

interface Props {
  boardId: number;
  column: Column;
  /** Every board swimlane, hidden ones included. Required: see the module note. */
  swimlanes: Swimlane[];
  definitions: CustomFieldDefinition[];
  /** Every board column, for the warning that removing a field's last track re-applies
   *  other stages' entry requirements to its "not applicable" lanes (#2836). Absent, no warning. */
  columns?: Column[];
  /** The board's field sets: a requirement in a lane-scoped set re-applies only in its lanes. */
  fieldSets?: CustomFieldSet[];
  /** Cards on the board (or in this column), for the "N cards will move" summary. */
  cards?: Pick<Card, "column" | "gates_passed">[];
  /** Called with the saved column (and the server's `remapped` list) on success. Unused when embedded. */
  onSaved?: (column: Column & { remapped?: { id: number; gates_passed: number; version: number }[] }) => void;
  onCancel?: () => void;
  /** #3116: embedded in Column settings, which saves the stage itself. Set, the panel saves nothing and renders no footer. */
  onDraftChange?: (draft: StageDraft) => void;
  /** #3116: the host is saving; the panel's controls are disabled meanwhile. */
  busy?: boolean;
  /** #3115: false when the host dialog's footer already has a Cancel, so the section shows Save stage alone. */
  showCancel?: boolean;
  /** #3115: told whether the stage holds unsaved edits, for Column settings' discard guard and footer note. */
  onDirtyChange?: (dirty: boolean) => void;
  /** #3493: whether time in the last sub-column counts as work. A column field, not part of the stage save, so the
   *  host owns its draft; without `onLastIsWorkChange` the choice is not shown. */
  lastIsWork?: boolean;
  onLastIsWorkChange?: (isWork: boolean) => void;
  /**
   * Where to render the status line and the Cancel / Save stage buttons. The
   * edit modal passes its fixed footer, so they stay put while the body
   * scrolls. Omitted, they render at the end of the panel; null renders none
   * (the panel is mounted but hidden behind another tab).
   */
  footerTarget?: HTMLElement | null;
}


let rowSeq = 0;
const nextKey = () => `row-${++rowSeq}`;

export default function StageSettingsPanel({ boardId, column, swimlanes, definitions, columns, fieldSets, cards, onSaved, onCancel, footerTarget, onDirtyChange, onDraftChange, busy = false, showCancel = true, lastIsWork = false, onLastIsWorkChange }: Props) {
  const embedded = onDraftChange !== undefined;
  const uid = useId();
  const initialSubs = useMemo(() => stageSubColumns(column), [column]);
  const [subs, setSubs] = useState<SubRow[]>(() => initialSubs.map((s) => ({ key: nextKey(), id: s.id, name: s.name })));
  const [tracks, setTracks] = useState<TrackRow[]>(() =>
    [...(column.tracks ?? [])].sort((a, b) => a.position - b.position).map((t) => {
      // A rename reaches the field definitions only, not this column's copy of
      // the track name, so the live definition's name wins (as in getTrackStates).
      const name = definitions.find((d) => d.id === t.field_id)?.name ?? t.name;
      return { key: `f-${t.field_id}`, fieldId: t.field_id, name, savedName: name };
    }));
  const initialTrackIds = useMemo(() => new Set((column.tracks ?? []).map((t) => t.field_id)), [column.tracks]);
  const [exceptions, setExceptions] = useState<ExceptionRow[]>(() =>
    swimlanes.flatMap((l) => (l.not_applicable_field_ids ?? [])
      .filter((f) => initialTrackIds.has(f))
      .map((f) => ({ swimlaneId: l.id, fieldKey: `f-${f}` }))));
  const [newTrackName, setNewTrackName] = useState("");
  const [existingPick, setExistingPick] = useState("");
  const [exLane, setExLane] = useState<string>("");
  const [exTrack, setExTrack] = useState<string>("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  // The server's per-sub-column counts, archived cards included (#2368): a
  // save remaps archived cards too, and the board payload has none of them.
  // Until they load, or if the request fails, the summary falls back to the
  // cards the caller passed.
  const [serverCounts, setServerCounts] = useState<StageSubColumnCardCount[] | null>(null);
  useEffect(() => {
    if (initialSubs.length === 0) return;
    let live = true;
    // Promise.resolve().then so a missing client function also lands in catch.
    Promise.resolve()
      .then(() => getStageCardCounts(boardId, column.id))
      .then((counts) => { if (live && Array.isArray(counts)) setServerCounts(counts); })
      .catch(() => { /* keep the client-side counts */ });
    return () => { live = false; };
  }, [boardId, column.id, initialSubs]);

  // Focus after add / remove (G4): an element id, applied once the row exists.
  const [focusTarget, setFocusTarget] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!focusTarget) return;
    rootRef.current?.querySelector<HTMLElement>(`[data-focus-key="${focusTarget}"]`)?.focus();
    setFocusTarget(null);
  }, [focusTarget]);

  const unboundDimensions = definitions.filter((d) => d.is_dimension && !tracks.some((t) => t.fieldId === d.id));
  const subError = subs.length === 1
    ? "A column needs at least two sub-columns, or none."
    : subs.some((s) => !s.name.trim())
      ? "Every sub-column needs a name."
      : new Set(subs.map((s) => s.name.trim().toLowerCase())).size !== subs.length
        ? "Sub-column names must be different."
        : null;
  // A new track creates a board field, and field names are unique per board.
  const typedTrack = newTrackName.trim().toLowerCase();
  const sameName = (x: { name: string }) => x.name.trim().toLowerCase() === typedTrack;
  const listedRow = typedTrack === "" ? undefined : tracks.find((x) => sameName(x));
  const offeredCheck = typedTrack === "" ? undefined : unboundDimensions.find((x) => sameName(x));
  const otherField = typedTrack === "" ? undefined : definitions.find((x) => sameName(x));
  const trackNameRefusal = listedRow
    ? `This column already shows ${listedRow.name.trim()}.`
    : offeredCheck
      ? `${offeredCheck.name} already exists. Choose it from the existing checks above.`
      : otherField
        ? `Another field on this board is named ${otherField.name}. Use another name.`
        : null;
  const trackNameTaken = trackNameRefusal !== null;
  // A new check is a card field, so unsaved new rows count toward the board's cap.
  const atFieldCap = definitions.length + tracks.filter((t) => t.fieldId === undefined).length >= CARD_FIELD_CAP;
  const canCreate = typedTrack !== "" && !trackNameTaken && !atFieldCap;

  // Track names are field names, unique per board (#2382). Compare against the
  // other tracks and against every field that is not one of these tracks.
  const trackFieldIds = new Set(tracks.map((t) => t.fieldId).filter((id) => id !== undefined));
  const otherFieldNames = new Set(definitions.filter((d) => !trackFieldIds.has(d.id)).map((d) => d.name.trim().toLowerCase()));
  const trackNameCounts = new Map<string, number>();
  for (const t of tracks) {
    const k = t.name.trim().toLowerCase();
    trackNameCounts.set(k, (trackNameCounts.get(k) ?? 0) + 1);
  }
  // Only the rows the shown message covers are marked invalid: an empty name
  // is reported first, so duplicates are marked once every row has a name.
  const anyEmptyTrack = tracks.some((t) => !t.name.trim());
  const trackInvalid = (t: TrackRow) => {
    const k = t.name.trim().toLowerCase();
    if (anyEmptyTrack) return k === "";
    return (trackNameCounts.get(k) ?? 0) > 1 || otherFieldNames.has(k);
  };
  const trackError = anyEmptyTrack
    ? "Every check needs a name."
    : tracks.some((track) => trackInvalid(track))
      ? "Check names must be different from each other and from the board's other fields."
      : null;

  const atMax = subs.length >= SUB_COLUMN_MAX;
  const atMin = subs.length <= SUB_COLUMN_MIN;

  const addSub = () => {
    if (atMax) return;
    // Splitting a plain column starts with two, since a stage never has one.
    if (subs.length === 0) {
      const rows = [{ key: nextKey(), name: "Doing" }, { key: nextKey(), name: "Ready" }];
      setSubs(rows);
      setFocusTarget(`sub-input-${rows[0].key}`);
      return;
    }
    const row = { key: nextKey(), name: "" };
    setSubs((prev) => [...prev, row]);
    setFocusTarget(`sub-input-${row.key}`);
  };
  // A reorder and a removal in one save is refused by the server (a card's
  // fall-back sub-column could land after it), so reordering waits for Save.
  const removalPending = initialSubs.some((s) => !subs.some((r) => r.id === s.id));
  // The reverse holds too: once the kept sub-columns are out of their saved
  // order, removing one would build the same refused save.
  const keptIds = new Set(subs.filter((r) => r.id !== undefined).map((r) => r.id));
  const savedKeptOrder = initialSubs.filter((s) => keptIds.has(s.id)).map((s) => s.id);
  const reorderPending = subs.filter((r) => r.id !== undefined).some((r, i) => r.id !== savedKeptOrder[i]);
  const removeSub = (key: string) => {
    if (atMin || reorderPending) return;
    const i = subs.findIndex((r) => r.key === key);
    const rest = subs.filter((r) => r.key !== key);
    setSubs(rest);
    const neighbor = rest[i] ?? rest[i - 1];
    setFocusTarget(neighbor ? `sub-remove-${neighbor.key}` : "sub-add");
  };

  // Reorder (#2368): ↑ / ↓ swap with the neighbor. The ends are aria-disabled,
  // not disabled, so a row moved to an end keeps focus on its button.
  const moveSub = (key: string, dir: -1 | 1) => {
    const i = subs.findIndex((r) => r.key === key);
    const j = i + dir;
    if (removalPending || i < 0 || j < 0 || j >= subs.length) return;
    const next = [...subs];
    [next[i], next[j]] = [next[j], next[i]];
    setSubs(next);
    setFocusTarget(`sub-${dir < 0 ? "up" : "down"}-${key}`);
    setAnnouncement(`${subs[i].name.trim() || `Sub-column ${i + 1}`} moved to position ${j + 1} of ${subs.length}.`);
  };

  const addNewTrack = () => {
    const name = newTrackName.trim();
    if (!canCreate) return;
    setTracks((prev) => [...prev, { key: nextKey(), name }]);
    setNewTrackName("");
    setAnnouncement(`${name} added. Save to apply.`);
  };
  // #3471: a pick whose lane or field has since gone counts as not picked.
  const pickedExisting = unboundDimensions.some((d) => String(d.id) === existingPick) ? existingPick : "";
  const pickedLane = swimlanes.some((l) => String(l.id) === exLane) ? exLane : "";
  const addExistingTrack = () => {
    const def = definitions.find((d) => String(d.id) === pickedExisting);
    if (!def) return;
    setTracks((prev) => [...prev, { key: `f-${def.id}`, fieldId: def.id, name: def.name, savedName: def.name }]);
    setExistingPick("");
    setAnnouncement(`${def.name} added. Save to apply.`);
    // That was the last one: the picker unmounts, so move focus before it drops to the body.
    if (unboundDimensions.length === 1) setFocusTarget("track-new");
  };
  const removeTrack = (key: string) => {
    const i = tracks.findIndex((t) => t.key === key);
    const rest = tracks.filter((t) => t.key !== key);
    setTracks(rest);
    setExceptions((prev) => prev.filter((e) => e.fieldKey !== key));
    // The picker would otherwise show the removed row's key, with Add still enabled.
    if (exTrack === key) setExTrack("");
    const neighbor = rest[i] ?? rest[i - 1];
    setFocusTarget(neighbor ? `track-remove-${neighbor.key}` : "track-new");
  };
  const exKey = (e: ExceptionRow) => `${e.swimlaneId}:${e.fieldKey}`;
  const addException = () => {
    const laneId = Number(pickedLane);
    if (!laneId || !exTrack) return;
    if (exceptions.some((e) => e.swimlaneId === laneId && e.fieldKey === exTrack)) return;
    setExceptions((prev) => [...prev, { swimlaneId: laneId, fieldKey: exTrack }]);
    setExLane("");
    setExTrack("");
  };
  const removeException = (row: ExceptionRow) => {
    const i = exceptions.indexOf(row);
    const rest = exceptions.filter((x) => x !== row);
    setExceptions(rest);
    const neighbor = rest[i] ?? rest[i - 1];
    setFocusTarget(neighbor ? `ex-remove-${exKey(neighbor)}` : "ex-lane");
  };

  // G6: what Save does to cards already on the board, mirroring the server's
  // remap (services/stages.py `_remap`): a card in a removed sub-column falls
  // back to the nearest kept one before it, else the first; removing every
  // sub-column makes the column plain.
  const consequenceSummary = useMemo(() => {
    let moving = 0;
    let movingArchived = 0;
    const keptIds = new Set(subs.filter((s) => s.id !== undefined).map((s) => s.id));
    if (initialSubs.length === 0) return { lines: [] as string[], moving, movingArchived };
    // Server counts first (archived included, #2368); else the caller's cards.
    const byId = new Map((serverCounts ?? []).map((c) => [c.id, c]));
    const counts = initialSubs.map(() => 0);
    const archived = initialSubs.map(() => 0);
    if (serverCounts) {
      initialSubs.forEach((sub, i) => {
        counts[i] = byId.get(sub.id)?.cards ?? 0;
        archived[i] = byId.get(sub.id)?.archived_cards ?? 0;
      });
    } else if (cards) {
      for (const c of cards) if (c.column === column.id) counts[cardSubColumnIndex(c, column)] += 1;
    }
    const lines: string[] = [];
    initialSubs.forEach((sub, i) => {
      if (keptIds.has(sub.id) || counts[i] + archived[i] === 0) return;
      let target: string;
      if (subs.length === 0) {
        target = `the plain ${column.name} column`;
      } else {
        const before = initialSubs.slice(0, i).reverse().find((s) => keptIds.has(s.id));
        const row = before ? subs.find((r) => r.id === before.id) : subs[0];
        target = row?.name.trim() || "the first sub-column";
      }
      // #3116: active and archived cards are counted apart, as the saved footer reports them.
      lines.push(`${movedCardsPhrase(counts[i], archived[i])} will move from ${sub.name} back to ${target}.`);
      moving += counts[i];
      movingArchived += archived[i];
    });
    return { lines, moving, movingArchived };
  }, [cards, column, initialSubs, subs, serverCounts]);
  const consequences = consequenceSummary.lines;
  // #3115: Save stage names the cards it moves, so the stage's own Save is never mistaken for the dialog's.
  const movingCards = consequenceSummary.moving + consequenceSummary.movingArchived;

  // Removing a field's last track deletes its lane exceptions on the server (#2832), so a
  // Block or Hard "is satisfied" requirement starts to apply in those lanes: say so before Save (#2836).
  const reapplied = useMemo(() => (columns ? requirementsReappliedByTrackRemoval({
    column,
    columns,
    swimlanes,
    keptFieldIds: new Set(tracks.flatMap((t) => (t.fieldId === undefined ? [] : [t.fieldId]))),
    fieldName: (id) => definitions.find((d) => d.id === id)?.name,
    definitions,
    fieldSets,
  }) : []), [column, columns, swimlanes, tracks, definitions, fieldSets]);
  const reappliedId = `${uid}-reapplied`;

  const canSave = subError === null && trackError === null && !saving;
  // Embedded (#3116): the configuration body's sections, reported up on every change. A new track is named by its
  // row key as a `tracks_fields` ref; the server creates its field inside the same transaction.
  const draftJson = embedded ? JSON.stringify({
    stage: {
      sub_columns: subs.map((s) => (s.id !== undefined ? { id: s.id, name: s.name.trim() } : { name: s.name.trim() })),
      tracks: tracks.map((t) => t.fieldId ?? t.key),
      not_applicable: exceptions.flatMap((e) => {
        const t = tracks.find((r) => r.key === e.fieldKey);
        return t ? [{ swimlane_id: e.swimlaneId, field_id: t.fieldId ?? t.key }] : [];
      }),
    },
    tracks_fields: [
      ...tracks.filter((t) => t.fieldId === undefined).map((t) => ({ ref: t.key, name: t.name.trim() })),
      ...tracks.filter((t) => t.fieldId !== undefined && t.name.trim() !== t.savedName).map((t) => ({ id: t.fieldId!, name: t.name.trim() })),
    ],
    moving: consequenceSummary.moving,
    movingArchived: consequenceSummary.movingArchived,
    valid: subError === null && trackError === null && !(removalPending && reorderPending),
    error: subError ?? trackError ?? (removalPending && reorderPending ? "Reorder and remove sub-columns in separate saves." : null),
  } satisfies StageDraft) : "";
  const draftCallbackRef = useRef(onDraftChange);
  draftCallbackRef.current = onDraftChange;
  useEffect(() => {
    if (draftJson) draftCallbackRef.current?.(JSON.parse(draftJson) as StageDraft);
  }, [draftJson]);
  // Unsaved edits, by value against what the panel was seeded with (rows' client keys are ignored).
  const stageSnapshot = JSON.stringify([subs.map((r) => [r.id ?? null, r.name.trim()]), tracks.map((t) => [t.fieldId ?? null, t.name.trim()]), exceptions.map((e) => `${e.swimlaneId}:${e.fieldKey}`).sort()]);
  const [seededSnapshot] = useState(stageSnapshot);
  const stageDirty = stageSnapshot !== seededSnapshot;
  useEffect(() => { onDirtyChange?.(stageDirty); }, [stageDirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  // The fieldset and Save are disabled while saving, which drops focus to the body; after a failed
  // save put it back on Save so the error is read in place and a retry is one key away (WCAG 3.2/4.1.3).
  useEffect(() => {
    if (!saving && error) saveRef.current?.focus();
  }, [saving, error]);

  const save = async () => {
    if (!canSave) return;
    // Defense in depth: the server refuses this combination, but only after the
    // renames and new tracks below have already been written.
    if (removalPending && reorderPending) {
      setError("Reorder and remove sub-columns in separate saves.");
      return;
    }
    setSaving(true);
    setError(null);
    let renamedAny = false;
    try {
      // Renamed tracks PATCH their field first (#2382): values and lane
      // exceptions are keyed by field id, so a rename keeps every state.
      const renamed = new Map<string, string>();
      for (const t of tracks) {
        if (t.fieldId === undefined || t.name.trim() === t.savedName) continue;
        await updateCustomFieldDefinition(boardId, t.fieldId, { name: t.name.trim() });
        renamed.set(t.key, t.name.trim());
        renamedAny = true;
      }
      // A retry after a later failure does not PATCH the same rename again.
      if (renamed.size) setTracks((prev) => prev.map((t) => (renamed.has(t.key) ? { ...t, savedName: renamed.get(t.key) } : t)));
      // New tracks become dimension dropdowns first (#1921); the stage then binds them by id.
      const ids = new Map<string, number>();
      for (const t of tracks) {
        if (t.fieldId !== undefined) { ids.set(t.key, t.fieldId); continue; }
        const def = await createCustomFieldDefinition(boardId, {
          name: t.name.trim(),
          field_type: "dropdown",
          choices: [...NEW_TRACK_CHOICES],
          is_dimension: true,
          choice_resolutions: { ...NEW_TRACK_RESOLUTIONS },
        });
        ids.set(t.key, def.id);
      }
      // Rows created above keep their new id, so a retry after a later failure does not create them twice.
      setTracks((prev) => prev.map((t) => (t.fieldId === undefined && ids.has(t.key) ? { ...t, fieldId: ids.get(t.key), savedName: t.name.trim() } : t)));
      const body: StageSettingsBody = {
        sub_columns: subs.map((s) => (s.id !== undefined ? { id: s.id, name: s.name.trim() } : { name: s.name.trim() })),
        tracks: tracks.map((t) => ids.get(t.key)!).filter((v) => v !== undefined),
        not_applicable: exceptions
          .filter((e) => ids.has(e.fieldKey))
          .map((e) => ({ swimlane_id: e.swimlaneId, field_id: ids.get(e.fieldKey)! })),
      };
      const res = await saveColumnStage(boardId, column.id, body);
      onSaved?.({ ...res.column, remapped: res.remapped });
    } catch (err) {
      // A rename is its own request and has already landed: say so.
      setError(renamedAny ? `Check names were saved. ${stageErrorMessage(err)}` : stageErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const INPUT = "w-full max-sm:min-h-11 bg-surface border border-line rounded px-3 py-1.5 text-sm text-fg-secondary focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent placeholder-fg-muted disabled:opacity-60";
  const LINK_BUTTON = "text-sm text-info px-1 py-1 max-sm:min-h-11 max-sm:px-2 hover:underline disabled:text-fg-muted disabled:no-underline disabled:cursor-not-allowed aria-disabled:text-fg-muted aria-disabled:no-underline aria-disabled:cursor-not-allowed rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis";
  const ARROW = "shrink-0 transition h-8 w-8 max-sm:h-11 max-sm:w-11 text-sm text-fg-secondary hover:text-fg hover:bg-surface-hover rounded aria-disabled:opacity-40 aria-disabled:cursor-not-allowed aria-disabled:hover:bg-transparent focus:outline-none focus:ring-2 focus:ring-primary-emphasis";
  const REMOVE = "shrink-0 h-8 max-sm:h-11 px-2 text-xs text-fg-secondary hover:text-danger hover:bg-surface-hover rounded disabled:opacity-40 disabled:cursor-not-allowed aria-disabled:opacity-40 aria-disabled:cursor-not-allowed aria-disabled:hover:text-fg-secondary focus:outline-none focus:ring-2 focus:ring-primary-emphasis";
  const laneName = (id: number) => swimlanes.find((l) => l.id === id)?.name ?? "Deleted swimlane";
  const lastSubName = subs[subs.length - 1]?.name.trim() ?? "";
  const trackName = (key: string) => tracks.find((t) => t.key === key)?.name ?? "";

  const footer = (
    <div className="flex flex-1 items-center gap-2" data-testid="stage-settings-footer">
      <div className="text-xs flex-1 min-w-0">
        <p className="text-danger" role="alert">{error ?? ""}</p>
        <p className="text-fg-secondary" role="status" aria-live="polite" aria-atomic="true">{saving ? "Saving the stage…" : ""}</p>
      </div>
      {showCancel && <button type="button" onClick={() => onCancel?.()} className="text-sm px-3 py-1.5 max-sm:min-h-11 rounded text-fg-secondary hover:text-fg hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis">Cancel</button>}
      <button
        type="button"
        ref={saveRef}
        onClick={() => void save()}
        disabled={!canSave}
        aria-describedby={reapplied.length > 0 ? reappliedId : undefined}
        className="text-sm px-3 py-1.5 max-sm:min-h-11 rounded bg-button-primary text-on-primary hover:bg-button-primary-hover disabled:opacity-50 disabled:cursor-not-allowed font-medium focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
      >{saving ? "Saving…" : movingCards > 0 ? `Save stage · move ${movingCards} ${movingCards === 1 ? "card" : "cards"}` : "Save stage"}</button>
    </div>
  );

  return (
    <div ref={rootRef} className="flex flex-col gap-5" data-testid="stage-settings-panel" aria-busy={saving || busy}>
      <fieldset disabled={saving || busy} className="contents">
        {/* #2542: the hint at this point of choice says it applies to every card in the column. */}
        <section aria-labelledby={`${uid}-subs`}>
          <div className="flex items-center gap-1.5">
            <h3 id={`${uid}-subs`} className="text-sm font-semibold text-fg">Sub-columns, in order</h3>
            <HelpLink topic="stage.sub-columns" />
          </div>
          <p id={`${uid}-subs-hint`} className="mt-0.5 text-xs text-fg-muted">Steps every card in this column goes through, in order. One WIP limit covers the whole column.</p>
          <HelpLink topic="work-breakdown" variant="text" className="text-xs" />
          <ol className="mt-2 flex flex-col gap-1.5">
            {subs.map((s, i) => (
              <li key={s.key} className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                <span aria-hidden="true" className="w-4 text-right text-xs tabular-nums text-fg-tertiary">{i + 1}</span>
                <input
                  aria-label={`Sub-column ${i + 1} name`}
                  data-focus-key={`sub-input-${s.key}`}
                  value={s.name}
                  maxLength={100}
                  aria-invalid={subError ? true : undefined}
                  aria-describedby={subError ? `${uid}-suberr` : undefined}
                  onChange={(e) => setSubs((prev) => prev.map((r) => (r.key === s.key ? { ...r, name: e.target.value } : r)))}
                  // At phone width the input keeps its own line and the buttons wrap below it.
                  className={`${INPUT} max-sm:basis-[calc(100%-1.5rem)] sm:flex-1`}
                />
                <button
                  type="button"
                  className={ARROW}
                  data-focus-key={`sub-up-${s.key}`}
                  aria-label={`Move sub-column ${s.name || i + 1} up`}
                  aria-disabled={i === 0 || removalPending || undefined}
                  aria-describedby={removalPending ? `${uid}-reorder-hold` : undefined}
                  onClick={() => moveSub(s.key, -1)}
                ><span aria-hidden="true">↑</span></button>
                <button
                  type="button"
                  className={ARROW}
                  data-focus-key={`sub-down-${s.key}`}
                  aria-label={`Move sub-column ${s.name || i + 1} down`}
                  aria-disabled={i === subs.length - 1 || removalPending || undefined}
                  aria-describedby={removalPending ? `${uid}-reorder-hold` : undefined}
                  onClick={() => moveSub(s.key, 1)}
                ><span aria-hidden="true">↓</span></button>
                <button
                  type="button"
                  className={REMOVE}
                  data-focus-key={`sub-remove-${s.key}`}
                  aria-label={`Remove sub-column ${s.name || i + 1}`}
                  // Two is the floor; below it the stage becomes a plain column via "Remove all".
                  // aria-disabled keeps the reason reachable by keyboard.
                  aria-disabled={atMin || reorderPending || undefined}
                  aria-describedby={atMin ? `${uid}-min` : reorderPending ? `${uid}-remove-hold` : undefined}
                  onClick={() => removeSub(s.key)}
                >Remove</button>
              </li>
            ))}
          </ol>
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
            <button
              type="button"
              className={LINK_BUTTON}
              data-focus-key="sub-add"
              aria-disabled={atMax || undefined}
              aria-describedby={atMax ? `${uid}-subs-hint ${uid}-max` : `${uid}-subs-hint`}
              onClick={addSub}
            >
              {subs.length === 0 ? "Split into sub-columns" : "Add sub-column"}
            </button>
            {subs.length > 0 && (
              <button type="button" className={LINK_BUTTON} onClick={() => { setSubs([]); setFocusTarget("sub-add"); }}>Remove all sub-columns</button>
            )}
          </div>
          {atMax && <p id={`${uid}-max`} className="mt-1 text-xs text-fg-tertiary">A column has at most four sub-columns.</p>}
          {removalPending && <p id={`${uid}-reorder-hold`} className="mt-1 text-xs text-fg-tertiary">Reorder and remove sub-columns in separate saves. Save the removal first, then reorder.</p>}
          {reorderPending && <p id={`${uid}-remove-hold`} className="mt-1 text-xs text-fg-tertiary">Reorder and remove sub-columns in separate saves. Save the new order first, then remove.</p>}
          {subs.length > 0 && atMin && <p id={`${uid}-min`} className="mt-1 text-xs text-fg-tertiary">A column needs at least two sub-columns, or none. Use Remove all sub-columns to make it a plain column.</p>}
          {subs.length > 0 && <p className="mt-1 text-xs text-fg-tertiary">Removing a sub-column moves its cards back to the one before it in the saved order. Moving a sub-column takes its cards with it.</p>}
          {consequences.length > 0 && (
            <ul data-testid="stage-consequences" className="mt-2 rounded border border-line bg-sunken px-3 py-2 text-xs text-fg-secondary">
              {consequences.map((line) => <li key={line}>{line}</li>)}
            </ul>
          )}
          <p id={`${uid}-suberr`} className={subError ? "mt-1 text-xs text-danger" : "sr-only"} role="alert">{subError}</p>
          {/* #3493: named after the last row's live draft, so a reorder or an add shows which sub-column takes it. */}
          {onLastIsWorkChange && subs.length >= SUB_COLUMN_MIN && (
            <fieldset className="mt-3 min-w-0" data-testid="last-sub-column-choice">
              <legend className="max-w-full text-sm text-fg-secondary break-words">
                Time in the last sub-column{lastSubName ? ` ("${lastSubName}")` : ""} counts as
              </legend>
              <div className="mt-1 flex flex-wrap gap-3">
                {([[false, "Waiting"], [true, "Work"]] as const).map(([isWork, label]) => (
                  <label key={label} className="inline-flex items-center gap-1.5 text-sm text-fg-secondary max-sm:min-h-11">
                    <input
                      type="radio"
                      className="accent-primary"
                      name={`${uid}-last`}
                      checked={lastIsWork === isWork}
                      onChange={() => onLastIsWorkChange(isWork)}
                      aria-describedby={`${uid}-last-hint`}
                    />
                    {label}
                  </label>
                ))}
              </div>
              <p id={`${uid}-last-hint`} className="mt-1 text-xs text-fg-tertiary">Changing this also changes past reports: all recorded time in this column's last sub-column counts the way you choose here.</p>
            </fieldset>
          )}
        </section>

        <section aria-labelledby={`${uid}-tracks`}>
          <div className="flex items-center gap-1.5">
            <h3 id={`${uid}-tracks`} className="text-sm font-semibold text-fg">Checks, any order</h3>
            <HelpLink topic="stage.tracks" />
          </div>
          <p id={`${uid}-tracks-hint`} className="mt-0.5 text-xs text-fg-muted">What every card in this column needs settled, in any order. Each shows as a chip on the card. For one card's to-dos, use its checklist.</p>
          <HelpLink topic="work-breakdown" variant="text" className="text-xs" />
          <ul className="mt-2 flex flex-col gap-1.5">
            {tracks.map((t, i) => (
              <li key={t.key} className="flex items-center gap-2">
                <input
                  aria-label={`Check ${i + 1} name${t.fieldId === undefined ? " (new)" : ""}`}
                  data-focus-key={`track-input-${t.key}`}
                  value={t.name}
                  maxLength={100}
                  aria-invalid={trackInvalid(t) || undefined}
                  aria-describedby={trackInvalid(t) ? `${uid}-trackerr` : undefined}
                  onChange={(e) => setTracks((prev) => prev.map((r) => (r.key === t.key ? { ...r, name: e.target.value } : r)))}
                  className={INPUT}
                />
                {t.fieldId === undefined && <span className="shrink-0 text-xs text-fg-tertiary">New</span>}
                <button type="button" className={REMOVE} data-focus-key={`track-remove-${t.key}`} aria-label={`Remove check ${t.name.trim() || i + 1}`} onClick={() => removeTrack(t.key)}>Remove</button>
              </li>
            ))}
          </ul>
          <p id={`${uid}-trackerr`} className={trackError ? "mt-1 text-xs text-danger" : "sr-only"} role="alert">{trackError}</p>
          {reapplied.length > 0 && (
            <ul id={reappliedId} data-testid="stage-reapplied-requirements" className="mt-2 rounded border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning-on-tint">
              {reapplied.map((w) => (
                <li key={w.fieldId} className="flex gap-2"><WarningIcon size={12} className="mt-1" /><span className="min-w-0">{reappliedRequirementLine(w)}</span></li>
              ))}
            </ul>
          )}
          {unboundDimensions.length > 0 && (
            <div className="mt-2 flex items-center gap-2">
              <SelectDropdown
                phoneSheet
                ariaLabel="Existing check"
                className="w-full min-w-0 [&>button]:w-full"
                value={pickedExisting}
                onChange={setExistingPick}
                options={[{ value: "", label: "Choose an existing check…" }, ...unboundDimensions.map((d) => ({ value: String(d.id), label: d.name }))]}
              />
              {/* aria-disabled, not disabled: focus stays on the control used after a check is added. */}
              <button type="button" className={`${LINK_BUTTON} shrink-0`} aria-disabled={!pickedExisting || undefined} onClick={addExistingTrack}>Add check</button>
            </div>
          )}
          <p className="mt-2 text-xs text-fg-secondary">{unboundDimensions.length > 0 ? "Or create a new one" : "Create a check"}</p>
          <div className="mt-1 flex items-center gap-2">
            <input
              aria-label="New check name"
              data-focus-key="track-new"
              placeholder="New check name"
              value={newTrackName}
              maxLength={100}
              aria-invalid={trackNameTaken || undefined}
              aria-describedby={`${uid}-tracks-hint ${uid}-track-starts${trackNameTaken ? ` ${uid}-track-taken` : ""}`}
              onChange={(e) => setNewTrackName(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addNewTrack(); } }}
              className={INPUT}
            />
            <button type="button" className={`${LINK_BUTTON} shrink-0`} aria-disabled={!canCreate || undefined} aria-describedby={atFieldCap ? `${uid}-track-cap` : undefined} onClick={addNewTrack}>Create and add</button>
          </div>
          <p id={`${uid}-track-taken`} role="alert" className={trackNameTaken ? "mt-1 text-xs text-danger" : "sr-only"}>
            {trackNameRefusal}
          </p>
          <p id={`${uid}-track-starts`} className="mt-1 text-xs text-fg-muted">Starts with the values Done and Not applicable. A card with no value counts as open.</p>
          {atFieldCap && <p id={`${uid}-track-cap`} className="mt-1 text-xs text-fg-tertiary">This board has {CARD_FIELD_CAP} card fields, the most it can have. Choose an existing check, or delete a field in Board settings.</p>}
          <p className="mt-1 text-xs text-fg-tertiary">Removing a check only takes it off this column. The check and its values stay on every card; its swimlane exceptions are removed unless another column shows it. Renaming a check renames it everywhere.</p>
        </section>

        {tracks.length > 0 && (
          <section aria-labelledby={`${uid}-ex`}>
            <h3 id={`${uid}-ex`} className="text-sm font-semibold text-fg">Swimlane exceptions</h3>
            <p className="mt-0.5 text-xs text-fg-tertiary">A swimlane can mark a check not applicable for every card in it. The column structure stays the same in every swimlane.</p>
            <ul className="mt-2 flex flex-col gap-1.5">
              {exceptions.map((e) => (
                <li key={exKey(e)} className="flex items-center gap-2">
                  <span className="flex-1 min-w-0 text-sm text-fg-secondary">{laneName(e.swimlaneId)}: {trackName(e.fieldKey)} is not applicable</span>
                  <button
                    type="button"
                    className={REMOVE}
                    data-focus-key={`ex-remove-${exKey(e)}`}
                    aria-label={`Remove exception ${laneName(e.swimlaneId)}: ${trackName(e.fieldKey)}`}
                    onClick={() => removeException(e)}
                  >Remove</button>
                </li>
              ))}
            </ul>
            <div className="mt-2 grid grid-cols-[1fr_1fr] sm:grid-cols-[1fr_1fr_auto] items-center gap-2">
              <SelectDropdown
                phoneSheet
                focusKey="ex-lane"
                ariaLabel="Exception swimlane"
                className="w-full min-w-0 [&>button]:w-full"
                value={pickedLane}
                onChange={setExLane}
                options={[{ value: "", label: "Swimlane…" }, ...swimlanes.map((l) => ({ value: String(l.id), label: l.name }))]}
              />
              <SelectDropdown
                phoneSheet
                ariaLabel="Exception check"
                className="w-full min-w-0 [&>button]:w-full"
                value={exTrack}
                onChange={setExTrack}
                options={[{ value: "", label: "Choose a check…" }, ...tracks.map((t) => ({ value: String(t.key), label: t.name }))]}
              />
              <button type="button" className={`${LINK_BUTTON} max-sm:col-span-2 justify-self-start`} disabled={!pickedLane || !exTrack} onClick={addException}>Add swimlane exception</button>
            </div>
          </section>
        )}
      </fieldset>
      <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">{announcement}</p>

      {embedded ? null : footerTarget === undefined
        ? <div className="flex justify-end">{footer}</div>
        : footerTarget
          ? createPortal(footer, footerTarget)
          : null}
    </div>
  );
}

