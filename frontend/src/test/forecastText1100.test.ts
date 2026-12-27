import { describe, expect, it } from 'vitest'
import {
  basisLines, beyondNote, binLabel, cardsError, clearedText, dateError, headline, histogramSummary, insufficientText, limitedLine, noSpreadText,
  resultRows, runsLine, scopeLine, scopeText,
} from '../components/Board/flowMetrics/forecastText'
import { daysApart, formatDayWithYear, formatForecastDay, shiftDay } from '../components/Board/flowMetrics/flowFormat'
import { flowForecast, howManyForecast, thinForecast } from './flowMetricsStubs'

const dates = (p50: string | null, p85: string | null, p95: string | null) => ({ p50, p85, p95 })
const everything = { days: 90, swimlaneId: null, labelId: null }

describe('forecast days (#1100)', () => {
  it('names the year only when it is not the as-of year', () => {
    expect(formatForecastDay('2026-12-31', '2026-12-26')).toBe('Dec 31')
    expect(formatForecastDay('2027-01-01', '2026-12-26')).toBe('Jan 1, 2027')
    expect(formatForecastDay('2025-12-31', '2026-01-05')).toBe('Dec 31, 2025')
    expect(formatDayWithYear('2026-12-26')).toBe('Dec 26, 2026')
  })

  it('counts whole days across a month, a year and a leap day', () => {
    expect(shiftDay('2026-12-26', 28)).toBe('2027-01-23')
    expect(shiftDay('2028-02-28', 1)).toBe('2028-02-29')
    expect(daysApart('2026-12-26', '2027-01-23')).toBe(28)
    expect(daysApart('2026-12-26', '2026-12-25')).toBe(-1)
  })
})

describe('the headline (#1100)', () => {
  it('says when, from the 85% result', () => {
    expect(headline(flowForecast({ cards: 12 }))).toBe('In most runs, the next 12 cards to finish were done by Jan 18, 2027.')
    expect(headline(flowForecast({ cards: 1, finish_dates: dates('2026-12-27', '2026-12-28', '2026-12-30') }))).toBe('In most runs, the next card to finish was done by Dec 28.')
    expect(headline(flowForecast({ cards: 1200 }))).toContain('the next 1,200 cards')
  })

  it('says how much a year leaves out', () => {
    expect(headline(flowForecast({ finish_dates: dates('2027-10-01', null, null) }))).toBe('Half of runs finished 10 cards by Oct 1, 2027, but more than 15% took over a year.')
    expect(headline(flowForecast({ finish_dates: dates(null, null, null) }))).toBe('In more than half of runs, 10 cards took over a year to finish.')
  })

  it('says how many, from the 85% result', () => {
    expect(headline(howManyForecast())).toBe('In most runs, at least 9 cards were finished by Jan 23, 2027.')
    expect(headline(howManyForecast({ card_counts: { p50: 3, p85: 1, p95: 0 } }))).toBe('In most runs, at least 1 card was finished by Jan 23, 2027.')
    expect(headline(howManyForecast({ card_counts: { p50: 1, p85: 0, p95: 0 } }))).toBe('Half of runs finished at least 1 card by Jan 23, 2027, but more than 15% finished none.')
    expect(headline(howManyForecast({ card_counts: { p50: 0, p85: 0, p95: 0 } }))).toBe('In more than half of runs, no cards were finished by Jan 23, 2027.')
  })
})

