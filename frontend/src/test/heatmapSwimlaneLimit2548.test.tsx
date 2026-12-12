import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

// `limit` caps the heatmap's swimlane rows (#2548): the table says so, and Export CSV
// fetches every row again without `limit`.

vi.mock('../api/boards', () => ({
  getBoardSummary: vi.fn(),
  getBoardAnalytics: vi.fn(),
}))
vi.mock('../api/flowMetrics', async () => (await import('./flowMetricsStubs')).flowMetricsStub())

import AnalyticsView from '../components/Board/AnalyticsView'
import { getBoardAnalytics } from '../api/boards'
import { analyticsErrorMessage } from '../api/analyticsErrors'
import { OVERVIEW_LIST_LIMIT } from '../api/analyticsLimits'
import { rowsCapped, swimlanesNote, type AnalyticsData, type SwimlaneStat } from '../components/Board/flowMetrics/heatmap'

const mockGetBoardAnalytics = getBoardAnalytics as ReturnType<typeof vi.fn>

const lane = (id: number): SwimlaneStat => ({
  id, name: `Lane ${id}`, avg_days_per_column: { 'To Do': 1 }, is_outlier: {},
  age_avg_days_per_column: { 'To Do': id }, throughput_avg_days_per_column: { 'To Do': 2 },
  deal_velocity_days: null, stalled_cards: [], stalled_cards_total: 0,
})

const data = (ids: number[], over: Partial<AnalyticsData> = {}): AnalyticsData => ({
  days: 90, columns: ['To Do'], done_columns: [], swimlanes: ids.map((id) => lane(id)),
  stalled_threshold_days: 7, staleness_threshold_days: 14, stale_warning_pct: 50, ...over,
})

const capped = data([2, 3], { swimlanes_total: 4, sampled: true })
const full = data([1, 2, 3, 4])

// The export fetch is the one sent without `limit`. It still passes an abort signal after it
// (#2776), so the argument count does not tell the two fetches apart.
const exportFetches = () => mockGetBoardAnalytics.mock.calls.filter((call) => call[4] === undefined)

function renderTable() {
  const result = render(<AnalyticsView boardId={1} currentUserRole="admin" />)
  const group = screen.getByRole('group', { name: 'How work flows view' })
  fireEvent.click(within(group).getByRole('button', { name: 'table' }))
  return result
}

const read = (blob: Blob) => new Promise<string>((resolve) => {
  const reader = new FileReader()
  reader.onload = () => resolve(reader.result as string)
  reader.readAsText(blob)
})

