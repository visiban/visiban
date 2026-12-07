import { describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { CycleTimePanel, WipAgePanel } from '../components/Board/flowMetrics/FlowChartPanels'
import type { FlowCycleTime, FlowWipAge } from '../types'

const NONE = { p50: null, p85: null, p95: null }
const SET = 'Measured from Doing, the commitment point.'
const UNSET = "Measured from a card's first move out of the column it was created in."

const cycle = {
  definition: 'the time from a first move.', sample_size: 0, excluded_incomplete_history: 0,
  percentiles: NONE, samples: [], cards: [],
  lead_time: { definition: 'created to done.', sample_size: 0, excluded_incomplete_history: 0, percentiles: NONE, samples: [] },
} as unknown as FlowCycleTime
const age = {
  definition: 'time in progress.', sample_size: 0, excluded_incomplete_history: 0,
  cycle_time_percentiles: NONE, columns: [], samples: [],
} as unknown as FlowWipAge

const cycleOf = (name?: string | null) =>
  render(<CycleTimePanel data={cycle} cards={new Map()} days={30} onSelect={vi.fn()} view="table" onViewChange={vi.fn()} commitmentColumnName={name} />)
const ageOf = (name?: string | null) =>
  render(<WipAgePanel data={age} cards={new Map()} onSelect={vi.fn()} view="table" onViewChange={vi.fn()} commitmentColumnName={name} />)

describe('Analytics "Measured from" line (#2931)', () => {
  it.each([['cycle time', cycleOf], ['age', ageOf]] as const)('%s: names the commitment column with a decorative glyph', (_n, draw) => {
    draw('Doing')
    const line = screen.getByTestId('measured-from')
    expect(line).toHaveTextContent(SET)
    expect(within(line).getByTestId('commitment-glyph')).toHaveAttribute('aria-hidden', 'true')
  })

  it.each([['cycle time', cycleOf], ['age', ageOf]] as const)('%s: unset, stale or absent reads as the default rule with no glyph', (_n, draw) => {
    for (const name of [null, undefined, '']) {
      const { unmount } = draw(name)
      const line = screen.getByTestId('measured-from')
      expect(line).toHaveTextContent(UNSET)
      expect(within(line).queryByTestId('commitment-glyph')).toBeNull()
      unmount()
    }
  })

  it('keeps the API definition unchanged', () => {
    cycleOf('Doing')
    expect(screen.getByText('Cycle time: the time from a first move.')).toBeInTheDocument()
  })

  it('is absent on the lead time view', async () => {
    cycleOf('Doing')
    expect(screen.getByText(SET)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Lead time' }))
    expect(screen.queryByTestId('measured-from')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Cycle time' }))
    expect(screen.getByText(SET)).toBeInTheDocument()
  })
})
