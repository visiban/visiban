import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import type { FlowFilters } from '../api/flowMetrics'
import userEvent from '@testing-library/user-event'

// #3105: an explicit date window in the Analytics filter bar, kept in the URL and sent as from_date/to_date.

vi.mock('../api/client', () => ({ default: { get: vi.fn(() => Promise.resolve({ data: {} })) } }))

import client from '../api/client'
import AnalyticsFilterBar from '../components/Board/flowMetrics/AnalyticsFilterBar'
import { parseAnalyticsFilters, periodKey, rangeDays, writeAnalyticsFilters } from '../components/Board/flowMetrics/analyticsUrlState'
import { getFlowSwimlanes, periodParams } from '../api/flowMetrics'
import { getBoardAnalytics } from '../api/boards'
import CycleTimeChart from '../components/Board/flowMetrics/CycleTimeChart'
import { buildCsv, exportCsv } from '../components/Board/flowMetrics/heatmap'
import { isNarrowed } from '../components/Board/flowMetrics/FlowEmptyStates'
import { blockedSubtitle, cycleDomain, nextDay, periodPhrase, zonedMidnight } from '../components/Board/flowMetrics/flowFormat'

const base = { days: 90, swimlaneId: null, labelId: null }

describe('custom range URL state (#3105)', () => {
  it('reads a valid window, with days set to its inclusive length, and writes it back without a_days', () => {
    const f = parseAnalyticsFilters(new URLSearchParams('a_from=2026-11-01&a_to=2026-11-14&a_days=30'))
    expect(f).toEqual({ ...base, days: 14, fromDate: '2026-11-01', toDate: '2026-11-14' })
    const next = new URLSearchParams('a_days=30')
    writeAnalyticsFilters(next, f)
    expect(next.toString()).toBe('a_from=2026-11-01&a_to=2026-11-14')
    // A preset clears the window.
    writeAnalyticsFilters(next, { ...base, days: 30 })
    expect(next.toString()).toBe('a_days=30')
  })

  it.each([
    ['a_from=2026-11-14&a_to=2026-11-01'],
    ['a_from=2026-02-30&a_to=2026-03-02'],
    ['a_from=2024-01-01&a_to=2026-01-01'],
    ['a_from=2026-11-01'],
    ['a_from=abc&a_to=2026-11-01'],
  ])('ignores an invalid window (%s)', (query) => {
    expect(parseAnalyticsFilters(new URLSearchParams(query))).toEqual(base)
  })

  it('bounds the window at 366 days and keys periods by window', () => {
    expect(rangeDays('2025-01-01', '2026-01-01')).toBe(366)
    expect(rangeDays('2024-12-31', '2026-01-01')).toBeNull()
    expect(periodKey({ days: 14, fromDate: '2026-11-01', toDate: '2026-11-14' })).not.toBe(periodKey({ days: 14 }))
  })
})

describe('custom range requests (#3105)', () => {
  it('sends from_date/to_date instead of days on metrics/*, swimlanes and analytics', async () => {
    const range = { fromDate: '2026-11-01', toDate: '2026-11-14' }
    expect(periodParams({ days: 14, ...range })).toEqual({ from_date: '2026-11-01', to_date: '2026-11-14' })
    expect(periodParams({ days: 30 })).toEqual({ days: 30 })
    await getFlowSwimlanes(9, { days: 14, labelId: null, ...range })
    expect(vi.mocked(client.get).mock.calls.at(-1)?.[1]).toMatchObject({ params: { from_date: '2026-11-01', to_date: '2026-11-14' } })
    expect((vi.mocked(client.get).mock.calls.at(-1)?.[1] as { params: object }).params).not.toHaveProperty('days')
    await getBoardAnalytics(9, 14, undefined, range)
    const params = (vi.mocked(client.get).mock.calls.at(-1)?.[1] as { params: object }).params
    expect(params).toEqual({ from_date: '2026-11-01', to_date: '2026-11-14' })
  })
})

