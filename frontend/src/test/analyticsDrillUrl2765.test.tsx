import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useLocation, useSearchParams } from 'react-router-dom'
import AnalyticsView from '../components/Board/AnalyticsView'

// The column drill in the URL, wired end to end (#2765): AnalyticsView owns the URL, the Overview
// opens what it names and writes back what the reader does. The pure helpers are pinned in
// analyticsDrillLink2765.test.tsx; this file pins the effects and the Copy link handler.

vi.mock('../api/boards', () => ({ getBoardAnalytics: vi.fn() }))
vi.mock('../api/cards', () => ({ getCardTimeline: vi.fn(() => Promise.resolve({ count: 0, next: null, previous: null, results: [] })) }))
vi.mock('../api/flowMetrics', async () => {
  const stub = (await import('./flowMetricsStubs')).flowMetricsStub()
  return { ...stub, getFlowSwimlanes: vi.fn() }
})

import { getBoardAnalytics } from '../api/boards'
import { getFlowDwell, getFlowOverview, getFlowSwimlanes, getFlowWipAge } from '../api/flowMetrics'

const none = { p50: null, p85: null, p95: null }
const sample = (uid: string, days: number) => ({
  card_uid: uid, column_uid: 'build', value_days: days, start: '2026-11-01T00:00:00Z',
  dwell_by_column: [{ column_uid: 'build', value_days: days }], is_blocked: false, blocked_days: 0,
})
const flowCard = (id: number, uid: string, title: string) => ({ id, uid, title, assignee: null, archived: false })

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  vi.mocked(getBoardAnalytics).mockResolvedValue({
    days: 90, columns: ['Build'], done_columns: [], swimlanes: [],
    stalled_threshold_days: 7, staleness_threshold_days: 7, stale_warning_pct: 50,
  } as never)
  vi.mocked(getFlowWipAge).mockResolvedValue({
    definition: 'd', sample_size: 3, excluded_incomplete_history: 0, cycle_time_percentiles: none,
    columns: [{ column_uid: 'build', column_name: 'Build', wip_count: 3 }],
    samples: [sample('c1', 9), sample('c2', 8), sample('c3', 7)],
    cards: [flowCard(11, 'c1', 'Oldest'), flowCard(12, 'c2', 'Second'), flowCard(13, 'c3', 'Third')],
  } as never)
  vi.mocked(getFlowDwell).mockResolvedValue({
    definition: 'd', sample_size: 3, excluded_incomplete_history: 0,
    columns: [{ column_uid: 'build', column_name: 'Build', sample_size: 3, percentiles: { p50: 5, p85: null, p95: null } }],
  } as never)
  vi.mocked(getFlowSwimlanes).mockResolvedValue({
    definition: 'd', board: { finished: 0, median_days: null, p85_days: null }, status_threshold_pct: 20, status_min_finished: 10,
    swimlanes: [], grouping: null,
  } as never)
  // jsdom has no layout, so no scrollIntoView: a spy stands in, and proves the linked row is scrolled to.
  Element.prototype.scrollIntoView = vi.fn()
})

const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
afterEach(() => {
  if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard)
  else delete (navigator as { clipboard?: unknown }).clipboard
})
function setClipboard(value: unknown) {
  Object.defineProperty(navigator, 'clipboard', { value, configurable: true, writable: true })
}

/** A board stand-in, as in analyticsUrlState.test.tsx, plus a control that edits the URL from outside (Back, a pasted link). */
function Harness({ initial }: { initial: string }) {
  return <MemoryRouter initialEntries={[initial]}><Board /></MemoryRouter>
}
function Board() {
  const [searchParams, setSearchParams] = useSearchParams()
  const location = useLocation()
  return (
    <>
      <output data-testid="url">{location.search}</output>
      <button type="button" onClick={() => setSearchParams((p) => { p.delete('a_drill'); p.delete('a_card'); return p }, { replace: true })}>
        url-drop-drill
      </button>
      <AnalyticsView boardId={9} currentUserRole="member" boardName="Roadmap" urlSource={{ searchParams, setSearchParams }} />
    </>
  )
}
const url = () => new URLSearchParams(screen.getByTestId('url').textContent ?? '')

