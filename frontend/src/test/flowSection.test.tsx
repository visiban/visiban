import { describe, expect, it, vi } from 'vitest'
import { HATCH_CSS } from '../components/Board/flowMetrics/hatch'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import FlowSection from '../components/Board/flowMetrics/FlowSection'
import FlowDrillDrawer from '../components/Board/flowMetrics/FlowDrillDrawer'
import FlowRow, { MAX_SQUARES, squareCounts } from '../components/Board/flowMetrics/FlowRow'
import type { DrillSelection } from '../components/Board/flowMetrics/FlowDrillDrawer'
import { buildColumnSelection } from '../components/Board/flowMetrics/columnDrill'
import { buildFlowRow, columnAlpha, doneRate, wipCount } from '../components/Board/flowMetrics/flowRowData'
import type { AnalyticsData } from '../components/Board/flowMetrics/heatmap'
import type { ChartPanelView } from '../components/Common/Chart'
import type { FlowCard, FlowCumulativeFlow, FlowDwell, FlowThroughput, FlowWipAge } from '../types'

vi.mock('../api/cards', () => ({ getCardTimeline: vi.fn(() => Promise.resolve({ count: 0, next: null, previous: null, results: [] })) }))

const cards: FlowCard[] = Array.from({ length: 8 }, (_, i) => ({
  uid: `card-${i}`.padEnd(16, 'x'), id: i + 1, title: `Card ${i}`, archived: false, assignee: null,
  swimlane: { id: 10 + (i % 2), name: `Lane ${i % 2}` },
}))
const col = (uid: string | null, name: string | null, over: Partial<FlowCumulativeFlow['columns'][number]> = {}) => ({
  column_uid: uid, column_name: name, is_done: false, start_count: 1, end_count: 1, entered: 0, left: 0, entered_per_week: 5, left_per_week: 5, ...over,
})
const cumulative: FlowCumulativeFlow = {
  definition: 'd',
  columns: [
    col('ready', 'Ready'),
    col('review', 'Review', { start_count: 1, end_count: 8, entered_per_week: 8.4, left_per_week: 2 }),
    col('done', 'Done', { is_done: true, entered_per_week: 7.8 }),
  ],
  days: [{ date: '2026-08-16', counts: {} }, { date: '2026-08-17', counts: {} }],
  bottleneck_column_uid: 'review',
}
const sample = (i: number, column: string, days: number) => ({
  card_uid: cards[i].uid, column_uid: column, value_days: days, start: '2026-08-01T00:00:00Z', is_blocked: i === 1, blocked_days: 0,
  dwell_by_column: [{ column_uid: 'ready', value_days: 1 }, { column_uid: column, value_days: days - 1 }],
})
// Review holds nine cards (#2287): seven with an age, one that has not
// started and one with incomplete history, which have no sample.
const wipAge: FlowWipAge = {
  definition: 'd', sample_size: 8, excluded_incomplete_history: 1,
  cycle_time_percentiles: { p50: 3, p85: 10, p95: null },
  columns: [{ column_uid: 'ready', column_name: 'Ready', wip_count: 1 }, { column_uid: 'review', column_name: 'Review', wip_count: 9 }],
  samples: [sample(0, 'ready', 2), ...[1, 2, 3, 4, 5, 6, 7].map((i) => sample(i, 'review', 20 - i))],
  cards,
}
const dwell: FlowDwell = {
  definition: 'd', sample_size: 9, excluded_incomplete_history: 0,
  columns: [
    { column_uid: 'ready', column_name: 'Ready', sample_size: 9, percentiles: { p50: 1.4, p85: null, p95: null } },
    { column_uid: 'review', column_name: 'Review', sample_size: 9, percentiles: { p50: 6.2, p85: null, p95: null } },
  ],
}
// 102 in the whole weeks, 110 in the 30 days the Done box names (#2288).
const throughput: FlowThroughput = { definition: 'd', period: 'week', total: 102, completed_in_range: 110, median: 7, samples: [], cards: [] }
const columns = [{ uid: 'ready', wip_limit: 5 }, { uid: 'review', wip_limit: 5 }]

const analytics: AnalyticsData = {
  days: 30, columns: ['Ready', 'Review', 'Done'], done_columns: ['Done'],
  stalled_threshold_days: 7, staleness_threshold_days: 10, stale_warning_pct: 50,
  swimlanes: [{
    id: 1, name: 'Platform', avg_days_per_column: {}, is_outlier: {},
    age_avg_days_per_column: { Ready: 1.5, Review: 12 },
    throughput_avg_days_per_column: { Ready: 2, Review: 4 },
    throughput_card_count_per_column: { Ready: 3, Review: 4 },
    deal_velocity_days: 9, stalled_cards: [],
  }],
}

