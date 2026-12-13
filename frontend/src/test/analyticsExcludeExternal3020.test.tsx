import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, renderHook, waitFor } from '@testing-library/react'

// #3020: "Exclude external blocks" reaches the heatmap (Table) and Swimlanes requests, and
// toggling it refetches; it is not only an Overview option.

vi.mock('../api/boards', () => ({ getBoardAnalytics: vi.fn() }))
vi.mock('../components/Common/SingleSelectDropdown', () => ({ default: () => null }))
vi.mock('../api/flowMetrics', async () => ({
  ...(await import('./flowMetricsStubs')).flowMetricsStub(),
  getFlowSwimlanes: vi.fn(),
}))

import { getBoardAnalytics } from '../api/boards'
import { getFlowSwimlanes } from '../api/flowMetrics'
import type { FlowFilters } from '../api/flowMetrics'
import AnalyticsSwimlanes from '../components/Board/flowMetrics/AnalyticsSwimlanes'
import { useAnalyticsHeatmapData } from '../components/Board/flowMetrics/useAnalyticsHeatmapData'

const analyticsMock = vi.mocked(getBoardAnalytics)
const swimlanesMock = vi.mocked(getFlowSwimlanes)
const base: FlowFilters = { days: 30, swimlaneId: null, labelId: null }
const noop = () => {}

beforeEach(() => {
  vi.clearAllMocks()
  analyticsMock.mockResolvedValue({ swimlanes: [] } as never)
  swimlanesMock.mockResolvedValue({
    definition: 'd', board: { finished: 0, median_days: null, p85_days: null }, status_threshold_pct: 20,
    status_min_finished: 10, grouping: null, swimlanes: [],
  } as never)
})

describe('heatmap data (#3020)', () => {
  it('sends exclude_external_blocks and refetches when it is toggled', async () => {
    const { result, rerender } = renderHook(
      ({ f }) => useAnalyticsHeatmapData(1, f, { wanted: true, paused: false, attempt: 0 }),
      { initialProps: { f: base } },
    )
    await waitFor(() => expect(result.current.fetchedFilters).not.toBeNull())
    expect(analyticsMock.mock.calls[0][3]).toMatchObject({ excludeExternalBlocks: false })
    rerender({ f: { ...base, excludeExternalBlocks: true } })
    await waitFor(() => expect(analyticsMock).toHaveBeenCalledTimes(2))
    expect(analyticsMock.mock.calls[1][3]).toMatchObject({ excludeExternalBlocks: true })
    await waitFor(() => expect(result.current.fetchedFilters?.excludeExternalBlocks).toBe(true))
  })
})

describe('Swimlanes tab (#3020)', () => {
  it('passes the option to the swimlanes request', async () => {
    render(
      <AnalyticsSwimlanes boardId={9} filters={{ ...base, excludeExternalBlocks: true }} onFiltersChange={noop} labels={[]}
        sort="slowest" onSortChange={noop} groupId={null} onGroupChange={noop} onOpenSwimlane={noop} />,
    )
    await waitFor(() => expect(swimlanesMock).toHaveBeenCalled())
    expect(swimlanesMock.mock.calls[0][1]).toMatchObject({ excludeExternalBlocks: true })
  })

  it('leaves it out when the option is off', async () => {
    render(
      <AnalyticsSwimlanes boardId={9} filters={base} onFiltersChange={noop} labels={[]}
        sort="slowest" onSortChange={noop} groupId={null} onGroupChange={noop} onOpenSwimlane={noop} />,
    )
    await waitFor(() => expect(swimlanesMock).toHaveBeenCalled())
    expect(swimlanesMock.mock.calls[0][1]).not.toHaveProperty('excludeExternalBlocks')
  })
})
