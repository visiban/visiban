import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import AnalyticsView from '../components/Board/AnalyticsView'
import { SWIMLANE_ROWS_PAGE } from '../components/Board/flowMetrics/AnalyticsSwimlanes'
import { formatDate, resolveZone } from '../components/Board/flowMetrics/flowFormat'

vi.mock('../api/boards', () => ({ getBoardAnalytics: vi.fn() }))
vi.mock('../api/flowMetrics', async () => ({
  ...(await import('./flowMetricsStubs')).flowMetricsStub(),
  getFlowSwimlanes: vi.fn(),
}))

import { getBoardAnalytics } from '../api/boards'
import { getFlowCumulativeDay, getFlowCumulativeFlow, getFlowCycleTime, getFlowSwimlanes, getFlowThroughput } from '../api/flowMetrics'

const none = { p50: null, p85: null, p95: null }
const finished = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString()
const cycle = () => ({
  definition: 'd', sample_size: 1, excluded_incomplete_history: 0, percentiles: none, cards: [{ uid: 'c1', id: 1, title: 'Old card' }],
  samples: [{ card_uid: 'c1', start: finished(70), end: finished(60), value_days: 10, reopened: false }],
}) as never

const lane = (n: number) => ({
  id: n, name: `Lane ${n}`, position: n, group: null, finished: 20, in_progress: 1, median_days: 1000 - n, p85_days: null,
  blocked_share: 0, rolling_median: [], status: 'in_line', trend: null,
})
const comparison = (count: number) => ({
  definition: 'd', board: { finished: 80, median_days: 11, p85_days: 20 }, status_threshold_pct: 20, status_min_finished: 10,
  swimlanes: Array.from({ length: count }, (_, i) => lane(i + 1)), grouping: null,
}) as never

const props = { boardId: 9, currentUserRole: 'member', swimlanes: [], labels: [], boardName: 'Roadmap' }

beforeEach(() => {
  vi.mocked(getFlowCycleTime).mockResolvedValue(cycle())
  vi.mocked(getFlowSwimlanes).mockResolvedValue(comparison(3))
})
afterEach(() => { vi.restoreAllMocks() })

async function pickDays(user: ReturnType<typeof userEvent.setup>, label: string) {
  await user.click(screen.getByRole('button', { name: /^Date range/ }))
  await user.click(screen.getByRole('menuitem', { name: label }))
}

