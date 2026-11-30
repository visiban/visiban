import { describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { CycleTimePanel, LEAD_TIME_COPY } from '../components/Board/flowMetrics/FlowChartPanels'
import { cycleTimeSummary } from '../components/Board/flowMetrics/flowFormat'
import type { FlowCard, FlowCycleTime, FlowLeadTime } from '../types'

const NONE = { p50: null, p85: null, p95: null }

const sample = (uid: string, days: number) => ({
  card_uid: uid, value_days: days, start: '2026-07-01T00:00:00Z', end: '2026-07-10T00:00:00Z', reopened: false,
})

const lead: FlowLeadTime = {
  definition: 'the time from when a card was created to its first entry into a done column.',
  sample_size: 2,
  excluded_incomplete_history: 0,
  percentiles: NONE,
  samples: [sample('a', 12), sample('lead-only', 5)],
}

const cycle = (extra: Partial<FlowCycleTime> = {}): FlowCycleTime => ({
  definition: 'the time from a card\'s first move out of the column it was created in.',
  sample_size: 1,
  excluded_incomplete_history: 0,
  percentiles: NONE,
  samples: [sample('a', 3)],
  cards: [],
  ...extra,
})

const cards = new Map<string, FlowCard>([
  ['a', { uid: 'a', id: 1, title: 'Alpha', archived: false, assignee: null, swimlane: { id: 1, name: 'Lane' } }],
  ['lead-only', { uid: 'lead-only', id: 2, title: 'Straight to done', archived: false, assignee: null, swimlane: { id: 1, name: 'Lane' } }],
])

function renderPanel(data: FlowCycleTime, view: 'chart' | 'table' = 'table') {
  return render(<CycleTimePanel data={data} cards={cards} days={30} onSelect={vi.fn()} view={view} onViewChange={vi.fn()} />)
}

describe('Cycle time | Lead time switch (#2756)', () => {
  it('is absent when the server sends no lead_time', () => {
    renderPanel(cycle())
    expect(screen.queryByRole('group', { name: 'Measure' })).toBeNull()
    expect(screen.queryByText(LEAD_TIME_COPY)).toBeNull()
    // The Chart | Table switch keeps its accessible names.
    expect(screen.getByRole('button', { name: 'table' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('switches the table, summary and definition to lead time', async () => {
    renderPanel(cycle({ lead_time: lead }))
    const measure = screen.getByRole('group', { name: 'Measure' })
    expect(within(measure).getByRole('button', { name: 'Cycle time' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText(LEAD_TIME_COPY)).toBeInTheDocument()
    expect(screen.queryByText('Straight to done')).toBeNull()

    await userEvent.click(within(measure).getByRole('button', { name: 'Lead time' }))

    expect(within(measure).getByRole('button', { name: 'Lead time' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('columnheader', { name: 'Lead time' })).toBeInTheDocument()
    expect(screen.getByText('Straight to done')).toBeInTheDocument()
    expect(screen.getByText(`Lead time: ${lead.definition}`)).toBeInTheDocument()
    expect(screen.getByText('2 cards.')).toBeInTheDocument()
  })

  it('labels chart points with the measure shown and passes it on select', async () => {
    const onSelect = vi.fn()
    render(<CycleTimePanel data={cycle({ lead_time: lead })} cards={cards} days={30} onSelect={onSelect} view="chart" onViewChange={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: 'Lead time' }))
    const point = screen.getByRole('button', { name: /Straight to done, .* lead time/ })
    await userEvent.click(point)
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ card_uid: 'lead-only' }), 'lead')
  })

  it('reads each group\'s own lead time under a breakdown', async () => {
    const groups = [{ key: '1', name: 'Lane', member_keys: ['1'], sample_size: 1, percentiles: NONE, lead_time: { sample_size: 2, percentiles: NONE } }]
    renderPanel(cycle({
      lead_time: { ...lead, samples: lead.samples.map((s) => ({ ...s, group_keys: ['1'] })) },
      samples: [{ ...sample('a', 3), group_keys: ['1'] }],
      grouping: { by: 'swimlane', field_id: null, excluded: 0, overlapping: false, groups },
    }))
    await userEvent.click(screen.getByRole('button', { name: 'Lead time' }))
    expect(screen.getAllByText('Lane').length).toBeGreaterThan(0)
  })

  it('names the measure in the empty summary', () => {
    expect(cycleTimeSummary({ sample_size: 0, percentiles: NONE }, 'lead time')).toMatch(/measurable lead time/)
    expect(cycleTimeSummary({ sample_size: 0, percentiles: NONE })).toMatch(/measurable cycle time/)
  })
})
