import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createRef } from 'react'
import { render, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useSearchParams } from 'react-router-dom'
import AnalyticsView from '../components/Board/AnalyticsView'
import AnalyticsOverview from '../components/Board/flowMetrics/AnalyticsOverview'
import AnalyticsFilterBar from '../components/Board/flowMetrics/AnalyticsFilterBar'
import SingleSelectDropdown from '../components/Common/SingleSelectDropdown'
import { NoMatchState } from '../components/Board/flowMetrics/FlowEmptyStates'
import { parseAnalyticsFilters, writeAnalyticsFilters } from '../components/Board/flowMetrics/analyticsUrlState'
import { parentPluralOf, parentTermOf, useFlowParents } from '../components/Board/flowMetrics/useFlowParents'
import {
  breakdownFromParam, breakdownKey, breakdownParams, breakdownToParam, groupName,
} from '../components/Board/flowMetrics/breakdown'
import { isParentRejection } from '../api/analyticsErrors'
import { getBoardAnalytics } from '../api/boards'
import client from '../api/client'
import type { FlowParents } from '../types'
import { pageRegion } from './flowMetricsStubs'

vi.mock('../api/client', () => ({ default: { get: vi.fn(() => Promise.resolve({ data: {} })) } }))
vi.mock('../api/boards', () => ({ getBoardAnalytics: vi.fn() }))
vi.mock('../api/flowMetrics', async () => {
  const stubs = await import('./flowMetricsStubs')
  return stubs.withOverview({
    ...stubs.flowMetricsStub(),
    getFlowSwimlanes: vi.fn(() => Promise.resolve({ definition: 'd', swimlanes: [], board: { median_days: null, p85_days: null }, grouping: null })),
  })
})

import { getFlowCumulativeFlow, getFlowCycleTime, getFlowOverview, getFlowParents, getFlowSwimlanes, getFlowWipAge } from '../api/flowMetrics'

const FILTERS = { days: 90, swimlaneId: null, labelId: null }
const REJECTION = { response: { status: 400, data: { detail: 'parent_id: Not a parent on this board.', code: 'invalid_query_param' } } }

function parentList(count: number, archived: number[] = []): FlowParents {
  return {
    term: 'Initiative',
    term_plural: 'Initiatives',
    parents: Array.from({ length: count }, (_, i) => ({
      id: i + 1, title: i === 0 ? 'Billing v2' : `Initiative ${i + 1}`, archived: archived.includes(i + 1), card_count: 15,
    })),
  }
}

beforeEach(() => {
  vi.clearAllMocks()
})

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

describe('Parent filter (#2754): URL, API and the 400', () => {
  it('keeps a_parent in the URL and drops it when cleared or not named', () => {
    const params = new URLSearchParams('a_parent=12')
    expect(parseAnalyticsFilters(params).parentId).toBe(12)
    expect(parseAnalyticsFilters(new URLSearchParams('a_parent=-3'))).not.toHaveProperty('parentId')
    writeAnalyticsFilters(params, { days: 90, swimlaneId: null, labelId: null, parentId: 7 })
    expect(params.get('a_parent')).toBe('7')
    writeAnalyticsFilters(params, { days: 90, swimlaneId: null, labelId: null })
    expect(params.has('a_parent')).toBe(false)
  })

  it('sends parent_id on the metrics and Swimlanes reads, and never without one', async () => {
    const api = await vi.importActual<typeof import('../api/flowMetrics')>('../api/flowMetrics')
    await api.getFlowBlocked(9, { ...FILTERS, parentId: 5 })
    await api.getFlowSwimlanes(9, { days: 90, labelId: null, parentId: 5 })
    await api.getFlowAttention(9, FILTERS)
    const calls = vi.mocked(client.get).mock.calls.map(([, config]) => (config as { params: Record<string, unknown> }).params)
    expect(calls[0]).toMatchObject({ parent_id: 5 })
    expect(calls[1]).toMatchObject({ parent_id: 5 })
    expect(calls[2]).not.toHaveProperty('parent_id')
  })

  it('recognizes only the parent_id 400', () => {
    expect(isParentRejection(REJECTION)).toBe(true)
    expect(isParentRejection({ response: { status: 400, data: { detail: 'label_id: nope' } } })).toBe(false)
    expect(isParentRejection({ response: { status: 500, data: { detail: 'parent_id: x' } } })).toBe(false)
    expect(isParentRejection(null)).toBe(false)
  })
})

