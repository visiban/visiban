import { describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ParentBreakdownPanel from '../components/Board/flowMetrics/ParentBreakdownPanel'
import { bottleneckParentLine, noParentLabel, parentBreakdownRows } from '../components/Board/flowMetrics/parentBreakdown'
import BottleneckPanel from '../components/Board/flowMetrics/BottleneckPanel'
import { breakdownNoun } from '../components/Board/flowMetrics/breakdown'
import { ISOLATED_OPACITY } from '../utils/chartScale'
import type { FlowCycleTimeGroup, FlowGrouping, FlowWipAge } from '../types'

const pct = (p50: number | null) => ({ p50, p85: null, p95: null })
const group = (key: string | null, name: string | null, sample_size: number, p50: number | null, extra: Partial<FlowCycleTimeGroup> = {}): FlowCycleTimeGroup => ({
  key, name, member_keys: key === null ? ['8', '9', '10'] : [key], sample_size, percentiles: pct(p50), archived: false, ...extra,
})

function grouping(excluded = 6, excludedP50: number | null = 2.5): FlowGrouping<FlowCycleTimeGroup> {
  return {
    by: 'parent', field_id: null, excluded, overlapping: false, excluded_percentiles: pct(excludedP50),
    groups: [
      group('1', 'Billing v2', 18, 4.1),
      group('2', 'Mobile offline mode', 9, 7.5),
      group('3', 'Search', 3, null),
      group('4', 'Old work', 6, 1.2, { archived: true }),
      group(null, null, 5, 3.0),
    ],
  }
}

describe('Cycle time by parent (#2754): the rows', () => {
  it('runs slowest first, then too-few parents, then Other · N, then No initiative last', () => {
    const rows = parentBreakdownRows(grouping(), 'Initiative')
    expect(rows.map((r) => r.label)).toEqual(['Mobile offline mode', 'Billing v2', 'Old work (archived)', 'Search', 'Other · 3', 'No initiative'])
    expect(rows.find((r) => r.label === 'Search')?.p50).toBeNull()
    expect(rows.at(-1)).toMatchObject({ kind: 'none', finished: 6, p50: 2.5, color: null, parentId: null })
    expect(rows.find((r) => r.kind === 'other')?.parentId).toBeNull()
  })

  it('leaves No initiative out with no excluded cards and withholds its bar under five', () => {
    expect(parentBreakdownRows(grouping(0), 'Initiative').some((r) => r.kind === 'none')).toBe(false)
    expect(parentBreakdownRows(grouping(3, 1.0), 'Initiative').at(-1)?.p50).toBeNull()
    expect(noParentLabel(undefined)).toBe('No parent')
  })

  it('draws the rows, the hollow dot, "· N finished", "Not enough cards (3 of 5)", and filters on a name', async () => {
    const onSelectParent = vi.fn()
    render(<ParentBreakdownPanel grouping={grouping()} term="Initiative" onSelectParent={onSelectParent} />)
    expect(screen.getByRole('heading', { name: 'Cycle time by initiative' })).toBeInTheDocument()
    const rows = screen.getAllByTestId('parent-breakdown-row')
    expect(rows[0]).toHaveTextContent('Mobile offline mode· 9 finished7.5d')
    expect(rows[3]).toHaveTextContent('Not enough cards (3 of 5)')
    expect(within(rows[5]).getByTestId('parent-breakdown-hollow-dot')).toBeInTheDocument()
    expect(within(rows[5]).queryByRole('button')).toBeNull()
    expect(within(rows[4]).queryByRole('button')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Billing v2' }))
    expect(onSelectParent).toHaveBeenCalledWith(1)
  })

  it('names the parent the page is already filtered to as plain text, with no "Select a name" hint (ux-review)', () => {
    render(<ParentBreakdownPanel grouping={grouping()} term="Initiative" onSelectParent={vi.fn()} activeParentId={1} />)
    expect(screen.queryByRole('button', { name: 'Billing v2' })).toBeNull()
    expect(screen.getByText('Billing v2')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Mobile offline mode' })).toBeInTheDocument()
    expect(screen.queryByText(/Select a name/)).toBeNull()
  })

  it('dims the marks of every row but the isolated group, No initiative included, and never the text (ux-review)', () => {
    const rows = parentBreakdownRows(grouping(), 'Initiative')
    expect(rows.map((r) => r.groupIndex)).toEqual([1, 0, 3, 2, 4, null])
    render(<ParentBreakdownPanel grouping={grouping()} term="Initiative" onSelectParent={vi.fn()} isolated={1} />)
    const [mobile, billing] = screen.getAllByTestId('parent-breakdown-row')
    const dot = (row: HTMLElement) => row.querySelector('span[aria-hidden="true"]') as HTMLElement
    expect(dot(mobile).style.opacity).toBe('')
    expect(dot(billing).style.opacity).toBe(String(ISOLATED_OPACITY))
    expect(within(screen.getAllByTestId('parent-breakdown-row')[5]).getByTestId('parent-breakdown-hollow-dot').style.opacity).toBe(String(ISOLATED_OPACITY))
    expect(within(billing).getByRole('button', { name: 'Billing v2' }).style.opacity).toBe('')
  })

  it('names the breakdown by the parent boards\' term everywhere else on the page (ux-review)', () => {
    expect(breakdownNoun({ by: 'parent', field_id: null }, undefined, 'Initiative')).toBe('initiative')
    expect(breakdownNoun({ by: 'parent', field_id: null })).toBe('parent')
  })
})

function wip(keys: (string[] | undefined)[], by: 'parent' | 'label' = 'parent'): FlowWipAge {
  return {
    samples: keys.map((group_keys, i) => ({ card_uid: `c${i}`, column_uid: 'col', value_days: 1, start: '', dwell_by_column: [], is_blocked: false, blocked_days: 0, group_keys })),
    columns: [],
    grouping: {
      by, field_id: null, excluded: 0, overlapping: false,
      groups: [{ key: '1', name: 'Mobile offline mode', member_keys: ['1'], sample_size: 0 }, { key: null, name: null, member_keys: ['7', '8'], sample_size: 0 }],
    },
  } as unknown as FlowWipAge
}

describe('the Bottleneck panel parent line (#2754)', () => {
  it('names the visible parent with the largest share', () => {
    expect(bottleneckParentLine(wip([['1'], ['1'], ['1'], [], ['7']]), 'col')).toBe('3 of the 5 waiting cards belong to Mobile offline mode.')
  })

  it('is left out when the largest share has no parent (or a hidden one), is Other, or ties', () => {
    expect(bottleneckParentLine(wip([[], [], ['1']]), 'col')).toBeNull()
    expect(bottleneckParentLine(wip([['7'], ['8'], ['1']]), 'col')).toBeNull()
    expect(bottleneckParentLine(wip([['1'], []]), 'col')).toBeNull()
  })

  it('is left out without a parent breakdown, a bottleneck or waiting cards', () => {
    expect(bottleneckParentLine(wip([['1']], 'label'), 'col')).toBeNull()
    expect(bottleneckParentLine(wip([['1']]), null)).toBeNull()
    expect(bottleneckParentLine(wip([['1']]), 'other')).toBeNull()
    expect(bottleneckParentLine(undefined, 'col')).toBeNull()
  })

  it('is left out when the waiting cards were downsampled, since a subset could name the wrong parent (security-review)', () => {
    expect(bottleneckParentLine({ ...wip([['1'], ['1'], []]), sampled: true } as FlowWipAge, 'col')).toBeNull()
  })

  it('shows the line in the panel only when given one', () => {
    const cumulative = { bottleneck_column_uid: 'col', columns: [{ column_uid: 'col', column_name: 'Review', start_count: null, end_count: null, entered_per_week: null, left_per_week: null }], days: [] }
    const props = { cumulative, dwell: undefined, cycle: undefined, wipAge: undefined, columns: [], onOpenColumn: () => {} } as unknown as Parameters<typeof BottleneckPanel>[0]
    const { rerender } = render(<BottleneckPanel {...props} parentLine="3 of the 5 waiting cards belong to Mobile offline mode." />)
    expect(screen.getByTestId('bottleneck-parent-line')).toHaveTextContent('3 of the 5 waiting cards belong to Mobile offline mode.')
    rerender(<BottleneckPanel {...props} />)
    expect(screen.queryByTestId('bottleneck-parent-line')).toBeNull()
  })
})
