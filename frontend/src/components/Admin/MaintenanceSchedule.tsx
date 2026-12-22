import { useRef, useState } from "react";
import type { SiteSettings, User } from "../../types";
import { endText, fromInputParts, momentText, toInputParts, viewerTimezone } from "../../utils/maintenanceWindow";

export type MaintenanceWindowPatch = Pick<SiteSettings, "maintenance_scheduled_start_at" | "maintenance_expected_end_at">;

interface MaintenanceScheduleProps {
  /** The stored window, ISO 8601 UTC. */
  startAt: string | null;
  endAt: string | null;
  user: Pick<User, "timezone" | "date_format" | "time_format">;
  busy: boolean;
  /** Id of the Cancel schedule button, so the caller's confirm can return focus to it. */
  cancelButtonId?: string;
  /** Resolves true once saved. The caller reports success and failure. */
  onSave: (patch: MaintenanceWindowPatch) => Promise<boolean>;
  /** Resolves true once canceled; false when it failed or is waiting for a confirm. */
  onCancelSchedule: () => Promise<boolean>;
}

type FieldName = "startDate" | "startTime" | "endDate" | "endTime";
type Problem = { group: "start" | "end"; field: FieldName; message: string };

/** Mirrors the server's MAINTENANCE_MAX_DAYS_AHEAD: the dates are public before the window starts. */
const MAX_DAYS_AHEAD = 366;
const TOO_FAR_MESSAGE = "Pick a date within 366 days from now.";
const tooFar = (iso: string) => Date.parse(iso) > Date.now() + MAX_DAYS_AHEAD * 86_400_000;

const inputCls = (bad: boolean) =>
  `max-sm:min-h-11 bg-surface border rounded px-3 py-2 text-sm text-fg focus:outline-none focus:ring-2 transition ${
    bad ? "border-danger focus:ring-danger-emphasis" : "border-line-strong focus:ring-primary-emphasis"
  }`;
// The pair wraps by its own width, not the viewport's: the settings column is narrow at 768px too.
const pairCls = "flex flex-wrap gap-2";
/** Wide enough that a full date, or a 12-hour time, clears its native picker icon. */
const minWidthCls = { date: "flex-1 min-w-[8.75rem]", time: "flex-1 min-w-[7.5rem]" };
const buttonCls =
  "self-start inline-flex items-center gap-2 max-sm:min-h-11 text-sm border border-line-strong text-fg px-3 py-1.5 rounded font-medium transition hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis aria-disabled:opacity-40 aria-disabled:cursor-not-allowed";

/**
 * Site admin → General → Maintenance → Schedule (#1128): when maintenance begins by itself, and an
 * optional estimate of its end. Times are typed in the admin's own zone and sent as UTC.
 */
