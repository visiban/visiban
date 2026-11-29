import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'

// #2777: a full-board reload hands AnalyticsView new swimlane and label arrays with the same
// ids; that must not refetch the Overview or close an open drill-down.
// #2778: the heatmap's `analytics/` loads only for the Table view and Export.

vi.mock('../api/boards', () => ({
  getBoardSummary: vi.fn(),
  getBoardAnalytics: vi.fn(),
}))
vi.mock('../api/cards', () => ({ getCardMovements: vi.fn(() => Promise.resolve([])) }))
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

function Harness({ swimlanes, query = '' }: { swimlanes: Lane[]; query?: string }) {
  const [searchParams, setSearchParams] = useState(() => new URLSearchParams(query))
  return (
    <AnalyticsView
      boardId={9}
      currentUserRole="admin"
      swimlanes={swimlanes}
      urlSource={{ searchParams, setSearchParams: setSearchParams as never }}
    />
  )
}

const loaded = () => waitFor(() => expect(screen.getByRole('status').textContent).toBe(''))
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
    expect(await screen.findByTestId('export-csv-failed')).toHaveTextContent('Nothing to export for these filters.')
    expect(blobs).toHaveLength(0)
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
