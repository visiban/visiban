import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

// #3103: the heatmap cells and Summary swimlane rows lead to the cards behind them.

vi.mock('../api/boards', () => ({ getBoardSummary: vi.fn(), getBoardAnalytics: vi.fn() }))

import { getBoardSummary } from '../api/boards'
import DwellTable from '../components/Board/flowMetrics/DwellTable'
import SummaryView from '../components/Board/SummaryView'
import type { AnalyticsData } from '../components/Board/flowMetrics/heatmap'

const data = {
  days: 30, columns: ['Doing', 'Review'], done_columns: [], board_medians: {},
  stalled_threshold_days: 7, staleness_threshold_days: 7, stale_warning_pct: 50,
  swimlanes: [{
    id: 1, name: 'Lane 1', age_avg_days_per_column: { Doing: 2, Review: 1 }, throughput_avg_days_per_column: { Doing: 2, Review: 1 },
    throughput_card_count_per_column: { Doing: 3, Review: 1 }, deal_velocity_days: null, stalled_cards: [],
  }],
} as unknown as AnalyticsData

describe('heatmap cells open their cards (#3103)', () => {
  it('opens the column drawer from a cell, by keyboard too, and leaves a column with no drawer as text', async () => {
    const user = userEvent.setup()
    const open = vi.fn()
    render(<DwellTable data={data} mode="age" days={30} onOpenCell={(col, lane) => (col === 'Doing' ? () => open(col, lane) : null)} />)
    const cell = screen.getByRole('button', { name: /open the cards in Doing/ })
    // The cell's own text still names it first: value, then where it goes.
    // #3132: the drawer is the cell's swimlane and column, and the hint and the name say so.
    expect(screen.getByText(/the cards behind it, in that swimlane and column/)).toBeInTheDocument()
    expect(cell).toHaveAccessibleName(expect.stringMatching(/^2d OK\s*, open the cards in Doing in Lane 1$/))
    await user.click(cell)
    expect(open).toHaveBeenCalledWith('Doing', { id: 1, name: 'Lane 1' })
    cell.focus()
    await user.keyboard('{Enter}')
    expect(open).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('button', { name: /open the cards in Review/ })).not.toBeInTheDocument()
    expect(screen.getAllByTestId('dwell-cell-open')).toHaveLength(1)
  })

  it('has no button for a value-less cell, or in "In period" mode', () => {
    const empty = { ...data, swimlanes: [{ ...data.swimlanes[0], age_avg_days_per_column: { Doing: null } }] } as unknown as AnalyticsData
    const { rerender } = render(<DwellTable data={empty} mode="age" days={30} onOpenCell={() => () => {}} />)
    expect(screen.queryByTestId('dwell-cell-open')).not.toBeInTheDocument()
    expect(screen.queryByText(/every card in its column/)).not.toBeInTheDocument()
    rerender(<DwellTable data={data} mode="throughput" days={30} onOpenCell={() => () => {}} />)
    expect(screen.queryByTestId('dwell-cell-open')).not.toBeInTheDocument()
  })

  it('keeps every cell plain text without a drawer to open', () => {
    render(<DwellTable data={data} mode="age" days={30} />)
    expect(screen.queryByTestId('dwell-cell-open')).not.toBeInTheDocument()
  })
})

describe('Summary swimlane rows open the board (#3103)', () => {
  const summary = {
    swimlanes: [{
      id: 7, name: 'Customer A', color: '#FFFFFF', total_cards: 1, stage_distribution: { 'To Do': 1 },
      velocity_7d: 0, velocity_30d: 0, active_cards: 1, done_30d: 0, avg_cycle_days: null,
    }],
  }

  it('names the row a button that opens the board on that swimlane', async () => {
    vi.mocked(getBoardSummary).mockResolvedValue(summary as never)
    const onOpenSwimlane = vi.fn()
    render(<SummaryView boardId={1} columns={['To Do']} onOpenSwimlane={onOpenSwimlane} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Show Customer A on the board' }))
    expect(onOpenSwimlane).toHaveBeenCalledWith(7)
  })

  it('keeps the name as text without a handler', async () => {
    vi.mocked(getBoardSummary).mockResolvedValue(summary as never)
    render(<SummaryView boardId={1} columns={['To Do']} />)
    await screen.findByText('Customer A')
    expect(screen.queryByRole('button', { name: /Show Customer A/ })).not.toBeInTheDocument()
  })
})