function Harness({ onOpenColumn = () => {}, data = analytics, filtered = false, cols = columns, cum = cumulative, age = wipAge }: {
  onOpenColumn?: (uid: string) => void; data?: AnalyticsData | null; filtered?: boolean
  cols?: { uid: string; wip_limit: number | null }[]; cum?: FlowCumulativeFlow; age?: FlowWipAge
}) {
  const [view, setView] = useState<ChartPanelView>('chart')
  const [mode, setMode] = useState<'age' | 'throughput'>('age')
  return (
    <FlowSection
      analytics={{ data }} cumulative={cum} dwell={dwell} wipAge={age} throughput={throughput}
      columns={cols} filtered={filtered} mode={mode} onModeChange={setMode} view={view} onViewChange={setView}
      filters={{ days: 30, swimlaneId: null, labelId: null }} settled onOpenColumn={onOpenColumn}
    />
  )
}

describe('the flow row and time bar (#2262)', () => {
  it('draws one box per in-progress column with hollow squares over the limit', () => {
    render(<Harness />)
    const boxes = screen.getAllByTestId('flow-column-box')
    expect(boxes).toHaveLength(2)
    const review = boxes[1]
    expect(review).toHaveTextContent('Review')
    expect(review).toHaveTextContent('9 of 5, 4 over limit')
    expect(review).toHaveTextContent('6.2d median time')
    expect(review).toHaveTextContent('Queue +7 since Aug 16')
    expect(review.className).toContain('border-warning')
    // Hover adds a ring, never a fill: a fill drops fg-tertiary and danger text under 4.5:1 (#2311).
    expect(review.className).toContain('hover:ring-warning')
    expect(review.className).not.toContain('hover:bg-surface-hover')
    expect(boxes[0].className).toContain('border-line-strong')
    expect(boxes[0].className).toContain('hover:border-line-emphasis')
    expect(boxes[0].className).not.toContain('hover:bg-surface-hover')
    // Bottleneck queue growth keeps its orange; the over-limit text is danger.
    expect(within(review).getByText('Queue +7 since Aug 16').className).toContain('text-warning')
    expect(within(review).getByText(', 4 over limit').className).toContain('text-danger')
    const squares = within(review).getAllByTestId('flow-square')
    expect(squares).toHaveLength(5)
    squares.forEach((s) => expect((s as HTMLElement).style.backgroundImage).toBe(HATCH_CSS))
    // The 20% ground is translucent, so the opaque surface base must sit under it.
    expect(squares[0].className).toContain('bg-surface')
    expect(squares[0].className).not.toContain('bg-warning')
    expect((within(boxes[0]).getAllByTestId('flow-square')[0] as HTMLElement).style.backgroundImage).not.toContain('repeating-linear-gradient')
    expect(within(review).getAllByTestId('flow-square-over')).toHaveLength(4)
    expect(boxes[0]).toHaveTextContent('Queue steady')
    expect(screen.getByText(/Hollow squares are over the limit/)).toBeInTheDocument()
    expect(screen.getByTestId('flow-done-box')).toHaveTextContent('110in 30 days')
    // No completed_per_week in this fixture: an older server's summed fallback (#2307).
    expect(screen.getByText('7.8 avg / wk')).toBeInTheDocument()
  })

  it('shows the range count in the Done box, and the whole-week total from an older server (#2288)', () => {
    const row = buildFlowRow(cumulative, dwell, wipAge, columns)
    const { total, median, samples, definition, period, cards: directory } = throughput
    const { unmount } = render(<FlowRow columns={row} cumulative={cumulative} throughput={throughput} days={30} onOpenColumn={() => {}} />)
    expect(screen.getByTestId('flow-done-box')).toHaveTextContent('110in 30 days')
    unmount()
    render(<FlowRow columns={row} cumulative={cumulative} throughput={{ definition, period, total, median, samples, cards: directory }} days={30} onOpenColumn={() => {}} />)
    expect(screen.getByTestId('flow-done-box')).toHaveTextContent('102in 30 days')
  })

  it('hatches the bottleneck segment and prints the total', () => {
    render(<Harness />)
    const segments = screen.getAllByTestId('time-segment')
    expect(segments.map((s) => s.getAttribute('data-bottleneck'))).toEqual(['false', 'true'])
    expect(segments[1].style.backgroundImage).toBe(HATCH_CSS)
    expect(segments[1].className).toContain('bg-surface')
    expect(segments[1].className).not.toContain('bg-warning')
    expect(segments[0].style.backgroundImage).not.toContain('repeating-linear-gradient')
    expect(screen.getByTestId('time-total')).toHaveTextContent('7.6d')
    expect(screen.getByText('All cards')).toBeInTheDocument()
  })

  it('hatches the bottleneck legend swatch with the shared pattern', () => {
    render(<Harness />)
    const item = within(screen.getByRole('list', { name: 'Time bar legend' })).getByText(/bottleneck, hatched/)
    const swatch = item.closest('li')!.querySelector('span[aria-hidden="true"]') as HTMLElement
    expect(swatch.style.backgroundImage).toBe(HATCH_CSS)
  })

  it('colors the connector into Done after the bottleneck, and leaves connectors before it neutral', () => {
    render(<Harness />)
    const spans = screen.getAllByTestId('flow-connector').map((c) => c.querySelector('[aria-hidden="true"]')!.className)
    expect(spans[0]).toContain('bg-line-emphasis')
    expect(spans[1]).toContain('bg-line-emphasis')
    expect(spans[2]).toContain('bg-warning')
  })

  it('marks queue growth in a non-bottleneck column with a quiet, bold, aria-hidden triangle (#2311)', () => {
    const cum = { ...cumulative, columns: [col('ready', 'Ready', { start_count: 1, end_count: 4 }), cumulative.columns[1], cumulative.columns[2]] }
    render(<Harness cum={cum} />)
    const ready = screen.getAllByTestId('flow-column-box')[0]
    const note = within(ready).getByText(/Queue \+3 since/)
    expect(note.className).toContain('text-fg-secondary')
    expect(note.className).toContain('font-semibold')
    expect(note.className).not.toContain('text-warning')
    expect(note.querySelector('[aria-hidden="true"]')).toHaveTextContent('▲')
    expect(within(ready).getByText('Queue +3 since Aug 16', { exact: false })).toBeInTheDocument()
  })

  it('draws the Done box with the strong border', () => {
    render(<Harness />)
    expect(screen.getByTestId('flow-done-box').className).toContain('border-line-strong')
  })

  it('pins the column ramp: floor 0.55, one column 0.7, monotonic up to 1 (#2311)', () => {
    expect(columnAlpha(0, 1)).toBe(0.7)
    expect(columnAlpha(0, 5)).toBeCloseTo(0.55)
    expect(columnAlpha(4, 5)).toBeCloseTo(1)
    expect(columnAlpha(2, 5)).toBeCloseTo(0.775)
    for (let i = 1; i < 7; i++) expect(columnAlpha(i, 7)).toBeGreaterThan(columnAlpha(i - 1, 7))
  })

  it('keeps the last connector neutral when no bottleneck is named', () => {
    render(<Harness cum={{ ...cumulative, bottleneck_column_uid: null }} />)
    const spans = screen.getAllByTestId('flow-connector').map((c) => c.querySelector('[aria-hidden="true"]')!.className)
    expect(spans[2]).toContain('bg-line-emphasis')
  })

  it('makes the time bar scroller a keyboard-reachable region', () => {
    render(<Harness />)
    const region = screen.getByRole('region', { name: 'Where the time goes, scrolls sideways' })
    expect(region).toHaveAttribute('tabindex', '0')
    expect(region.className).toContain('focus:ring-2')
  })

  it('names each box with its count, median time and queue change', () => {
    render(<Harness />)
    const review = screen.getAllByTestId('flow-column-box')[1]
    // The box is named by its own text, so every figure on screen is in the name (WCAG 2.5.3, #2787).
    expect(review).not.toHaveAttribute('aria-label')
    for (const text of ['9 of 5, 4 over limit', '6.2d median time', 'Queue +7 since Aug 16', 'Show its cards']) {
      expect(review).toHaveTextContent(text)
    }
  })

  it('shows only the count, with no limit wording, while a filter is on', () => {
    render(<Harness filtered />)
    const review = screen.getAllByTestId('flow-column-box')[1]
    expect(review).toHaveTextContent('9 now')
    expect(review).not.toHaveTextContent('of 5')
    expect(review).not.toHaveTextContent('over limit')
    expect(within(review).queryAllByTestId('flow-square-over')).toHaveLength(0)
    expect(within(review).getAllByTestId('flow-square')).toHaveLength(9)
    expect(screen.queryByText(/Hollow squares/)).toBeNull()
  })

  it('treats a limit of 0 as no limit', () => {
    render(<Harness cols={[{ uid: 'ready', wip_limit: 0 }, { uid: 'review', wip_limit: 0 }]} />)
    const review = screen.getAllByTestId('flow-column-box')[1]
    expect(review).toHaveTextContent('9 now')
    expect(review).not.toHaveTextContent('over limit')
    expect(within(review).queryAllByTestId('flow-square-over')).toHaveLength(0)
    expect(buildColumnSelection('review', { cumulative, dwell, wipAge, columns: [{ uid: 'review', wip_limit: 0 }] }).limit).toBeNull()
  })

  it('opens the column from its box', async () => {
    const onOpen = vi.fn()
    render(<Harness onOpenColumn={onOpen} />)
    await userEvent.click(screen.getAllByTestId('flow-column-box')[1])
    expect(onOpen).toHaveBeenCalledWith('review')
  })

  it('caps the squares of a huge column and says how many more, keeping the exact count (#2287)', () => {
    const row = buildFlowRow(cumulative, dwell, wipAge, columns).map((c, i) => (i === 1 ? { ...c, count: 500, limit: 5 } : c))
    render(<FlowRow columns={row} cumulative={cumulative} throughput={throughput} days={30} onOpenColumn={() => {}} />)
    const review = screen.getAllByTestId('flow-column-box')[1]
    expect(within(review).getAllByTestId('flow-square')).toHaveLength(5)
    expect(within(review).getAllByTestId('flow-square-over')).toHaveLength(MAX_SQUARES - 5)
    expect(within(review).getByTestId('flow-squares-more')).toHaveTextContent(`+${500 - MAX_SQUARES} more`)
    expect(review).toHaveTextContent('500 of 5, 495 over limit')
  })

  it('keeps hollow squares inside the cap when a big limit is exceeded, and the note names them (#2287)', () => {
    const age60: FlowWipAge = { ...wipAge, columns: [wipAge.columns[0], { ...wipAge.columns[1], wip_count: 60 }] }
    render(<Harness age={age60} cols={[{ uid: 'ready', wip_limit: 5 }, { uid: 'review', wip_limit: 40 }]} />)
    const review = screen.getAllByTestId('flow-column-box')[1]
    expect(within(review).getAllByTestId('flow-square-over').length).toBeGreaterThan(0)
    expect(within(review).getAllByTestId('flow-square').length + within(review).getAllByTestId('flow-square-over').length).toBe(MAX_SQUARES)
    expect(screen.getByText(/Hollow squares are over the limit/)).toBeInTheDocument()
    expect(squareCounts({ count: 25, limit: 20 })).toMatchObject({ filled: 20, hollow: 5, hidden: 0 })
  })

  it('does not name hollow squares when none is drawn (#2287)', () => {
    render(<Harness cols={[{ uid: 'ready', wip_limit: 50 }, { uid: 'review', wip_limit: 50 }]} />)
    expect(screen.queryAllByTestId('flow-square-over')).toHaveLength(0)
    expect(screen.queryByText(/Hollow squares/)).toBeNull()
  })

  it('draws every square, with no overflow note, for a small count (#2287)', () => {
    const row = buildFlowRow(cumulative, dwell, wipAge, columns).map((c, i) => (i === 1 ? { ...c, count: MAX_SQUARES, limit: null } : c))
    render(<FlowRow columns={row} cumulative={cumulative} throughput={throughput} days={30} onOpenColumn={() => {}} />)
    const review = screen.getAllByTestId('flow-column-box')[1]
    expect(within(review).getAllByTestId('flow-square')).toHaveLength(MAX_SQUARES)
    expect(within(review).queryByTestId('flow-squares-more')).toBeNull()
  })

  it('counts unstarted cards over the limit, and falls back to the samples without wip_count (#2287)', () => {
    // A To Do of five cards that never moved: no samples, five cards against a limit of 3.
    const unstarted: FlowWipAge = {
      ...wipAge, sample_size: 0, samples: [], excluded_incomplete_history: 0,
      columns: [{ column_uid: 'ready', column_name: 'Ready', wip_count: 5 }, { column_uid: 'review', column_name: 'Review', wip_count: 0 }],
    }
    const row = buildFlowRow(cumulative, dwell, unstarted, [{ uid: 'ready', wip_limit: 3 }, { uid: 'review', wip_limit: 5 }])
    expect(row.map((c) => [c.uid, c.count, c.limit])).toEqual([['ready', 5, 3], ['review', 0, 5]])
    expect(wipCount(unstarted, 'missing')).toBe(0)
    const legacy: FlowWipAge = { ...wipAge, columns: wipAge.columns.map(({ column_uid, column_name }) => ({ column_uid, column_name })) }
    expect(wipCount(legacy, 'review')).toBe(7)
    expect(wipCount(undefined, 'review')).toBe(0)
  })

  it('handles withheld numbers', () => {
    const row = buildFlowRow({ ...cumulative, columns: [col('ready', 'Ready', { start_count: null, end_count: null, entered_per_week: null })] }, undefined, undefined, [])
    expect(row[0]).toMatchObject({ medianTime: null, queueDelta: null, enteredPerWeek: null, count: 0, limit: null })
  })
})