describe('the three rows (#1100)', () => {
  it('always lists 50, 85 and 95, each with its own sentence', () => {
    expect(resultRows(flowForecast({ finish_dates: dates('2026-12-30', '2027-01-18', null) }))).toEqual([
      { share: 50, value: 'Dec 30', sentence: 'In 50% of runs, 10 cards were finished by Dec 30.' },
      { share: 85, value: 'Jan 18, 2027', sentence: 'In 85% of runs, 10 cards were finished by Jan 18, 2027.' },
      { share: 95, value: 'Over a year', sentence: 'More than 5% of runs had not finished 10 cards after 365 days.' },
    ])
    expect(resultRows(flowForecast({ cards: 1, finish_dates: dates(null, null, null) })).map((r) => r.sentence)).toEqual([
      'More than 50% of runs had not finished 1 card after 365 days.',
      'More than 15% of runs had not finished 1 card after 365 days.',
      'More than 5% of runs had not finished 1 card after 365 days.',
    ])
    expect(resultRows(flowForecast({ cards: 1 }))[0].sentence).toBe('In 50% of runs, 1 card was finished by Jan 12, 2027.')
  })

  it('says at least for counts, and none instead of at least 0', () => {
    expect(resultRows(howManyForecast({ card_counts: { p50: 1400, p85: 1, p95: 0 } }))).toEqual([
      { share: 50, value: '1,400 cards or more', sentence: 'In 50% of runs, at least 1,400 cards were finished by Jan 23, 2027.' },
      { share: 85, value: '1 card or more', sentence: 'In 85% of runs, at least 1 card was finished by Jan 23, 2027.' },
      { share: 95, value: 'None', sentence: 'More than 5% of runs finished no cards by Jan 23, 2027.' },
    ])
  })

  it('never promises: no chance, guarantee, or named set of cards', () => {
    const data = [flowForecast(), howManyForecast(), flowForecast({ finish_dates: dates(null, null, null) })]
    const text = data.flatMap((d) => [headline(d), runsLine(d), histogramSummary(d), ...resultRows(d).map((r) => r.sentence), ...basisLines(d, 'the whole board')]).join(' ')
    expect(text).not.toMatch(/chance|probab|guarantee|monte carlo|these cards|commit|sales|revenue|pipeline/i)
  })
})

describe('what the result rests on (#1100)', () => {
  it('names the as-of date, the sample and the scope', () => {
    expect(basisLines(flowForecast(), 'the whole board')).toEqual([
      'As of Dec 26, 2026. Based on 41 cards finished on 27 different days between Sep 27 and Dec 25: the whole board.',
      'Counting starts the next day. Quiet days and weekends are included. If the pace changes, so will this result.',
    ])
  })

  it('says when a custom range ended before yesterday', () => {
    const data = flowForecast({ sample: { first_day: '2025-11-01', last_day: '2026-11-30', days: 60, finished: 1, finish_days: 5 } })
    const lines = basisLines(data, 'x')
    expect(lines[0]).toContain('Based on 1 card finished on 5 different days between Nov 1, 2025 and Nov 30: x.')
    expect(lines[2]).toBe('This date range ends Nov 30, so newer finishes are not counted.')
    expect(basisLines(thinForecast({ sample: { first_day: null, last_day: null, days: 0, finished: 0, finish_days: 0 } }), 'x')).toEqual([])
  })

  it('says the runs line for each question, and the caution', () => {
    expect(runsLine(flowForecast())).toBe('From 5,000 simulated runs, each replaying past days picked at random. A higher share of runs means a later date.')
    expect(runsLine(howManyForecast())).toContain('A higher share of runs means fewer cards.')
    expect(limitedLine(flowForecast({ sample: { ...flowForecast().sample, finish_days: 8 } }))).toBe('Cards finished on only 8 days in this range, so this result can change a lot as more work finishes.')
  })

  it('names the scope in the filter bar\'s words, and falls back when a name is missing', () => {
    expect(scopeText(everything, {})).toBe('the whole board')
    expect(scopeText({ swimlaneId: 1, labelId: 2, parentId: 3 }, { swimlane: 'Growth', label: 'Urgent', parent: 'Launch' })).toBe('the Growth swimlane, cards labeled Urgent, cards under Launch, on this board only')
    expect(scopeText({ swimlaneId: 1, labelId: 2, parentId: 3 }, {})).toBe('this swimlane, cards with this label, cards under this parent, on this board only')
    expect(scopeLine({ days: 90 }, 'the whole board')).toBe('Uses cards finished in the last 90 days: the whole board. Change this in the filters at the top of the page.')
    expect(scopeLine({ days: 14, fromDate: '2026-06-01', toDate: '2026-06-14' }, 'x')).toContain('finished between Jun 1 and Jun 14: x.')
  })
})

