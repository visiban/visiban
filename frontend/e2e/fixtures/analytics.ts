import { expect, type Page } from '@playwright/test'
import { routeAuth, routeBoard } from '../helpers'
import { BOARD_FULL, CARD } from './board'

// The Analytics tab's mocked `metrics/*` and `analytics/` responses, shared by flow-metrics.spec.ts and a11y.spec.ts.

const DAY_MS = 86_400_000
export const isoDaysAgo = (days: number) => new Date(Date.now() - days * DAY_MS).toISOString()
const dateDaysAgo = (days: number) => isoDaysAgo(days).slice(0, 10)

export const owner = { id: 7, username: 'pat', display_name: 'Pat Lee', avatar_url: '' }
const flowCard = (n: number) => ({
  uid: `flowcard${String(n).padStart(8, '0')}`, id: n === 0 ? CARD.id : 1000 + n, title: n === 0 ? CARD.title : `Flow card ${n}`, archived: false, assignee: n % 2 ? owner : null,
  swimlane: { id: BOARD_FULL.swimlanes[0].id, name: BOARD_FULL.swimlanes[0].name },
})
export const cards = Array.from({ length: 24 }, (_, n) => flowCard(n))
const columnUids = ['col-backlog', 'col-doing', 'col-review', 'col-done']

export const cycleTime = {
  definition: 'the time from a first pull until the first done entry.',
  sample_size: 24,
  excluded_incomplete_history: 1,
  percentiles: { p50: 4.2, p85: 8.1, p95: 12.6 },
  samples: cards.map((card, n) => ({
    card_uid: card.uid, value_days: 1 + (n * 13) / 24, start: isoDaysAgo(70 - n), end: isoDaysAgo(60 - 2 * n), reopened: n === 3,
  })),
  cards,
}
export const throughput = {
  definition: 'the number of cards whose first entry into a done column falls in a period.',
  period: 'week',
  total: 24,
  // Differs from `total` on purpose: the Done box must show this one (#2288).
  completed_in_range: 31,
  median: 2,
  samples: Array.from({ length: 12 }, (_, n) => ({
    start: dateDaysAgo(84 - 7 * n), count: n % 4, card_uids: cards.slice(n, n + n % 4).map((c) => c.uid), started: n % 3,
  })),
  cards,
}
// The #2260 column-flow fields: a net change only, so entered - left matches the counts below.
const columnFlow = (start: number, end: number) => ({
  start_count: start, end_count: end,
  entered: Math.max(end - start, 0), left: Math.max(start - end, 0),
  entered_per_week: (Math.max(end - start, 0) * 7) / 89, left_per_week: (Math.max(start - end, 0) * 7) / 89,
})
export const cumulativeFlow = {
  definition: 'for each day, the number of cards in each column at the end of that day.',
  // 20 first completions (not the done band's 22 entries): 20 * 7 / 89 = 1.6 avg / wk, where the old summed rate read 1.7 (#2307).
  completed: 20,
  completed_per_week: (20 * 7) / 89,
  columns: [
    { column_uid: 'col-backlog', column_name: 'Backlog', is_done: false, ...columnFlow(8, 8) },
    { column_uid: 'col-doing', column_name: 'Doing', is_done: false, ...columnFlow(2, 9) },
    { column_uid: 'col-review', column_name: 'Review', is_done: false, ...columnFlow(3, 3) },
    { column_uid: 'col-done', column_name: 'Done', is_done: true, ...columnFlow(0, 22) },
    { column_uid: null, column_name: null, is_done: false, ...columnFlow(0, 0) },
  ],
  days: Array.from({ length: 90 }, (_, n) => ({
    date: dateDaysAgo(90 - n),
    counts: { 'col-backlog': 8, 'col-doing': 2 + Math.floor(n / 12), 'col-review': 3, 'col-done': Math.floor(n / 4), null: 0 },
  })),
  bottleneck_column_uid: 'col-doing',
}
export const wipAge = {
  definition: 'how long an in-progress card has been in progress.',
  sample_size: 12,
  excluded_incomplete_history: 0,
  cycle_time_percentiles: { p50: 4.2, p85: 8.1, p95: 12.6 },
  columns: columnUids.slice(0, 3).map((uid, n) => ({ column_uid: uid, column_name: ['Backlog', 'Doing', 'Review'][n], wip_count: [5, 11, 3][n] })),
  samples: cards.slice(0, 12).map((card, n) => ({
    card_uid: card.uid,
    column_uid: columnUids[n % 3],
    value_days: 1 + n * 1.3,
    start: isoDaysAgo(1 + n),
    dwell_by_column: [{ column_uid: 'col-backlog', value_days: 1 }, { column_uid: 'col-doing', value_days: n * 1.3 }],
    is_blocked: n % 5 === 0,
    blocked_days: n % 5 === 0 ? 1.5 : 0,
  })),
  cards,
}

