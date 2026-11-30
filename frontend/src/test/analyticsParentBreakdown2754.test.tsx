import { describe, expect, it, vi } from 'vitest'
import { createRef } from 'react'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import AnalyticsOverview from '../components/Board/flowMetrics/AnalyticsOverview'
import AnalyticsFilterBar from '../components/Board/flowMetrics/AnalyticsFilterBar'
import {
  breakdownFromParam, breakdownKey, breakdownParams, breakdownToParam, groupName,
} from '../components/Board/flowMetrics/breakdown'
import { getFlowParents } from '../api/flowMetrics'

vi.mock('../api/flowMetrics', async () => (await import('./flowMetricsStubs')).flowMetricsStub())

const FILTERS = { days: 90, swimlaneId: null, labelId: null }

describe('Break down by parent (#2754): the breakdown value', () => {
  it('round-trips through the URL and asks for group_by=parent', () => {
    const parent = breakdownFromParam('parent', [])
    expect(parent).toEqual({ by: 'parent' })
    expect(breakdownToParam(parent)).toBe('parent')
    expect(breakdownParams(parent)).toEqual({ by: 'parent' })
    expect(breakdownKey(parent)).toBe('parent')
  })

  it('labels an archived parent and leaves other groups as they were', () => {
    expect(groupName({ key: '7', name: 'Billing v2', member_keys: ['7'], archived: true })).toBe('Billing v2 (archived)')
    expect(groupName({ key: '8', name: 'Mobile', member_keys: ['8'], archived: false })).toBe('Mobile')
    expect(groupName({ key: '3', name: 'Lane', member_keys: ['3'] })).toBe('Lane')
  })
})

describe('Break down by parent (#2754): the control', () => {
  const bar = (parentTerm?: string, onBreakdownChange = vi.fn()) => (
    <AnalyticsFilterBar filters={FILTERS} onFiltersChange={vi.fn()} swimlanes={[]} labels={[]}
      breakdown={{ by: 'none' }} onBreakdownChange={onBreakdownChange} parentTerm={parentTerm} />
  )

  it('offers no parent entry without a term', () => {
    render(bar())
    const control = screen.getByTestId('breakdown-control')
    expect(within(control).queryByRole('button', { name: /parent|initiative/i })).toBeNull()
  })

  it('offers the parent boards’ term and selects the parent breakdown', async () => {
    const onChange = vi.fn()
    render(bar('Initiative', onChange))
    await userEvent.click(within(screen.getByTestId('breakdown-control')).getByRole('button', { name: 'Break down by initiative' }))
    expect(onChange).toHaveBeenCalledWith({ by: 'parent' })
  })
})

describe('Break down by parent (#2754): the Overview reads the visible parents', () => {
  const renderOverview = () => render(
    <AnalyticsOverview boardId={9} swimlanes={[]} labels={[]} filters={FILTERS} onFiltersChange={vi.fn()}
      headingRef={createRef<HTMLHeadingElement>()} />,
  )

  it('offers "Parent" when the visible parent boards share no term', async () => {
    vi.mocked(getFlowParents).mockResolvedValueOnce({ term: null, parents: [{ id: 1, title: 'A', archived: false }] })
    renderOverview()
    const control = await screen.findByTestId('breakdown-control')
    await waitFor(() => expect(within(control).getByRole('button', { name: 'Break down by parent' })).toBeInTheDocument())
    expect(getFlowParents).toHaveBeenCalledWith(9, expect.objectContaining({ signal: expect.any(AbortSignal) }))
  })

  it('offers nothing when no parent is visible, or when the read fails', async () => {
    vi.mocked(getFlowParents).mockResolvedValueOnce({ term: 'Initiative', parents: [] })
    const { unmount } = renderOverview()
    const control = await screen.findByTestId('breakdown-control')
    await waitFor(() => expect(getFlowParents).toHaveBeenCalled())
    expect(within(control).queryByRole('button', { name: /initiative|parent/i })).toBeNull()
    unmount()
    vi.mocked(getFlowParents).mockRejectedValueOnce(new Error('offline'))
    renderOverview()
    const again = await screen.findByTestId('breakdown-control')
    expect(within(again).queryByRole('button', { name: /initiative|parent/i })).toBeNull()
  })
})
