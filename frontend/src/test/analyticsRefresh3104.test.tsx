import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'

// #3104: an open Analytics page says when its numbers were fetched, and Refresh fetches them again
// once. Nothing refetches on its own (analytics requests are admission-limited).

vi.mock('../api/boards', () => ({ getBoardSummary: vi.fn(), getBoardAnalytics: vi.fn() }))
vi.mock('../api/cards', () => ({ getCardStageHistory: vi.fn(() => Promise.resolve({ segments: [], blocked_spans: [] })) }))
vi.mock('../api/flowMetrics', async () => ({
  ...(await import('./flowMetricsStubs')).flowMetricsStub(),
  getFlowSwimlanes: vi.fn(),
}))

import AnalyticsView from '../components/Board/AnalyticsView'
import { getFlowOverview, getFlowSwimlanes } from '../api/flowMetrics'
import { formatTime } from '../components/Board/flowMetrics/flowFormat'

const overviewMock = vi.mocked(getFlowOverview)
const swimlanesMock = vi.mocked(getFlowSwimlanes)

function Harness({ query = '', timeZone }: { query?: string; timeZone?: string }) {
  const [searchParams, setSearchParams] = useState(() => new URLSearchParams(query))
  return (
    <AnalyticsView boardId={9} currentUserRole="member" boardName="Ops" timeZone={timeZone}
      urlSource={{ searchParams, setSearchParams: setSearchParams as never }} />
  )
}

const refreshButton = () => screen.getByRole('button', { name: /^Refresh/ })

beforeEach(() => {
  vi.clearAllMocks()
  swimlanesMock.mockResolvedValue({
    definition: 'd', board: { finished: 0, median_days: null, p85_days: null }, status_threshold_pct: 20,
    status_min_finished: 10, grouping: null, swimlanes: [],
  } as never)
})

describe('Analytics refresh and fetch time (#3104)', () => {
  it('names the fetch time in the title row and refetches the Overview once per Refresh', async () => {
    render(<Harness />)
    await waitFor(() => expect(screen.getByTestId('analytics-fetched-at')).toBeInTheDocument())
    expect(overviewMock).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('analytics-fetched-at').textContent).toMatch(/^Updated \d{1,2}:\d{2} [AP]M$/)
    await waitFor(() => expect(refreshButton()).not.toHaveAttribute('aria-disabled'))
    fireEvent.click(refreshButton())
    // At once, not after the filter debounce: the request goes in the same tick.
    expect(overviewMock).toHaveBeenCalledTimes(2)
    expect(overviewMock.mock.calls[1][1]).toEqual(overviewMock.mock.calls[0][1])
    await waitFor(() => expect(refreshButton()).toHaveTextContent('Refresh'))
    expect(overviewMock).toHaveBeenCalledTimes(2)
  })

  it('does nothing while a request is running, and says so', async () => {
    let resolve: (v: unknown) => void = () => {}
    overviewMock.mockImplementationOnce(() => new Promise((r) => { resolve = r }) as never)
    render(<Harness />)
    expect(refreshButton()).toHaveAttribute('aria-disabled', 'true')
    expect(refreshButton()).toHaveTextContent('Refreshing…')
    fireEvent.click(refreshButton())
    expect(overviewMock).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('analytics-fetched-at')).not.toBeInTheDocument()
    resolve(await (await import('./flowMetricsStubs')).flowMetricsStub().getFlowOverview(9, { days: 90, swimlaneId: null, labelId: null }))
    await waitFor(() => expect(refreshButton()).not.toHaveAttribute('aria-disabled'))
  })

  it('refreshes the Swimlanes view when it is the one on screen', async () => {
    render(<Harness query="a_tab=swimlanes" />)
    await waitFor(() => expect(screen.getByTestId('analytics-fetched-at')).toBeInTheDocument())
    expect(swimlanesMock).toHaveBeenCalledTimes(1)
    fireEvent.click(refreshButton())
    expect(swimlanesMock).toHaveBeenCalledTimes(2)
    expect(overviewMock).not.toHaveBeenCalled()
  })

  it('formats the time in the board zone', () => {
    const at = Date.UTC(2026, 11, 13, 17, 5)
    expect(formatTime(at, 'UTC')).toBe('5:05 PM')
    expect(formatTime(at, 'America/New_York')).toBe('12:05 PM')
  })
})
