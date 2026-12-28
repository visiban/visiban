import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import ParentBreakdownPanel from '../components/Board/flowMetrics/ParentBreakdownPanel'
import { parentBreakdownRows } from '../components/Board/flowMetrics/parentBreakdown'
import type { FlowCycleTimeGroup, FlowGrouping } from '../types'

const pct = (p50: number | null) => ({ p50, p85: null, p95: null })
const group = (key: string | null, name: string | null, sample_size: number, p50: number | null): FlowCycleTimeGroup => ({
  key, name, member_keys: key === null ? ['f', 'g'] : [key], sample_size, percentiles: pct(p50), archived: false,
})
const grouping = (groups: FlowCycleTimeGroup[], excluded = 6): FlowGrouping<FlowCycleTimeGroup> => ({
  by: 'custom_field', field_id: 3, excluded, overlapping: false, excluded_percentiles: pct(2.5), groups,
})

describe('Cycle time by a card field (#1103): the rows', () => {
  it('never turns a numeric choice into a parent link, and choices named "other" or "none" keep their own keys', () => {
    const rows = parentBreakdownRows(grouping([group('42', '42', 6, 1), group('other', 'other', 6, 2), group('none', 'none', 6, 3), group(null, null, 6, 4)]), undefined)
    expect(rows.every((r) => r.parentId === null)).toBe(true)
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length)
    expect(rows.map((r) => r.label)).toEqual(['none', 'other', '42', 'Other · 2', 'No value'])
  })

  it('leaves No value out when no card is without one', () => {
    expect(parentBreakdownRows(grouping([group('Expedite', 'Expedite', 6, 1)], 0), undefined).map((r) => r.label)).toEqual(['Expedite'])
  })

  it('reads a checkbox as Yes / No and withholds the bar under five', () => {
    render(<ParentBreakdownPanel grouping={grouping([group('true', null, 6, 1), group('false', null, 3, null)], 0)} noun="Urgent" />)
    const rows = screen.getAllByTestId('parent-breakdown-row')
    expect(rows[0]).toHaveTextContent('Yes· 6 finished1.0d')
    expect(rows[1]).toHaveTextContent('No· 3 finishedNot enough cards (3 of 5)')
  })

  it("keeps the field name's capitals in the heading, with plain-text rows and no filter hint", () => {
    render(<ParentBreakdownPanel grouping={grouping([group('42', '42', 6, 1)])} noun="Class" />)
    const panel = screen.getByTestId('parent-breakdown')
    expect(within(panel).getByRole('heading', { name: 'Cycle time by Class' })).toBeInTheDocument()
    expect(within(panel).queryByRole('button')).toBeNull()
    expect(panel).not.toHaveTextContent('Select a name')
    expect(panel).toHaveTextContent('No value')
  })
})
