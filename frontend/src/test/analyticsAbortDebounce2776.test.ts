import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { CanceledError } from 'axios'

vi.mock('../api/flowMetrics', () => ({ getFlowOverview: vi.fn(), getFlowCumulativeDay: vi.fn() }))
vi.mock('../api/boards', () => ({ getBoardAnalytics: vi.fn() }))

import { getFlowCumulativeDay, getFlowOverview } from '../api/flowMetrics'
import { getBoardAnalytics } from '../api/boards'
import { FILTER_DEBOUNCE_MS, useAnalyticsOverviewData } from '../components/Board/flowMetrics/useAnalyticsOverviewData'
import { useAnalyticsHeatmapData } from '../components/Board/flowMetrics/useAnalyticsHeatmapData'
import { useFlowDrill } from '../components/Board/flowMetrics/useFlowDrill'
import type { FlowFilters } from '../api/flowMetrics'
import type { FlowCumulativeDayCards, FlowOverview } from '../types'

const overviewMock = vi.mocked(getFlowOverview)
const analyticsMock = vi.mocked(getBoardAnalytics)
const dayMock = vi.mocked(getFlowCumulativeDay)
const filters: FlowFilters = { days: 90, swimlaneId: null, labelId: null }
const overview = { cycle_time: {}, throughput: {}, cumulative_flow: {}, wip_age: {}, dwell: {}, blocked: {}, attention: {} } as unknown as FlowOverview

/** A request that never answers on its own and rejects with axios' CanceledError when aborted, as axios does. */
function abortable<T>(signals: AbortSignal[]) {
  return (...args: unknown[]): Promise<T> => {
    const { signal } = args[args.length - 1] as { signal: AbortSignal }
    signals.push(signal)
    return new Promise<T>((_, reject) => {
      signal.addEventListener('abort', () => reject(new CanceledError('canceled')))
    })
  }
}

describe('superseded analytics requests are aborted (#2776)', () => {
  afterEach(() => { vi.useRealTimers(); vi.clearAllMocks() })

  it("aborts a superseded overview request, and its CanceledError sets nothing and shows no error", async () => {
    vi.useFakeTimers()
    const signals: AbortSignal[] = []
    overviewMock.mockImplementationOnce(abortable<FlowOverview>(signals)).mockResolvedValue(overview)
    const { result, rerender } = renderHook(({ f }) => useAnalyticsOverviewData(1, f, 0), { initialProps: { f: filters } })
    expect(signals).toHaveLength(1)
    rerender({ f: { ...filters, days: 180 } })
    expect(signals[0].aborted).toBe(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    // The canceled answer did not land: still loading, no results, no failure.
    expect(result.current.results).toBeNull()
    expect(result.current.failed).toBe(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(FILTER_DEBOUNCE_MS) })
    expect(result.current.results?.cycle.data).toBe(overview.cycle_time)
    expect(result.current.fetchedFilters?.days).toBe(180)
    expect(result.current.failed).toBe(false)
  })

  it('aborts the running request when the page unmounts', () => {
    const signals: AbortSignal[] = []
    overviewMock.mockImplementation(abortable<FlowOverview>(signals))
    const { unmount } = renderHook(() => useAnalyticsOverviewData(1, filters, 0))
    unmount()
    expect(signals[0].aborted).toBe(true)
  })

  it('rapid Period changes send one request, for the value they settle on', async () => {
    vi.useFakeTimers()
    overviewMock.mockResolvedValue(overview)
    const { rerender } = renderHook(({ f }) => useAnalyticsOverviewData(1, f, 0), { initialProps: { f: filters } })
    expect(overviewMock).toHaveBeenCalledTimes(1)
    for (const days of [180, 365, 30]) {
      rerender({ f: { ...filters, days } })
      await act(async () => { await vi.advanceTimersByTimeAsync(FILTER_DEBOUNCE_MS / 5) })
    }
    expect(overviewMock).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(FILTER_DEBOUNCE_MS) })
    expect(overviewMock).toHaveBeenCalledTimes(2)
    expect(overviewMock.mock.calls[1][1]).toEqual({ ...filters, days: 30 })
  })

  it('a Retry goes at once, without the debounce', async () => {
    vi.useFakeTimers()
    overviewMock.mockResolvedValue(overview)
    const { rerender } = renderHook(({ n }) => useAnalyticsOverviewData(1, filters, n), { initialProps: { n: 0 } })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    rerender({ n: 1 })
    expect(overviewMock).toHaveBeenCalledTimes(2)
  })

  it('aborts a superseded heatmap request', async () => {
    const signals: AbortSignal[] = []
    analyticsMock.mockImplementationOnce(abortable(signals)).mockResolvedValue(null as never)
    const { result, rerender } = renderHook(
      ({ f }) => useAnalyticsHeatmapData(1, f, { wanted: true, paused: false, attempt: 0 }),
      { initialProps: { f: filters } },
    )
    expect(signals).toHaveLength(1)
    rerender({ f: { ...filters, labelId: 4 } })
    expect(signals[0].aborted).toBe(true)
    await act(async () => { await Promise.resolve() })
    expect(result.current.result).toEqual({ data: null })
    expect(result.current.fetchedFilters).toEqual({ ...filters, labelId: 4 })
  })

  it("aborts a day's card list when the drawer closes, and its CanceledError shows no failure", async () => {
    const signals: AbortSignal[] = []
    dayMock.mockImplementation(abortable<FlowCumulativeDayCards>(signals))
    const { result } = renderHook(() => useFlowDrill(1, filters, {}))
    act(() => { result.current.selectDay('2026-06-02') })
    expect(signals).toHaveLength(1)
    act(() => { result.current.closeDrill() })
    expect(signals[0].aborted).toBe(true)
    await act(async () => { await Promise.resolve() })
    expect(result.current.drill).toBeNull()
  })
})

describe('the heatmap loads on demand (#2778)', () => {
  afterEach(() => { vi.clearAllMocks() })

  it('is not requested until wanted, then once per filter set, and not again when reopened', async () => {
    analyticsMock.mockResolvedValue(null as never)
    const { rerender } = renderHook(
      ({ wanted }) => useAnalyticsHeatmapData(1, filters, { wanted, paused: false, attempt: 0 }),
      { initialProps: { wanted: false } },
    )
    expect(analyticsMock).not.toHaveBeenCalled()
    rerender({ wanted: true })
    await act(async () => { await Promise.resolve() })
    expect(analyticsMock).toHaveBeenCalledTimes(1)
    rerender({ wanted: false })
    rerender({ wanted: true })
    await act(async () => { await Promise.resolve() })
    expect(analyticsMock).toHaveBeenCalledTimes(1)
  })

  it('fetches again after a failure when the view reopens, and on a new attempt', async () => {
    analyticsMock.mockRejectedValueOnce(new Error('no')).mockResolvedValue(null as never)
    const { result, rerender } = renderHook(
      ({ wanted, attempt }) => useAnalyticsHeatmapData(1, filters, { wanted, paused: false, attempt }),
      { initialProps: { wanted: true, attempt: 0 } },
    )
    await act(async () => { await Promise.resolve() })
    expect(result.current.result?.error).toBeDefined()
    rerender({ wanted: false, attempt: 0 })
    rerender({ wanted: true, attempt: 0 })
    await act(async () => { await Promise.resolve() })
    expect(analyticsMock).toHaveBeenCalledTimes(2)
    expect(result.current.result).toEqual({ data: null })
    rerender({ wanted: true, attempt: 1 })
    await act(async () => { await Promise.resolve() })
    expect(analyticsMock).toHaveBeenCalledTimes(3)
  })
})