describe('the done-band rate counts first completions (#2307)', () => {
  // Done A then Done B: each done column saw the card enter, but it finished once.
  const twoDone: FlowCumulativeFlow = {
    ...cumulative,
    columns: [
      col('ready', 'Ready'),
      col('done-a', 'Done A', { is_done: true, entered_per_week: 3.5 }),
      col('done-b', 'Done B', { is_done: true, entered_per_week: 3.5 }),
    ],
  }

  it('uses the server rate, not the sum of the done columns', () => {
    expect(doneRate({ ...twoDone, completed: 4, completed_per_week: 3.5 })).toBe(3.5)
    expect(doneRate({ ...twoDone, completed: 0, completed_per_week: 0 })).toBe(0)
    expect(doneRate({ ...twoDone, completed: 0, completed_per_week: null })).toBeNull()
  })

  it('falls back to the summed entries for a server older than #2307', () => {
    expect(doneRate(twoDone)).toBe(7)
    expect(doneRate({ ...twoDone, columns: [col('ready', 'Ready')] })).toBeNull()
    expect(doneRate({ ...twoDone, columns: twoDone.columns.map((c) => ({ ...c, entered_per_week: null })) })).toBeNull()
  })

  it('shows the completion rate on the finished connector, labeled a mean', () => {
    const data = { ...twoDone, completed: 4, completed_per_week: 3.5 }
    const row = buildFlowRow(data, dwell, wipAge, columns)
    render(<FlowRow columns={row} cumulative={data} throughput={throughput} days={30} onOpenColumn={() => {}} />)
    const connectors = screen.getAllByTestId('flow-connector')
    expect(connectors.at(-1)).toHaveTextContent('3.5 avg / wk')
    expect(connectors.at(-1)).toHaveTextContent('finished')
    expect(screen.queryByText('7 avg / wk')).not.toBeInTheDocument()
  })
})

