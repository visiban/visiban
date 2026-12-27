import type { FlowFilters } from "../../../api/flowMetrics";
import type { FlowForecast } from "../../../types";
import { groupDigits } from "../../../utils/exactNumber";
import { daysApart, formatDay, formatDayWithYear, formatForecastDay, periodPhrase } from "./flowFormat";

/**
 * Every sentence of the throughput forecast (#1100), as pure functions. The wording is the feature:
 * a result says what happened "in 85% of runs", never a chance, and "the next N cards", never "these
 * cards", because the runs count whichever cards finish next.
 */

export type ForecastQuestion = FlowForecast["question"];

/** The three results, always all three. */
export const SHARES = [50, 85, 95] as const;
export const MAX_CARDS = 10_000;
export const MAX_DAYS_AHEAD = 365;

export const SUBMIT_LABEL: Record<ForecastQuestion, string> = { when: "Show dates", how_many: "Show card counts" };
export const QUESTION_LABEL: Record<ForecastQuestion, string> = { when: "When will cards finish?", how_many: "How many by a date?" };
export const QUESTION_HINT: Record<ForecastQuestion, string> = {
  when: "Counts whichever cards finish next, including work added later. It does not predict particular cards.",
  how_many: "Counts cards finished from tomorrow through this day.",
};

const number = (value: number) => groupDigits(String(value));
const cardCount = (n: number) => (n === 1 ? "1 card" : `${number(n)} cards`);
const was = (n: number) => (n === 1 ? "was" : "were");
const nextCards = (n: number) => (n === 1 ? "the next card to finish was" : `the next ${number(n)} cards to finish were`);

/** The cards a forecast counts, in the filter bar's words. */
export function scopeText(
  { swimlaneId, labelId, parentId }: Pick<FlowFilters, "swimlaneId" | "labelId" | "parentId">,
  { swimlane, label, parent }: { swimlane?: string; label?: string; parent?: string },
): string {
  const parts: string[] = [];
  if (swimlaneId !== null) parts.push(swimlane ? `the ${swimlane} swimlane` : "this swimlane");
  if (labelId !== null) parts.push(label ? `cards labeled ${label}` : "cards with this label");
  if (parentId != null) parts.push(`cards under ${parent ?? "this parent"}, on this board only`);
  return parts.length > 0 ? parts.join(", ") : "the whole board";
}

export const scopeLine = ({ days, fromDate, toDate }: Pick<FlowFilters, "days" | "fromDate" | "toDate">, scope: string) =>
  `Uses cards finished ${periodPhrase(days, fromDate, toDate)}: ${scope}. Change this in the filters at the top of the page.`;

export const CARDS_RANGE = "Enter a whole number from 1 to 10,000.";
export const DATE_TOO_EARLY = "Pick a date after today.";

/** What is wrong with the number of cards, or null. */
export function cardsError(raw: string): string | null {
  const text = raw.trim();
  if (text === "") return "Enter a number of cards.";
  return /^\d+$/.test(text) && Number(text) >= 1 && Number(text) <= MAX_CARDS ? null : CARDS_RANGE;
}

/** What is wrong with the date, or null. `max` is the furthest day the server simulates. */
export function dateError(day: string, today: string, max: string): string | null {
  if (!day) return "Enter a date.";
  if (day <= today) return DATE_TOO_EARLY;
  return day > max ? `Pick a date no later than ${formatForecastDay(max, today)}.` : null;
}

/** The result in one sentence, from the 85% result whenever there is one. */
export function headline(data: FlowForecast): string {
  if (data.question === "when") {
    const n = data.cards ?? 0;
    const { p50 = null, p85 = null } = data.finish_dates ?? {};
    if (p85 !== null) return `In most runs, ${nextCards(n)} done by ${formatForecastDay(p85, data.as_of)}.`;
    if (p50 !== null) return `Half of runs finished ${cardCount(n)} by ${formatForecastDay(p50, data.as_of)}, but more than 15% took over a year.`;
    return `In more than half of runs, ${cardCount(n)} took over a year to finish.`;
  }
  const by = formatForecastDay(data.by_date ?? data.as_of, data.as_of);
  const { p50 = 0, p85 = 0 } = data.card_counts ?? {};
  if (p85 >= 1) return `In most runs, at least ${cardCount(p85)} ${was(p85)} finished by ${by}.`;
  if (p50 >= 1) return `Half of runs finished at least ${cardCount(p50)} by ${by}, but more than 15% finished none.`;
  return `In more than half of runs, no cards were finished by ${by}.`;
}

export const runsLine = ({ question, runs }: Pick<FlowForecast, "question" | "runs">) =>
  `From ${number(runs)} simulated runs, each replaying past days picked at random. ${
    question === "when" ? "A higher share of runs means a later date." : "A higher share of runs means fewer cards."
  }`;

export interface ForecastRow {
  share: (typeof SHARES)[number];
  value: string;
  sentence: string;
}

/**
 * One row per share, each with a sentence that stands on its own, because the two questions run in
 * opposite directions. "More than" is exact: by nearest rank, no value at P means over (100 - P)% missed.
 */