describe('a linked column drill (#2765)', () => {
  it('opens once the numbers settle, keeps the filters, expands the linked row and leaves focus on the dialog', async () => {
    render(<Harness initial="/b?view=analytics&a_days=30&a_drill=build&a_card=c3" />)
    const dialog = await screen.findByRole('dialog', { name: 'Build' })
    // The filters on the link are the filters fetched, and the link stays whole in the URL.
    expect(vi.mocked(getFlowOverview).mock.calls[0][1]).toMatchObject({ days: 30 })
    expect(url().get('a_days')).toBe('30')
    expect(url().get('a_drill')).toBe('build')
    expect(url().get('a_card')).toBe('c3')
    const row = within(dialog).getByRole('button', { name: /Third/ })
    expect(row).toHaveAttribute('aria-expanded', 'true')
    expect(row.scrollIntoView).toHaveBeenCalled()
    expect(row).not.toHaveFocus()
    expect(dialog).toHaveFocus()
  })

  it('drops an unknown column and its card from the URL, and opens nothing', async () => {
    render(<Harness initial="/b?view=analytics&a_days=30&a_drill=gone&a_card=c1" />)
    await screen.findByTestId('flow-wip-age')
    await waitFor(() => expect(url().has('a_drill')).toBe(false))
    expect(url().has('a_card')).toBe(false)
    expect(url().get('a_days')).toBe('30')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('says so for a linked card it cannot list, and drops it from the URL', async () => {
    render(<Harness initial="/b?view=analytics&a_drill=build&a_card=foreign" />)
    await screen.findByRole('dialog', { name: 'Build' })
    expect(screen.getByText(/The linked card is not listed here/)).toBeInTheDocument()
    await waitFor(() => expect(url().has('a_card')).toBe(false))
    expect(url().get('a_drill')).toBe('build')
  })
})

describe('the URL follows the drawer, and the drawer the URL (#2765)', () => {
  it('writes an expanded row and a close back to the URL', async () => {
    render(<Harness initial="/b?view=analytics&a_drill=build" />)
    const dialog = await screen.findByRole('dialog', { name: 'Build' })
    expect(url().has('a_card')).toBe(false)
    await userEvent.click(within(dialog).getByRole('button', { name: /Second/ }))
    await waitFor(() => expect(url().get('a_card')).toBe('c2'))
    await userEvent.click(within(dialog).getByRole('button', { name: /Second/ }))
    await waitFor(() => expect(url().has('a_card')).toBe(false))
    expect(url().get('a_drill')).toBe('build')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(url().has('a_drill')).toBe(false))
    expect(url().get('view')).toBe('analytics')
  })

  it('closes when the URL drops the drill from outside (Back, a pasted link)', async () => {
    render(<Harness initial="/b?view=analytics&a_drill=build&a_card=c2" />)
    await screen.findByRole('dialog', { name: 'Build' })
    // The drawer is modal, so the outside edit is made the way Back would make it: not through the page.
    act(() => { screen.getByRole('button', { name: 'url-drop-drill', hidden: true }).click() })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // And it stays closed: nothing writes the old drill back.
    expect(url().has('a_drill')).toBe(false)
    expect(url().has('a_card')).toBe(false)
  })

  it('never reopens a drill the reader closed when the Overview mounts again (Swimlanes, then Overview)', async () => {
    render(<Harness initial="/b?view=analytics&a_drill=build&a_card=c2" />)
    const dialog = await screen.findByRole('dialog', { name: 'Build' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(url().has('a_drill')).toBe(false))
    await userEvent.click(screen.getByRole('link', { name: 'Swimlanes' }))
    await waitFor(() => expect(url().get('a_tab')).toBe('swimlanes'))
    await userEvent.click(screen.getByRole('link', { name: 'Overview' }))
    await screen.findByTestId('flow-wip-age')
    await waitFor(() => expect(vi.mocked(getFlowOverview).mock.calls.length).toBeGreaterThan(1))
    // Give the remounted Overview's effects a settled render to act in.
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(url().has('a_drill')).toBe(false)
    expect(url().has('a_card')).toBe(false)
  })
})

describe('a heatmap cell drawer stays out of the URL (#3132)', () => {
  it('opens the cell\'s swimlane drawer with no a_drill and no Copy link, and a column drawer still links', async () => {
    const lane = { id: 5, name: 'Platform' }
    vi.mocked(getBoardAnalytics).mockResolvedValue({
      days: 90, columns: ['Build'], done_columns: [],
      swimlanes: [{ id: lane.id, name: lane.name, avg_days_per_column: {}, is_outlier: {}, age_avg_days_per_column: { Build: 8 },
        throughput_avg_days_per_column: {}, throughput_card_count_per_column: {}, deal_velocity_days: null, stalled_cards: [] }],
      stalled_threshold_days: 7, staleness_threshold_days: 7, stale_warning_pct: 50,
    } as never)
    vi.mocked(getFlowWipAge).mockResolvedValue({
      definition: 'd', sample_size: 3, excluded_incomplete_history: 0, cycle_time_percentiles: none,
      columns: [{ column_uid: 'build', column_name: 'Build', wip_count: 3 }],
      samples: [sample('c1', 9), sample('c2', 8), sample('c3', 7)],
      cards: [
        { ...flowCard(11, 'c1', 'Oldest'), swimlane: lane },
        { ...flowCard(12, 'c2', 'Second'), swimlane: { id: 6, name: 'Other' } },
        { ...flowCard(13, 'c3', 'Third'), swimlane: lane },
      ],
    } as never)
    render(<Harness initial="/b?view=analytics&a_days=30" />)
    const flow = await screen.findByTestId('analytics-flow')
    await userEvent.click(within(flow).getByRole('button', { name: 'table' }))
    await userEvent.click(await within(flow).findByRole('button', { name: /open the cards in Build in Platform/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Build · Platform' })
    // Only the lane's cards, and nothing that would link a column-wide drawer under the lane's name.
    expect(within(dialog).getByText('2 cards in this swimlane and column now')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: /Third/ })).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: /Second/ })).toBeNull()
    expect(within(dialog).queryByRole('button', { name: 'Copy link' })).toBeNull()
    // Expanding a row writes a column drawer's card to the URL; a lane drawer's stays out.
    await userEvent.click(within(dialog).getByRole('button', { name: /Third/ }))
    expect(within(dialog).getByRole('button', { name: /Third/ })).toHaveAttribute('aria-expanded', 'true')
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    expect(url().has('a_drill')).toBe(false)
    expect(url().has('a_card')).toBe(false)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(url().has('a_drill')).toBe(false)
  })
})

