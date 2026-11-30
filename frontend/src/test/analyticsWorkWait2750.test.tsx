import { describe, expect, it } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'

import FlowRow from '../components/Board/flowMetrics/FlowRow'
import TimeBar from '../components/Board/flowMetrics/TimeBar'
import HeadlineTiles from '../components/Board/flowMetrics/HeadlineTiles'
import DwellTable from '../components/Board/flowMetrics/DwellTable'
import { bottleneckSentence, handoffSentence } from '../components/Board/flowMetrics/flowFormat'
import { buildFlowRow, shareSplitOf } from '../components/Board/flowMetrics/flowRowData'
import { buildCsv, splitColumns, splitOfCell } from '../components/Board/flowMetrics/heatmap'
import type { AnalyticsData, SwimlaneStat } from '../components/Board/flowMetrics/heatmap'
import type { FlowCumulativeFlow, FlowCycleTime, FlowDwell, FlowDwellColumn, FlowDwellSubColumn } from '../types'

const p = (p50: number | null) => ({ p50, p85: null, p95: null })
const sub = (name: string, over: Partial<FlowDwellSubColumn> = {}): FlowDwellSubColumn => ({
  sub_column_uid: name.toLowerCase(), name, is_wait: false, current_count: 0, start_count: 0, end_count: 0,
  sample_size: 0, percentiles: p(null), blocked_days: 0, ...over,
})
const build: FlowDwellColumn = {
  column_uid: 'build', column_name: 'Build', sample_size: 9, percentiles: p(6.2),
  work_percentiles: p(3.6), wait_percentiles: p(2.6),
  wait_share: 0.42, work_part_days: 3.6, wait_part_days: 2.6, split_sample_size: 9,
  sub_columns: [
    sub('Doing', { current_count: 3 }),
    sub('Review', { current_count: 3 }),
    sub('Ready for QA', { is_wait: true, current_count: 5 }),
  ],
}
const plain: FlowDwellColumn = {
  column_uid: 'todo', column_name: 'Up next', sample_size: 3, percentiles: p(1), work_percentiles: null, wait_percentiles: null,
  wait_share: null, work_part_days: null, wait_part_days: null, split_sample_size: null,
}
const dwell: FlowDwell = { definition: '', sample_size: 12, excluded_incomplete_history: 0, columns: [plain, build] }
const cumulative = {
  definition: '', days: [{ date: '2026-11-01', counts: {} }], bottleneck_column_uid: 'build', completed_per_week: 2,
  columns: [
    { column_uid: 'todo', column_name: 'Up next', is_done: false, entered_per_week: 3, left_per_week: 3, start_count: 2, end_count: 2 },
    { column_uid: 'build', column_name: 'Build', is_done: false, entered_per_week: 9, left_per_week: 7.8, start_count: 8, end_count: 11 },
  ],
} as unknown as FlowCumulativeFlow
const wipAge = {
  columns: [{ column_uid: 'todo', column_name: 'Up next', wip_count: 2 }, { column_uid: 'build', column_name: 'Build', wip_count: 11 }],
  samples: [], cycle_time_percentiles: p(null), cards: [],
} as never
const cycle = (over: Partial<FlowCycleTime> = {}): FlowCycleTime => ({
  definition: '', sample_size: 20, excluded_incomplete_history: 0, percentiles: { p50: 9, p85: 14, p95: 20 },
  samples: [], cards: [], ...over,
})

