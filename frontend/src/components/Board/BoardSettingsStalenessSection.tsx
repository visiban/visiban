// Board settings › Rules & limits › Stale card threshold (#2913 AC-8, 13, 14):
// the board default plus one row per column, with a live "Stale now" preview.
// The draft lives in the modal so switching sections keeps it.
import { useEffect, useRef, useState } from "react";
import HelpLink from "../Common/HelpLink";
import { getStalenessChanges } from "../../api/boards";
import { useIsPhoneViewport } from "../../hooks/useIsPhoneViewport";
import type { BoardFull, BoardSettingChange, Column } from "../../types";
import { isImeComposing } from "../../utils/imeComposition";
import {
  countStaleNow, describeStalenessChange, fieldMessage, parseStaleDays, resolveDraftDays,
  daysText, savedColumnStaleness, staleDaysLiveHint, staleTag, trimStaleDaysInput, EMPTY_STALENESS_DRAFT, type StalenessDraft,
} from "../../utils/stalenessSettings";
import { boardStaleDays, effectiveStaleDays } from "../../utils/staleness";

type FieldKey = "board" | number;

interface Props {
  board: BoardFull;
  isAdmin: boolean;
  draft: StalenessDraft;
  onDraftChange: React.Dispatch<React.SetStateAction<StalenessDraft>>;
  onSaveBoardDays: (days: number) => Promise<void>;
  onSaveColumn: (columnId: number, patch: Partial<Column>) => Promise<void>;
  /** #3200: the stale dialog's Change link focuses this column's days field on open (mount-only). */
  initialColumnId?: number;
}

const DECIDES = [
  "Card color and the Stale badge on the board",
  "The Stale filter and swimlane stale counts",
  "Stale card emails",
  "Board health, when it is automatic",
  "Heatmap colors and column dwell",
  "The Needs attention list",
];

const INPUT = "w-20 bg-surface border rounded px-3 py-1.5 max-sm:min-h-11 text-sm text-fg-secondary focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent placeholder-fg-muted disabled:opacity-40 disabled:cursor-not-allowed";
const SECONDARY = "text-sm text-fg-secondary hover:text-fg hover:bg-surface-hover px-3 py-1.5 max-sm:min-h-11 rounded transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis disabled:opacity-40 disabled:cursor-not-allowed";

const joinNames = (names: string[]) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

