import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { pageRegion } from './flowMetricsStubs'

// #2777: a full-board reload hands AnalyticsView new swimlane and label arrays with the same
// ids; that must not refetch the Overview or close an open drill-down.
// #2778: the heatmap's `analytics/` loads only for the Table view and Export.

vi.mock('../api/boards', () => ({
  getBoardSummary: vi.fn(),
  getBoardAnalytics: vi.fn(),
}))
vi.mock('../api/cards', () => ({ getCardStageHistory: vi.fn(() => Promise.resolve({ segments: [], blocked_spans: [] })) }))
vi.mock('../api/flowMetrics', async () => (await import('./flowMetricsStubs')).flowMetricsStub())

import AnalyticsView from '../components/Board/AnalyticsView'
import { getBoardAnalytics } from '../api/boards'
import { getFlowOverview } from '../api/flowMetrics'
import type { AnalyticsData } from '../components/Board/flowMetrics/heatmap'

const analyticsMock = vi.mocked(getBoardAnalytics)
const overviewMock = vi.mocked(getFlowOverview)

const heatmap: AnalyticsData = {
  days: 90, columns: ['To Do'], done_columns: [],
  swimlanes: [{
    id: 3, name: 'Customer A', avg_days_per_column: { 'To Do': 1 }, is_outlier: {},
    age_avg_days_per_column: { 'To Do': 1 }, throughput_avg_days_per_column: { 'To Do': 2 },
    deal_velocity_days: null, stalled_cards: [], stalled_cards_total: 0,
  }],
  stalled_threshold_days: 7, staleness_threshold_days: 14, stale_warning_pct: 50,
}

type Lane = { id: number; name: string }

function Harness({ swimlanes, query = '', timeZone }: { swimlanes: Lane[]; query?: string; timeZone?: string }) {
  const [searchParams, setSearchParams] = useState(() => new URLSearchParams(query))
  return (
    <AnalyticsView
      boardId={9}
      currentUserRole="admin"
      swimlanes={swimlanes}
      timeZone={timeZone}
      urlSource={{ searchParams, setSearchParams: setSearchParams as never }}
    />
  )
}

const loaded = () => waitFor(() => expect(pageRegion('status').textContent).toBe(''))
const openTable = () => fireEvent.click(
  within(screen.getByRole('group', { name: 'How work flows view' })).getByRole('button', { name: 'table' }),
)

beforeEach(() => {
  vi.clearAllMocks()
  analyticsMock.mockResolvedValue(heatmap as never)
})