export const dwell = {
  definition: 'completed time in each column.',
  sample_size: 24,
  excluded_incomplete_history: 0,
  columns: [
    { column_uid: 'col-backlog', column_name: 'Backlog', sample_size: 24, percentiles: { p50: 1.1, p85: 2, p95: 3 } },
    { column_uid: 'col-doing', column_name: 'Doing', sample_size: 24, percentiles: { p50: 2.1, p85: 4, p95: 6 } },
    { column_uid: 'col-review', column_name: 'Review', sample_size: 24, percentiles: { p50: 0.8, p85: 1.5, p95: 2 } },
  ],
}
export const blocked = {
  definition: 'manual blocks that overlapped the period.',
  total: { days: 14.5, blocks: 10 },
  blocked_now: 3,
  columns: [{ column_uid: 'col-doing', column_name: 'Doing', days: 14.5, blocks: 10 }],
  reasons: [{ reason: 'Waiting on security review', days: 6.5, blocks: 5 }],
  reason_count: 1,
}
export const attention = {
  definition: 'blocked, past the 85th percentile, or stalled.',
  stalled_threshold_days: 7,
  cycle_time_percentiles: { p50: 4.2, p85: 8.1, p95: 12.6 },
  items: [{ card_uid: cards[5].uid, column_uid: 'col-doing', swimlane_id: BOARD_FULL.swimlanes[0].id, age_days: 12, unmoved_days: 9, column_age_days: 9, stale_threshold_days: 7, reasons: ['stalled'], block_reason: null }],
  cards: [cards[5]],
}

// The Overview asks for its charts in one `metrics/overview` request (#2426). Each test answers a chart
// by its endpoint's name, as before; the overview route builds its body from those answers, the
// last one registered first (as page.route itself does), and an answer that returns undefined
// falls through to the one before.
type MetricAnswer = (url: URL) => unknown
const metricAnswers = new WeakMap<Page, Array<[string, MetricAnswer]>>()
const OVERVIEW_SECTIONS: Record<string, string> = {
  'cycle-time': 'cycle_time', throughput: 'throughput', 'cumulative-flow': 'cumulative_flow',
  'wip-age': 'wip_age', dwell: 'dwell', blocked: 'blocked', attention: 'attention',
}
export const answerMetric = (page: Page, name: string, answer: MetricAnswer) => { metricAnswers.get(page)!.push([name, answer]) }