describe('Searchable menu (#2754)', () => {
  const options = parentList(7).parents.map((p) => ({ value: p.id, label: p.title }))

  it('narrows the options by label and moves between the box and the options', async () => {
    render(<SingleSelectDropdown label="All" ariaLabel="Initiative" options={options} selected={null} onChange={vi.fn()} searchLabel="Search initiatives" />)
    await userEvent.click(screen.getByRole('button', { name: /Initiative/ }))
    const box = screen.getByRole('searchbox', { name: 'Search initiatives' })
    expect(box).toHaveFocus()
    await userEvent.type(box, 'bill')
    expect(screen.getAllByRole('menuitem').map((el) => el.textContent)).toEqual(['Billing v2'])
    await userEvent.keyboard('{ArrowDown}')
    expect(screen.getByRole('menuitem', { name: 'Billing v2' })).toHaveFocus()
    await userEvent.keyboard('{ArrowUp}')
    expect(box).toHaveFocus()
    await userEvent.clear(box)
    await userEvent.type(box, 'zzz')
    expect(screen.queryAllByRole('menuitem')).toHaveLength(0)
    expect(pageRegion('status')).toHaveTextContent('No matches')
    // The first Escape clears the query, the second closes the menu.
    await userEvent.keyboard('{Escape}')
    expect(box).toHaveValue('')
    expect(screen.getAllByRole('menuitem')).toHaveLength(7)
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('searchbox')).toBeNull()
  })

  it('goes from the trigger into the box with ArrowDown', async () => {
    render(<SingleSelectDropdown label="All" ariaLabel="Initiative" options={options} selected={null} onChange={vi.fn()} searchLabel="Search initiatives" portalMenu />)
    const trigger = screen.getByRole('button', { name: /Initiative/ })
    await userEvent.click(trigger)
    trigger.focus()
    await userEvent.keyboard('{ArrowDown}')
    expect(screen.getByRole('searchbox', { name: 'Search initiatives' })).toHaveFocus()
  })

  it('has no box without a searchLabel', async () => {
    render(<SingleSelectDropdown label="All" ariaLabel="Initiative" options={options} selected={null} onChange={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: /Initiative/ }))
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(screen.getAllByRole('menuitem')).toHaveLength(7)
  })
})