describe('a full-board reload with the same lists (#2777)', () => {
  it('refetches nothing and leaves an open drill-down open', async () => {
    const { rerender } = render(<Harness swimlanes={[{ id: 3, name: 'Customer A' }]} query="a_swimlane=3" />)
    await screen.findByTestId('flow-throughput')
    await loaded()
    expect(overviewMock).toHaveBeenCalledTimes(1)
    expect(overviewMock.mock.calls[0][1]).toEqual({ days: 90, swimlaneId: 3, labelId: null })
    await userEvent.click(within(screen.getByTestId('flow-throughput')).getByRole('button', { name: /^Week of/ }))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    // A new array, the same ids: what mergeFullSnapshot hands down after a `/full/` resync.
    rerender(<Harness swimlanes={[{ id: 3, name: 'Customer A' }]} query="a_swimlane=3" />)
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(overviewMock).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('still drops a removed swimlane that was the active filter, and refetches', async () => {
    const { rerender } = render(<Harness swimlanes={[{ id: 3, name: 'Customer A' }]} query="a_swimlane=3" />)
    await screen.findByTestId('flow-throughput')
    await loaded()
    rerender(<Harness swimlanes={[{ id: 5, name: 'Customer B' }]} query="a_swimlane=3" />)
    await waitFor(() => expect(overviewMock).toHaveBeenCalledTimes(2))
    expect(overviewMock.mock.calls[1][1]).toEqual({ days: 90, swimlaneId: null, labelId: null })
  })
})

describe('the heatmap loads on demand (#2778)', () => {
  let blobs: Blob[]
  beforeEach(() => {
    blobs = []
    URL.createObjectURL = vi.fn((blob: Blob) => { blobs.push(blob); return 'blob:x' }) as never
    URL.revokeObjectURL = vi.fn()
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  })
  afterEach(() => { vi.restoreAllMocks() })

  it('renders the Overview without requesting it, and a breakdown change does not request it', async () => {
    render(<Harness swimlanes={[{ id: 3, name: 'Customer A' }]} />)
    await screen.findByTestId('flow-throughput')
    await loaded()
    expect(analyticsMock).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Break down by swimlane' }))
    await waitFor(() => expect(overviewMock).toHaveBeenCalledTimes(2))
    await loaded()
    expect(analyticsMock).not.toHaveBeenCalled()
  })

  it('opening the Table view fetches it once, and a breakdown change then does not fetch it again', async () => {
    render(<Harness swimlanes={[{ id: 3, name: 'Customer A' }]} />)
    await screen.findByTestId('flow-throughput')
    await loaded()
    openTable()
    expect(await screen.findByTestId('dwell-scroller')).toBeInTheDocument()
    expect(analyticsMock).toHaveBeenCalledTimes(1)
    await userEvent.click(screen.getByRole('button', { name: 'Break down by swimlane' }))
    await waitFor(() => expect(overviewMock).toHaveBeenCalledTimes(2))
    await loaded()
    expect(analyticsMock).toHaveBeenCalledTimes(1)
  })

  it('a board zone change fetches the open Table view again (#2051)', async () => {
    const lanes = [{ id: 3, name: 'Customer A' }]
    const { rerender } = render(<Harness swimlanes={lanes} timeZone="UTC" />)
    await screen.findByTestId('flow-throughput')
    await loaded()
    openTable()
    await screen.findByTestId('dwell-scroller')
    expect(analyticsMock).toHaveBeenCalledTimes(1)
    rerender(<Harness swimlanes={lanes} timeZone="Asia/Tokyo" />)
    await waitFor(() => expect(analyticsMock).toHaveBeenCalledTimes(2))
    await loaded()
    expect(analyticsMock).toHaveBeenCalledTimes(2)
  })

  it('Export after a board zone change does not reuse the rows of the old zone (#2051)', async () => {
    const lanes = [{ id: 3, name: 'Customer A' }]
    const { rerender } = render(<Harness swimlanes={lanes} timeZone="UTC" />)
    await screen.findByTestId('flow-throughput')
    await loaded()
    openTable()
    await screen.findByTestId('dwell-scroller')
    // Leave the Table view, so the rows loaded for the old zone are all there is.
    fireEvent.click(within(screen.getByRole('group', { name: 'How work flows view' })).getByRole('button', { name: 'chart' }))
    rerender(<Harness swimlanes={lanes} timeZone="Asia/Tokyo" />)
    await waitFor(() => expect(overviewMock).toHaveBeenCalledTimes(2))
    await loaded()
    expect(analyticsMock).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }))
    await waitFor(() => expect(blobs).toHaveLength(1))
    expect(analyticsMock).toHaveBeenCalledTimes(2)
  })

  it('Export, with the Table view never opened, fetches every row once and is busy meanwhile', async () => {
    let answer: (value: AnalyticsData) => void = () => {}
    analyticsMock.mockImplementation(() => new Promise((resolve) => { answer = resolve }) as never)
    render(<Harness swimlanes={[{ id: 3, name: 'Customer A' }]} />)
    await screen.findByTestId('flow-throughput')
    await loaded()
    const button = await screen.findByRole('button', { name: 'Export CSV' })
    fireEvent.click(button)
    fireEvent.click(button)
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveTextContent('Exporting…')
    expect(analyticsMock).toHaveBeenCalledTimes(1)
    // Every row: no list limit.
    expect(analyticsMock.mock.calls[0][4]).toBeUndefined()
    answer(heatmap)
    await waitFor(() => expect(blobs).toHaveLength(1))
    await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'))
  })

  it('Export with nothing to export says so', async () => {
    analyticsMock.mockResolvedValue(null as never)
    render(<Harness swimlanes={[]} />)
    await screen.findByTestId('flow-throughput')
    await loaded()
    fireEvent.click(await screen.findByRole('button', { name: 'Export CSV' }))
    // A neutral status, not a failure alert.
    expect(await screen.findByTestId('export-csv-empty')).toHaveTextContent('Nothing to export for these filters.')
    // Announced through the page's one status region, which was already mounted.
    expect(pageRegion('status')).toHaveTextContent('Nothing to export for these filters.')
    expect(screen.queryByTestId('export-csv-failed')).toBeNull()
    expect(blobs).toHaveLength(0)
  })

  it('with the Table view open, a filter change sends the heatmap only after the Overview answers', async () => {
    const { rerender } = render(<Harness swimlanes={[{ id: 3, name: 'Customer A' }]} query="a_swimlane=3" />)
    await screen.findByTestId('flow-throughput')
    await loaded()
    openTable()
    await screen.findByTestId('dwell-scroller')
    expect(analyticsMock).toHaveBeenCalledTimes(1)
    const answered = await overviewMock.mock.results[0].value
    let answer: (value: typeof answered) => void = () => {}
    overviewMock.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    rerender(<Harness swimlanes={[]} query="a_swimlane=3" />)
    // Not at once, and not while the Overview's own request is running (#2428, #2776).
    expect(analyticsMock).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(overviewMock).toHaveBeenCalledTimes(2))
    expect(analyticsMock).toHaveBeenCalledTimes(1)
    answer(answered)
    await waitFor(() => expect(analyticsMock).toHaveBeenCalledTimes(2))
  })

  it('discards an export answer that arrives after the filters changed', async () => {
    let answer: (value: AnalyticsData) => void = () => {}
    analyticsMock.mockImplementation(() => new Promise((resolve) => { answer = resolve }) as never)
    const { rerender } = render(<Harness swimlanes={[{ id: 3, name: 'Customer A' }]} query="a_swimlane=3" />)
    await screen.findByTestId('flow-throughput')
    await loaded()
    const button = await screen.findByRole('button', { name: 'Export CSV' })
    fireEvent.click(button)
    // The filtered lane is deleted: the filter drops while the export is still in flight.
    rerender(<Harness swimlanes={[]} query="a_swimlane=3" />)
    answer(heatmap)
    await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'))
    expect(blobs).toHaveLength(0)
    expect(screen.queryByTestId('export-csv-failed')).toBeNull()
  })

  it('a Retry of a failed Table view load shows the loading state, not the old failure', async () => {
    analyticsMock.mockRejectedValueOnce(new Error('boom'))
    analyticsMock.mockImplementation(() => new Promise(() => {}) as never)
    render(<Harness swimlanes={[{ id: 3, name: 'Customer A' }]} />)
    await screen.findByTestId('flow-throughput')
    await loaded()
    openTable()
    await userEvent.click(await screen.findByRole('button', { name: /retry/i }))
    await waitFor(() => expect(analyticsMock).toHaveBeenCalledTimes(2))
    expect(await screen.findByText('Loading analytics…')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /retry/i })).toBeNull()
  })

  it('Export uses the rows already loaded by the Table view without fetching again', async () => {
    render(<Harness swimlanes={[{ id: 3, name: 'Customer A' }]} />)
    await screen.findByTestId('flow-throughput')
    await loaded()
    openTable()
    await screen.findByTestId('dwell-scroller')
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }))
    await waitFor(() => expect(blobs).toHaveLength(1))
    expect(analyticsMock).toHaveBeenCalledTimes(1)
  })
})