describe('work and wait of split columns (#2750)', () => {
  it('reads the share split only when the server sent both parts', () => {
    expect(shareSplitOf(build)).toEqual({ split: { work: 3.6, wait: 2.6 } })
    expect(shareSplitOf(plain)).toEqual({})
    expect(shareSplitOf({ work_part_days: 3, wait_part_days: null })).toEqual({})
    expect(shareSplitOf(undefined)).toEqual({})
    const row = buildFlowRow(cumulative, dwell, wipAge, [])
    expect(row[0].split).toBeUndefined()
    expect(row[1].split).toEqual({ work: 3.6, wait: 2.6 })
  })

  it('says "median time" in the box and adds the work and wait parts for a split column only', () => {
    const row = buildFlowRow(cumulative, dwell, wipAge, [])
    render(<FlowRow columns={row} cumulative={cumulative} throughput={undefined} days={30} onOpenColumn={() => {}} />)
    expect(screen.getByText('6.2d median time')).toBeInTheDocument()
    expect(screen.queryByText(/median wait/)).toBeNull()
    const splits = screen.getAllByTestId('flow-split')
    expect(splits).toHaveLength(1)
    expect(splits[0]).toHaveTextContent('of which work 3.6d · wait 2.6d')
  })

  it('draws the wait part dotted on the time bar, with a legend entry and a "What is wait?" disclosure', () => {
    const row = buildFlowRow(cumulative, dwell, wipAge, [])
    render(<TimeBar columns={row} />)
    const waits = screen.getAllByTestId('time-segment-wait')
    expect(waits).toHaveLength(1)
    expect(waits[0].style.width).toBe(`${(2.6 / 6.2) * 100}%`)
    expect(waits[0].style.backgroundImage).toContain('radial-gradient')
    expect(screen.getByRole('img').getAttribute('aria-label')).toContain('Build 6.2d, of which work 3.6d · wait 2.6d')
    expect(screen.getByTestId('time-legend-wait')).toHaveTextContent('Dotted: wait')
    const toggle = screen.getByRole('button', { name: 'What is wait?' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByTestId('what-is-wait-text')).toBeNull()
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByTestId('what-is-wait-text')).toHaveTextContent('last sub-column')
    expect(within(screen.getByTestId('what-is-wait-text')).getByRole('link')).toHaveAttribute('href', expect.stringContaining('#work-and-wait'))
  })

  it('keeps the bottleneck hatch visible under warning dots, and keys the legend in that fill', () => {
    const row = buildFlowRow(cumulative, dwell, wipAge, [])
    expect(row[1].bottleneck).toBe(true)
    render(<TimeBar columns={row} />)
    const wait = screen.getByTestId('time-segment-wait')
    expect(wait.className).not.toContain('bg-surface')
    expect(wait.style.backgroundImage).toContain('radial-gradient')
    const segment = wait.parentElement as HTMLElement
    expect(segment.dataset.bottleneck).toBe('true')
    expect(segment.style.backgroundImage).toContain('repeating-linear-gradient')
    const swatch = screen.getByTestId('time-legend-wait').querySelector('span') as HTMLElement
    expect(swatch.style.backgroundImage).toContain('radial-gradient')
    expect(swatch.style.backgroundImage).toContain('repeating-linear-gradient')
    expect(swatch.className).not.toContain('border')
  })

  it('draws a plain split column on a surface underlay', () => {
    const notBottleneck = { ...cumulative, bottleneck_column_uid: null } as FlowCumulativeFlow
    render(<TimeBar columns={buildFlowRow(notBottleneck, dwell, wipAge, [])} />)
    expect(screen.getByTestId('time-segment-wait').className).toContain('bg-surface')
    const swatch = screen.getByTestId('time-legend-wait').querySelector('span') as HTMLElement
    expect(swatch.style.backgroundImage).not.toContain('repeating-linear-gradient')
  })

  it('keys no dots when no split column has wait, but still explains wait', () => {
    const noWait: FlowDwell = { ...dwell, columns: [plain, { ...build, work_part_days: 6.2, wait_part_days: 0 }] }
    render(<TimeBar columns={buildFlowRow(cumulative, noWait, wipAge, [])} />)
    expect(screen.queryByTestId('time-segment-wait')).toBeNull()
    expect(screen.queryByTestId('time-legend-wait')).toBeNull()
    const toggle = screen.getByRole('button', { name: 'What is wait?' })
    expect(toggle).not.toHaveAttribute('aria-controls')
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-controls', screen.getByTestId('what-is-wait-text').id)
  })

  it('reads as before on a board with no split column', () => {
    const unsplit: FlowDwell = { ...dwell, columns: [plain, { ...build, sub_columns: undefined, work_part_days: null, wait_part_days: null }] }
    render(<TimeBar columns={buildFlowRow(cumulative, unsplit, wipAge, [])} />)
    expect(screen.queryByTestId('time-segment-wait')).toBeNull()
    expect(screen.queryByTestId('time-legend-wait')).toBeNull()
    expect(screen.queryByRole('button', { name: 'What is wait?' })).toBeNull()
  })

  it('says how much of a typical cycle is waiting on the cycle time tile, only when sent', () => {
    const { rerender } = render(<HeadlineTiles cycle={cycle({ wait_share: 0.34, wait_part_days: 3.1 })} throughput={undefined} wipAge={undefined} blocked={undefined} columns={[]} filtered={false} />)
    expect(screen.getByTestId('cycle-waiting')).toHaveTextContent("Of a typical card's time, 3.1d is waiting.")
    rerender(<HeadlineTiles cycle={cycle({ wait_share: null, wait_part_days: null })} throughput={undefined} wipAge={undefined} blocked={undefined} columns={[]} filtered={false} />)
    expect(screen.queryByTestId('cycle-waiting')).toBeNull()
    rerender(<HeadlineTiles cycle={cycle()} throughput={undefined} wipAge={undefined} blocked={undefined} columns={[]} filtered={false} />)
    expect(screen.queryByTestId('cycle-waiting')).toBeNull()
  })

  it('names the handoff in the bottleneck sentence', () => {
    expect(handoffSentence(build, 7.8)).toBe('5 of the 11 are waiting in Ready for QA, which takes 7.8 cards a week, so the queue is at the handoff.')
    expect(handoffSentence(build, null)).toBe('5 of the 11 are waiting in Ready for QA, so the queue is at the handoff.')
    const notAtHandoff = { sub_columns: [sub('Doing', { current_count: 6 }), sub('Ready', { is_wait: true, current_count: 1 })] }
    expect(handoffSentence(notAtHandoff, 1)).toBe('1 of the 7 is waiting in Ready, which takes 1 card a week.')
    expect(handoffSentence({ sub_columns: [sub('Doing', { current_count: 2 }), sub('Ready', { is_wait: true })] }, 1)).toBeNull()
    expect(handoffSentence(plain, 1)).toBeNull()
    expect(handoffSentence(undefined, 1)).toBeNull()
    const sentence = bottleneckSentence('build', { cumulative, dwell, cycle: cycle(), columns: [] })
    expect(sentence).toMatch(/^Cards spend 6\.2 days here/)
    expect(sentence).toMatch(/so the queue is at the handoff\.$/)
    expect(bottleneckSentence('todo', { cumulative, dwell, cycle: cycle(), columns: [] })).not.toMatch(/waiting in/)
  })
})