async function routeOverview(page: Page) {
  metricAnswers.set(page, [])
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/metrics/overview/**`, (route) => {
    const url = new URL(route.request().url())
    const answers = metricAnswers.get(page)!
    const section = (name: string) => {
      for (let i = answers.length - 1; i >= 0; i--) {
        const [answered, answer] = answers[i]
        if (answered !== name) continue
        const body = answer(url)
        if (body !== undefined) return body
      }
      throw new Error(`no answer for ${name}`)
    }
    const body = Object.fromEntries(Object.entries(OVERVIEW_SECTIONS).map(([name, key]) => [key, section(name)]))
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
  })
}

const dayFrom = (day: string, offset: number) => new Date(Date.parse(`${day}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10)

/** A `metrics/forecast` answer to the question in `url` (#1100): 20 bins, the most the server sends. */
export function forecast(url: URL, overrides: Record<string, unknown> = {}) {
  const today = new Date().toISOString().slice(0, 10)
  const cards = url.searchParams.get('cards')
  const runs = [15, 60, 150, 290, 430, 560, 640, 650, 590, 490, 380, 280, 190, 120, 70, 40, 20, 13, 8, 4]
  return {
    definition: 'past days replayed at random.',
    question: cards ? 'when' : 'how_many', as_of: today, cards: cards ? Number(cards) : null, by_date: url.searchParams.get('by_date'), history: 'ok',
    sample: { first_day: dayFrom(today, -90), last_day: dayFrom(today, -1), days: 90, finished: 41, finish_days: 27 },
    minimum: { days: 14, finish_days: 5 },
    finish_dates: cards ? { p50: dayFrom(today, 25), p85: dayFrom(today, 34), p95: dayFrom(today, 40) } : null,
    card_counts: cards ? null : { p50: 14, p85: 9, p95: 7 },
    histogram: cards
      ? runs.map((n, i) => ({ start: 10 + 2 * i, end: 11 + 2 * i, runs: n }))
      : runs.map((n, i) => ({ start: 6 + i, end: 6 + i, runs: n })),
    runs: 5000, runs_beyond_horizon: 0, horizon_days: 365,
    ...overrides,
  }
}

export async function openAnalytics(page: Page, { board = BOARD_FULL, query = '' } = {}) {
  await routeAuth(page)
  await routeBoard(page, board)
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/analytics/**`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        days: 90, columns: ['Doing'], done_columns: [], board_medians: {},
        swimlanes: [{
          id: BOARD_FULL.swimlanes[0].id, name: 'A very long swimlane name that must not widen the page',
          avg_days_per_column: { Doing: 3 }, is_outlier: {}, age_avg_days_per_column: { Doing: 3 },
          deal_velocity_days: 5, stalled_cards: [],
        }],
        stalled_threshold_days: 7, staleness_threshold_days: 7, stale_warning_pct: 50,
      }),
    }),
  )
  await routeOverview(page)
  // Each chart's own endpoint still answers too: the cumulative-flow day drill-down calls it.
  const metric = (name: string, body: unknown) => {
    answerMetric(page, name, () => body)
    return page.route(`**/api/v1/boards/${BOARD_FULL.id}/metrics/${name}/**`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }),
    )
  }
  await metric('cycle-time', cycleTime)
  await metric('throughput', throughput)
  await metric('cumulative-flow', cumulativeFlow)
  await metric('wip-age', wipAge)
  await metric('dwell', dwell)
  await metric('blocked', blocked)
  await metric('attention', attention)
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/metrics/forecast/**`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(forecast(new URL(route.request().url()))) }),
  )
  // The drill-down drawer reads a card's moves from the card timeline (#2753), not movements/.
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/*/timeline/**`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        count: 1, next: null, previous: null,
        results: [{
          id: 1, kind: 'move', ts: isoDaysAgo(9), actor: owner, event_type: 'move', imported_from_username: null,
          data: { from_column_name: '', to_column_name: 'Backlog', movement_type: 'move' },
        }],
      }),
    }),
  )
  await page.goto(`/boards/${BOARD_FULL.id}?view=analytics${query}`)
  await expect(page.getByTestId(query.includes('a_tab=swimlanes') ? 'analytics-swimlanes' : 'flow-wip-age')).toBeVisible({ timeout: 10_000 })
}

const lane = (id: number, name: string, over: Record<string, unknown> = {}) => ({
  id, name, position: id, group: null, finished: 20, in_progress: 2, median_days: 11, p85_days: 15, blocked_share: 0.1,
  rolling_median: Array.from({ length: 8 }, (_, i) => ({ at: `2026-10-0${i + 1}`, median_days: 11, sample_size: 6 })),
  status: 'in_line', trend: { direction: 'steady', first_days: 11, last_days: 11 }, ...over,
})
export const comparison = {
  definition: 'd', board: { finished: 60, median_days: 11, p85_days: 20 }, status_threshold_pct: 20, status_min_finished: 10,
  grouping: null,
  swimlanes: [
    lane(1, 'A very long swimlane name that must not widen the page', { status: 'slower', median_days: 14.5, p85_days: 24, trend: { direction: 'slower', first_days: 10, last_days: 16 } }),
    lane(2, 'Support', { status: 'faster', median_days: 7.5, p85_days: 12 }),
    lane(3, 'Design', { finished: 4, median_days: null, p85_days: null, status: null, trend: null, blocked_share: null }),
  ],
}

// Breakdowns (#2268): the grouped responses are answered only when the request carries `group_by`.
export const BREAKDOWN_GROUPS = [
  { key: '1', name: 'Platform', member_keys: ['1'] },
  { key: '2', name: 'Growth', member_keys: ['2'] },
]
export const groupKeysOf = (n: number) => [String((n % 2) + 1)]