describe('swimlane row window (#2786)', () => {
  const openSwimlanes = async (count: number) => {
    vi.mocked(getFlowSwimlanes).mockResolvedValue(comparison(count))
    const user = userEvent.setup()
    render(<AnalyticsView {...props} />)
    await user.click(screen.getByRole('link', { name: 'Swimlanes' }))
    await screen.findByTestId('swimlanes-finding')
    return user
  }

  it('draws one page, says how many of how many above the list, and reveals the rest', async () => {
    const total = SWIMLANE_ROWS_PAGE + 5
    const user = await openSwimlanes(total)
    expect(screen.getAllByTestId('swimlane-row')).toHaveLength(SWIMLANE_ROWS_PAGE)
    const note = screen.getByTestId('swimlanes-cap-note')
    expect(note).toHaveTextContent(`Showing ${SWIMLANE_ROWS_PAGE} of ${total} swimlanes, slowest first.`)
    expect(note.compareDocumentPosition(screen.getAllByTestId('swimlane-row')[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Show 5 more' }))
    const rows = screen.getAllByTestId('swimlane-row')
    expect(rows).toHaveLength(total)
    expect(screen.queryByTestId('swimlanes-cap-note')).toBeNull()
    expect(screen.queryByRole('button', { name: /^Show \d+ more/ })).toBeNull()
    expect(within(rows[SWIMLANE_ROWS_PAGE]).getByRole('button')).toHaveFocus()
  })

  it('says nothing when every lane fits', async () => {
    await openSwimlanes(SWIMLANE_ROWS_PAGE)
    expect(screen.getAllByTestId('swimlane-row')).toHaveLength(SWIMLANE_ROWS_PAGE)
    expect(screen.queryByTestId('swimlanes-cap-note')).toBeNull()
  })
})

describe('a failed Overview refetch (#2786)', () => {
  // `restoreAllMocks` leaves a `vi.fn` mock's value in place: put the stub's empty chart back.
  afterEach(() => { vi.mocked(getFlowCumulativeFlow).mockResolvedValue({ definition: 'd', columns: [], days: [], bottleneck_column_uid: null } as never) })

  it('keeps the last load on screen under an alert with Retry', async () => {
    const user = userEvent.setup()
    render(<AnalyticsView {...props} />)
    await screen.findByRole('button', { name: /^Old card/ })
    const titleRow = screen.getByText(/Roadmap/).textContent
    vi.mocked(getFlowThroughput).mockRejectedValueOnce(new Error('network'))
    await pickDays(user, 'Last 30 days')
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Could not refresh analytics. The numbers below are from the last load. They do not reflect your latest filter change.')
    // The charts are still drawn, and the period named is the one they were computed for.
    expect(screen.getByRole('button', { name: /^Old card/ })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Throughput' })).toBeInTheDocument()
    expect(screen.getByText(/Roadmap/).textContent).toBe(titleRow)
    // A retry that fails the same way takes the line away and puts it back, so it is announced again.
    vi.mocked(getFlowThroughput).mockRejectedValueOnce(new Error('network'))
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(screen.getByRole('alert')).not.toBe(alert))
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  it('fetches what sits beside the kept charts for the filters they were computed for', async () => {
    vi.mocked(getBoardAnalytics).mockResolvedValue({ days: 90, columns: [], done_columns: [], swimlanes: [], stalled_threshold_days: 7, staleness_threshold_days: 7, stale_warning_pct: 50 } as never)
    vi.mocked(getFlowCumulativeFlow).mockResolvedValue({
      definition: 'd', bottleneck_column_uid: null, columns: [{
        column_uid: 'a', column_name: 'Doing', is_done: false, start_count: 1, end_count: 1, entered: 0, left: 0, entered_per_week: 0, left_per_week: 0,
      }],
      days: [{ date: '2026-06-01', counts: { a: 1 } }],
    } as never)
    vi.mocked(getFlowCumulativeDay).mockResolvedValue({ definition: 'd', date: '2026-06-01', columns: [], cards: [] } as never)
    const user = userEvent.setup()
    render(<AnalyticsView {...props} />)
    await screen.findByRole('button', { name: /^Old card/ })
    vi.mocked(getFlowThroughput).mockRejectedValueOnce(new Error('network'))
    await pickDays(user, 'Last 30 days')
    await screen.findByRole('alert')
    await user.click(screen.getAllByRole('button', { name: 'table' }).find((b) => b.closest('[role="group"]')?.getAttribute('aria-label') === 'How work flows view')!)
    await waitFor(() => expect(getBoardAnalytics).toHaveBeenCalled())
    expect(vi.mocked(getBoardAnalytics).mock.calls.at(-1)?.[1]).toBe(90)
    const cumulative = screen.getByRole('region', { name: 'Cumulative flow' })
    await user.click(within(cumulative).getByRole('button', { name: 'table' }))
    await user.click(within(cumulative).getByRole('button', { name: /Jun 1/ }))
    await waitFor(() => expect(getFlowCumulativeDay).toHaveBeenCalled())
    expect(vi.mocked(getFlowCumulativeDay).mock.calls.at(-1)?.[1]).toMatchObject({ days: 90 })
  })

  it('has nothing to keep on a first load: each panel fails in its own frame', async () => {
    vi.mocked(getFlowThroughput).mockRejectedValueOnce(new Error('network'))
    render(<AnalyticsView {...props} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Some panels failed to load.')
    expect(screen.queryByRole('button', { name: /^Old card/ })).toBeNull()
  })
})

describe('the cycle-time date axis (#2786)', () => {
  it('ends when the data arrived, not at render time', async () => {
    const user = userEvent.setup()
    render(<AnalyticsView {...props} />)
    const x = async () => {
      const panel = await screen.findByRole('region', { name: 'Cycle time' })
      await waitFor(() => expect(panel.querySelector('svg[role="img"] circle')).not.toBeNull())
      return panel.querySelector('svg[role="img"] circle')!.getAttribute('cx')
    }
    const first = await x()
    // The tab is left open for 100 days, then redrawn.
    const later = Date.now() + 100 * 86_400_000
    vi.spyOn(Date, 'now').mockReturnValue(later)
    const panel = screen.getByRole('region', { name: 'Cycle time' })
    await user.click(within(panel).getByRole('button', { name: 'table' }))
    await user.click(within(panel).getByRole('button', { name: 'chart' }))
    expect(await x()).toBe(first)
  })
})

describe('formatDate (#2786)', () => {
  it('builds a zone formatter once, not on every call', () => {
    const Real = Intl.DateTimeFormat
    let built = 0
    Intl.DateTimeFormat = class extends Real {
      constructor(...args: ConstructorParameters<typeof Real>) { super(...args); built += 1 }
    } as unknown as typeof Real
    try {
      formatDate(0, 'Pacific/Chatham')
      const once = built
      formatDate(1, 'Pacific/Chatham')
      formatDate(2, 'Pacific/Chatham')
      expect(resolveZone('Pacific/Chatham')).toBe('Pacific/Chatham')
      expect(built).toBe(once)
      expect(resolveZone('Not/AZone')).toBe('UTC')
      expect(resolveZone('Not/AZone')).toBe('UTC')
    } finally {
      Intl.DateTimeFormat = Real
    }
  })
})
