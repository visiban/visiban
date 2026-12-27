import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createRef } from 'react'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import AnalyticsOverview from '../components/Board/flowMetrics/AnalyticsOverview'
import BlockedSection from '../components/Board/flowMetrics/BlockedSection'
import { pageRegion } from './flowMetricsStubs'

// #3020: what the Overview itself does with "Exclude external blocks".

vi.mock('../api/client', () => ({ default: { get: vi.fn(() => Promise.resolve({ data: {} })) } }))
vi.mock('../api/boards', () => ({ getBoardAnalytics: vi.fn() }))
vi.mock('../api/flowMetrics', async () => (await import('./flowMetricsStubs')).flowMetricsStub())

import { getBoardAnalytics } from '../api/boards'
import { getFlowCycleTime, getFlowThroughput } from '../api/flowMetrics'
import type { FlowFilters } from '../api/flowMetrics'
import { findFilledAlert } from './findAlert'

const analyticsMock = vi.mocked(getBoardAnalytics)
const OFF: FlowFilters = { days: 90, swimlaneId: null, labelId: null }
const ON: FlowFilters = { ...OFF, excludeExternalBlocks: true }
const LABELS = [{ id: 4, name: 'Urgent', color: '#f00' }] as never
const rows = { days: 90, columns: [], done_columns: [], swimlanes: [{ id: 1 }], stalled_threshold_days: 7, staleness_threshold_days: 7, stale_warning_pct: 50 }

const view = (filters: FlowFilters, onFiltersChange = vi.fn()) => (
  <AnalyticsOverview boardId={9} currentUserRole="admin" swimlanes={[]} labels={LABELS} filters={filters}
    onFiltersChange={onFiltersChange} headingRef={createRef<HTMLHeadingElement>()} />
)

const nothing = () => {
  vi.mocked(getFlowThroughput).mockResolvedValue({ definition: 'd', period: 'week', total: 0, median: null, samples: [], cards: [] } as never)
}

beforeEach(async () => {
  vi.clearAllMocks()
  const stubs = (await import('./flowMetricsStubs')).flowMetricsStub()
  vi.mocked(getFlowThroughput).mockImplementation(stubs.getFlowThroughput as never)
  vi.mocked(getFlowCycleTime).mockImplementation(stubs.getFlowCycleTime as never)
  analyticsMock.mockResolvedValue({ ...rows, swimlanes: [] } as never)
})

describe('Exclude external blocks on the Overview (#3020)', () => {
  it('is sent with the CSV export request', async () => {
    const user = userEvent.setup()
    render(view(ON))
    await user.click(await screen.findByRole('button', { name: 'Export CSV' }))
    await waitFor(() => expect(analyticsMock).toHaveBeenCalled())
    expect(analyticsMock.mock.calls[0][3]).toMatchObject({ excludeExternalBlocks: true })
  })

  it('stays on when an empty-state chip is removed', async () => {
    nothing()
    const onFiltersChange = vi.fn()
    const user = userEvent.setup()
    render(view({ ...ON, labelId: 4 }, onFiltersChange))
    await user.click(await screen.findByRole('button', { name: 'Remove filter: Urgent' }))
    expect(onFiltersChange).toHaveBeenCalledWith(ON)
  })

  it('is turned off by Clear all filters', async () => {
    nothing()
    const onFiltersChange = vi.fn()
    const user = userEvent.setup()
    render(view({ ...ON, labelId: 4 }, onFiltersChange))
    await user.click(await screen.findByRole('button', { name: 'Clear all filters' }))
    expect(onFiltersChange).toHaveBeenCalledWith(OFF)
    expect(onFiltersChange.mock.calls[0][0]).not.toHaveProperty('excludeExternalBlocks')
  })

  it('stays on when a parent name narrows the page', async () => {
    vi.mocked(getFlowCycleTime).mockResolvedValue({
      definition: 'd', sample_size: 6, excluded_incomplete_history: 0, percentiles: { p50: 4, p85: null, p95: null }, samples: [], cards: [],
      grouping: {
        by: 'parent', field_id: null, excluded: 0, overlapping: false,
        groups: [{ key: '1', name: 'Billing v2', member_keys: ['1'], archived: false, sample_size: 6, percentiles: { p50: 4, p85: null, p95: null } }],
      },
    } as never)
    const onFiltersChange = vi.fn()
    const user = userEvent.setup()
    render(view(ON, onFiltersChange))
    await user.click(within(await screen.findByTestId('parent-breakdown')).getByRole('button', { name: 'Billing v2' }))
    expect(onFiltersChange).toHaveBeenCalledWith({ ...ON, parentId: 1 })
  })

  it('says the kept numbers do not reflect the option when its refetch fails', async () => {
    const { rerender } = render(view(OFF))
    await screen.findByTestId('analytics-blocked-empty')
    vi.mocked(getFlowThroughput).mockRejectedValue(new Error('offline'))
    rerender(view(ON))
    await waitFor(() => expect(pageRegion('alert')).toHaveTextContent('They do not reflect your latest filter change.'))
  })

  it('does not export table rows that were fetched without the option', async () => {
    analyticsMock.mockResolvedValue(rows as never)
    const user = userEvent.setup()
    const { rerender } = render(view(OFF))
    const flow = await screen.findByTestId('analytics-flow')
    await user.click(within(flow).getAllByRole('button', { name: 'table' })[0])
    await within(flow).findByRole('button', { name: 'In period' })
    analyticsMock.mockClear()
    analyticsMock.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ ...rows, swimlanes: [] } as never)
    rerender(view(ON))
    await findFilledAlert()
    await user.click(screen.getByRole('button', { name: 'Export CSV' }))
    await waitFor(() => expect(analyticsMock).toHaveBeenCalledTimes(2))
    expect(analyticsMock.mock.calls[1][3]).toMatchObject({ excludeExternalBlocks: true })
  })
})

describe('Why cards get blocked with External left out (#3020)', () => {
  const empty = { data: { definition: 'd', total: { days: 0, blocks: 0 }, blocked_now: 0, columns: [], reasons: [], reason_count: 0 } }

  it('says External blocks are excluded', () => {
    render(<BlockedSection blocked={empty as never} days={90} excludeExternalBlocks />)
    expect(screen.getByTestId('analytics-blocked-empty'))
      .toHaveTextContent('No Internal or uncategorized block reasons in this period. External blocks are excluded.')
  })
})