export default function MaintenanceSchedule({ startAt, endAt, user, busy, cancelButtonId, onSave, onCancelSchedule }: MaintenanceScheduleProps) {
  const zone = viewerTimezone(user);
  const seed = () => {
    const start = startAt ? toInputParts(startAt, zone) : { date: "", time: "" };
    const end = endAt ? toInputParts(endAt, zone) : { date: "", time: "" };
    return { startDate: start.date, startTime: start.time, endDate: end.date, endTime: end.time };
  };
  const [text, setText] = useState<Record<FieldName, string>>(seed);
  const [problem, setProblem] = useState<Problem | null>(null);
  // Re-seed when the stored window changes, during render (#1319), so an unrelated save on this page
  // never discards dates being typed.
  const stored = `${startAt ?? ""}|${endAt ?? ""}|${zone}`;
  const [seeded, setSeeded] = useState(stored);
  if (seeded !== stored) {
    setSeeded(stored);
    setText(seed());
    setProblem(null);
  }
  const inputs = useRef<Partial<Record<FieldName, HTMLInputElement | null>>>({});

  /** What was typed as an instant; an unedited pair keeps the stored one, seconds included. */
  const toIso = (date: string, time: string, storedIso: string | null) => {
    if (storedIso) {
      const p = toInputParts(storedIso, zone);
      if (p.date === date && p.time === time) return storedIso;
    }
    return fromInputParts(date, time, zone);
  };

  const check = (): Problem | MaintenanceWindowPatch => {
    const start = toIso(text.startDate, text.startTime, startAt);
    if (start === null) {
      return { group: "start", field: text.startDate ? "startTime" : "startDate", message: "Enter a start date and time." };
    }
    if (start !== startAt && Date.parse(start) <= Date.now()) {
      return { group: "start", field: "startDate", message: "Start must be in the future." };
    }
    if (tooFar(start)) return { group: "start", field: "startDate", message: TOO_FAR_MESSAGE };
    if (!text.endDate && !text.endTime) return { maintenance_scheduled_start_at: start, maintenance_expected_end_at: null };
    const end = toIso(text.endDate, text.endTime, endAt);
    if (end === null) {
      return { group: "end", field: text.endDate ? "endTime" : "endDate", message: "Enter an end date and time, or leave both blank." };
    }
    if (tooFar(end)) return { group: "end", field: "endDate", message: TOO_FAR_MESSAGE };
    if (Date.parse(end) <= Date.parse(start)) {
      return { group: "end", field: "endDate", message: "End must be after the start." };
    }
    return { maintenance_scheduled_start_at: start, maintenance_expected_end_at: end };
  };

  const submit = () => {
    if (busy) return;
    const result = check();
    if ("message" in result) {
      setProblem(result);
      inputs.current[result.field]?.focus();
      return;
    }
    setProblem(null);
    void onSave(result);
  };

  const cancel = async () => {
    if (busy) return;
    // The pressed button is gone once there is no schedule, so focus goes to the first field.
    if (await onCancelSchedule()) inputs.current.startDate?.focus();
  };

  const input = (name: FieldName, type: "date" | "time", label: string, group: Problem["group"]) => {
    const bad = problem?.group === group;
    return (
      <input
        ref={(el) => { inputs.current[name] = el; }}
        type={type}
        aria-label={label}
        value={text[name]}
        onChange={(e) => {
          const { value } = e.target;
          setText((t) => ({ ...t, [name]: value }));
          setProblem(null);
        }}
        aria-invalid={bad || undefined}
        aria-describedby={bad ? `maintenance-${group}-error` : undefined}
        className={`${inputCls(bad)} ${minWidthCls[type]}`}
      />
    );
  };

  const errorLine = (group: Problem["group"]) =>
    problem?.group === group && <p id={`maintenance-${group}-error`} className="mt-1 text-xs text-danger">{problem.message}</p>;

  return (
    <div className="pt-3 border-t border-line-subtle flex flex-col gap-3" data-testid="maintenance-schedule">
      <div>
        <h3 className="text-sm font-medium text-fg">Schedule</h3>
        <p className="mt-0.5 text-sm text-fg-secondary">Changes stay paused until an admin turns maintenance off.</p>
        {/* Always mounted, so scheduling and canceling are both announced. */}
        <p role="status" className="mt-1 text-sm text-fg" data-testid="maintenance-schedule-state">
          {startAt && `Scheduled: ${momentText(startAt, user)}${endAt ? ` to about ${endText(endAt, startAt, user)}` : ""}.`}
        </p>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <fieldset className="min-w-0">
          <legend className="mb-1 text-sm font-medium text-fg-secondary">Start</legend>
          <div className={pairCls}>
            {input("startDate", "date", "Start date", "start")}
            {input("startTime", "time", "Start time", "start")}
          </div>
          {errorLine("start")}
        </fieldset>
        <fieldset className="min-w-0">
          <legend className="mb-1 text-sm font-medium text-fg-secondary">Expected end <span className="font-normal">(optional)</span></legend>
          <div className={pairCls}>
            {input("endDate", "date", "Expected end date", "end")}
            {input("endTime", "time", "Expected end time", "end")}
          </div>
          {errorLine("end")}
        </fieldset>
      </div>
      <p className="text-xs text-fg-secondary">
        {zone ? `Times are in ${zone}. ` : ""}The time fields use your browser's clock format; the notice follows your time format preference. The end time is only an estimate shown to people.
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={submit} aria-disabled={busy || undefined} className={buttonCls}>{startAt ? "Update schedule" : "Schedule"}</button>
        {startAt && (
          <button type="button" id={cancelButtonId} onClick={() => { void cancel(); }} aria-disabled={busy || undefined} className={buttonCls}>Cancel schedule</button>
        )}
      </div>
    </div>
  );
}