describe('Break down by parent (#2754): the control and the Parent filter', () => {
  const bar = (props: { parentTerm?: string; parents?: FlowParents; parentId?: number | null; onFiltersChange?: () => void; onBreakdownChange?: () => void } = {}) => (
    <AnalyticsFilterBar filters={{ ...FILTERS, parentId: props.parentId ?? null }} onFiltersChange={props.onFiltersChange ?? vi.fn()} swimlanes={[]} labels={[]}
      breakdown={{ by: 'none' }} onBreakdownChange={props.onBreakdownChange ?? vi.fn()} parentTerm={props.parentTerm} parents={props.parents} />
  )

  it('offers no parent entry or filter without parents', () => {
    render(bar())
    const control = screen.getByTestId('breakdown-control')
    expect(within(control).queryByRole('button', { name: /parent|initiative/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /, Initiative$/ })).toBeNull()
  })

  it('offers the parent boards’ term and selects the parent breakdown', async () => {
    const onChange = vi.fn()
    render(bar({ parentTerm: 'Initiative', onBreakdownChange: onChange }))
    await userEvent.click(within(screen.getByTestId('breakdown-control')).getByRole('button', { name: 'Break down by initiative' }))
    expect(onChange).toHaveBeenCalledWith({ by: 'parent' })
  })

  it('lists archived parents last under Archived and filters to the one chosen', async () => {
    const onFiltersChange = vi.fn()
    render(bar({ parents: parentList(3, [2]), onFiltersChange }))
    await userEvent.click(screen.getByRole('button', { name: /, Initiative$/ }))
    expect(screen.queryByRole('searchbox')).toBeNull()
    const archived = screen.getByRole('group', { name: 'Archived' })
    expect(within(archived).getByRole('menuitem', { name: 'Initiative 2 (archived)' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('menuitem', { name: 'Billing v2' }))
    expect(onFiltersChange).toHaveBeenCalledWith(expect.objectContaining({ parentId: 1 }))
  })

  it('searches more than five parents', async () => {
    render(bar({ parents: parentList(6) }))
    await userEvent.click(screen.getByRole('button', { name: /, Initiative$/ }))
    expect(screen.getByRole('searchbox', { name: 'Search initiatives' })).toBeInTheDocument()
  })

  it('says what the page shows under the bar, and Clear drops only the parent', async () => {
    const onFiltersChange = vi.fn()
    render(bar({ parents: parentList(2), parentId: 1, onFiltersChange }))
    expect(screen.getByTestId('analytics-parent-showing')).toHaveTextContent('Showing Billing v2·15 cards')
    await userEvent.click(screen.getByRole('button', { name: 'Clear filter: Billing v2' }))
    expect(onFiltersChange).toHaveBeenCalledWith({ ...FILTERS, parentId: null })
    expect(screen.getByRole('button', { name: /, Initiative$/ })).toHaveAttribute('title', 'Billing v2')
  })

  it('names the parent in the no-match state and removes it from there', async () => {
    const onFiltersChange = vi.fn()
    render(<NoMatchState filters={{ ...FILTERS, parentId: 1 }} swimlanes={[]} labels={[]} onFiltersChange={onFiltersChange} onClearAll={vi.fn()} parentTitle="Billing v2" />)
    expect(screen.getByText(/under Billing v2/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Remove filter: Billing v2' }))
    expect(onFiltersChange).toHaveBeenCalledWith({ ...FILTERS, parentId: null })
  })
})

describe('Break down by parent (#2754): the Overview reads the visible parents', () => {
  const renderOverview = (props: Partial<Parameters<typeof AnalyticsOverview>[0]> = {}) => render(
    <AnalyticsOverview boardId={9} swimlanes={[]} labels={[]} filters={FILTERS} onFiltersChange={vi.fn()}
      headingRef={createRef<HTMLHeadingElement>()} {...props} />,
  )

  it('offers "Parent" when the visible parent boards share no term', async () => {
    renderOverview({ parents: { status: 'ready', data: { term: null, term_plural: null, parents: [{ id: 1, title: 'A', archived: false, card_count: 2 }] } } })
    const control = await screen.findByTestId('breakdown-control')
    expect(within(control).getByRole('button', { name: 'Break down by parent' })).toBeInTheDocument()
  })

  it('offers nothing while loading, when no parent is visible, or when the read failed', async () => {
    for (const parents of [{ status: 'loading' as const }, { status: 'failed' as const }, { status: 'ready' as const, data: { term: 'Initiative', term_plural: null, parents: [] } }]) {
      const { unmount } = renderOverview({ parents })
      const control = await screen.findByTestId('breakdown-control')
      expect(within(control).queryByRole('button', { name: /initiative|parent/i })).toBeNull()
      unmount()
    }
  })

  it('narrows Export CSV by an active Parent filter, with no "not narrowed" note left on the page', async () => {
    vi.mocked(getBoardAnalytics).mockResolvedValue({ swimlanes: [] } as never)
    renderOverview({ currentUserRole: 'admin', parents: { status: 'ready', data: parentList(2) }, filters: { ...FILTERS, parentId: 1 } })
    const button = await screen.findByRole('button', { name: 'Export CSV' })
    expect(button).not.toHaveAccessibleDescription()
    expect(screen.queryByText(/not narrowed by/)).toBeNull()
    await userEvent.click(button)
    await waitFor(() => expect(vi.mocked(getBoardAnalytics)).toHaveBeenCalled())
    expect(vi.mocked(getBoardAnalytics).mock.calls[0][3]).toEqual({ swimlaneId: null, labelId: null, parentId: 1, excludeExternalBlocks: false })
  })

  it('sends parent_id to analytics/ only when a parent is set', async () => {
    const api = await vi.importActual<typeof import('../api/boards')>('../api/boards')
    await api.getBoardAnalytics(9, 30, undefined, { swimlaneId: null, labelId: null, parentId: 5 })
    await api.getBoardAnalytics(9, 30, undefined, { swimlaneId: null, labelId: null, parentId: null })
    const calls = vi.mocked(client.get).mock.calls.filter(([url]) => String(url).endsWith('/analytics/'))
    expect((calls[0][1] as { params: Record<string, unknown> }).params.parent_id).toBe(5)
    expect((calls[1][1] as { params: Record<string, unknown> }).params).not.toHaveProperty('parent_id')
  })

  it('hands a parent the server refused back to the page', async () => {
    vi.mocked(getFlowOverview).mockRejectedValueOnce(REJECTION)
    const onParentRejected = vi.fn()
    renderOverview({ filters: { ...FILTERS, parentId: 5 }, onParentRejected })
    await waitFor(() => expect(onParentRejected).toHaveBeenCalledWith(5))
  })

  // A failed refetch keeps the last answers and their filters (#2786), so neither the rejection nor
  // the "not reflected" note can be read from the filters of the numbers on screen.
  const refetchWithParent = async (error: unknown, onParentRejected = vi.fn()) => {
    const view = (filters: typeof FILTERS & { parentId?: number }) => (
      <AnalyticsOverview boardId={9} swimlanes={[]} labels={[]} filters={filters} onFiltersChange={vi.fn()}
        headingRef={createRef<HTMLHeadingElement>()} onParentRejected={onParentRejected} />
    )
    const { rerender } = render(view(FILTERS))
    await screen.findByTestId('breakdown-control')
    await waitFor(() => expect(screen.getByTestId('flow-metrics').querySelector('[aria-busy="true"]')).toBeNull())
    vi.mocked(getFlowOverview).mockRejectedValueOnce(error)
    rerender(view({ ...FILTERS, parentId: 5 }))
  }

  it('hands back a parent refused on a refetch, over the numbers of an earlier load', async () => {
    const onParentRejected = vi.fn()
    await refetchWithParent(REJECTION, onParentRejected)
    await waitFor(() => expect(onParentRejected).toHaveBeenCalledWith(5))
  })

  it('says the kept numbers do not reflect a Parent filter whose refetch failed', async () => {
    await refetchWithParent(new Error('offline'))
    await waitFor(() => expect(pageRegion('alert')).toHaveTextContent('They do not reflect your latest filter change.'))
  })
})

describe('Break down by parent (#2754): the Overview draws what the grouping answers', () => {
  const percentiles = { p50: 4, p85: null, p95: null }
  const group = { key: '1', name: 'Billing v2', member_keys: ['1'], archived: false, sample_size: 6 }
  const parentGrouping = <G,>(groups: G[]) => ({ by: 'parent' as const, field_id: null, excluded: 0, overlapping: false, groups })

  it('renders the parent panel and the Bottleneck parent line, and a parent name filters the page', async () => {
    vi.mocked(getFlowCycleTime).mockResolvedValueOnce({
      definition: 'd', sample_size: 6, excluded_incomplete_history: 0, percentiles, samples: [], cards: [],
      grouping: parentGrouping([{ ...group, percentiles }]),
    })
    vi.mocked(getFlowCumulativeFlow).mockResolvedValueOnce({
      definition: 'd', days: [], bottleneck_column_uid: 'col',
      columns: [{ column_uid: 'col', column_name: 'Review', start_count: null, end_count: null, entered_per_week: null, left_per_week: null }],
    } as never)
    vi.mocked(getFlowWipAge).mockResolvedValueOnce({
      definition: 'd', sample_size: 1, excluded_incomplete_history: 0, cycle_time_percentiles: percentiles, columns: [], cards: [],
      samples: [{ card_uid: 'c1', column_uid: 'col', value_days: 1, start: '', dwell_by_column: [], is_blocked: false, blocked_days: 0, group_keys: ['1'] }],
      grouping: parentGrouping([group]),
    } as never)
    const onFiltersChange = vi.fn()
    render(<AnalyticsOverview boardId={9} swimlanes={[]} labels={[]} filters={FILTERS} onFiltersChange={onFiltersChange}
      headingRef={createRef<HTMLHeadingElement>()} />)
    const panel = await screen.findByTestId('parent-breakdown')
    expect(screen.getByTestId('bottleneck-parent-line')).toHaveTextContent('The 1 waiting card belongs to Billing v2.')
    await userEvent.click(within(panel).getByRole('button', { name: 'Billing v2' }))
    expect(onFiltersChange).toHaveBeenCalledWith(expect.objectContaining({ parentId: 1 }))
  })
})

describe('useFlowParents (#2754)', () => {
  it('reads the list once per board and reports a failed read', async () => {
    vi.mocked(getFlowParents).mockRejectedValueOnce(new Error('offline'))
    const { result } = renderHook(() => useFlowParents(9))
    expect(result.current).toEqual({ status: 'loading' })
    await waitFor(() => expect(result.current).toEqual({ status: 'failed' }))
    expect(parentTermOf(result.current)).toBeUndefined()
    expect(parentPluralOf(result.current)).toBe('parents')
  })
})

describe('Parent filter on the page (#2754)', () => {
  const baseProps = { boardId: 9, currentUserRole: 'member', swimlanes: [], labels: [], boardName: 'Platform' }
  function Routed() {
    const [searchParams, setSearchParams] = useSearchParams()
    return <AnalyticsView {...baseProps} urlSource={{ searchParams, setSearchParams }} />
  }
  const renderAt = (query: string) => render(<MemoryRouter initialEntries={[`/boards/9?view=analytics&${query}`]}><Routed /></MemoryRouter>)

  it('shows one "isn’t on this board" state for a parent the list does not hold, naming nothing', async () => {
    vi.mocked(getFlowParents).mockResolvedValue(parentList(2))
    renderAt('a_parent=77')
    const state = await screen.findByTestId('flow-parent-unavailable')
    expect(state).toHaveTextContent('This initiative isn’t on this board')
    expect(state).not.toHaveTextContent('77')
    expect(screen.queryByTestId('flow-metrics')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Show all initiatives' }))
    expect(await screen.findByTestId('flow-metrics')).toBeInTheDocument()
    expect(screen.queryByTestId('flow-parent-unavailable')).toBeNull()
    expect(screen.getByRole('heading', { name: 'Analytics' })).toHaveFocus()
  })

  it('offers the chip and Clear all filters in that state', async () => {
    vi.mocked(getFlowParents).mockResolvedValue(parentList(2))
    renderAt('a_parent=77&a_days=30')
    await userEvent.click(await screen.findByRole('button', { name: 'Clear all filters' }))
    expect(await screen.findByTestId('flow-metrics')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /, Date range$/ })).toHaveTextContent('Last 90 days')
  })

  it('switches to that state when the server refuses the parent', async () => {
    vi.mocked(getFlowParents).mockReturnValue(new Promise(() => {}))
    vi.mocked(getFlowOverview).mockRejectedValueOnce(REJECTION)
    renderAt('a_parent=1')
    expect(await screen.findByTestId('flow-parent-unavailable')).toHaveTextContent('This parent isn’t on this board')
  })

  it('switches to that state when the server refuses the parent on the Swimlanes view', async () => {
    vi.mocked(getFlowParents).mockReturnValue(new Promise(() => {}))
    vi.mocked(getFlowSwimlanes).mockRejectedValueOnce(REJECTION)
    renderAt('a_parent=1&a_tab=swimlanes')
    expect(await screen.findByTestId('flow-parent-unavailable')).toBeInTheDocument()
  })

  it('filters a visible parent on the Overview and the Swimlanes view', async () => {
    vi.mocked(getFlowParents).mockResolvedValue(parentList(2))
    const { unmount } = renderAt('a_parent=1')
    expect(await screen.findByTestId('analytics-parent-showing')).toHaveTextContent('Billing v2')
    expect(getFlowOverview).toHaveBeenCalledWith(9, expect.objectContaining({ parentId: 1 }), undefined, expect.anything(), expect.anything())
    unmount()
    renderAt('a_parent=1&a_tab=swimlanes')
    await waitFor(() => expect(getFlowSwimlanes).toHaveBeenCalledWith(9, expect.objectContaining({ parentId: 1 }), undefined, expect.anything()))
  })
})

describe('Which breakdowns add the per-group cycle time panel (#1103)', () => {
  const percentiles = { p50: 4, p85: null, p95: null }
  const cycleWith = (by: 'custom_field' | 'swimlane' | 'label' | null) => ({
    definition: 'd', sample_size: 6, excluded_incomplete_history: 0, percentiles, samples: [], cards: [],
    ...(by && { grouping: { by, field_id: by === 'custom_field' ? 3 : null, excluded: 0, overlapping: false, groups: [{ key: 'Expedite', name: 'Expedite', member_keys: ['Expedite'], archived: false, sample_size: 6, percentiles }] } }),
  })
  const draw = () => render(<AnalyticsOverview boardId={9} swimlanes={[]} labels={[]} filters={FILTERS} onFiltersChange={vi.fn()} headingRef={createRef<HTMLHeadingElement>()} />)

  it('shows it for a card field', async () => {
    vi.mocked(getFlowCycleTime).mockResolvedValueOnce(cycleWith('custom_field'))
    draw()
    expect(await screen.findByTestId('parent-breakdown')).toHaveTextContent('Expedite')
  })

  it.each(['swimlane', 'label', null] as const)('does not show it under %s', async (by) => {
    vi.mocked(getFlowCycleTime).mockResolvedValueOnce(cycleWith(by))
    draw()
    await screen.findByTestId('breakdown-control')
    await waitFor(() => expect(screen.getByTestId('flow-metrics').querySelector('[aria-busy="true"]')).toBeNull())
    expect(screen.queryByTestId('parent-breakdown')).toBeNull()
  })
})