export default function BoardSettingsStalenessSection({ board, isAdmin, draft, onDraftChange, onSaveBoardDays, onSaveColumn, initialColumnId }: Props) {
  const isPhone = useIsPhoneViewport();
  const [now] = useState(() => Date.now());
  const [errors, setErrors] = useState<Partial<Record<FieldKey, string>>>({});
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [failure, setFailure] = useState("");
  const [lastChange, setLastChange] = useState<BoardSettingChange | null>(null);
  const [changeVersion, setChangeVersion] = useState(0);
  const inputs = useRef(new Map<FieldKey, HTMLInputElement>());

  // #3200: land on the column the dialog was opened for. A never-stale column has no days field, so it stays put.
  useEffect(() => {
    if (initialColumnId === undefined) return;
    const input = inputs.current.get(initialColumnId);
    input?.scrollIntoView?.({ block: "center" });
    input?.focus();
  }, [initialColumnId]);

  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;
    // The line is a courtesy: a failed read leaves it out.
    getStalenessChanges(board.id)
      .then((rows) => { if (!cancelled) setLastChange(rows[0] ?? null); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [board.id, isAdmin, changeVersion]);

  const columns = [...board.columns].sort((a, b) => a.position - b.position);
  const savedBoard = boardStaleDays(board.staleness_threshold_days ?? 14);
  const boardText = draft.board ?? String(savedBoard);
  const boardParsed = parseStaleDays(boardText, false, "board");
  const valueOf = (c: Column) => draft.columns[c.id] ?? savedColumnStaleness(c);
  const editable = columns.filter((c) => !c.is_done && !valueOf(c).never);
  const boardDirty = draft.board !== undefined && draft.board.trim() !== String(savedBoard);
  /** What an edit started from; another admin's later change is not ours to revert. */
  const baseOf = (c: Column) => draft.columns[c.id]?.base ?? savedColumnStaleness(c);
  const columnDirty = (c: Column) => {
    const v = valueOf(c);
    const base = baseOf(c);
    return v.never !== base.never || v.days.trim() !== base.days;
  };
  const dirty = boardDirty || columns.some((c) => !c.is_done && columnDirty(c));

  /** Draft and saved "Stale now"; the draft is null while a value is invalid. */
  const counts = (c: Column) => {
    const before = countStaleNow(board.cards, c.id, effectiveStaleDays(c, savedBoard), now);
    const v = valueOf(c);
    const parsed = parseStaleDays(v.days, true);
    const boardDays = boardParsed.days;
    const unknown = !v.never && (parsed.error !== null || (parsed.days === null && boardDays === null));
    const after = unknown ? null : countStaleNow(board.cards, c.id, resolveDraftDays(v.never, parsed.days, boardDays), now);
    return { before, after };
  };

  const setError = (key: FieldKey, error: string | null) =>
    setErrors((prev) => ({ ...prev, [key]: error ?? undefined }));

  const editBoard = (value: string) => {
    setNotice("");
    setFailure("");
    setError("board", null);
    // Typing the saved value back drops the edit.
    onDraftChange((prev) => ({ ...prev, board: value === String(savedBoard) ? undefined : value }));
  };
  const withColumn = (columns: StalenessDraft["columns"], c: Column, next: { days: string; never: boolean }) => {
    const base = columns[c.id]?.base ?? savedColumnStaleness(c);
    const rest = { ...columns };
    if (next.days === base.days && next.never === base.never) delete rest[c.id];
    else rest[c.id] = { days: next.days, never: next.never, base };
    return rest;
  };
  const editColumn = (c: Column, next: { days: string; never: boolean }) => {
    setNotice("");
    setFailure("");
    setError(c.id, null);
    onDraftChange((prev) => ({ ...prev, columns: withColumn(prev.columns, c, next) }));
  };

  // Blur drops spaces and a pasted unit ("14 days") silently, then validates what is left (#3056).
  const blurBoard = () => {
    const next = trimStaleDaysInput(boardText);
    if (next !== boardText) onDraftChange((prev) => ({ ...prev, board: next === String(savedBoard) ? undefined : next }));
    setError("board", next !== String(savedBoard) ? parseStaleDays(next, false, "board").error : null);
  };
  const blurColumn = (c: Column) => {
    const v = valueOf(c);
    const next = { ...v, days: trimStaleDaysInput(v.days) };
    if (next.days !== v.days) onDraftChange((prev) => ({ ...prev, columns: withColumn(prev.columns, c, next) }));
    const base = baseOf(c);
    const changed = next.never !== base.never || next.days !== base.days;
    setError(c.id, changed ? parseStaleDays(next.days, true).error : null);
  };
  const columnHint = (c: Column) => {
    const v = valueOf(c);
    return !v.never && columnDirty(c) && !errors[c.id] ? staleDaysLiveHint(parseStaleDays(v.days, true), boardParsed.days ?? undefined) : null;
  };
  const boardHint = boardDirty && !errors.board ? staleDaysLiveHint(boardParsed, undefined) : null;

  // Enter or ↓ moves to the next column's days field, skipping locked rows (AC-8).
  const order: FieldKey[] = ["board", ...editable.map((c) => c.id)];
  const onFieldKeyDown = (key: FieldKey) => (e: React.KeyboardEvent<HTMLInputElement>) => {
    if ((e.key !== "Enter" && e.key !== "ArrowDown") || isImeComposing(e)) return;
    e.preventDefault();
    const next = order[order.indexOf(key) + 1];
    if (next !== undefined) {
      inputs.current.get(next)?.focus();
      inputs.current.get(next)?.select();
    }
  };

  const register = (key: FieldKey) => (el: HTMLInputElement | null) => {
    if (el) inputs.current.set(key, el);
    else inputs.current.delete(key);
  };

  const setAllToDefault = () => {
    setNotice("");
    setErrors((prev) => ({ board: prev.board }));
    onDraftChange((prev) => ({
      ...prev,
      columns: columns.filter((c) => !c.is_done).reduce((acc, c) => withColumn(acc, c, { days: "", never: false }), prev.columns),
    }));
  };

  const discard = () => {
    setErrors({});
    setFailure("");
    setNotice("");
    onDraftChange(EMPTY_STALENESS_DRAFT);
  };

  const save = async () => {
    setNotice("");
    setFailure("");
    const found: Partial<Record<FieldKey, string>> = {};
    if (boardDirty && boardParsed.error) found.board = boardParsed.error;
    const changed = columns.filter((c) => !c.is_done && columnDirty(c));
    for (const c of changed) {
      const v = valueOf(c);
      // Days typed before "Never goes stale" was checked are sent too (AC-7).
      const unsent = v.never && v.days.trim() === baseOf(c).days;
      const error = unsent ? null : parseStaleDays(v.days, true).error;
      if (error) found[c.id] = error;
    }
    setErrors(found);
    // Not `order`: that skips never-stale columns, which can hold an invalid value.
    const firstInvalid = (["board", ...columns.map((c) => c.id)] as FieldKey[]).find((key) => found[key]);
    if (firstInvalid !== undefined) {
      inputs.current.get(firstInvalid)?.focus();
      return;
    }
    if (!dirty) return;

    setSaving(true);
    const failed: string[] = [];
    const failedIds = new Set<number>();
    let savedDefault: number | null = null;
    if (boardDirty && boardParsed.days !== null) {
      try {
        await onSaveBoardDays(boardParsed.days);
        savedDefault = boardParsed.days;
        onDraftChange((prev) => ({ columns: prev.columns }));
      } catch (err) {
        const message = fieldMessage(err, "staleness_threshold_days");
        if (message) setError("board", message);
        failed.push("the board default");
      }
    }
    for (const c of changed) {
      const v = valueOf(c);
      const base = baseOf(c);
      const patch: Partial<Column> = {};
      if (v.never !== base.never) patch.never_stale = v.never;
      if (v.days.trim() !== base.days) patch.staleness_threshold_days = parseStaleDays(v.days, true).days;
      try {
        await onSaveColumn(c.id, patch);
        onDraftChange((prev) => {
          const rest = { ...prev.columns };
          delete rest[c.id];
          return { ...prev, columns: rest };
        });
      } catch (err) {
        const message = fieldMessage(err, "staleness_threshold_days");
        if (message) setError(c.id, message);
        failed.push(c.name);
        failedIds.add(c.id);
      }
    }
    setSaving(false);
    setChangeVersion((n) => n + 1);

    if (failed.length > 0) setFailure(`Could not save ${joinNames(failed)}. Please try again.`);
    if (savedDefault !== null) {
      // A column that failed to save still has its stored values on the server.
      const stored = (c: Column) => (failedIds.has(c.id) ? savedColumnStaleness(c) : valueOf(c));
      const live = columns.filter((c) => !c.is_done && !stored(c).never);
      const following = live.filter((c) => stored(c).days.trim() === "").map((c) => c.name);
      const custom = live.length - following.length;
      setNotice([
        following.length === 0
          ? `Board default is now ${daysText(savedDefault)}. No column follows it.`
          : `${joinNames(following)} now ${following.length === 1 ? "uses" : "use"} ${daysText(savedDefault)}.`,
        custom > 0 ? `${custom} custom ${custom === 1 ? "column kept its own" : "columns kept their own"}.` : "",
      ].filter(Boolean).join(" "));
    } else if (failed.length === 0) {
      setNotice("Thresholds saved.");
    }
  };

  const errorText = (key: FieldKey, id: string) =>
    errors[key] ? <p id={id} role="alert" className="text-xs text-danger mt-1">{errors[key]}</p> : null;

  const daysInput = (c: Column) => {
    const v = valueOf(c);
    const errorId = `stale-error-${c.id}`;
    const error = errors[c.id];
    const hint = columnHint(c);
    const hintId = `stale-hint-${c.id}`;
    return (
      <>
        <input
          ref={v.never ? undefined : register(c.id)}
          type="text"
          inputMode="numeric"
          enterKeyHint={editable[editable.length - 1]?.id === c.id ? "done" : "next"}
          aria-label={`Stale after, ${c.name}, days`}
          aria-invalid={error ? true : undefined}
          aria-describedby={`${error ? `${errorId} ` : ""}${hint ? hintId : ""}`.trim() || undefined}
          value={v.days}
          disabled={v.never}
          readOnly={saving}
          placeholder={boardParsed.days?.toString() ?? ""}
          onChange={(e) => editColumn(c, { ...v, days: e.target.value })}
          onBlur={() => blurColumn(c)}
          onKeyDown={onFieldKeyDown(c.id)}
          className={`${INPUT} ${error ? "border-danger" : "border-line"}`}
        />
        {hint && <p id={hintId} data-testid={`stale-hint-${c.id}`} className="text-xs text-fg-secondary mt-1">{hint}</p>}
        {errorText(c.id, errorId)}
      </>
    );
  };

  const neverBox = (c: Column) => {
    const v = valueOf(c);
    return (
      <input
        // The days field is disabled while checked, so an invalid value focuses this instead.
        ref={v.never ? register(c.id) : undefined}
        aria-describedby={v.never && errors[c.id] ? `stale-error-${c.id}` : undefined}
        type="checkbox"
        aria-label={`Never goes stale: ${c.name}`}
        checked={v.never}
        disabled={saving}
        onChange={(e) => editColumn(c, { ...v, never: e.target.checked })}
        className="w-4 h-4 rounded accent-primary"
      />
    );
  };

  const uses = (c: Column) => {
    if (c.is_done) return "Done";
    const v = isAdmin ? valueOf(c) : savedColumnStaleness(c);
    return staleTag(v.days, v.never);
  };

  const staleNow = (c: Column) => {
    if (c.is_done) return <span className="text-fg-muted">—</span>;
    const { before, after } = counts(c);
    return (
      <span data-testid={`stale-now-${c.id}`} className="tabular-nums">
        {after ?? "—"}
        {after !== null && after !== before && <span className="text-xs text-fg-muted"> was {before}</span>}
      </span>
    );
  };

  const textValue = (c: Column) => {
    const days = effectiveStaleDays(c, savedBoard);
    return days === null ? "Never" : daysText(days);
  };

  const lockedNote = "Locked: done columns are never flagged stale.";

  return (
    <section aria-label="Staleness thresholds" data-testid="staleness-section" className="flex flex-col gap-3">
      <div className="flex items-center gap-2 min-w-0">
        <h3 className="text-xs font-semibold text-fg-tertiary uppercase tracking-wide">Stale card threshold</h3>
        <HelpLink topic="board.stale" />
        {!isAdmin && <span className="text-xs px-1.5 py-0.5 rounded border border-line text-fg-tertiary">View only</span>}
      </div>

      {isAdmin ? (
        <div>
          <div className="flex items-center gap-2">
            <label htmlFor="staleness-threshold" className="text-sm text-fg-secondary">Board default</label>
            <input
              id="staleness-threshold"
              ref={register("board")}
              type="text"
              inputMode="numeric"
              enterKeyHint={editable.length === 0 ? "done" : "next"}
              aria-label="Stale card threshold: Board default"
              readOnly={saving}
              aria-invalid={errors.board ? true : undefined}
              aria-describedby={`${errors.board ? "stale-error-board " : ""}${boardHint ? "stale-hint-board" : ""}`.trim() || undefined}
              value={boardText}
              onChange={(e) => editBoard(e.target.value)}
              onBlur={blurBoard}
              onKeyDown={onFieldKeyDown("board")}
              className={`${INPUT} ${errors.board ? "border-danger" : "border-line"}`}
            />
            <span className="text-sm text-fg-tertiary">days</span>
          </div>
          {/* Reserved, so an error on blur does not move what is being clicked. */}
          <div className="min-h-5">
            {boardHint && <p id="stale-hint-board" data-testid="stale-hint-board" className="text-xs text-fg-secondary mt-1">{boardHint}</p>}
            {errorText("board", "stale-error-board")}
          </div>
        </div>
      ) : (
        <p className="text-sm text-fg-secondary">Board default: {daysText(savedBoard)}</p>
      )}
      <p className="text-xs text-fg-muted">
        A card is stale once it has been in its column this long. The clock restarts when a card enters a column; moving between swimlanes doesn't restart it. Stale cards get a tint that deepens at 2× and 3× the threshold.
      </p>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-xs font-medium text-fg-tertiary">By column</h4>
        {isAdmin && (
          <button type="button" onClick={setAllToDefault} disabled={saving} className={SECONDARY}>Set all to board default</button>
        )}
      </div>

      {isPhone ? (
        <ul className="flex flex-col divide-y divide-line border-y border-line">
          {columns.map((c) => (
            <li key={c.id} className="py-2 flex flex-col gap-1.5" data-testid={`stale-row-${c.id}`}>
              <p className="text-sm font-medium text-fg-secondary break-words">{c.name}</p>
              {c.is_done ? (
                <p className="text-xs text-fg-muted">{lockedNote}</p>
              ) : isAdmin ? (
                <>
                  <div>
                    <div className="flex items-center gap-2"><span className="text-xs text-fg-tertiary">Stale after</span></div>
                    {daysInput(c)}
                  </div>
                  <label className="flex items-center gap-2 min-h-11 text-sm text-fg-secondary">
                    {neverBox(c)} Never goes stale
                  </label>
                </>
              ) : (
                <p className="text-sm text-fg-secondary">Stale after: {textValue(c)}</p>
              )}
              <p className="text-xs text-fg-tertiary">Uses: {uses(c)} · Stale now: {staleNow(c)}</p>
            </li>
          ))}
        </ul>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-fg-secondary">
            <thead>
              <tr className="text-left text-xs text-fg-tertiary border-b border-line">
                <th scope="col" className="font-medium py-1.5 pr-3">Column</th>
                <th scope="col" className="font-medium py-1.5 pr-3">Stale after</th>
                <th scope="col" className="font-medium py-1.5 pr-3">Never goes stale</th>
                <th scope="col" className="font-medium py-1.5 pr-3">Uses</th>
                <th scope="col" className="font-medium py-1.5">Stale now</th>
              </tr>
            </thead>
            <tbody>
              {columns.map((c) => (
                <tr key={c.id} data-testid={`stale-row-${c.id}`} className="border-b border-line align-top">
                  <th scope="row" className="font-medium text-left py-2 pr-3 break-words max-w-40">{c.name}</th>
                  {c.is_done ? (
                    <td colSpan={2} className="py-2 pr-3 text-xs text-fg-muted">{lockedNote}</td>
                  ) : isAdmin ? (
                    <>
                      <td className="py-1 pr-3">{daysInput(c)}</td>
                      <td className="py-2 pr-3">{neverBox(c)}</td>
                    </>
                  ) : (
                    <>
                      <td className="py-2 pr-3">{textValue(c)}</td>
                      <td className="py-2 pr-3">{c.never_stale ? "Yes" : "No"}</td>
                    </>
                  )}
                  <td className="py-2 pr-3 text-xs text-fg-tertiary">{uses(c)}</td>
                  <td className="py-2">{staleNow(c)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {isAdmin && lastChange && (
        <p className="text-xs text-fg-muted" data-testid="stale-last-change">
          {describeStalenessChange(lastChange, (iso) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }))}
        </p>
      )}

      <div>
        <p className="text-xs font-medium text-fg-tertiary">These numbers decide</p>
        <ul className="list-disc pl-5 text-xs text-fg-muted">
          {DECIDES.map((item) => <li key={item}>{item}</li>)}
        </ul>
      </div>

      {isAdmin && (
        <div className="flex flex-col gap-1">
          <p className="text-xs text-success-on-tint" role="status" aria-live="polite" aria-atomic="true">{notice}</p>
          <p className="text-xs text-danger" role="alert">{failure}</p>
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" onClick={discard} disabled={!dirty || saving} className={SECONDARY}>Discard</button>
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving}
              className="text-sm bg-button-primary text-on-primary px-4 py-1.5 max-sm:min-h-11 rounded hover:bg-button-primary-hover disabled:opacity-40 transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis font-medium"
            >
              {saving ? "Saving…" : "Save thresholds"}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
