import { memo, useEffect, useId, useRef, useState } from "react";
import type { FormEvent, ReactNode, RefObject } from "react";
import type { FlowFilters } from "../../../api/flowMetrics";
import { analyticsErrorMessage } from "../../../api/analyticsErrors";
import type { FlowForecast } from "../../../types";
import { todayInTimezone } from "../../../utils/date";
import ActiveMark from "../../Common/ActiveMark";
import { ChartPanel } from "../../Common/Chart";
import type { ChartPanelView } from "../../Common/Chart";
import GroupedNumberInput from "../../Common/GroupedNumberInput";
import HelpLink from "../../Common/HelpLink";
import { segmentPadding } from "../../Common/segmentPadding";
import { FIELD_INPUT } from "./fieldInput";
import { formatDayWithYear, shiftDay } from "./flowFormat";
import ForecastHistogram, { ForecastRunsTable } from "./ForecastHistogram";
import {
  CARDS_RANGE, DATE_TOO_EARLY, INSUFFICIENT_TITLE, MAX_DAYS_AHEAD, QUESTION_HINT, QUESTION_LABEL, SUBMIT_LABEL, basisLines, beyondNote, cardsError,
  clearedText, dateError, headline, histogramSummary, insufficientText, limitedLine, noSpreadText, resultRows, runsLine, scopeLine, scopeText,
} from "./forecastText";
import type { ForecastQuestion } from "./forecastText";
import { useThroughputForecast } from "./useThroughputForecast";

interface Props {
  boardId: number;
  /** The filters the page's numbers were fetched for. */
  filters: FlowFilters;
  swimlanes: { id: number; name: string }[];
  labels: { id: number; name: string }[];
  /** The filtered parent's title, when the page has read it. */
  parentTitle?: string;
  /** The board's resolved zone: "today" and the server's days are read in it. */
  timeZone: string;
  refreshToken: number;
  /** The page's own analytics requests are running: a submit waits for them. */
  paused: boolean;
  onParentRejected?: (parentId: number) => void;
}

const QUESTIONS: ForecastQuestion[] = ["when", "how_many"];
/** Four whole weeks, so the default date holds as many weekends as any other four weeks. */
const DEFAULT_DAYS_AHEAD = 28;
const BUSY_WAITING = "Analytics is busy. Trying once more in a moment…";

const Basis = ({ lines }: { lines: string[] }) => (
  <div className="flex flex-col gap-1 text-xs text-fg-tertiary break-words">
    {lines.map((line) => <p key={line}>{line}</p>)}
  </div>
);

function ForecastAnswer({ data, scope, headlineRef }: { data: FlowForecast; scope: string; headlineRef: RefObject<HTMLParagraphElement | null> }) {
  return (
    <div className="flex flex-col gap-3 min-w-0">
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <p ref={headlineRef} className="text-base font-semibold text-fg" data-testid="forecast-headline">{headline(data)}</p>
          {data.history === "limited" && <span className="text-xs text-fg-tertiary border border-line-strong rounded px-1.5">Provisional</span>}
        </div>
        {data.history === "limited" && <p className="text-sm text-fg-secondary">{limitedLine(data)}</p>}
        <p className="text-xs text-fg-tertiary">{runsLine(data)}</p>
      </div>
      <ul aria-label="Results by share of runs">
        {resultRows(data).map(({ share, value, sentence }) => (
          <li key={share} className="grid grid-cols-[3rem_minmax(0,1fr)] gap-x-2 py-2 border-t border-line first:border-t-0">
            <span aria-hidden="true" className="text-sm text-fg-tertiary tabular-nums">{share}%</span>
            <div className="min-w-0">
              <p className="text-base font-semibold text-fg tabular-nums">{value}</p>
              <p className="text-sm text-fg-secondary">{sentence}</p>
            </div>
          </li>
        ))}
      </ul>
      <Basis lines={basisLines(data, scope)} />
    </div>
  );
}

/**
 * "Throughput forecast" (#1100): when the next cards may be finished, or how many by a date, from
 * the board's recent pace. It asks only on submit, because each answer takes an analytics slot, and
 * it shows a range of runs, never one date.
 */