describe('superseded and waiting on-demand fetches (#2776)', () => {
  let blobs: Blob[]
  beforeEach(() => {
    blobs = []
    URL.createObjectURL = vi.fn((blob: Blob) => { blobs.push(blob); return 'blob:x' }) as never
    URL.revokeObjectURL = vi.fn()
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  })
  afterEach(() => { vi.restoreAllMocks() })

  const lanes = [{ id: 3, name: 'Customer A' }]
  const signalOf = (call: number) => (analyticsMock.mock.calls[call][5] as { signal: AbortSignal }).signal
  const breakDown = () => userEvent.click(screen.getByRole('button', { name: 'Break down by swimlane' }))
  const ready = async () => {
    await screen.findByTestId('flow-throughput')
    await loaded()
  }

  it('a breakdown change leaves the running heatmap request alone; leaving aborts it', async () => {
    analyticsMock.mockImplementation(() => new Promise(() => {}) as never)
    const { unmount } = render(<Harness swimlanes={lanes} />)
    await ready()
    openTable()
    await waitFor(() => expect(analyticsMock).toHaveBeenCalledTimes(1))
    // The load is announced by the page's one status region.
    expect(pageRegion('status')).toHaveTextContent('Loading analytics')
    await breakDown()
    await waitFor(() => expect(overviewMock).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(pageRegion('status')).toHaveTextContent('Loading analytics'))
    expect(analyticsMock).toHaveBeenCalledTimes(1)
    expect(signalOf(0).aborted).toBe(false)
    unmount()
    expect(signalOf(0).aborted).toBe(true)
  })

  it('a board zone change aborts the export in flight and frees the button (#2051)', async () => {
    analyticsMock.mockImplementation(() => new Promise(() => {}) as never)
    const { rerender } = render(<Harness swimlanes={lanes} timeZone="UTC" />)
    await ready()
    const button = screen.getByRole('button', { name: 'Export CSV' })
    await userEvent.click(button)
    expect(button).toHaveTextContent('Exporting…')
    expect(signalOf(0).aborted).toBe(false)
    rerender(<Harness swimlanes={lanes} timeZone="Asia/Tokyo" />)
    await waitFor(() => expect(signalOf(0).aborted).toBe(true))
    await waitFor(() => expect(button).toHaveTextContent('Export CSV'))
  })

  it('closing the Table view aborts the running request', async () => {
    analyticsMock.mockImplementation(() => new Promise(() => {}) as never)
    render(<Harness swimlanes={lanes} />)
    await ready()
    openTable()
    await waitFor(() => expect(analyticsMock).toHaveBeenCalledTimes(1))
    fireEvent.click(within(screen.getByRole('group', { name: 'How work flows view' })).getByRole('button', { name: 'chart' }))
    expect(signalOf(0).aborted).toBe(true)
  })

  it('an earlier key\'s failure is not shown while the new fetch waits for the Overview', async () => {
    analyticsMock.mockRejectedValueOnce(new Error('boom'))
    analyticsMock.mockImplementation(() => new Promise(() => {}) as never)
    const { rerender } = render(<Harness swimlanes={lanes} query="a_swimlane=3" />)
    await ready()
    openTable()
    await screen.findByText('Failed to load analytics.')
    overviewMock.mockImplementationOnce(() => new Promise(() => {}))
    rerender(<Harness swimlanes={[]} query="a_swimlane=3" />)
    // The filter change is debounced; wait until the Overview's request is the one running.
    await waitFor(() => expect(overviewMock).toHaveBeenCalledTimes(2))
    expect(await screen.findByText('Loading analytics…')).toBeInTheDocument()
    expect(screen.queryByText('Failed to load analytics.')).toBeNull()
    expect(screen.queryByRole('button', { name: /retry/i })).toBeNull()
    expect(analyticsMock).toHaveBeenCalledTimes(1)
  })

  it.each(['a filter change', 'leaving'])('%s aborts the export and downloads nothing', async (how) => {
    let answer: (value: AnalyticsData) => void = () => {}
    analyticsMock.mockImplementation(() => new Promise((resolve) => { answer = resolve }) as never)
    const { rerender, unmount } = render(<Harness swimlanes={lanes} query="a_swimlane=3" />)
    await ready()
    const button = await screen.findByRole('button', { name: 'Export CSV' })
    fireEvent.click(button)
    if (how === 'leaving') unmount()
    else rerender(<Harness swimlanes={[]} query="a_swimlane=3" />)
    await waitFor(() => expect(signalOf(0).aborted).toBe(true))
    if (how !== 'leaving') {
      // At once, with the request still unanswered.
      expect(button).toHaveTextContent('Export CSV')
      expect(button).not.toHaveAttribute('aria-disabled')
    }
    answer(heatmap)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(blobs).toHaveLength(0)
  })

  it('an answer with no swimlane rows is "Nothing to export", not a header-only file', async () => {
    analyticsMock.mockResolvedValue({ ...heatmap, swimlanes: [] } as never)
    render(<Harness swimlanes={lanes} />)
    await ready()
    openTable()
    await waitFor(() => expect(analyticsMock).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }))
    expect(await screen.findByTestId('export-csv-empty')).toHaveTextContent('Nothing to export for these filters.')
    expect(blobs).toHaveLength(0)
  })

  it('previous Table rows keep their own period while a new one loads', async () => {
    analyticsMock.mockResolvedValueOnce(heatmap as never)
    analyticsMock.mockImplementation(() => new Promise(() => {}) as never)
    render(<Harness swimlanes={lanes} />)
    await ready()
    openTable()
    await screen.findByTestId('dwell-scroller')
    fireEvent.click(screen.getByRole('button', { name: 'In period' }))
    await userEvent.click(screen.getByRole('button', { name: /, Date range$/ }))
    await userEvent.click(await screen.findByRole('menuitem', { name: /30 days/ }))
    await waitFor(() => expect(analyticsMock).toHaveBeenCalledTimes(2))
    expect(screen.getByText(/cards that exited in the last 90 days/)).toBeInTheDocument()
  })
})

