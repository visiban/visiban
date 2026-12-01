import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import DwellTable from '../components/Board/flowMetrics/DwellTable'
import type { AnalyticsData } from '../components/Board/flowMetrics/heatmap'

const base: AnalyticsData = {
  days: 30, columns: ['Doing'], swimlanes: [], stalled_threshold_days: 7, staleness_threshold_days: 7, stale_warning_pct: 70,
} as unknown as AnalyticsData

describe('the heatmap Age mode names the cards it left out (#2834)', () => {
  it('shows the count in Age mode only, and nothing at 0 or from an older server', () => {
    const { rerender } = render(<DwellTable data={{ ...base, age_excluded_incomplete_history: 2 }} mode="age" days={30} />)
    expect(screen.getByTestId('dwell-age-excluded')).toHaveTextContent('2 cards left out for missing or broken history.')
    rerender(<DwellTable data={{ ...base, age_excluded_incomplete_history: 2 }} mode="throughput" days={30} />)
    expect(screen.queryByTestId('dwell-age-excluded')).toBeNull()
    rerender(<DwellTable data={{ ...base, age_excluded_incomplete_history: 0 }} mode="age" days={30} />)
    expect(screen.queryByTestId('dwell-age-excluded')).toBeNull()
    rerender(<DwellTable data={base} mode="age" days={30} />)
    expect(screen.queryByTestId('dwell-age-excluded')).toBeNull()
  })
})

describe('one label per metric (#2545)', () => {
  it('heads the deal_velocity_days column "Days first to last move", while the CSV header stays "Velocity (days)"', () => {
    render(<DwellTable data={base} mode="age" days={30} />)
    expect(screen.getByRole('columnheader', { name: 'Days first to last move' })).toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: 'Velocity' })).toBeNull()
  })
})
