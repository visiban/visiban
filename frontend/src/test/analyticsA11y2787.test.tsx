import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import AnalyticsView from '../components/Board/AnalyticsView'
import DwellTable, { ViewModeToggle } from '../components/Board/flowMetrics/DwellTable'
import type { AnalyticsData } from '../components/Board/flowMetrics/heatmap'
import WipAgeChart from '../components/Board/flowMetrics/WipAgeChart'
import type { FlowWipAge } from '../types'

vi.mock('../api/boards', () => ({ getBoardAnalytics: vi.fn() }))
vi.mock('../api/flowMetrics', async () => ({
  ...(await import('./flowMetricsStubs')).flowMetricsStub(),
  getFlowSwimlanes: vi.fn(),
}))

const age = (columns: string[], samples: [string, number, number][]): FlowWipAge => ({
  definition: 'd', sample_size: samples.length, excluded_incomplete_history: 0,
  cycle_time_percentiles: { p50: null, p85: null, p95: null },
  columns: columns.map((name, i) => ({ column_uid: `c${i}`, column_name: name, wip_count: 0 })),
  samples: samples.map(([uid, column, days]) => ({ card_uid: uid, column_uid: `c${column}`, value_days: days, is_blocked: false })),
  cards: [],
}) as unknown as FlowWipAge

describe('WIP age dots are one tab stop (#2787)', () => {
  const data = age(['Doing', 'Review'], [['young', 0, 1], ['old', 0, 9], ['review', 1, 4]])
  const draw = (value = data, onSelect = vi.fn()) =>
    render(<><span id="l">WIP</span><WipAgeChart data={value} cards={new Map()} labelledBy="l" onSelect={onSelect} /></>)
  const dot = (uid: string) => screen.getByRole('button', { name: (name) => name.startsWith(`${uid},`) })
  const stops = () => screen.getAllByRole('button').filter((el) => el.getAttribute('tabindex') === '0')

  it('arrow keys, Home and End walk the dots by column, oldest first, and Enter opens one', () => {
    const onSelect = vi.fn()
    draw(data, onSelect)
    expect(screen.getByRole('group', { name: /arrow keys/ })).toBeInTheDocument()
    expect(stops()).toEqual([dot('old')])
    // A focus ring of its own size, apart from the past-P85 ring.
    expect(dot('old').querySelector('[data-focus-ring]')).toHaveAttribute('r', '11')
    dot('old').focus()
    const press = (key: string) => fireEvent.keyDown(document.activeElement as Element, { key })
    press('ArrowRight'); expect(dot('young')).toHaveFocus()
    press('ArrowDown'); expect(dot('review')).toHaveFocus()
    expect(stops()).toEqual([dot('review')])
    press('ArrowRight'); expect(dot('review')).toHaveFocus() // no wrap
    press('Home'); expect(dot('old')).toHaveFocus()
    press('ArrowLeft'); expect(dot('old')).toHaveFocus()
    press('End'); expect(dot('review')).toHaveFocus()
    press('ArrowUp'); expect(dot('young')).toHaveFocus()
    // A modified arrow belongs to the browser.
    fireEvent.keyDown(dot('young'), { key: 'ArrowRight', altKey: true }); expect(dot('young')).toHaveFocus()
    press('Enter')
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ card_uid: 'young' }))
  })

  it('falls back to the first dot when a refetch drops the remembered one', () => {
    const view = draw()
    dot('review').focus()
    view.rerender(<><span id="l">WIP</span><WipAgeChart data={age(['Doing'], [['young', 0, 1], ['old', 0, 9]])} cards={new Map()} labelledBy="l" onSelect={vi.fn()} /></>)
    expect(stops()).toEqual([dot('old')])
  })

  it('labels every nth column when they would overlap, and keeps two equal truncated labels apart', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const two = draw(age(['Waiting for review A', 'Waiting for review B'], []))
    const ticks = () => Array.from(document.querySelectorAll('svg[role="img"] > text')).map((t) => t.textContent)
    expect(ticks().filter((t) => t === 'Waiting for…')).toHaveLength(2)
    expect(errors.mock.calls.flat().join(' ')).not.toMatch(/same key/)
    two.unmount()
    draw(age(Array.from({ length: 20 }, (_, i) => `Col ${i}`), []))
    const named = ticks().filter((t) => t?.startsWith('Col '))
    expect(named.length).toBeGreaterThan(0)
    expect(named.length).toBeLessThan(10)
    expect(named[0]).toBe('Col 0')
    errors.mockRestore()
  })
})

describe('heatmap sample counts are visible text (#2787)', () => {
  const data = {
    days: 30, columns: ['Doing'], done_columns: [], board_medians: {},
    stalled_threshold_days: 7, staleness_threshold_days: 7, stale_warning_pct: 50,
    swimlanes: [1, 3].map((count) => ({
      id: count, name: `Lane ${count}`, age_avg_days_per_column: { Doing: 2 }, throughput_avg_days_per_column: { Doing: 2 },
      throughput_card_count_per_column: { Doing: count }, deal_velocity_days: null, stalled_cards: [],
    })),
  } as unknown as AnalyticsData

  it('states them in the In period mode, where an average has a sample', () => {
    const view = render(<DwellTable data={data} mode="throughput" days={30} />)
    expect(screen.getByText('1 stay')).toBeVisible()
    expect(screen.getByText('3 stays')).toBeVisible()
    view.rerender(<DwellTable data={data} mode="age" days={30} />)
    expect(screen.queryByText(/stays?$/)).toBeNull()
  })

  it('the mode buttons never submit a surrounding form', () => {
    render(<ViewModeToggle mode="age" onChange={vi.fn()} />)
    for (const button of screen.getAllByRole('button')) expect(button).toHaveAttribute('type', 'button')
  })
})

describe('view links have real addresses (#2787)', () => {
  it('names the view in a_tab, beside view=analytics, and a plain click still stays in place', async () => {
    render(<AnalyticsView boardId={9} currentUserRole="member" />)
    const swimlanes = screen.getByRole('link', { name: 'Swimlanes' })
    expect(swimlanes).toHaveAttribute('href', '?view=analytics&a_tab=swimlanes')
    expect(screen.getByRole('link', { name: 'Overview' })).toHaveAttribute('href', '?view=analytics')
    await userEvent.click(swimlanes)
    expect(swimlanes).toHaveAttribute('aria-current', 'page')
    // The default is never written, so Overview's address drops a_tab.
    expect(screen.getByRole('link', { name: 'Overview' })).toHaveAttribute('href', '?view=analytics')
  })
})