const lane = (over: Partial<SwimlaneStat> = {}): SwimlaneStat => ({
  id: 1, name: 'Lane', avg_days_per_column: { 'Up next': 1, Build: 6 }, is_outlier: {},
  age_avg_days_per_column: { 'Up next': 1, Build: 6 }, throughput_avg_days_per_column: { 'Up next': 1, Build: 6 },
  deal_velocity_days: 7, stalled_cards: [], ...over,
} as SwimlaneStat)
const heat = (swimlanes: SwimlaneStat[]): AnalyticsData => ({
  days: 30, columns: ['Up next', 'Build', 'Done'], done_columns: ['Done'], swimlanes,
  staleness_threshold_days: 10, stale_warning_pct: 50,
} as unknown as AnalyticsData)

describe('heatmap work and wait (#2750)', () => {
  const split = lane({
    throughput_wait_avg_days_per_column: { Build: 2 }, throughput_work_avg_days_per_column: { Build: 3.5 },
    age_wait_avg_days_per_column: { Build: null }, age_work_avg_days_per_column: { Build: null },
  })

  it('shows work and wait under a split cell, and nothing under a plain one', () => {
    render(<DwellTable data={heat([split])} mode="throughput" days={30} />)
    const cells = screen.getAllByTestId('dwell-split')
    expect(cells).toHaveLength(1)
    expect(cells[0]).toHaveTextContent('work 3.5d · wait 2d')
    expect(splitOfCell(split, 'Build', 'age')).toBeNull()
    expect(splitOfCell(split, 'Up next', 'throughput')).toBeNull()
  })

  it('appends work and wait columns after every existing column in the CSV', () => {
    const csv = buildCsv(heat([split]), 'throughput')
    expect(csv.split('\n')[0]).toBe(
      'Swimlane,"In period (last 30d) (Up next, days)","In period (last 30d) (Build, days)",Velocity (days),Stalled cards,'
      + '"In period (last 30d) (Build, work days)","In period (last 30d) (Build, wait days)"',
    )
    expect(csv.split('\n')[1]).toBe('Lane,1,6,7,0,3.5,2')
    expect(splitColumns(heat([split]), 'age')).toEqual(['Build'])
  })

  it('leaves the CSV of a board with no split column as it was', () => {
    const csv = buildCsv(heat([lane()]), 'throughput')
    expect(csv.split('\n')[0]).toBe('Swimlane,"In period (last 30d) (Up next, days)","In period (last 30d) (Build, days)",Velocity (days),Stalled cards')
    expect(csv.split('\n')[1]).toBe('Lane,1,6,7,0')
  })
})