describe('heatmap swimlane rows under limit (#2548)', () => {
  it('rowsCapped and swimlanesNote speak only when rows were left out', () => {
    expect(rowsCapped(capped)).toBe(true)
    expect(swimlanesNote(capped, true)).toBe(
      'Showing 2 of 4 swimlanes, by most stalled cards and hot cells. Filter by swimlane to see another; Export CSV includes them all.',
    )
    // A viewer who cannot export is not pointed at a button they do not have.
    expect(swimlanesNote(capped, false)).toBe(
      'Showing 2 of 4 swimlanes, by most stalled cards and hot cells. Filter by swimlane to see another.',
    )
    expect(swimlanesNote(capped)).not.toMatch(/Export CSV/)
    const big = data(Array.from({ length: 300 }, (_, i) => i + 1), { swimlanes_total: 1000, sampled: true })
    expect(swimlanesNote(big)).toMatch(/^Showing 300 of 1,000 swimlanes, by most stalled cards and hot cells\./)
    // An uncapped response (no total), or a limit every row fits in, says nothing.
    expect(rowsCapped(full)).toBe(false)
    expect(swimlanesNote(full)).toBeNull()
    const fits = data([1, 2], { swimlanes_total: 2, sampled: false })
    expect(rowsCapped(fits)).toBe(false)
    expect(swimlanesNote(fits)).toBeNull()
  })

  describe('on the Analytics page', () => {
    let blobs: Blob[]
    beforeEach(() => {
      vi.clearAllMocks()
      blobs = []
      URL.createObjectURL = vi.fn((blob: Blob) => { blobs.push(blob); return 'blob:x' }) as never
      URL.revokeObjectURL = vi.fn()
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    })
    afterEach(() => { vi.restoreAllMocks() })

    it('asks for the capped rows and says how many swimlanes it shows', async () => {
      mockGetBoardAnalytics.mockResolvedValue(capped)
      renderTable()
      expect(await screen.findByTestId('dwell-swimlanes-note')).toHaveTextContent('Showing 2 of 4 swimlanes')
      // The note describes the heatmap region it sits above.
      expect(screen.getByTestId('dwell-scroller')).toHaveAttribute('aria-describedby', 'dwell-swimlanes-note')
      expect(mockGetBoardAnalytics.mock.calls[0][4]).toBe(OVERVIEW_LIST_LIMIT)
    })

    it('names Export CSV in the note only for a viewer who can export', async () => {
      mockGetBoardAnalytics.mockResolvedValue(capped)
      const { unmount } = renderTable()
      expect(await screen.findByTestId('dwell-swimlanes-note')).toHaveTextContent('Export CSV includes them all')
      unmount()
      render(<AnalyticsView boardId={1} currentUserRole="member" />)
      const group = screen.getByRole('group', { name: 'How work flows view' })
      fireEvent.click(within(group).getByRole('button', { name: 'table' }))
      const note = await screen.findByTestId('dwell-swimlanes-note')
      expect(note).toHaveTextContent('Showing 2 of 4 swimlanes')
      expect(note).not.toHaveTextContent('Export CSV')
      expect(screen.queryByRole('button', { name: 'Export CSV' })).toBeNull()
    })

    it('shows no note when every row came back', async () => {
      mockGetBoardAnalytics.mockResolvedValue(data([1, 2], { swimlanes_total: 2, sampled: false }))
      renderTable()
      expect(await screen.findByText('Lane 2')).toBeInTheDocument()
      expect(screen.queryByTestId('dwell-swimlanes-note')).toBeNull()
      expect(screen.getByTestId('dwell-scroller')).not.toHaveAttribute('aria-describedby')
    })

    it('exports every swimlane, fetched again without limit for the same filters', async () => {
      mockGetBoardAnalytics.mockImplementation((...args: unknown[]) => Promise.resolve(args[4] === undefined ? full : capped))
      const user = userEvent.setup()
      renderTable()
      await screen.findByTestId('dwell-swimlanes-note')
      await user.click(screen.getByRole('button', { name: 'Export CSV' }))
      await vi.waitFor(() => expect(blobs).toHaveLength(1))
      const exportCalls = exportFetches()
      expect(exportCalls).toHaveLength(1)
      const exportCall = exportCalls[0]
      const pageCall = mockGetBoardAnalytics.mock.calls[0]
      expect(exportCall[5]).toEqual({ signal: expect.any(AbortSignal) })
      expect(exportCall.slice(0, 4)).toEqual(pageCall.slice(0, 4))
      expect(await read(blobs[0])).toBe(
        'Swimlane,"Current (To Do, days)",Velocity (days),Stalled cards\nLane 1,1,,0\nLane 2,2,,0\nLane 3,3,,0\nLane 4,4,,0',
      )
      expect(screen.queryByTestId('export-csv-failed')).toBeNull()
    })

    it('says the sub-column medians were cut, and Export CSV refetches without limit (#2833)', async () => {
      const cut = data([1, 2], { swimlanes_total: 2, sampled: false, sub_column_medians_truncated: true, sub_column_medians_row_limit: 100 })
      mockGetBoardAnalytics.mockImplementation((...args: unknown[]) => Promise.resolve(args[4] === undefined ? full : cut))
      const user = userEvent.setup()
      renderTable()
      expect(await screen.findByTestId('dwell-swimlanes-note')).toHaveTextContent('Sub-column medians are shown for the 100 swimlanes with the most stalled cards and hot cells.')
      expect(exportFetches()).toHaveLength(0)
      await user.click(screen.getByRole('button', { name: 'Export CSV' }))
      await vi.waitFor(() => expect(blobs).toHaveLength(1))
      expect(exportFetches()).toHaveLength(1)
    })

    it('says so when the full export cannot be fetched, and exports nothing', async () => {
      mockGetBoardAnalytics.mockImplementation((...args: unknown[]) => (
        args[4] === undefined ? Promise.reject(new Error('boom')) : Promise.resolve(capped)
      ))
      const user = userEvent.setup()
      renderTable()
      await screen.findByTestId('dwell-swimlanes-note')
      await user.click(screen.getByRole('button', { name: 'Export CSV' }))
      expect(await screen.findByTestId('export-csv-failed')).toHaveTextContent('Export failed. Try again.')
      expect(blobs).toHaveLength(0)
    })

    it('ignores a second click while the full export is in flight, then re-enables', async () => {
      let resolveFull: (v: AnalyticsData) => void = () => {}
      mockGetBoardAnalytics.mockImplementation((...args: unknown[]) => (
        args[4] === undefined ? new Promise<AnalyticsData>((r) => { resolveFull = r }) : Promise.resolve(capped)
      ))
      renderTable()
      await screen.findByTestId('dwell-swimlanes-note')
      const button = screen.getByRole('button', { name: 'Export CSV' })
      fireEvent.click(button)
      fireEvent.click(button)
      expect(button).toHaveAttribute('aria-disabled', 'true')
      // Busy label while the fetch is pending; the same button stays mounted.
      expect(button).toHaveTextContent('Exporting…')
      expect(exportFetches()).toHaveLength(1)
      resolveFull(full)
      await vi.waitFor(() => expect(blobs).toHaveLength(1))
      await vi.waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'))
      expect(button).toHaveTextContent('Export CSV')
    })

    it('clears the failure line when the period changes', async () => {
      mockGetBoardAnalytics.mockImplementation((...args: unknown[]) => (
        args[4] === undefined ? Promise.reject(new Error('boom')) : Promise.resolve(capped)
      ))
      const user = userEvent.setup()
      renderTable()
      await screen.findByTestId('dwell-swimlanes-note')
      await user.click(screen.getByRole('button', { name: 'Export CSV' }))
      expect(await screen.findByTestId('export-csv-failed')).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: /, Date range$/ }))
      await user.click(await screen.findByRole('menuitem', { name: 'Last 30 days' }))
      await vi.waitFor(() => expect(screen.queryByTestId('export-csv-failed')).toBeNull())
    })

    it('re-enables the export button after a failed fetch', async () => {
      mockGetBoardAnalytics.mockImplementation((...args: unknown[]) => (
        args[4] === undefined ? Promise.reject(new Error('boom')) : Promise.resolve(capped)
      ))
      renderTable()
      await screen.findByTestId('dwell-swimlanes-note')
      const button = screen.getByRole('button', { name: 'Export CSV' })
      fireEvent.click(button)
      expect(await screen.findByTestId('export-csv-failed')).toBeInTheDocument()
      expect(button).not.toHaveAttribute('aria-disabled')
      fireEvent.click(button)
      await vi.waitFor(() => expect(exportFetches()).toHaveLength(2))
    })

    it('shows the timeout copy, with no Try again, when the full export times out', async () => {
      const timeout = { response: { status: 503, data: { code: 'analytics_timeout' }, headers: {} } }
      mockGetBoardAnalytics.mockImplementation((...args: unknown[]) => (
        args[4] === undefined ? Promise.reject(timeout) : Promise.resolve(capped)
      ))
      renderTable()
      await screen.findByTestId('dwell-swimlanes-note')
      fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }))
      const failed = await screen.findByTestId('export-csv-failed')
      expect(failed).toHaveTextContent(analyticsErrorMessage('timeout') as string)
      expect(failed).not.toHaveTextContent('Try again')
      expect(blobs).toHaveLength(0)
      expect(exportFetches()).toHaveLength(1)
    })

    it('retries a busy full export once and exports one CSV', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      try {
        const busy = { response: { status: 503, data: { code: 'analytics_busy' }, headers: { 'retry-after': '1' } } }
        let exportCalls = 0
        mockGetBoardAnalytics.mockImplementation((...args: unknown[]) => {
          if (args[4] !== undefined) return Promise.resolve(capped)
          exportCalls += 1
          return exportCalls === 1 ? Promise.reject(busy) : Promise.resolve(full)
        })
        renderTable()
        await screen.findByTestId('dwell-swimlanes-note')
        fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }))
        await vi.advanceTimersByTimeAsync(1500)
        await vi.waitFor(() => expect(blobs).toHaveLength(1))
        expect(exportCalls).toBe(2)
        expect(screen.queryByTestId('export-csv-failed')).toBeNull()
      } finally {
        vi.useRealTimers()
      }
    })
  })
})