describe('the Table view is the heatmap table (#2262)', () => {
  it('shows today\'s numbers, renames the modes and marks the active one', async () => {
    render(<Harness />)
    const group = screen.getByRole('group', { name: 'How work flows view' })
    await userEvent.click(within(group).getByRole('button', { name: 'table' }))
    const table = screen.getByRole('table', { name: 'Dwell time heatmap' })
    expect(table).toHaveTextContent('1.5d')
    expect(table).toHaveTextContent('12d')
    expect(table).toHaveTextContent('9d')
    expect(screen.queryByRole('button', { name: 'Throughput' })).toBeNull()
    const current = screen.getByRole('button', { name: 'Current' })
    const period = screen.getByRole('button', { name: 'In period' })
    expect(current.querySelector('[data-testid="active-mark"]')).not.toBeNull()
    expect(period.querySelector('[aria-hidden="true"]')).toBeNull() // #2877: no empty slot when idle
    expect(period).toHaveClass('px-[1.25rem]')
    await userEvent.click(period)
    expect(period.querySelector('[data-testid="active-mark"]')).not.toBeNull()
    expect(period).toHaveClass('px-3')
    expect(current.querySelector('[aria-hidden="true"]')).toBeNull()
    expect(screen.getByRole('table', { name: 'Dwell time heatmap' })).toHaveTextContent('4d')
    expect(screen.getByText(/exited in the last 30 days/)).toBeInTheDocument()
  })

  it('keeps the one docs link on the panel heading in Table view (#2593)', async () => {
    render(<Harness />)
    await userEvent.click(within(screen.getByRole('group', { name: 'How work flows view' })).getByRole('button', { name: 'table' }))
    expect(screen.getAllByRole('link', { name: /^Learn more about how work flows/ })).toHaveLength(1)
  })

  it('keeps the docs link while the flow data is still loading (#2593)', () => {
    render(<Harness cum={undefined as unknown as FlowCumulativeFlow} />)
    expect(screen.getAllByRole('link', { name: /^Learn more about how work flows/ })).toHaveLength(1)
  })

  it('says so when there is no analytics data', async () => {
    render(<Harness data={null} />)
    await userEvent.click(within(screen.getByRole('group', { name: 'How work flows view' })).getByRole('button', { name: 'table' }))
    expect(screen.getByText('No analytics data')).toBeInTheDocument()
  })
})