describe('Date range > Custom range (#3105)', () => {
  const renderBar = (filters: object = base) => {
    const onFiltersChange = vi.fn()
    render(<AnalyticsFilterBar filters={filters as never} onFiltersChange={onFiltersChange} swimlanes={[]} labels={[]} />)
    return onFiltersChange
  }

  it('opens From and To, and applies them together', async () => {
    const user = userEvent.setup()
    const onFiltersChange = renderBar()
    await user.click(screen.getByRole('button', { name: /Date range/ }))
    await user.click(screen.getByRole('menuitem', { name: 'Custom range…' }))
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-11-01' } })
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-11-14' } })
    expect(onFiltersChange).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Apply' }))
    expect(onFiltersChange).toHaveBeenCalledWith({ ...base, days: 14, fromDate: '2026-11-01', toDate: '2026-11-14' })
  })

  it('refuses an end before the start, and a window over 366 days, without fetching', async () => {
    const user = userEvent.setup()
    const onFiltersChange = renderBar()
    await user.click(screen.getByRole('button', { name: /Date range/ }))
    await user.click(screen.getByRole('menuitem', { name: 'Custom range…' }))
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-11-14' } })
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-11-01' } })
    await user.click(screen.getByRole('button', { name: 'Apply' }))
    expect(screen.getByRole('alert')).toHaveTextContent('The end date must not be before the start date.')
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2024-01-01' } })
    await user.click(screen.getByRole('button', { name: 'Apply' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Pick at most 366 days.')
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '' } })
    await user.click(screen.getByRole('button', { name: 'Apply' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Enter both dates.')
    expect(onFiltersChange).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByLabelText('From')).not.toBeInTheDocument()
  })

  it('names an applied window on the trigger, and a preset drops it', async () => {
    const user = userEvent.setup()
    const onFiltersChange = renderBar({ ...base, days: 14, fromDate: '2026-11-01', toDate: '2026-11-14' })
    expect(screen.getByRole('button', { name: /Date range/ })).toHaveTextContent('Nov 1 – Nov 14')
    expect(screen.getByLabelText('From')).toHaveValue('2026-11-01')
    await user.click(screen.getByRole('button', { name: /Date range/ }))
    await user.click(screen.getByRole('menuitem', { name: 'Last 30 days' }))
    expect(onFiltersChange).toHaveBeenCalledWith({ ...base, days: 30 })
  })
})

describe('cycle-time axis under a custom window (#3105)', () => {
  const DAY = 86_400_000
  const fetchedAt = Date.parse('2026-12-13T15:00:00Z')

  it('spans the window in the board zone, not the days before the fetch', () => {
    expect(cycleDomain(fetchedAt, 14, 'UTC', '2026-06-01', '2026-06-14')).toEqual([Date.parse('2026-06-01T00:00:00Z'), Date.parse('2026-06-15T00:00:00Z')])
    // Los Angeles is UTC-7 in June: its midnights are 07:00Z.
    expect(cycleDomain(fetchedAt, 14, 'America/Los_Angeles', '2026-06-01', '2026-06-14')).toEqual([Date.parse('2026-06-01T07:00:00Z'), Date.parse('2026-06-15T07:00:00Z')])
    // Across the November DST change the end midnight moves to 08:00Z.
    expect(zonedMidnight('2026-11-02', 'America/Los_Angeles')).toBe(Date.parse('2026-11-02T08:00:00Z'))
    expect(zonedMidnight('2026-03-08', 'America/Los_Angeles')).toBe(Date.parse('2026-03-08T08:00:00Z'))
    expect(zonedMidnight('2026-03-09', 'America/Los_Angeles')).toBe(Date.parse('2026-03-09T07:00:00Z'))
    expect(nextDay('2026-12-31')).toBe('2027-01-01')
  })

  it('stops at the fetch when the window reaches today, and keeps the preset axis without one', () => {
    expect(cycleDomain(fetchedAt, 3, 'UTC', '2026-12-11', '2026-12-13')).toEqual([Date.parse('2026-12-11T00:00:00Z'), fetchedAt])
    expect(cycleDomain(fetchedAt, 30, 'UTC')).toEqual([fetchedAt - 30 * DAY, fetchedAt])
    // A window that starts after the fetch instant still has a positive width.
    expect(cycleDomain(Date.parse('2026-12-13T00:00:00Z'), 1, 'UTC', '2026-12-13', '2026-12-13')).toEqual([Date.parse('2026-12-13T00:00:00Z'), Date.parse('2026-12-14T00:00:00Z')])
  })

  it('labels the ticks inside a past window', () => {
    const data = {
      definition: '', sample_size: 1, excluded_incomplete_history: 0, percentiles: { p50: 3, p85: 3, p95: 3 },
      samples: [{ card_uid: 'c1', value_days: 3, start: '2026-06-04T00:00:00Z', end: '2026-06-07T12:00:00Z', reopened: false }],
      cards: [],
    }
    const { container } = render(
      <CycleTimeChart data={data as never} cards={new Map()} days={14} fetchedAt={fetchedAt} labelledBy="x" onSelect={() => {}} fromDate="2026-06-01" toDate="2026-06-14" />,
    )
    const labels = [...container.querySelectorAll('text')].map((t) => t.textContent)
    expect(labels).toEqual(expect.arrayContaining(['Jun 2', 'Jun 8', 'Jun 13']))
    expect(labels.some((l) => l?.startsWith('Dec') || l?.startsWith('Nov'))).toBe(false)
  })
})

describe('custom window follow-ups (#3105)', () => {
  const range = { fromDate: '2026-06-01', toDate: '2026-06-14' }

  it('names the window, never "the last N days", in the sentences that cover the period', () => {
    expect(periodPhrase(14, range.fromDate, range.toDate)).toBe('between Jun 1 and Jun 14')
    expect(periodPhrase(30)).toBe('in the last 30 days')
    expect(periodPhrase(30, null, null, 'over')).toBe('over the last 30 days')
    const blocked = { reasons: [{ reason: 'a', days: 1, blocks: 1 }, { reason: 'b', days: 1, blocks: 1 }, { reason: 'c', days: 1, blocks: 1 }], reason_count: 3, total: { days: 3, blocks: 3 } }
    expect(blockedSubtitle(blocked as never, 14, range)).toBe('Block reasons between Jun 1 and Jun 14, longest first.')
    expect(blockedSubtitle(blocked as never, 30)).toBe('Block reasons over the last 30 days, longest first.')
  })

  it('heads the CSV with the window and names the file after it', () => {
    const data = { days: 14, columns: ['Doing'], done_columns: [], swimlanes: [] }
    expect(buildCsv(data as never, 'throughput', range).split('\n')[0]).toContain('In period (2026-06-01 to 2026-06-14) (Doing, days)')
    expect(buildCsv(data as never, 'throughput').split('\n')[0]).toContain('In period (last 14d) (Doing, days)')
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.download).toBe('analytics-throughput-2026-06-01-to-2026-06-14.csv')
    })
    URL.createObjectURL = vi.fn(() => 'blob:x')
    URL.revokeObjectURL = vi.fn()
    exportCsv(data as never, 'throughput', range)
    expect(click).toHaveBeenCalledOnce()
    click.mockRestore()
  })

  it('counts an explicit window as a narrowing filter', () => {
    expect(isNarrowed({ ...base, days: 90, ...range })).toBe(true)
    expect(isNarrowed(base)).toBe(false)
  })

  it('starts a new window at today in the board zone, and Enter applies it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      // 03:00Z on Dec 13 is still Dec 12 in Los Angeles.
      vi.setSystemTime(new Date('2026-12-13T03:00:00Z'))
      const onFiltersChange = vi.fn()
      render(<AnalyticsFilterBar filters={base as never} onFiltersChange={onFiltersChange} swimlanes={[]} labels={[]} timeZone="America/Los_Angeles" />)
      fireEvent.click(screen.getByRole('button', { name: /Date range/ }))
      fireEvent.click(screen.getByRole('menuitem', { name: 'Custom range…' }))
      expect(screen.getByLabelText('To')).toHaveValue('2026-12-12')
      expect(screen.getByLabelText('From')).toHaveValue('2026-11-29')
      fireEvent.submit(screen.getByLabelText('To').closest('form') as HTMLFormElement)
      expect(onFiltersChange).toHaveBeenCalledWith({ ...base, days: 14, fromDate: '2026-11-29', toDate: '2026-12-12' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('closes fields opened for an unapplied window when every filter is cleared', () => {
    const props = { onFiltersChange: vi.fn(), swimlanes: [], labels: [] }
    const { rerender } = render(<AnalyticsFilterBar filters={{ ...base, swimlaneId: 4 } as never} {...props} />)
    fireEvent.click(screen.getByRole('button', { name: /Date range/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Custom range…' }))
    expect(screen.getByLabelText('From')).toBeInTheDocument()
    rerender(<AnalyticsFilterBar filters={{ ...base, labelId: 2, swimlaneId: 4 } as never} {...props} />)
    expect(screen.getByLabelText('From')).toBeInTheDocument()
    rerender(<AnalyticsFilterBar filters={base as never} {...props} />)
    expect(screen.queryByLabelText('From')).not.toBeInTheDocument()
  })
})

describe('Custom range keeps focus (#3105)', () => {
  function Stateful() {
    const [filters, setFilters] = useState<FlowFilters>(base)
    return <AnalyticsFilterBar filters={filters} onFiltersChange={setFilters} swimlanes={[]} labels={[]} />
  }
  const openFields = async (user: ReturnType<typeof userEvent.setup>) => {
    render(<Stateful />)
    await user.click(screen.getByRole('button', { name: /Date range/ }))
    await user.click(screen.getByRole('menuitem', { name: 'Custom range…' }))
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-11-01' } })
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-11-14' } })
  }

  it('stays on Apply after applying, and on the field after Enter', async () => {
    const user = userEvent.setup()
    await openFields(user)
    const apply = screen.getByRole('button', { name: 'Apply' })
    await user.click(apply)
    expect(screen.getByRole('button', { name: /Date range/ })).toHaveTextContent('–')
    expect(apply).toHaveFocus()
    const to = screen.getByLabelText('To')
    fireEvent.change(to, { target: { value: '2026-11-20' } })
    to.focus()
    await user.keyboard('{Enter}')
    expect(screen.getByRole('button', { name: /Date range/ })).toHaveTextContent('20')
    expect(to).toHaveFocus()
    expect(to).toHaveValue('2026-11-20')
  })

  it('returns to the Date range trigger after Cancel', async () => {
    const user = userEvent.setup()
    await openFields(user)
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.getByRole('button', { name: /Date range/ })).toHaveFocus())
  })
})