describe('too little history (#1100)', () => {
  const next = (days: number, filters: object, sampled = 8) =>
    insufficientText(thinForecast({ sample: { ...thinForecast().sample, days: sampled } }), { ...everything, days, ...filters }).next

  it('says what is needed and what there is', () => {
    expect(insufficientText(thinForecast(), everything).body).toBe('A forecast needs at least 14 whole days of history, with cards finished on at least 5 different days. This view has 8 days, with cards finished on 3.')
    const one = thinForecast({ sample: { first_day: '2026-12-25', last_day: '2026-12-25', days: 1, finished: 0, finish_days: 0 } })
    expect(insufficientText(one, everything).body).toContain('This view has 1 day, with cards finished on 0.')
    const none = thinForecast({ sample: { first_day: null, last_day: null, days: 0, finished: 0, finish_days: 0 } })
    expect(insufficientText(none, everything).body).toContain('This view has no whole day of history yet.')
  })

  it('advises only what can help', () => {
    expect(next(7, { labelId: 2 }, 7)).toBe('Try a longer date range or clear a filter.')
    expect(next(7, {}, 6)).toBe('Try a longer date range.')
    // The sample is shorter than the range: the board is that young, so a longer range adds nothing.
    expect(next(90, { swimlaneId: 1 })).toBe('Clear a filter to count more cards.')
    expect(next(90, { parentId: 1 })).toBe('Clear a filter to count more cards.')
    expect(next(90, {})).toBe('Try again after more cards have finished.')
    expect(next(365, {}, 365)).toBe('Try again after more cards have finished.')
  })
})

describe('the histogram\'s words (#1100)', () => {
  it('says what a bar is, and what is not drawn', () => {
    expect(histogramSummary(flowForecast())).toBe('Each bar is how many of 5,000 simulated runs finished 10 cards in those days.')
    expect(histogramSummary(howManyForecast())).toBe('Each bar is how many of 5,000 simulated runs finished that many cards by Jan 23, 2027.')
    expect(beyondNote(flowForecast())).toBeNull()
    expect(beyondNote(flowForecast({ runs_beyond_horizon: 1 }))).toBe('1 of 5,000 runs took more than 365 days and is not drawn.')
    expect(beyondNote(flowForecast({ runs_beyond_horizon: 1250 }))).toBe('1,250 of 5,000 runs took more than 365 days and are not drawn.')
    expect(noSpreadText(flowForecast({ cards: 10000 }))).toBe('No run finished 10,000 cards within 365 days, so there is no spread to draw.')
  })

  it('labels a bin by its dates or its counts', () => {
    expect(binLabel({ start: '2026-12-30', end: '2027-01-02' }, '2026-12-26')).toBe('Dec 30 – Jan 2, 2027')
    expect(binLabel({ start: '2026-12-30', end: '2026-12-30' }, '2026-12-26')).toBe('Dec 30')
    expect(binLabel({ start: 8, end: 9 }, '2026-12-26')).toBe('8–9')
    expect(binLabel({ start: 9, end: 9 }, '2026-12-26')).toBe('9')
    expect(binLabel({ start: 1200, end: 1249 }, '2026-12-26')).toBe('1,200–1,249')
    expect(binLabel({ start: 1200, end: 1200 }, '2026-12-26')).toBe('1,200')
  })
})

describe('checking the question (#1100)', () => {
  it('takes a whole number from 1 to 10,000', () => {
    for (const raw of ['1', '10000', ' 12 ']) expect(cardsError(raw), raw).toBeNull()
    expect(cardsError('  ')).toBe('Enter a number of cards.')
    for (const raw of ['0', '10001', '-3', '1.5', 'x']) expect(cardsError(raw), raw).toBe('Enter a whole number from 1 to 10,000.')
  })

  it('takes a date from tomorrow to a year away', () => {
    const check = (day: string) => dateError(day, '2026-12-26', '2027-12-26')
    expect([check('2026-12-27'), check('2027-12-26')]).toEqual([null, null])
    expect(check('')).toBe('Enter a date.')
    expect(check('2026-12-26')).toBe('Pick a date after today.')
    expect(check('2027-12-27')).toBe('Pick a date no later than Dec 26, 2027.')
  })

  it('says why a result went, with the button that brings a new one', () => {
    expect(clearedText('question', 'when')).toBe('The question changed. Select Show dates for a new forecast.')
    expect(clearedText('page', 'how_many')).toBe("The page's filters or numbers changed. Select Show card counts for a new forecast.")
  })
})