describe('Retry re-sends only the request that failed (#2809)', () => {
  const lanes = [{ id: 3, name: 'Customer A' }]
  afterEach(() => { vi.restoreAllMocks() })

  async function openLoadedTable() {
    render(<Harness swimlanes={lanes} />)
    await screen.findByTestId('flow-throughput')
    await loaded()
    openTable()
    await screen.findByTestId('dwell-scroller')
  }
  const pickThirtyDays = async () => {
    await userEvent.click(screen.getByRole('button', { name: /, Date range$/ }))
    await userEvent.click(await screen.findByRole('menuitem', { name: /30 days/ }))
  }

  it('after an overview-only failure it does not request analytics/ again', async () => {
    await openLoadedTable()
    expect(analyticsMock).toHaveBeenCalledTimes(1)
    const overviewCalls = overviewMock.mock.calls.length
    // The Retry fails too, so the numbers on screen stay the 90-day load and the table's key does not move.
    overviewMock.mockRejectedValueOnce(new Error('network')).mockRejectedValueOnce(new Error('network'))
    await pickThirtyDays()
    await userEvent.click(await screen.findByRole('button', { name: 'Retry' }, { timeout: 3000 }))
    await waitFor(() => expect(overviewMock).toHaveBeenCalledTimes(overviewCalls + 2))
    await loaded()
    expect(analyticsMock).toHaveBeenCalledTimes(1)
  })

  it('after a heatmap-only failure it does not request metrics/overview/ again', async () => {
    analyticsMock.mockRejectedValueOnce(new Error('boom'))
    render(<Harness swimlanes={lanes} />)
    await screen.findByTestId('flow-throughput')
    await loaded()
    openTable()
    const retry = await screen.findByRole('button', { name: 'Retry' })
    expect(overviewMock).toHaveBeenCalledTimes(1)
    await userEvent.click(retry)
    await waitFor(() => expect(analyticsMock).toHaveBeenCalledTimes(2))
    expect(overviewMock).toHaveBeenCalledTimes(1)
  })

  it('after both failed, one Retry re-sends both', async () => {
    const { rerender } = render(<Harness swimlanes={lanes} timeZone="UTC" />)
    await screen.findByTestId('flow-throughput')
    await loaded()
    openTable()
    await screen.findByTestId('dwell-scroller')
    analyticsMock.mockRejectedValue(new Error('boom'))
    overviewMock.mockRejectedValueOnce(new Error('network'))
    // A zone change refetches both, with the same filters, and both fail.
    rerender(<Harness swimlanes={lanes} timeZone="Asia/Tokyo" />)
    const retry = await screen.findByRole('button', { name: 'Retry' }, { timeout: 3000 })
    await waitFor(() => expect(analyticsMock).toHaveBeenCalledTimes(2))
    const overviewBefore = overviewMock.mock.calls.length
    await userEvent.click(retry)
    await waitFor(() => expect(overviewMock.mock.calls.length).toBeGreaterThan(overviewBefore))
    await waitFor(() => expect(analyticsMock).toHaveBeenCalledTimes(3))
  })
})
