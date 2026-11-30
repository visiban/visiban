import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'

vi.mock('../api/flowMetrics', () => ({ getFlowOverview: vi.fn() }))
vi.mock('../api/boards', () => ({ getBoardAnalytics: vi.fn() }))

import { getFlowOverview } from '../api/flowMetrics'
import { getBoardAnalytics } from '../api/boards'
import { useAnalyticsOverviewData } from '../components/Board/flowMetrics/useAnalyticsOverviewData'
import { useAnalyticsHeatmapData } from '../components/Board/flowMetrics/useAnalyticsHeatmapData'
import type { FlowOverview } from '../types'

const overviewMock = vi.mocked(getFlowOverview)
const analyticsMock = vi.mocked(getBoardAnalytics)
const busy = { response: { status: 503, headers: { 'retry-after': '5' }, data: { code: 'analytics_busy', detail: 'x' } } }
const filters = { days: 90, swimlaneId: null, labelId: null }
const overview = { cycle_time: {}, throughput: {}, cumulative_flow: {}, wip_age: {}, dwell: {}, blocked: {}, attention: {} } as unknown as FlowOverview

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => { resolve = res })
  return { promise, resolve }
}

/** The page's wiring: the heatmap, when wanted, waits for the Overview's request (#2428, #2778). */
function usePage(f: typeof filters, wanted: boolean) {
  const page = useAnalyticsOverviewData(1, f, 0)
  const heatmap = useAnalyticsHeatmapData(1, f, { wanted, paused: page.loading, attempt: 0 })
  return { page, heatmap }
}

describe('the heatmap request never runs alongside the Overview (#2428)', () => {
  afterEach(() => { vi.useRealTimers(); vi.clearAllMocks() })

  it('with the Table view open, starts the heatmap only after the overview request settles', async () => {
    vi.useFakeTimers()
    const first = deferred<FlowOverview>()
    overviewMock.mockReturnValue(first.promise)
    analyticsMock.mockResolvedValue(null as never)
    renderHook(() => usePage(filters, true))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(overviewMock).toHaveBeenCalledTimes(1)
    expect(analyticsMock).not.toHaveBeenCalled()
    await act(async () => { first.resolve(overview); await vi.advanceTimersByTimeAsync(0) })
    expect(analyticsMock).toHaveBeenCalledTimes(1)
  })

  it('still attempts the heatmap when the overview failed, and each reports its own outcome', async () => {
    vi.useFakeTimers()
    overviewMock.mockRejectedValue({ response: { status: 422, data: { code: 'analytics_too_large' } } })
    analyticsMock.mockResolvedValue(null as never)
    const { result } = renderHook(() => usePage(filters, true))
    await act(async () => { await vi.advanceTimersByTimeAsync(10) })
    expect(analyticsMock).toHaveBeenCalledTimes(1)
    expect(result.current.page.results?.cycle.error).toBeDefined()
    expect(result.current.heatmap.result).toEqual({ data: null })
    expect(result.current.page.failedKind).toBe('too_large')
  })

  it('a busy heatmap gets its own busy retry', async () => {
    vi.useFakeTimers()
    overviewMock.mockResolvedValue(overview)
    analyticsMock.mockRejectedValueOnce(busy).mockResolvedValue(null as never)
    const { result } = renderHook(() => usePage(filters, true))
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    expect(analyticsMock).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(analyticsMock).toHaveBeenCalledTimes(2)
    expect(result.current.heatmap.result?.error).toBeUndefined()
  })
})
