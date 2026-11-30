import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'

// #2814: the Overview and Swimlanes views report the filters their numbers were fetched for, and AnalyticsView's
// title row names that period. A passive effect reported it in a later task than the commit that drew the numbers,
// so the title lagged a frame. A MutationObserver callback runs right after that commit's DOM writes, before any
// later task, so these fail every time if the report moves back out of the commit.

vi.mock('../api/boards', () => ({ getBoardAnalytics: vi.fn() }))
// The dropdowns' own layout-effect updates happen to flush passive effects inside the data commit, which would hide a
// report moved back to useEffect. Stubbed so the test pins the report itself, whatever siblings the view renders.
vi.mock('../components/Common/SingleSelectDropdown', () => ({ default: () => null }))
vi.mock('../api/flowMetrics', async () => ({
  ...(await import('./flowMetricsStubs')).flowMetricsStub(),
  getFlowSwimlanes: vi.fn(),
}))

import AnalyticsOverview from '../components/Board/flowMetrics/AnalyticsOverview'
import AnalyticsSwimlanes from '../components/Board/flowMetrics/AnalyticsSwimlanes'
import { getFlowSwimlanes } from '../api/flowMetrics'

const filters = { days: 30, swimlaneId: null, labelId: null }
const noop = () => {}

/** The last value `spy` had received at the commit that first drew `selector`. */
function reportedWhenDrawn(selector: () => Element | null | undefined, spy: ReturnType<typeof vi.fn>) {
  return new Promise<unknown>((resolve) => {
    const mo = new MutationObserver(() => {
      if (!selector()) return
      mo.disconnect()
      resolve(spy.mock.lastCall?.[0])
    })
    mo.observe(document.body, { childList: true, subtree: true })
  })
}

beforeEach(() => vi.clearAllMocks())

describe('fetched filters are reported in the commit that draws the numbers (#2814)', () => {
  it('Overview', async () => {
    const onFetchedFilters = vi.fn()
    const drawn = reportedWhenDrawn(() => document.querySelector('[aria-label^="Week of"]'), onFetchedFilters)
    render(
      <AnalyticsOverview boardId={9} filters={filters} onFiltersChange={noop} swimlanes={[]} labels={[]}
        onFetchedFilters={onFetchedFilters} />,
    )
    expect(await drawn).toEqual(filters)
  })

  it('Swimlanes', async () => {
    vi.mocked(getFlowSwimlanes).mockResolvedValue({
      definition: 'd', board: { finished: 20, median_days: 11, p85_days: 20 }, status_threshold_pct: 20,
      status_min_finished: 10, grouping: null,
      swimlanes: [{
        id: 1, name: 'Growth', position: 0, group: null, finished: 20, in_progress: 2, median_days: 11, p85_days: 15,
        blocked_share: 0.1, rolling_median: [], status: 'in_line', trend: null,
      }],
    } as never)
    const onFetchedFilters = vi.fn()
    const drawn = reportedWhenDrawn(() => document.querySelector('[data-testid="swimlane-row"]'), onFetchedFilters)
    render(
      <AnalyticsSwimlanes boardId={9} filters={filters} onFiltersChange={noop} labels={[]} sort="slowest"
        onSortChange={noop} groupId={null} onGroupChange={noop} onOpenSwimlane={noop} onFetchedFilters={onFetchedFilters} />,
    )
    expect(await drawn).toEqual(filters)
  })
})