describe('Copy link (#2765)', () => {
  it('copies the shareable link to the open drill', async () => {
    const writeText = vi.fn((_text: string) => Promise.resolve())
    setClipboard({ writeText })
    render(<Harness initial="/b?view=analytics&a_days=30&a_drill=build&a_card=c2&card=99" />)
    const dialog = await screen.findByRole('dialog', { name: 'Build' })
    // fireEvent, not userEvent: userEvent puts its own clipboard stub on navigator.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Copy link' }))
    expect(await within(dialog).findByText('Link copied')).toBeInTheDocument()
    const copied = new URL(writeText.mock.calls[0][0])
    expect(copied.searchParams.get('a_drill')).toBe('build')
    expect(copied.searchParams.get('a_card')).toBe('c2')
    expect(copied.searchParams.get('a_days')).toBe('30')
    expect(copied.searchParams.has('card')).toBe(false)
  })

  it('says it failed when the clipboard refuses', async () => {
    setClipboard({ writeText: vi.fn(() => Promise.reject(new Error('denied'))) })
    render(<Harness initial="/b?view=analytics&a_drill=build" />)
    const dialog = await screen.findByRole('dialog', { name: 'Build' })
    // fireEvent, not userEvent: userEvent puts its own clipboard stub on navigator.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Copy link' }))
    expect(await within(dialog).findByText('Could not copy the link')).toBeInTheDocument()
  })

  it('says it failed, and does not throw, where there is no clipboard (plain http://)', async () => {
    setClipboard(undefined)
    render(<Harness initial="/b?view=analytics&a_drill=build" />)
    const dialog = await screen.findByRole('dialog', { name: 'Build' })
    // fireEvent, not userEvent: userEvent puts its own clipboard stub on navigator.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Copy link' }))
    expect(await within(dialog).findByText('Could not copy the link')).toBeInTheDocument()
  })
})
