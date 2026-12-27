import { screen } from '@testing-library/react'
import { vi } from 'vitest'
import type { FlowForecast } from '../types'

const none = { p50: null, p85: null, p95: null }

/**
 * `api/flowMetrics` for a test that renders AnalyticsView but is not about the
 * flow panels (#2261): a board with a little history, so the heatmap and the
 * stalled and blocked sections render. Use as
 * `vi.mock('../api/flowMetrics', async () => (await import('./flowMetricsStubs')).flowMetricsStub())`.
 */
export function flowMetricsStub() {
  return withOverview({
    getFlowCycleTime: vi.fn(() => Promise.resolve({ definition: 'd', sample_size: 0, excluded_incomplete_history: 0, percentiles: none, samples: [], cards: [] })),
    getFlowThroughput: vi.fn(() => Promise.resolve({
      definition: 'd', period: 'week', total: 1, median: null, samples: [{ start: '2026-06-01', count: 1, card_uids: [], started: 0 }], cards: [],
    })),
    getFlowCumulativeFlow: vi.fn(() => Promise.resolve({ definition: 'd', columns: [], days: [], bottleneck_column_uid: null })),
    getFlowCumulativeDay: vi.fn(),
    getFlowWipAge: vi.fn(() => Promise.resolve({
      definition: 'd', sample_size: 0, excluded_incomplete_history: 0, cycle_time_percentiles: none, columns: [], samples: [], cards: [],
    })),
    getFlowDwell: vi.fn(() => Promise.resolve({ definition: 'd', sample_size: 0, excluded_incomplete_history: 0, columns: [] })),
    getFlowBlocked: vi.fn(() => Promise.resolve({
      definition: 'd', total: { days: 0, blocks: 0 }, blocked_now: 0, columns: [], reasons: [], reason_count: 0,
    })),
    getFlowAttention: vi.fn(() => Promise.resolve({ definition: 'd', stalled_threshold_days: 7, cycle_time_percentiles: none, items: [], cards: [] })),
  })
}

/**
 * The page's own `status` or `alert` region. The throughput forecast (#1100) keeps one of each mounted
 * inside its panel, so a whole-page `getByRole` finds more than one.
 */
export function queryPageRegion(role: 'alert' | 'status'): HTMLElement | null {
  const found = screen.queryAllByRole(role).filter((el) => !el.closest('[data-testid="throughput-forecast"]'))
  if (found.length > 1) throw new Error(`Found ${found.length} page regions with the role "${role}"`)
  return found[0] ?? null
}
export function pageRegion(role: 'alert' | 'status'): HTMLElement {
  const region = queryPageRegion(role)
  if (region === null) throw new Error(`Found no page region with the role "${role}"`)
  return region
}

/** A `metrics/forecast` answer to "When will 10 cards finish?" as of 2026-12-26 (#1100). */
export function flowForecast(overrides: Partial<FlowForecast> = {}): FlowForecast {
  return {
    definition: 'd', question: 'when', as_of: '2026-12-26', cards: 10, by_date: null, history: 'ok',
    sample: { first_day: '2026-09-27', last_day: '2026-12-25', days: 90, finished: 41, finish_days: 27 },
    minimum: { days: 14, finish_days: 5 },
    finish_dates: { p50: '2027-01-12', p85: '2027-01-18', p95: '2027-01-22' }, card_counts: null,
    histogram: [{ start: 10, end: 13, runs: 700 }, { start: 14, end: 17, runs: 2100 }, { start: 18, end: 21, runs: 1300 }, { start: 22, end: 25, runs: 700 }, { start: 26, end: 29, runs: 200 }],
    runs: 5000, runs_beyond_horizon: 0, horizon_days: 365,
    ...overrides,
  }
}

/** The answer to "How many by a date?" for Jan 23, 2027. */
export const howManyForecast = (overrides: Partial<FlowForecast> = {}) => flowForecast({
  question: 'how_many', cards: null, by_date: '2027-01-23', finish_dates: null, card_counts: { p50: 14, p85: 9, p95: 7 },
  histogram: [{ start: 3, end: 5, runs: 100 }, { start: 6, end: 8, runs: 500 }, { start: 9, end: 11, runs: 1300 }, { start: 12, end: 14, runs: 1500 }, { start: 15, end: 17, runs: 1000 }, { start: 18, end: 20, runs: 600 }],
  ...overrides,
})

/** History below the floor: no numbers. */
export const thinForecast = (overrides: Partial<FlowForecast> = {}) => flowForecast({
  history: 'insufficient', finish_dates: null, histogram: [], runs: 0,
  sample: { first_day: '2026-12-18', last_day: '2026-12-25', days: 8, finished: 3, finish_days: 3 }, ...overrides,
})

type Getter = (...args: never[]) => Promise<unknown>
interface ChartGetters {
  getFlowCycleTime: Getter
  getFlowThroughput: Getter
  getFlowCumulativeFlow: Getter
  getFlowWipAge: Getter
  getFlowDwell: Getter
  getFlowBlocked: Getter
  getFlowAttention: Getter
}

/**
 * Adds `getFlowOverview` (#2426) to a mocked `api/flowMetrics`, answered from the
 * module's own per-chart mocks, so a test can still give each chart its data with
 * `vi.mocked(getFlowCycleTime).mockResolvedValue(...)` and assert the filters each
 * chart was asked for. It settles all-or-nothing, as the real endpoint does: one
 * rejected chart rejects the whole overview. Each chart mock is called with the
 * arguments its own endpoint call took (`grouping` only for the four breakdown charts).
 */
export function withOverview<T extends ChartGetters>(mod: T) {
  const call = (getter: Getter, ...args: unknown[]) => (getter as (...a: unknown[]) => Promise<unknown>)(...args)
  // The hook always passes grouping, limit and a signal (#2776); the charts get grouping only when set.
  const getFlowOverview = vi.fn((boardId: number, filters: unknown, breakdown?: unknown) => {
    const grouping = breakdown === undefined ? [] : [breakdown]
    return Promise.all([
      call(mod.getFlowCycleTime, boardId, filters, ...grouping),
      call(mod.getFlowThroughput, boardId, filters, ...grouping),
      call(mod.getFlowCumulativeFlow, boardId, filters),
      call(mod.getFlowWipAge, boardId, filters, ...grouping),
      call(mod.getFlowDwell, boardId, filters, ...grouping),
      call(mod.getFlowBlocked, boardId, filters),
      call(mod.getFlowAttention, boardId, filters),
    ]).then(([cycle_time, throughput, cumulative_flow, wip_age, dwell, blocked, attention]) => ({
      cycle_time, throughput, cumulative_flow, wip_age, dwell, blocked, attention,
    }))
  })
  // The Overview reads the parent list once (#2754); none by default, so Break down by has no Parent entry.
  const getFlowParents = vi.fn(() => Promise.resolve({ term: null, term_plural: null, parents: [] }))
  // Sent only when a test submits the forecast's question (#1100).
  const getFlowForecast = vi.fn(() => Promise.resolve(flowForecast()))
  return { getFlowParents, getFlowForecast, ...mod, getFlowOverview }
}
