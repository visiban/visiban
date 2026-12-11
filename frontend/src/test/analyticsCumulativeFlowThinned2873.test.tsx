import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { CumulativeFlowPanel } from '../components/Board/flowMetrics/FlowChartPanels'
import { cumulativeFlowSampledNote } from '../components/Board/flowMetrics/flowFormat'
import type { FlowCumulativeFlow } from '../types'

const flow = (over: Partial<FlowCumulativeFlow> = {}): FlowCumulativeFlow => ({
  definition: 'd',
  columns: [{ column_uid: 'a', column_name: 'Doing', is_done: false, start_count: 1, end_count: 2, entered: 3, left: 2, entered_per_week: 1, left_per_week: 1 }],
  days: [{ date: '2026-01-01', counts: { a: 1 } }, { date: '2026-12-31', counts: { a: 2 } }],
  bottleneck_column_uid: null,
  ...over,
})

describe('thinned cumulative-flow days (#2873)', () => {
  it('says how many days the Overview kept, only when it thinned them', () => {
    expect(cumulativeFlowSampledNote(flow({ sampled: true, days_total: 366 }))).toBe(
      'Showing 2 of 366 days, the first and last always included.',
    )
    expect(cumulativeFlowSampledNote(flow())).toBeNull()
    expect(cumulativeFlowSampledNote(flow({ sampled: true }))).toBeNull()
    expect(cumulativeFlowSampledNote(flow({ sampled: false, days_total: 366 }))).toBeNull()
  })

  it('shows the note on the panel', () => {
    render(<CumulativeFlowPanel data={flow({ sampled: true, days_total: 366 })} onSelectDay={vi.fn()} view="chart" onViewChange={vi.fn()} />)
    expect(screen.getByText(/Showing 2 of 366 days/)).toBeInTheDocument()
  })

  it('shows no note on an untouched response', () => {
    render(<CumulativeFlowPanel data={flow()} onSelectDay={vi.fn()} view="chart" onViewChange={vi.fn()} />)
    expect(screen.queryByText(/days, the first and last/)).toBeNull()
  })
})
