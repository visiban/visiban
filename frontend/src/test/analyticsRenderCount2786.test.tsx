import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import AnalyticsView from '../components/Board/AnalyticsView'

const renders = vi.hoisted(() => ({ cycle: 0, throughput: 0, cumulative: 0, age: 0 }))

vi.mock('../components/Board/flowMetrics/CycleTimeChart', () => ({ default: () => { renders.cycle += 1; return null } }))
vi.mock('../components/Board/flowMetrics/ThroughputChart', () => ({ default: () => { renders.throughput += 1; return null } }))
vi.mock('../components/Board/flowMetrics/CumulativeFlowChart', () => ({ default: () => { renders.cumulative += 1; return null } }))
vi.mock('../components/Board/flowMetrics/WipAgeChart', () => ({ default: () => { renders.age += 1; return null } }))
vi.mock('../api/boards', () => ({ getBoardAnalytics: vi.fn() }))
vi.mock('../api/flowMetrics', async () => (await import('./flowMetricsStubs')).flowMetricsStub())

import { getFlowCycleTime } from '../api/flowMetrics'

/** Props as BoardView hands them down on every board update: same content, all new identities. */
const boardProps = () => ({
  boardId: 9, currentUserRole: 'member', boardName: 'Roadmap',
  swimlanes: [{ id: 1, name: 'Growth' }], labels: [{ id: 4, name: 'Urgent' }], columns: [], customFields: [], swimlaneFields: [],
  onOpenCard: () => {}, onGoToBoard: () => {},
})

describe('a board update does not redraw unchanged charts (#2786)', () => {
  it('leaves all four chart panels alone, and a filter change still redraws them', async () => {
    const view = render(<AnalyticsView {...boardProps()} />)
    await waitFor(() => expect(renders.age).toBeGreaterThan(0))
    await screen.findByRole('region', { name: 'Cycle time' })
    const before = { ...renders }
    for (const count of Object.values(before)) expect(count).toBeGreaterThan(0)

    view.rerender(<AnalyticsView {...boardProps()} />)
    view.rerender(<AnalyticsView {...boardProps()} />)
    expect(renders).toEqual(before)
    expect(getFlowCycleTime).toHaveBeenCalledTimes(1)

    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: /^Date range/ }))
    await user.click(screen.getByRole('menuitem', { name: 'Last 30 days' }))
    await waitFor(() => expect(renders.cycle).toBeGreaterThan(before.cycle))
    expect(renders.throughput).toBeGreaterThan(before.throughput)
  })
})