describe('the column drawer (#2262)', () => {
  const selection = buildColumnSelection('review', { cumulative, dwell, wipAge, columns })

  it('builds the figures from the responses', () => {
    expect(selection).toMatchObject({ name: 'Review', limit: 5, count: 9, medianTime: 6.2, pastP85: 7 })
    expect(selection.cards).toHaveLength(7)
    expect(selection.cards[0].days).toBe(19)
    expect(buildColumnSelection('missing', { cumulative: undefined, dwell: undefined, wipAge: undefined, columns: [] }))
      .toMatchObject({ name: 'this column', count: 0, medianTime: null, pastP85: null })
  })

  function Host({ onOpenCard = () => {}, pick = selection }: { onOpenCard?: (id: number) => void; pick?: DrillSelection }) {
    const [drill, setDrill] = useState<DrillSelection | null>(null)
    return (
      <>
        <button type="button" onClick={() => setDrill(pick)}>open it</button>
        {drill && (
          <FlowDrillDrawer
            boardId={1} selection={drill} cards={new Map(cards.map((c) => [c.uid, c]))}
            onChange={setDrill} onClose={() => setDrill(null)} onOpenCard={onOpenCard}
          />
        )}
      </>
    )
  }

  it('shows five rows then "Show N more", opens a card, and returns focus on close', async () => {
    const onOpenCard = vi.fn()
    render(<Host onOpenCard={onOpenCard} />)
    const opener = screen.getByRole('button', { name: 'open it' })
    opener.focus()
    await userEvent.click(opener)
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText('9 cards in this column now, limit 5')).toBeInTheDocument()
    expect(within(dialog).getByText('9 of 5')).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: /movement history/i })).toBeNull()
    const list = within(dialog).getByRole('region', { name: 'Other cards, oldest first' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(5)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Show 1 more' }))
    expect(within(list).getAllByRole('listitem')).toHaveLength(6)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Open card' }))
    expect(onOpenCard).toHaveBeenCalledWith(cards[1].id)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(opener).toHaveFocus()
  })

  it('keeps drill row meta readable on the hover fill (#2311)', async () => {
    const { container, unmount } = render(<Host />)
    await userEvent.click(screen.getByRole('button', { name: 'open it' }))
    const colButton = within(screen.getByRole('dialog')).getAllByRole('listitem')[0].querySelector('button')!
    expect(colButton.className).toContain('group')
    expect(colButton.querySelector('.text-fg-tertiary')!.getAttribute('class')).toContain('group-hover:text-fg-secondary')
    unmount()
    const uid = cards[0].uid
    const picked: DrillSelection = { kind: 'cards', title: 'Day', groups: [{ label: null, uids: [uid] }] }
    render(<Host pick={picked} />)
    await userEvent.click(screen.getByRole('button', { name: 'open it' }))
    const cardButton = within(screen.getByRole('dialog')).getAllByRole('listitem')[0].querySelector('button')!
    expect(cardButton.className).toContain('group')
    expect(cardButton.querySelector('.text-fg-tertiary')!.className).toContain('group-hover:text-fg-secondary')
    expect(container).toBeDefined()
  })

  it('omits the limit from the drawer while a filter is on', async () => {
    const filteredSelection = buildColumnSelection('review', { cumulative, dwell, wipAge, columns }, true)
    expect(filteredSelection.limit).toBeNull()
    render(<Host pick={filteredSelection} />)
    await userEvent.click(screen.getByRole('button', { name: 'open it' }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText('9 cards in this column now')).toBeInTheDocument()
    expect(within(dialog).queryByText(/limit/)).toBeNull()
    expect(within(dialog).queryByText('9 of 5')).toBeNull()
  })

  it('moves focus to the first revealed row after "Show N more", and Tab stays in the drawer', async () => {
    const extra = buildColumnSelection('review', { cumulative, dwell, wipAge, columns })
    render(<Host pick={extra} />)
    await userEvent.click(screen.getByRole('button', { name: 'open it' }))
    const dialog = screen.getByRole('dialog')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Show 1 more' }))
    const rows = within(dialog).getAllByRole('listitem')
    expect(rows).toHaveLength(6)
    expect(rows[5].querySelector('button')).toHaveFocus()
    for (let i = 0; i < 20; i += 1) {
      await userEvent.tab()
      expect(dialog.contains(document.activeElement)).toBe(true)
    }
    await userEvent.tab({ shift: true })
    expect(dialog.contains(document.activeElement)).toBe(true)
  })

  it('expands a card in place, collapses it with Escape, then closes with Escape (#2765)', async () => {
    render(<Host />)
    await userEvent.click(screen.getByRole('button', { name: 'open it' }))
    const dialog = screen.getByRole('dialog')
    const row = within(dialog).getAllByRole('listitem')[0].querySelector('button')!
    await userEvent.click(row)
    expect(row).toHaveAttribute('aria-expanded', 'true')
    expect(within(dialog).getByText('Oldest first')).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    expect(row).toHaveAttribute('aria-expanded', 'false')
    expect(row).toHaveFocus()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it("names the oldest card's owner, swimlane and blocked state (#2283)", async () => {
    const [first, ...others] = selection.cards
    const lane = cards.find((c) => c.uid === first.uid)!.swimlane.name
    render(<Host pick={{ ...selection, cards: [{ ...first, blocked: true }, ...others] }} />)
    await userEvent.click(screen.getByRole('button', { name: 'open it' }))
    const oldest = within(screen.getByRole('dialog')).getByRole('region', { name: 'Oldest card' })
    expect(within(oldest).getByText(`Unassigned · ${lane} · Blocked now`)).toBeInTheDocument()
  })

  it('shows blocked days beside the age of the oldest card and each row, only when there are any (#3019)', () => {
    const [first, second, third, ...others] = selection.cards
    const pick = {
      ...selection,
      cards: [{ ...first, days: 62, blockedDays: 41 }, { ...second, days: 30, blockedDays: 2.5 }, { ...third, days: 20, blockedDays: 0 }, ...others],
    }
    render(<FlowDrillDrawer boardId={1} selection={pick} cards={new Map(cards.map((c) => [c.uid, c]))} onChange={() => {}} onClose={() => {}} />)
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByRole('region', { name: 'Oldest card' })).toHaveTextContent('62.0d, 41.0d blocked')
    const rows = within(within(dialog).getByRole('region', { name: 'Other cards, oldest first' })).getAllByRole('listitem')
    expect(rows[0]).toHaveTextContent('30.0d, 2.5d blocked')
    expect(rows[1]).toHaveTextContent('20.0d')
    expect(rows[1]).not.toHaveTextContent('blocked')
  })

  it('leaves no dangling separator when the oldest card is not in the directory', () => {
    const unblocked = { ...selection, cards: [{ ...selection.cards[0], blocked: false }] }
    render(<FlowDrillDrawer boardId={1} selection={unblocked} cards={new Map()} onChange={() => {}} onClose={() => {}} />)
    const oldest = within(screen.getByRole('dialog')).getByRole('region', { name: 'Oldest card' })
    expect(within(oldest).getByText('Unassigned')).toBeInTheDocument()
    expect(oldest.textContent).not.toContain('·')
  })

  it('omits the swimlane from a response that predates it', () => {
    const [first] = selection.cards
    const legacy = { ...cards.find((c) => c.uid === first.uid)!, swimlane: undefined } as unknown as FlowCard
    const unblocked = { ...selection, cards: [{ ...first, blocked: false }] }
    render(<FlowDrillDrawer boardId={1} selection={unblocked} cards={new Map([[legacy.uid, legacy]])} onChange={() => {}} onClose={() => {}} />)
    const oldest = within(screen.getByRole('dialog')).getByRole('region', { name: 'Oldest card' })
    expect(within(oldest).getByText('Unassigned')).toBeInTheDocument()
  })

  it('scopes a heatmap cell drawer to its swimlane, without the column-wide figures (#3132)', () => {
    const lane = buildColumnSelection('review', { cumulative, dwell, wipAge, columns, lane: { id: 11, name: 'Lane 1' } })
    const laneOf = new Map(cards.map((c) => [c.uid, c.swimlane.id]))
    expect(lane).toMatchObject({ lane: { id: 11, name: 'Lane 1' }, limit: null, medianTime: null, count: 4, pastP85: 4, notSampled: 0 })
    expect(lane.cards.every((c) => laneOf.get(c.uid) === 11)).toBe(true)
    expect(lane.cards.map((c) => c.days)).toEqual([...lane.cards.map((c) => c.days)].sort((x, y) => y - x))
    expect(lane.split).toBeUndefined()
    expect(lane.laneSampled).toBeUndefined()
    // A downsampled column may leave some of the lane's cards out: the drawer says so.
    const capped = { ...wipAge, columns: wipAge.columns.map((c) => (c.column_uid === 'review' ? { ...c, sample_count: 50 } : c)) }
    expect(buildColumnSelection('review', { cumulative, dwell, wipAge: capped, columns, lane: { id: 11, name: 'Lane 1' } }).laneSampled).toBe(true)
    const { unmount } = render(<FlowDrillDrawer boardId={1} selection={{ ...lane, laneSampled: true }} cards={new Map(cards.map((c) => [c.uid, c]))} onChange={() => {}} onClose={() => {}} />)
    expect(screen.getByRole('heading', { name: 'Review · Lane 1' })).toBeInTheDocument()
    expect(screen.getByText('4 cards in this swimlane and column now')).toBeInTheDocument()
    expect(screen.getByText('In this swimlane')).toBeInTheDocument()
    // The median is the whole column's, so a lane drawer leaves the figure out rather than show a dash.
    expect(screen.queryByText('Median time')).toBeNull()
    expect(screen.getByText('A large column shows a sample, so this swimlane may have more cards than listed.')).toBeInTheDocument()
    expect(screen.queryByText(/not listed: no age yet/)).toBeNull()
    unmount()
    render(<FlowDrillDrawer boardId={1} selection={{ ...lane, count: 0, cards: [] }} cards={new Map()} onChange={() => {}} onClose={() => {}} />)
    expect(screen.getByText('No cards with an age in this swimlane and column now.')).toBeInTheDocument()
  })

  it('says how many cards in the column have no age and are not listed (#2287)', () => {
    render(<FlowDrillDrawer boardId={1} selection={selection} cards={new Map(cards.map((c) => [c.uid, c]))} onChange={() => {}} onClose={() => {}} />)
    expect(screen.getByText('2 cards not listed: no age yet (not started, or missing history).')).toBeInTheDocument()
    expect(screen.queryByText('No cards in this column now.')).toBeNull()
  })

  it('lists no cards but keeps the count for a column of unstarted cards', () => {
    const unstarted = { ...selection, count: 1, cards: [] }
    render(<FlowDrillDrawer boardId={1} selection={unstarted} cards={new Map()} onChange={() => {}} onClose={() => {}} />)
    expect(screen.getByText('1 card not listed: no age yet (not started, or missing history).')).toBeInTheDocument()
    expect(screen.queryByText('No cards in this column now.')).toBeNull()
  })

  it('says so for an empty column', async () => {
    const empty = buildColumnSelection('nope', { cumulative, dwell, wipAge, columns })
    render(<FlowDrillDrawer boardId={1} selection={empty} cards={new Map()} onChange={() => {}} onClose={() => {}} />)
    expect(screen.getByText('No cards in this column now.')).toBeInTheDocument()
  })
})

describe('heatmap cells map a column to its drawer (#3103)', () => {
  it('opens the column by its uid, and gives a done column no button', async () => {
    const user = userEvent.setup()
    const onOpenColumn = vi.fn()
    const lane = analytics.swimlanes[0]
    // "Done" holds a value here to prove the missing wipAge column, not the missing value, is what stops it.
    const withDone = { ...analytics, done_columns: [], swimlanes: [{ ...lane, age_avg_days_per_column: { ...lane.age_avg_days_per_column, Done: 3 } }] }
    render(<Harness onOpenColumn={onOpenColumn} data={withDone} />)
    await user.click(screen.getByRole('button', { name: 'table' }))
    await user.click(screen.getByRole('button', { name: /open the cards in Review/ }))
    // #3132: scoped to the cell's swimlane.
    expect(onOpenColumn).toHaveBeenCalledWith('review', { id: lane.id, name: lane.name })
    expect(screen.queryByRole('button', { name: /open the cards in Done/ })).not.toBeInTheDocument()
    expect(screen.getByRole('table', { name: 'Dwell time heatmap' })).toHaveTextContent('3d')
  })
})