function ThroughputForecast({ boardId, filters, swimlanes, labels, parentTitle, timeZone, refreshToken, paused, onParentRejected }: Props) {
  const id = useId();
  const [question, setQuestion] = useState<ForecastQuestion>("when");
  // Each question keeps its own value when the reader switches.
  const [cards, setCards] = useState("10");
  const [byDate, setByDate] = useState(() => shiftDay(todayInTimezone(timeZone), DEFAULT_DAYS_AHEAD));
  const [fieldError, setFieldError] = useState<string | null>(null);
  // Here, so the Chart | Table choice outlives a new question.
  const [view, setView] = useState<ChartPanelView>("chart");
  const { state, submit, clearForQuestion } = useThroughputForecast({ boardId, filters, timeZone, refreshToken, paused, onParentRejected });
  const formRef = useRef<HTMLFormElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const headlineRef = useRef<HTMLParagraphElement>(null);

  const working = state.phase === "working";
  const data = state.phase === "answer" ? state.data : null;
  const today = todayInTimezone(timeZone);
  const scope = scopeText(filters, {
    swimlane: swimlanes.find((s) => s.id === filters.swimlaneId)?.name,
    label: labels.find((l) => l.id === filters.labelId)?.name,
    parent: parentTitle,
  });

  /** Any change to the question or its input: the answer, the request and the message were about the old one. */
  const edited = <T,>(set: (value: T) => void) => (value: T) => {
    set(value);
    setFieldError(null);
    clearForQuestion();
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (working) return;
    // Read again here: the page may have been open past midnight.
    const now = todayInTimezone(timeZone);
    const error = question === "when" ? cardsError(cards) : dateError(byDate, now, shiftDay(now, MAX_DAYS_AHEAD));
    setFieldError(error);
    if (error !== null) return;
    submit(question === "when" ? { cards: Number(cards) } : { byDate });
    // On touch, Enter would leave the keyboard over the answer.
    if (window.matchMedia?.("(pointer: coarse)")?.matches && document.activeElement?.id === field.id) submitRef.current?.focus();
  };

  // Bring the answer into view only for a reader still at the form; never move focus to it.
  useEffect(() => {
    if (data !== null && formRef.current?.contains(document.activeElement)) headlineRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [data]);

  const rejected = state.phase === "failed" && state.kind === "rejected" ? (question === "when" ? CARDS_RANGE : DATE_TOO_EARLY) : null;
  const inputError = fieldError ?? rejected;
  const requestError = state.phase === "failed" && state.kind !== "rejected"
    ? analyticsErrorMessage(state.kind) ?? "Could not work out a forecast. Try again."
    : null;
  const cleared = state.phase === "idle" && state.cleared !== null ? clearedText(state.cleared, question) : null;
  const insufficient = data?.history === "insufficient";

  // One always-mounted region says each step once; the visible copies carry no role.
  let status = cleared ?? "";
  if (state.phase === "working") status = state.busy ? BUSY_WAITING : "Working out the forecast";
  else if (data !== null) status = insufficient ? INSUFFICIENT_TITLE : `${data.history === "limited" ? "Provisional. " : ""}${headline(data)}`;

  const field = {
    id: `${id}-field`,
    "aria-invalid": inputError !== null || undefined,
    "aria-describedby": `${id}-hint ${id}-error`,
  };

  let result: ReactNode = null;
  if (state.phase === "working") {
    result = <p className="text-sm text-fg-tertiary">{state.busy ? BUSY_WAITING : "Working out the forecast…"}</p>;
  } else if (cleared !== null) {
    result = <p className="text-sm text-fg-tertiary">{cleared}</p>;
  } else if (data !== null && insufficient) {
    const { body, next } = insufficientText(data, filters);
    result = (
      <div className="flex flex-col gap-1 min-w-0">
        <p className="text-sm font-semibold text-fg">{INSUFFICIENT_TITLE}</p>
        <p className="text-sm text-fg-secondary">{body} {next}</p>
        <Basis lines={[`As of ${formatDayWithYear(data.as_of)}: ${scope}.`]} />
      </div>
    );
  } else if (data !== null) {
    const spread = data.histogram.length > 0;
    const note = beyondNote(data);
    result = (
      <div className={`grid grid-cols-1 ${spread ? "lg:grid-cols-2 " : ""}gap-6 min-w-0`}>
        <ForecastAnswer data={data} scope={scope} headlineRef={headlineRef} />
        {spread ? (
          <ChartPanel
            framed={false}
            title="Spread of runs"
            summary={histogramSummary(data)}
            notes={note === null ? [] : [note]}
            view={view}
            onViewChange={setView}
            table={<ForecastRunsTable data={data} />}
            testId="forecast-spread"
          >
            {(labelledBy) => <ForecastHistogram data={data} labelledBy={labelledBy} />}
          </ChartPanel>
        ) : <p className="text-sm text-fg-tertiary">{noSpreadText(data)}</p>}
      </div>
    );
  }

  return (
    <section aria-labelledby={`${id}-heading`} data-testid="throughput-forecast" className="bg-surface border border-line rounded-lg p-4 flex flex-col gap-3 min-w-0">
      <div className="flex flex-col gap-1 min-w-0">
        <div className="flex items-center gap-2">
          <h2 id={`${id}-heading`} className="text-sm font-semibold text-fg">Throughput forecast</h2>
          <HelpLink topic="analytics.throughput-forecast" />
        </div>
        <p className="text-sm text-fg-secondary">Replays this board&apos;s recent pace to estimate what comes next.</p>
        <p className="text-xs text-fg-tertiary break-words">{scopeLine(filters, scope)}</p>
      </div>
      {/* noValidate: min and max only steer the date picker; the messages below explain a bad value. */}
      <form ref={formRef} noValidate onSubmit={onSubmit} className="flex flex-col gap-3 min-w-0">
        <fieldset className="min-w-0">
          <legend className="sr-only">Question</legend>
          <div className="flex flex-wrap gap-2">
            {QUESTIONS.map((option) => {
              const active = option === question;
              return (
                <label
                  key={option}
                  className={`relative inline-flex items-center justify-center gap-1 border rounded ${segmentPadding(active, "px-3")} py-1.5 text-sm cursor-pointer transition-colors duration-150 max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 focus-within:ring-2 focus-within:ring-primary-emphasis ${
                    active ? "border-primary-emphasis bg-primary-emphasis/10 text-fg" : "border-line-strong text-fg-secondary hover:bg-surface-hover/40"
                  }`}
                >
                  <input type="radio" name={`${id}-question`} value={option} checked={active} onChange={() => edited(setQuestion)(option)} className="sr-only" />
                  {active && <ActiveMark active />}
                  {QUESTION_LABEL[option]}
                </label>
              );
            })}
          </div>
        </fieldset>
        <div className="flex flex-col gap-1 min-w-0">
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1 min-w-0">
              <label htmlFor={field.id} className="text-sm text-fg-secondary">{question === "when" ? "Number of cards" : "Finished by"}</label>
              {question === "when" ? (
                <GroupedNumberInput
                  {...field}
                  grouped={false}
                  inputMode="numeric"
                  enterKeyHint="go"
                  value={cards}
                  onValueChange={(value) => { if (value !== cards) edited(setCards)(value); }}
                  onPasteError={setFieldError}
                  className={`${FIELD_INPUT} w-28`}
                />
              ) : (
                <input
                  {...field}
                  type="date"
                  min={shiftDay(today, 1)}
                  max={shiftDay(today, MAX_DAYS_AHEAD)}
                  value={byDate}
                  onChange={(event) => edited(setByDate)(event.target.value)}
                  className={`${FIELD_INPUT} w-auto max-w-full`}
                />
              )}
            </div>
            <button
              ref={submitRef}
              type="submit"
              aria-disabled={working || undefined}
              aria-busy={working || undefined}
              className="px-3 py-1.5 text-sm font-medium rounded bg-button-primary hover:bg-button-primary-hover text-on-primary max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 focus:outline-none focus:ring-2 focus:ring-primary-emphasis aria-disabled:opacity-40 aria-disabled:cursor-not-allowed"
            >
              {working ? "Working…" : SUBMIT_LABEL[question]}
            </button>
          </div>
          <p id={`${id}-hint`} className="text-xs text-fg-tertiary">{QUESTION_HINT[question]}</p>
          <p id={`${id}-error`} role="alert" className={inputError === null ? "sr-only" : "text-sm text-danger-on-tint"}>{inputError}</p>
        </div>
      </form>
      <p role="status" className="sr-only">{status}</p>
      <p role="alert" className={requestError === null ? "sr-only" : "text-sm text-danger-on-tint"}>{requestError}</p>
      {result !== null && <div data-testid="forecast-result" className="border-t border-line pt-4 min-w-0">{result}</div>}
    </section>
  );
}

export default memo(ThroughputForecast);