export function resultRows(data: FlowForecast): ForecastRow[] {
  return SHARES.map((share) => {
    const key = `p${share}` as const;
    if (data.question === "when") {
      const n = data.cards ?? 0;
      const day = data.finish_dates?.[key] ?? null;
      if (day === null) {
        return { share, value: "Over a year", sentence: `More than ${100 - share}% of runs had not finished ${cardCount(n)} after ${data.horizon_days} days.` };
      }
      const date = formatForecastDay(day, data.as_of);
      return { share, value: date, sentence: `In ${share}% of runs, ${cardCount(n)} ${was(n)} finished by ${date}.` };
    }
    const by = formatForecastDay(data.by_date ?? data.as_of, data.as_of);
    const count = data.card_counts?.[key] ?? 0;
    if (count === 0) return { share, value: "None", sentence: `More than ${100 - share}% of runs finished no cards by ${by}.` };
    return { share, value: `${cardCount(count)} or more`, sentence: `In ${share}% of runs, at least ${cardCount(count)} ${was(count)} finished by ${by}.` };
  });
}

/** What the result rests on: always on screen with it. */
export function basisLines({ as_of: asOf, sample }: Pick<FlowForecast, "as_of" | "sample">, scope: string): string[] {
  const { first_day: first, last_day: last } = sample;
  if (first === null || last === null) return [];
  const lines = [
    `As of ${formatDayWithYear(asOf)}. Based on ${cardCount(sample.finished)} finished on ${sample.finish_days} different days between ${formatForecastDay(first, asOf)} and ${formatForecastDay(last, asOf)}: ${scope}.`,
    "Counting starts the next day. Quiet days and weekends are included. If the pace changes, so will this result.",
  ];
  if (daysApart(last, asOf) > 1) lines.push(`This date range ends ${formatForecastDay(last, asOf)}, so newer finishes are not counted.`);
  return lines;
}

export const limitedLine = ({ sample }: Pick<FlowForecast, "sample">) =>
  `Cards finished on only ${sample.finish_days} days in this range, so this result can change a lot as more work finishes.`;

export const INSUFFICIENT_TITLE = "Not enough history to forecast yet";

/** What is missing, and the one thing that can help: widening cannot, once the sample starts with the board. */
export function insufficientText(
  { sample, minimum }: Pick<FlowForecast, "sample" | "minimum">,
  { days, swimlaneId, labelId, parentId }: Pick<FlowFilters, "days" | "swimlaneId" | "labelId" | "parentId">,
): { body: string; next: string } {
  const found = sample.first_day === null
    ? "This view has no whole day of history yet."
    : `This view has ${sample.days} ${sample.days === 1 ? "day" : "days"}, with cards finished on ${sample.finish_days}.`;
  const canWiden = sample.days >= days - 1 && days < 365;
  const narrowed = swimlaneId !== null || labelId !== null || parentId != null;
  let next = "Try again after more cards have finished.";
  if (canWiden && narrowed) next = "Try a longer date range or clear a filter.";
  else if (canWiden) next = "Try a longer date range.";
  else if (narrowed) next = "Clear a filter to count more cards.";
  return {
    body: `A forecast needs at least ${minimum.days} whole days of history, with cards finished on at least ${minimum.finish_days} different days. ${found}`,
    next,
  };
}

export const histogramSummary = ({ question, runs, cards, by_date: byDate, as_of: asOf }: FlowForecast) =>
  question === "when"
    ? `Each bar is how many of ${number(runs)} simulated runs finished ${cardCount(cards ?? 0)} in those days.`
    : `Each bar is how many of ${number(runs)} simulated runs finished that many cards by ${formatForecastDay(byDate ?? asOf, asOf)}.`;

export function beyondNote({ runs, runs_beyond_horizon: beyond, horizon_days: horizon }: FlowForecast): string | null {
  if (beyond === 0) return null;
  return `${number(beyond)} of ${number(runs)} runs took more than ${horizon} days and ${beyond === 1 ? "is" : "are"} not drawn.`;
}

export const noSpreadText = ({ cards, horizon_days: horizon }: FlowForecast) =>
  `No run finished ${cardCount(cards ?? 0)} within ${horizon} days, so there is no spread to draw.`;

/** A bin in the table: `Jan 12 – Jan 15`, or `8–9` cards. */
export function binLabel({ start, end }: { start: string | number; end: string | number }, asOf: string): string {
  if (typeof start === "number" || typeof end === "number") return start === end ? number(Number(start)) : `${number(Number(start))}–${number(Number(end))}`;
  return start === end ? formatForecastDay(end, asOf) : `${formatDay(start)} – ${formatForecastDay(end, asOf)}`;
}

/** Why the result is gone, and how to get a new one. */
export const clearedText = (why: "question" | "page", question: ForecastQuestion) =>
  `${why === "question" ? "The question changed." : "The page's filters or numbers changed."} Select ${SUBMIT_LABEL[question]} for a new forecast.`;
