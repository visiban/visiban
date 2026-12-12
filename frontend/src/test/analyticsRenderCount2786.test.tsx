import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import AnalyticsView from '../components/Board/AnalyticsView'

const renders = vi.hoisted(() => ({ cycle: 0, throughput: 0, cumulative: 0, age: 0, flow: 0, bottleneck: 0, blocked: 0, attention: 0, tiles: 0, lanes: 0 }))

vi.mock('../components/Board/flowMetrics/CycleTimeChart', () => ({ default: () => { renders.cycle += 1; return null } }))
vi.mock('../components/Board/flowMetrics/ThroughputChart', () => ({ default: () => { renders.throughput += 1; return null } }))
vi.mock('../components/Board/flowMetrics/CumulativeFlowChart', () => ({ default: () => { renders.cumulative += 1; return null } }))
vi.mock('../components/Board/flowMetrics/WipAgeChart', () => ({ default: () => { renders.age += 1; return null } }))
// Each section is counted by something only it renders or calls: its help link, a tile's figure, a row's trend line.
vi.mock('../components/Common/HelpLink', () => ({
  default: ({ topic }: { topic: string }) => {
    const key = ({ 'analytics.how-work-flows': 'flow', 'analytics.bottleneck': 'bottleneck', 'analytics.blocked': 'blocked', 'analytics.attention': 'attention' } as const)[topic]
    if (key) renders[key] += 1
    return null
  },
}))
vi.mock('../components/Board/flowMetrics/flowFormat', async (original) => {
  const real = await original<typeof import('../components/Board/flowMetrics/flowFormat')>()
  return { ...real, columnsOverLimit: (...args: Parameters<typeof real.columnsOverLimit>) => { renders.tiles += 1; return real.columnsOverLimit(...args) } }
})
vi.mock('../components/Board/flowMetrics/swimlanesFormat', async (original) => {
  const real = await original<typeof import('../components/Board/flowMetrics/swimlanesFormat')>()
  return { ...real, trendText: (...args: Parameters<typeof real.trendText>) => { renders.lanes += 1; return real.trendText(...args) } }
})
vi.mock('../api/boards', () => ({ getBoardAnalytics: vi.fn() }))
vi.mock('../api/flowMetrics', async () => ({
  ...(await import('./flowMetricsStubs')).flowMetricsStub(),
  getFlowSwimlanes: vi.fn(),
}))

import { getFlowCycleTime, getFlowSwimlanes } from '../api/flowMetrics'

/** Props as BoardView hands them down on every board update: same content, all new identities. */
const boardProps = () => ({
  boardId: 9, currentUserRole: 'member', boardName: 'Roadmap',
  swimlanes: [{ id: 1, name: 'Growth' }], labels: [{ id: 4, name: 'Urgent' }], columns: [], customFields: [], swimlaneFields: [],
  onOpenCard: () => {}, onGoToBoard: () => {},
})

describe('a board update does not redraw unchanged charts (#2786)', () => {
  it('leaves the charts and sections alone, and a filter change still redraws them', async () => {
    const view = render(<AnalyticsView {...boardProps()} />)
    await waitFor(() => expect(renders.age).toBeGreaterThan(0))
    await screen.findByRole('region', { name: 'Cycle time' })
    const before = { ...renders }
    for (const [name, count] of Object.entries(before)) if (name !== 'lanes') expect(count, name).toBeGreaterThan(0)

    view.rerender(<AnalyticsView {...boardProps()} />)
    view.rerender(<AnalyticsView {...boardProps()} />)
    expect(renders).toEqual(before)
    expect(getFlowCycleTime).toHaveBeenCalledTimes(1)

    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: /, Date range$/ }))
    await user.click(screen.getByRole('menuitem', { name: 'Last 30 days' }))
    await waitFor(() => expect(renders.cycle).toBeGreaterThan(before.cycle))
    expect(renders.throughput).toBeGreaterThan(before.throughput)
    for (const name of ['flow', 'bottleneck', 'blocked', 'attention', 'tiles'] as const) expect(renders[name], name).toBeGreaterThan(before[name])
  })

  it('leaves the Swimlanes rows alone', async () => {
    vi.mocked(getFlowSwimlanes).mockResolvedValue({
      definition: 'd', board: { finished: 20, median_days: 11, p85_days: 20 }, status_threshold_pct: 20, status_min_finished: 10, grouping: null,
      swimlanes: [{ id: 1, name: 'Growth', position: 0, group: null, finished: 20, in_progress: 1, median_days: 9, p85_days: null, blocked_share: 0, rolling_median: [], status: 'in_line', trend: null }],
    } as never)
    const view = render(<AnalyticsView {...boardProps()} />)
    await userEvent.setup().click(screen.getByRole('link', { name: 'Swimlanes' }))
    await screen.findByTestId('swimlane-row')
    const before = renders.lanes
    expect(before).toBeGreaterThan(0)
    view.rerender(<AnalyticsView {...boardProps()} />)
    expect(renders.lanes).toBe(before)
  })
})
