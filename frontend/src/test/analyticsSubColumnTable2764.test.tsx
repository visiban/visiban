import { describe, expect, it } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import DwellTable from '../components/Board/flowMetrics/DwellTable'
import { buildCsv, subColumnsOf, subMedianOfCell, type AnalyticsData, type SwimlaneStat } from '../components/Board/flowMetrics/heatmap'

const lane: SwimlaneStat = {
  id: 1, name: 'Lane', avg_days_per_column: { 'Up next': 1, Build: 6 }, is_outlier: {},
  age_avg_days_per_column: { 'Up next': 1, Build: 6 }, throughput_avg_days_per_column: { 'Up next': 1, Build: 6 },
  throughput_card_count_per_column: { 'Up next': 2, Build: 7 },
  throughput_work_avg_days_per_column: { Build: 3.5 }, throughput_wait_avg_days_per_column: { Build: 2 },
  throughput_sub_column_medians: { Build: { a: { median_days: 3.2, sample_size: 7 }, b: { median_days: null, sample_size: 1 } } },
  age_sub_column_medians: { Build: { a: { median_days: null, sample_size: 3 } } },
  deal_velocity_days: 7, stalled_cards: [],
}
const data: AnalyticsData = {
  days: 30, columns: ['Up next', 'Build', 'Done'], done_columns: ['Done'], swimlanes: [lane],
  sub_columns: { Build: [{ sub_column_uid: 'a', name: 'Doing', is_wait: false }, { sub_column_uid: 'b', name: 'Ready, QA', is_wait: true }] },
  stalled_threshold_days: 10, staleness_threshold_days: 10, stale_warning_pct: 50,
}
const ungated: AnalyticsData = { ...data, sub_columns: {} }

describe('expanded heatmap table sub-columns (#2764)', () => {
  it('opens a split column into its sub-columns and closes it again', () => {
    render(<DwellTable data={data} mode="throughput" days={30} />)
    expect(screen.queryByTestId('dwell-sub-cell')).toBeNull()
    expect(screen.getByTestId('dwell-split')).toBeInTheDocument()
    const toggle = screen.getByRole('button', { name: 'Build' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('columnheader', { name: 'Doing' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: /Ready, QA.*Wait/ })).toBeInTheDocument()
    // The sub-column name wraps rather than clips: nothing else here shows it in full (#2747).
    expect(screen.getByText('Doing')).toHaveClass('break-words', 'max-w-[12rem]')
    expect(screen.getByText('Doing')).not.toHaveClass('truncate')
    // An open column heads its group over the average and its sub-columns.
    const group = toggle.closest('th')
    expect(group).toHaveAttribute('scope', 'colgroup')
    expect(group).toHaveAttribute('colspan', '3')
    // scope="colgroup" needs a real column group: Swimlane, Up next, Build (3), Days first to last move.
    const spans = () => [...group!.closest('table')!.querySelectorAll(':scope > colgroup')].map(g => g.getAttribute('span') ?? '1')
    expect(spans()).toEqual(['1', '1', '3', '1'])
    expect(screen.getByRole('columnheader', { name: 'Average' })).toBeInTheDocument()
    const cells = screen.getAllByTestId('dwell-sub-cell')
    expect(cells.map(c => c.textContent)).toEqual(['3.2d7 stays', '—1 stay'])
    // The work and wait line is the collapsed form (#2750).
    expect(screen.queryByTestId('dwell-split')).toBeNull()
    expect(screen.getByTestId('dwell-sub-note')).toHaveTextContent('need not add up')
    fireEvent.click(toggle)
    expect(screen.queryByTestId('dwell-sub-cell')).toBeNull()
    expect(screen.queryByTestId('dwell-sub-note')).toBeNull()
    expect(spans()).toEqual(['1', '1', '1', '1'])
  })

  it('counts cards in Current mode and shows a bare dash for a sub-column with no sample', () => {
    render(<DwellTable data={data} mode="age" days={30} />)
    fireEvent.click(screen.getByRole('button', { name: 'Build' }))
    expect(screen.getAllByTestId('dwell-sub-cell').map(c => c.textContent)).toEqual(['—3 cards', '—'])
    expect(screen.getByTestId('dwell-sub-note')).toHaveTextContent('not the cards in it now')
  })

  it('gives a plain board, and an older server, no toggle', () => {
    for (const plain of [ungated, { ...data, sub_columns: undefined }]) {
      const view = render(<DwellTable data={plain} mode="throughput" days={30} />)
      expect(screen.queryByRole('button', { name: 'Build' })).toBeNull()
      view.unmount()
    }
  })

  it('does not read a column named like an Object property as a split column', () => {
    expect(subColumnsOf(data, 'constructor')).toEqual([])
    expect(subMedianOfCell(lane, 'constructor', 'a', 'throughput')).toBeNull()
  })

  it('appends one CSV column per sub-column after the work and wait columns', () => {
    const [header, row] = buildCsv(data, 'throughput').split('\n')
    expect(header).toBe(
      'Swimlane,"In period (last 30d) (Up next, days)","In period (last 30d) (Build, days)",Velocity (days),Stalled cards,'
      + '"In period (last 30d) (Build, work days)","In period (last 30d) (Build, wait days)",'
      + '"In period (last 30d) (Build, Doing, median days)","In period (last 30d) (Build, Ready, QA, median days)"',
    )
    expect(row).toBe('Lane,1,6,7,0,3.5,2,3.2,')
    expect(buildCsv(data, 'age').split('\n')[0]).toContain('"Current (Build, Doing, median days)"')
  })

  it('leaves the CSV of a board with no split column as it was', () => {
    const header = buildCsv({ ...ungated, swimlanes: [{ ...lane, throughput_wait_avg_days_per_column: {} }] }, 'throughput').split('\n')[0]
    expect(header).toBe('Swimlane,"In period (last 30d) (Up next, days)","In period (last 30d) (Build, days)",Velocity (days),Stalled cards')
  })
})
