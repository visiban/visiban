import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
/** The heatmap is the flow panel's Table view since #2262. */
async function showTable() {
  const group = await screen.findByRole('group', { name: 'How work flows view' })
  await userEvent.click(within(group).getByRole('button', { name: 'table' }))
}

/** Renders the Analytics view with the flow panel on its Table view, where the heatmap lives. */
function renderTable(ui: Parameters<typeof render>[0]) {
  const result = render(ui)
  const group = screen.getByRole('group', { name: 'How work flows view' })
  fireEvent.click(within(group).getByRole('button', { name: 'table' }))
  return result
}

import SummaryView from '../components/Board/SummaryView'
import AnalyticsView from '../components/Board/AnalyticsView'

vi.mock('../api/boards', () => ({
  getBoardSummary: vi.fn(),
  getBoardAnalytics: vi.fn(),
}))

// The Overview's flow panels are covered by flowMetricsDashboard.test.tsx; here
// they get a board with some history so the heatmap and stalled table render.
vi.mock('../api/flowMetrics', async () => (await import('./flowMetricsStubs')).flowMetricsStub())

import { getBoardSummary, getBoardAnalytics } from '../api/boards'
import { getFlowAttention } from '../api/flowMetrics'
import type { FlowAttention } from '../types'

const mockGetBoardSummary = getBoardSummary as ReturnType<typeof vi.fn>
const mockGetBoardAnalytics = getBoardAnalytics as ReturnType<typeof vi.fn>

describe('SummaryView', () => {
  beforeEach(() => { vi.clearAllMocks() })
  afterEach(() => { vi.restoreAllMocks() })

  it('shows loading state', () => {
    mockGetBoardSummary.mockReturnValue(new Promise(() => {}))
    render(<SummaryView boardId={1} columns={['To Do', 'Done']} />)
    expect(screen.getByText(/Loading summary/)).toBeInTheDocument()
  })

  it('shows error on failure', async () => {
    mockGetBoardSummary.mockRejectedValue(new Error('fail'))
    render(<SummaryView boardId={1} columns={['To Do', 'Done']} />)
    expect(await screen.findByText('Failed to load summary.')).toBeInTheDocument()
  })

  it('swimlane color dot carries the neutral ring (#2094)', async () => {
    mockGetBoardSummary.mockResolvedValue({
      swimlanes: [{
        id: 1, name: 'Customer A', color: '#FFFFFF', total_cards: 1,
        stage_distribution: { 'To Do': 1, 'Done': 0 },
        velocity_7d: 0, velocity_30d: 0, active_cards: 1, done_30d: 0, avg_cycle_days: null,
      }],
    } as never)
    const { container } = render(<SummaryView boardId={1} columns={['To Do', 'Done']} />)
    await screen.findByText('Customer A')
    expect(container.querySelector('.color-dot')).not.toBeNull()
  })

  it('renders summary table with swimlane data', async () => {
    mockGetBoardSummary.mockResolvedValue({
      swimlanes: [
        {
          id: 1, name: 'Customer A', color: '#3B82F6', total_cards: 5,
          stage_distribution: { 'To Do': 3, 'Done': 2 },
          velocity_7d: 2, velocity_30d: 8,
          active_cards: 3, done_30d: 2, avg_cycle_days: 4.5,
        },
      ],
    })
    render(<SummaryView boardId={1} columns={['To Do', 'Done']} />)

    expect(await screen.findByText('Customer A')).toBeInTheDocument()
    expect(screen.getByText('5')).toBeInTheDocument()
    expect(screen.getAllByText('2').length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText('8')).toBeInTheDocument()
    // New #342 metrics
    expect(screen.getByText('3')).toBeInTheDocument() // active_cards
    expect(screen.getByText('4.5')).toBeInTheDocument() // avg_cycle_days
  })

  it.each([
    ['a button', () => {}],
    ['text', undefined],
  ])('pins the name column, header included, and caps a long name as %s (#3145)', async (_, onOpenSwimlane) => {
    const name = 'x'.repeat(60)
    mockGetBoardSummary.mockResolvedValue({
      swimlanes: [{
        id: 1, name, color: '#3B82F6', total_cards: 1, stage_distribution: { 'To Do': 1 },
        velocity_7d: 0, velocity_30d: 0, active_cards: 1, done_30d: 0, avg_cycle_days: null,
      }],
    } as never)
    render(<SummaryView boardId={1} columns={['To Do']} onOpenSwimlane={onOpenSwimlane} />)
    expect(await screen.findByText(name)).toHaveClass('break-words', 'max-w-[min(16rem,45vw)]')
    const region = screen.getByRole('group', { name: 'Swimlane summary table' })
    expect(region).toHaveAttribute('tabindex', '0')
    expect(region).toHaveClass('overflow-x-auto', 'p-0.5')
    expect(within(region).getByRole('columnheader', { name: 'Swimlane' })).toHaveClass('sticky', 'left-0', 'z-10', 'bg-sunken')
    // #3533: the body cell too, or row content with its own stacking context paints over it on scroll.
    expect(screen.getByText(name).closest('td')).toHaveClass('sticky', 'left-0', 'z-10', 'bg-sunken')
  })

  describe('extension panels (#1770)', () => {
    const lane = {
      id: 1, name: 'Customer A', color: '#3B82F6', total_cards: 5,
      stage_distribution: { 'To Do': 3, 'Done': 2 },
      velocity_7d: 2, velocity_30d: 8, active_cards: 3, done_30d: 2, avg_cycle_days: 4.5,
    }
    const statsPanel = {
      id: 's1', title: 'Risk', type: 'stats', description: 'Quarterly',
      data: { items: [{ label: 'Open', value: 7, hint: 'since Monday' }, { label: 'Owner', value: null }] },
    }

    it.each([
      ['an empty list', { swimlanes: [lane], extension_panels: [] }],
      ['no key at all', { swimlanes: [lane] }],
    ])('renders nothing extra for %s', async (_n, payload) => {
      mockGetBoardSummary.mockResolvedValue(payload)
      render(<SummaryView boardId={1} columns={['To Do', 'Done']} />)
      expect(await screen.findByText('Customer A')).toBeInTheDocument()
      expect(screen.queryByTestId('extension-panels')).toBeNull()
      expect(screen.getAllByRole('table')).toHaveLength(1)
    })

    it('renders a valid stats panel', async () => {
      mockGetBoardSummary.mockResolvedValue({ swimlanes: [lane], extension_panels: [statsPanel] })
      render(<SummaryView boardId={1} columns={['To Do', 'Done']} />)
      const group = await screen.findByRole('group', { name: 'Risk' })
      expect(within(group).getByText('Quarterly')).toBeInTheDocument()
      expect(within(group).getByText('Open').tagName).toBe('DT')
      expect(within(group).getByText('7').closest('dd')).not.toBeNull()
      expect(within(group).getByText('since Monday')).toBeInTheDocument()
      expect(within(group).getByText('—')).toBeInTheDocument()
    })

    it('renders a valid table panel, with No data. for zero rows', async () => {
      mockGetBoardSummary.mockResolvedValue({
        swimlanes: [lane],
        extension_panels: [
          { id: 't1', title: 'Owners', type: 'table', data: { columns: [{ key: 'n', label: 'Name' }, { key: 'c', label: 'Count', align: 'right' }], rows: [{ n: 'Ann', c: 3 }, { n: 'Bob' }] } },
          { id: 't2', title: 'Empty', type: 'table', data: { columns: [{ key: 'n', label: 'Name' }], rows: [] } },
        ],
      })
      render(<SummaryView boardId={1} columns={['To Do', 'Done']} />)
      const g = await screen.findByRole('group', { name: 'Owners' })
      expect(within(g).getByRole('columnheader', { name: 'Count' })).toHaveClass('text-right')
      expect(within(g).getByText('Ann')).toBeInTheDocument()
      expect(within(g).getByText('3')).toBeInTheDocument()
      expect(within(g).getByText('—')).toBeInTheDocument()
      expect(within(screen.getByRole('group', { name: 'Empty' })).getByText('No data.')).toBeInTheDocument()
    })

    it('renders only the valid panel when one is malformed', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      mockGetBoardSummary.mockResolvedValue({
        swimlanes: [lane],
        extension_panels: [null, { id: 'x', title: 'Legacy', data: {} }, statsPanel],
      })
      render(<SummaryView boardId={1} columns={['To Do', 'Done']} />)
      await screen.findByRole('group', { name: 'Risk' })
      // The panel and the swimlane table's scroll region (#3145).
      expect(screen.getAllByRole('group')).toHaveLength(2)
      expect(screen.queryByText('Legacy')).toBeNull()
      warnSpy.mockRestore()
    })

    it('renders a numeric 0 as 0, right-aligns body cells, and keeps the hint in a dd', async () => {
      mockGetBoardSummary.mockResolvedValue({
        swimlanes: [lane],
        extension_panels: [
          { id: 'z', title: 'Zeros', type: 'stats', data: { items: [{ label: 'Blocked', value: 0, hint: 'none now' }] } },
          { id: 'r', title: 'Right', type: 'table', data: { columns: [{ key: 'c', label: 'Count', align: 'right' }], rows: [{ c: 0 }] } },
        ],
      })
      render(<SummaryView boardId={1} columns={['To Do', 'Done']} />)
      const z = await screen.findByRole('group', { name: 'Zeros' })
      expect(within(z).getByText('0').closest('dd')).not.toBeNull()
      expect(within(z).getByText('none now').tagName).toBe('DD')
      expect(within(z).queryByText('—')).toBeNull()
      const r = screen.getByRole('group', { name: 'Right' })
      expect(within(r).getByText('0').closest('td')).toHaveClass('text-right')
    })

    it('wraps long unbroken titles, descriptions and cells instead of overflowing', async () => {
      const long = 'x'.repeat(100)
      mockGetBoardSummary.mockResolvedValue({
        swimlanes: [lane],
        extension_panels: [
          { id: 'l', title: long, description: long, type: 'table', data: { columns: [{ key: 'c', label: 'C' }], rows: [{ c: long + 'y' }] } },
        ],
      })
      render(<SummaryView boardId={1} columns={['To Do', 'Done']} />)
      const g = await screen.findByRole('group', { name: long })
      expect(within(g).getByRole('heading')).toHaveClass('break-words')
      expect(within(g).getAllByText(long)[0]).toHaveClass('break-words')
      expect(within(g).getByText(long + 'y')).toHaveClass('break-words')
    })

    it('renders hostile strings as literal text', async () => {
      const evil = '<img src=x onerror=alert(1)>'
      mockGetBoardSummary.mockResolvedValue({
        swimlanes: [lane],
        extension_panels: [
          { id: 'e', title: evil, type: 'stats', data: { items: [{ label: 'Link', value: 'javascript:alert(1)' }] } },
        ],
      })
      const { container } = render(<SummaryView boardId={1} columns={['To Do', 'Done']} />)
      expect(await screen.findByText(evil)).toBeInTheDocument()
      expect(container.querySelector('img')).toBeNull()
      expect(screen.getByText('javascript:alert(1)')).toBeInTheDocument()
      expect(screen.queryByRole('link')).toBeNull()
    })
  })

  it('renders column headers', async () => {
    mockGetBoardSummary.mockResolvedValue({ swimlanes: [] })
    render(<SummaryView boardId={1} columns={['To Do', 'Done']} />)

    expect(await screen.findByText('Swimlane')).toBeInTheDocument()
    expect(screen.getByText('Cards')).toBeInTheDocument()
    expect(screen.getByText('Finished (7d)')).toBeInTheDocument()
    expect(screen.getByText('Finished (30d)')).toBeInTheDocument()
    // New #342 metric headers
    expect(screen.getByText('Metrics (30d)')).toBeInTheDocument()
    expect(screen.getByText('Active')).toBeInTheDocument()
    // The duplicate of Finished (30d) is gone (#2840); the API still returns done_30d.
    expect(screen.queryByText('Finished')).toBeNull()
    expect(screen.queryByText('Done 30d')).toBeNull()
    expect(screen.getByText('Avg cycle (days)')).toBeInTheDocument()
  })

  it('shows em-dash for null avg_cycle_days', async () => {
    mockGetBoardSummary.mockResolvedValue({
      swimlanes: [
        {
          id: 1, name: 'Customer A', color: '#3B82F6', total_cards: 0,
          stage_distribution: {},
          velocity_7d: 0, velocity_30d: 0,
          active_cards: 0, done_30d: 0, avg_cycle_days: null,
        },
      ],
    })
    render(<SummaryView boardId={1} columns={[]} />)
    await screen.findByText('Customer A')
    const dashes = screen.getAllByText('—')
    // The avg_cycle_days and active_cards cells show — (done_30d has no column of its own, #2840)
    expect(dashes.length).toBeGreaterThanOrEqual(2)
  })

  it('stage-distribution segment initials use the text-xs typography floor, not text-[8px] (#1311)', async () => {
    mockGetBoardSummary.mockResolvedValue({
      swimlanes: [
        {
          id: 1, name: 'Customer A', color: '#3B82F6', total_cards: 100,
          stage_distribution: { 'To Do': 20, 'Done': 80 },
          velocity_7d: 0, velocity_30d: 0,
          active_cards: 0, done_30d: 0, avg_cycle_days: null,
        },
      ],
    })
    const { container } = render(<SummaryView boardId={1} columns={['To Do', 'Done']} />)
    await screen.findByText('Customer A')

    const todoSegment = container.querySelector('[title="To Do: 20"]') as HTMLElement
    const doneSegment = container.querySelector('[title="Done: 80"]') as HTMLElement
    expect(todoSegment).toBeInTheDocument()
    expect(doneSegment).toBeInTheDocument()
    // Both segments are wide enough (>=12%) to show initials at the new size
    expect(todoSegment.textContent).toBe('TO')
    expect(doneSegment.textContent).toBe('DO')
    for (const segment of [todoSegment, doneSegment]) {
      expect(segment.className).toMatch(/\btext-xs\b/)
      expect(segment.className).not.toMatch(/text-\[(8|9|10|11)px\]/)
    }
  })

  // #3581: `opacity` on the segment faded the initials with the fill (1.33:1 in light).
  it('puts the segment alpha on the fill only, with a text-fg label (#3581)', async () => {
    mockGetBoardSummary.mockResolvedValue({
      swimlanes: [
        {
          id: 1, name: 'Customer A', color: '#3B82F6', total_cards: 100,
          stage_distribution: { 'To Do': 20, 'Done': 80 },
          velocity_7d: 0, velocity_30d: 0,
          active_cards: 0, done_30d: 0, avg_cycle_days: null,
        },
      ],
    })
    const { container } = render(<SummaryView boardId={1} columns={['To Do', 'Done']} />)
    await screen.findByText('Customer A')

    const segment = container.querySelector('[title="To Do: 20"]') as HTMLElement
    expect(segment).toHaveClass('text-fg')
    expect(segment.style.opacity).toBe('')
    expect(segment.style.backgroundColor).toContain('var(--primary-soft) / 0.4')
  })

  it('hides stage-distribution initials on a segment too narrow to fit them, keeping the title intact (#1311)', async () => {
    mockGetBoardSummary.mockResolvedValue({
      swimlanes: [
        {
          id: 1, name: 'Customer A', color: '#3B82F6', total_cards: 100,
          stage_distribution: { 'To Do': 5, 'Done': 95 },
          velocity_7d: 0, velocity_30d: 0,
          active_cards: 0, done_30d: 0, avg_cycle_days: null,
        },
      ],
    })
    const { container } = render(<SummaryView boardId={1} columns={['To Do', 'Done']} />)
    await screen.findByText('Customer A')

    // Too narrow at 5% — no visible initials, but the accessible title survives
    const todoSegment = container.querySelector('[title="To Do: 5"]') as HTMLElement
    expect(todoSegment).toBeInTheDocument()
    expect(todoSegment.textContent).toBe('')

    // Wide enough at 95% — initials still render
    const doneSegment = container.querySelector('[title="Done: 95"]') as HTMLElement
    expect(doneSegment.textContent).toBe('DO')
  })
})

describe('AnalyticsView', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
  })

  it('shows loading spinner', () => {
    mockGetBoardAnalytics.mockReturnValue(new Promise(() => {}))
    renderTable(<AnalyticsView boardId={1} currentUserRole="admin" />)
    expect(screen.getByText(/Loading analytics/)).toBeInTheDocument()
    // Canonical spinner element is present
    expect(document.querySelector('.animate-spin')).not.toBeNull()
  })

  it('shows empty state when API returns null (#672)', async () => {
    mockGetBoardAnalytics.mockResolvedValue(null)
    renderTable(<AnalyticsView boardId={1} currentUserRole="admin" />)
    expect(await screen.findByText('No analytics data')).toBeInTheDocument()
    expect(screen.getByText(/Move cards between columns/)).toBeInTheDocument()
  })

  it('shows empty state when swimlanes is null (#672)', async () => {
    mockGetBoardAnalytics.mockResolvedValue({
      days: 30, columns: [], swimlanes: null,
      stalled_threshold_days: 7, staleness_threshold_days: 14, stale_warning_pct: 50,
    })
    renderTable(<AnalyticsView boardId={1} currentUserRole="admin" />)
    expect(await screen.findByText('No analytics data')).toBeInTheDocument()
  })

  it('shows error on failure', async () => {
    mockGetBoardAnalytics.mockRejectedValue(new Error('fail'))
    renderTable(<AnalyticsView boardId={1} currentUserRole="admin" />)
    expect(await screen.findByText('Failed to load analytics.')).toBeInTheDocument()
  })

  it('the dwell table scroller is a focusable labeled region', async () => {
    mockGetBoardAnalytics.mockResolvedValue({
      days: 30, columns: ['To Do'], swimlanes: [],
      stalled_threshold_days: 7, staleness_threshold_days: 14, stale_warning_pct: 50,
    })
    renderTable(<AnalyticsView boardId={1} currentUserRole="admin" />)
    const region = await screen.findByRole('region', { name: 'Dwell time by swimlane and column' })
    expect(region).toHaveAttribute('tabindex', '0')
  })

  it('renders Current / In period mode toggle', async () => {
    mockGetBoardAnalytics.mockResolvedValue({
      days: 30,
      columns: ['To Do'],
      swimlanes: [],
      stalled_threshold_days: 7,
      staleness_threshold_days: 14,
      stale_warning_pct: 50,
    })
    renderTable(<AnalyticsView boardId={1} currentUserRole="admin" />)
    expect(await screen.findByRole('group', { name: 'Table mode' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Current' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'In period' })).toBeInTheDocument()
  })

  it('description line appears only in In period mode and names the filter bar period', async () => {
    mockGetBoardAnalytics.mockResolvedValue({
      days: 30,
      columns: ['To Do'],
      swimlanes: [],
      stalled_threshold_days: 7,
      staleness_threshold_days: 14,
      stale_warning_pct: 50,
    })
    const user = userEvent.setup()
    renderTable(<AnalyticsView boardId={1} currentUserRole="admin" />)
    await showTable()
    await screen.findByRole('button', { name: 'Current' })
    expect(screen.queryByText(/exited in the last/)).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'In period' }))
    expect(screen.getByText(/exited in the last 90 days/)).toBeInTheDocument()
  })

  it('age mode renders age_avg_days_per_column values', async () => {
    mockGetBoardAnalytics.mockResolvedValue({
      days: 30,
      columns: ['To Do'],
      swimlanes: [
        {
          id: 1, name: 'Customer A',
          avg_days_per_column: { 'To Do': 99 },
          is_outlier: { 'To Do': false },
          age_avg_days_per_column: { 'To Do': 20 },
          age_is_outlier: { 'To Do': false },
          throughput_avg_days_per_column: { 'To Do': 5 },
          throughput_is_outlier: { 'To Do': false },
          throughput_card_count_per_column: { 'To Do': 3 },
          deal_velocity_days: null,
          stalled_cards: [],
        },
      ],
      stalled_threshold_days: 7,
      staleness_threshold_days: 14,
      stale_warning_pct: 50,
    })
    renderTable(<AnalyticsView boardId={1} currentUserRole="admin" />)
    // Default Current mode — shows 20d from age_avg_days_per_column
    expect(await screen.findByText('20d')).toBeInTheDocument()
    expect(screen.queryByText('5d')).not.toBeInTheDocument()
    expect(screen.queryByText('99d')).not.toBeInTheDocument()
  })

  describe('server-rounded cell under the threshold (#2297)', () => {
    const served = async (pct: number) => {
      mockGetBoardAnalytics.mockResolvedValue({
        days: 30, columns: ['To Do'],
        swimlanes: [{
          id: 1, name: 'Customer A',
          avg_days_per_column: { 'To Do': 7 }, is_outlier: { 'To Do': false },
          age_avg_days_per_column: { 'To Do': 7 }, age_is_outlier: { 'To Do': false },
          throughput_avg_days_per_column: { 'To Do': 7 }, throughput_is_outlier: { 'To Do': false },
          throughput_card_count_per_column: { 'To Do': 3 },
          deal_velocity_days: null, stalled_cards: [],
        }],
        stalled_threshold_days: 7, staleness_threshold_days: 7, stale_warning_pct: pct,
      })
      renderTable(<AnalyticsView boardId={1} currentUserRole="admin" />)
      return (await screen.findByText('7d')).closest('td') as HTMLElement
    }
    it('stays yellow under a normal warning band', async () => {
      expect((await served(50)).className).toContain('bg-warning')
    })
    it('stays uncolored when the Near band is off', async () => {
      expect((await served(0)).className).toContain('bg-surface')
    })
    it('stays uncolored when the Near band begins at the threshold', async () => {
      expect((await served(100)).className).toContain('bg-surface')
    })
  })

  describe('server warning flag decides the yellow tier (#2306)', () => {
    // Threshold 14 at 50% puts the yellow boundary at 7 days; the server serves
    // a raw 6.96 as 7, which only its unrounded flag can tell apart from 7.0.
    const served = async (flags: { warning: boolean; outlier?: boolean; avg?: number; threshold?: number; pct?: number }, mode: 'age' | 'throughput' = 'age') => {
      const avg = flags.avg ?? 7
      const cell = { 'To Do': avg }
      mockGetBoardAnalytics.mockResolvedValue({
        days: 30, columns: ['To Do'],
        swimlanes: [{
          id: 1, name: 'Customer A',
          avg_days_per_column: cell, is_outlier: { 'To Do': false },
          age_avg_days_per_column: mode === 'age' ? cell : { 'To Do': null },
          age_is_outlier: { 'To Do': mode === 'age' && !!flags.outlier },
          age_is_warning: { 'To Do': mode === 'age' && flags.warning },
          throughput_avg_days_per_column: mode === 'throughput' ? cell : { 'To Do': null },
          throughput_is_outlier: { 'To Do': mode === 'throughput' && !!flags.outlier },
          throughput_is_warning: { 'To Do': mode === 'throughput' && flags.warning },
          throughput_card_count_per_column: { 'To Do': 3 },
          deal_velocity_days: null, stalled_cards: [],
        }],
        stalled_threshold_days: 14, staleness_threshold_days: flags.threshold ?? 14, stale_warning_pct: flags.pct ?? 50,
      })
      renderTable(<AnalyticsView boardId={1} currentUserRole="admin" />)
      if (mode === 'throughput') {
        await showTable()
        await userEvent.setup().click(await screen.findByRole('button', { name: 'In period' }))
      }
      return (await screen.findByText(`${avg}d`)).closest('td') as HTMLElement
    }
    it('stays uncolored when the rounded average reaches the boundary but the raw one does not', async () => {
      expect((await served({ warning: false })).className).toContain('bg-surface')
    })
    it('turns yellow when the server says the raw average is in the band', async () => {
      expect((await served({ warning: true })).className).toContain('bg-warning')
    })
    it('turns yellow when only the raw average reaches the boundary (rounded value alone reads green)', async () => {
      // Threshold 7 at 33% puts the boundary at 2.31; a raw 2.32 is served as 2.3.
      const cell = await served({ warning: true, avg: 2.3, threshold: 7, pct: 33 })
      expect(cell.className).toContain('bg-warning')
    })
    it('follows the server flag in In period mode too', async () => {
      expect((await served({ warning: false }, 'throughput')).className).toContain('bg-surface')
    })
    describe('threshold 0 counts as 1 day', () => {
      const atZero = async (avg: number, warning: boolean) => {
        mockGetBoardAnalytics.mockResolvedValue({
          days: 30, columns: ['To Do'],
          swimlanes: [{
            id: 1, name: 'Customer A',
            avg_days_per_column: { 'To Do': avg }, is_outlier: { 'To Do': true },
            age_avg_days_per_column: { 'To Do': avg },
            age_is_outlier: { 'To Do': true }, age_is_warning: { 'To Do': warning },
            throughput_avg_days_per_column: { 'To Do': null },
            throughput_is_outlier: { 'To Do': true }, throughput_is_warning: { 'To Do': false },
            throughput_card_count_per_column: { 'To Do': 0 },
            deal_velocity_days: null, stalled_cards: [],
          }],
          stalled_threshold_days: 0, staleness_threshold_days: 0, stale_warning_pct: 50,
        })
        renderTable(<AnalyticsView boardId={1} currentUserRole="admin" />)
        return (await screen.findByText(`${avg}d`)).closest('td') as HTMLElement
      }
      it('renders yellow, not red, for 0.6 days', async () => {
        expect((await atZero(0.6, true)).className).toContain('bg-warning')
      })
      it('renders green, not red, for 0.3 days', async () => {
        expect((await atZero(0.3, false)).className).toContain('bg-surface')
      })
    })
    describe('served heat level decides the whole tier (#2331)', () => {
      const leveled = async (avg: number, level: 'ok' | 'warning' | 'high' | null, pct = 0) => {
        mockGetBoardAnalytics.mockResolvedValue({
          days: 30, columns: ['To Do'],
          swimlanes: [{
            id: 1, name: 'Customer A',
            avg_days_per_column: { 'To Do': avg }, is_outlier: { 'To Do': true },
            age_avg_days_per_column: { 'To Do': avg },
            age_is_outlier: { 'To Do': true }, age_is_warning: { 'To Do': false },
            age_heat_level: { 'To Do': level },
            throughput_avg_days_per_column: { 'To Do': null },
            throughput_is_outlier: { 'To Do': false }, throughput_is_warning: { 'To Do': false },
            throughput_heat_level: { 'To Do': null },
            throughput_card_count_per_column: { 'To Do': 0 },
            deal_velocity_days: null, stalled_cards: [],
          }],
          stalled_threshold_days: 0, staleness_threshold_days: 0, stale_warning_pct: pct,
        })
        renderTable(<AnalyticsView boardId={1} currentUserRole="admin" />)
        // "1d" also appears outside the grid, so take the one inside a table cell; the
        // grid loads after the Overview, on demand (#2778).
        return waitFor(() => {
          const cell = screen.getAllByText(`${avg}d`).map((el) => el.closest('td')).find(Boolean)
          if (!cell) throw new Error('no table cell yet')
          return cell as HTMLElement
        })
      }
      it('threshold 0, warning 0%, raw mean 0.96 (served 1.0) renders green', async () => {
        const cell = await leveled(1, 'ok')
        expect(cell.className).toContain('bg-surface')
        expect(cell.className).not.toContain('bg-danger')
      })
      it('renders red when the server says high', async () => {
        expect((await leveled(1.2, 'high')).className).toContain('bg-danger')
      })
      it('renders yellow when the server says warning', async () => {
        expect((await leveled(0.9, 'warning', 50)).className).toContain('bg-warning')
      })
      it('falls back to the flags when the level is null', async () => {
        // No served tier: the #2306 rule keeps red only when the rounded value is red.
        expect((await leveled(1, null)).className).toContain('bg-danger')
      })
    })
    it('turns red on the outlier flag whatever the rounded average says', async () => {
      expect((await served({ warning: false, outlier: true, avg: 13.9 })).className).toContain('bg-danger')
    })
  })

  it('In period mode renders throughput_avg_days_per_column values', async () => {
    mockGetBoardAnalytics.mockResolvedValue({
      days: 30,
      columns: ['To Do'],
      swimlanes: [
        {
          id: 1, name: 'Customer A',
          avg_days_per_column: { 'To Do': 99 },
          is_outlier: { 'To Do': false },
          age_avg_days_per_column: { 'To Do': 20 },
          age_is_outlier: { 'To Do': false },
          throughput_avg_days_per_column: { 'To Do': 5 },
          throughput_is_outlier: { 'To Do': false },
          throughput_card_count_per_column: { 'To Do': 3 },
          deal_velocity_days: null,
          stalled_cards: [],
        },
      ],
      stalled_threshold_days: 7,
      staleness_threshold_days: 14,
      stale_warning_pct: 50,
    })
    renderTable(<AnalyticsView boardId={1} currentUserRole="admin" />)
    await showTable()
    await screen.findByRole('button', { name: 'In period' })
    await userEvent.setup().click(screen.getByRole('button', { name: 'In period' }))
    // In period mode — shows 5d from throughput_avg_days_per_column
    expect(screen.getByText('5d')).toBeInTheDocument()
    expect(screen.queryByText('20d')).not.toBeInTheDocument()
  })

  it('renders heatmap column headers and cell values when movements exist (#361 regression guard)', async () => {
    // This test prevents the heatmap table being accidentally wrapped in a conditional —
    // the table must always render, even when some cells are null.
    mockGetBoardAnalytics.mockResolvedValue({
      days: 30,
      columns: ['Backlog', 'In Progress', 'Done'],
      swimlanes: [
        {
          id: 1, name: 'Acme Corp',
          avg_days_per_column: { 'Backlog': 3, 'In Progress': 7, 'Done': null },
          is_outlier: { 'Backlog': false, 'In Progress': false, 'Done': false },
          age_avg_days_per_column: { 'Backlog': 3, 'In Progress': 7, 'Done': null },
          age_is_outlier: { 'Backlog': false, 'In Progress': false, 'Done': false },
          deal_velocity_days: 10,
          stalled_cards: [],
        },
      ],
      stalled_threshold_days: 7,
      staleness_threshold_days: 14,
      stale_warning_pct: 50,
    })
    renderTable(<AnalyticsView boardId={1} currentUserRole="member" />)

    // Column headers must be visible in the heatmap thead
    expect(await screen.findByText('Backlog')).toBeInTheDocument()
    expect(screen.getByText('In Progress')).toBeInTheDocument()
    expect(screen.getByText('Done')).toBeInTheDocument()
    // Swimlane row and cell values
    expect(screen.getByText('Acme Corp')).toBeInTheDocument()
    expect(screen.getByText('3d')).toBeInTheDocument()
    expect(screen.getByText('7d')).toBeInTheDocument()
    // Null cell renders em-dash
    expect(within(screen.getByRole('table', { name: 'Dwell time heatmap' })).getByText('—')).toBeInTheDocument()
    // Velocity
    expect(screen.getByText('10d')).toBeInTheDocument()
  })

  it.each([
    // stale_warning_pct is the percent of the threshold used before "Warning" (#1841).
    // threshold 14 at 75% → warning from 10.5d: 10d is OK, 11d is Warning. The old
    // inverted math (1 - pct/100) put the edge at 3.5d and showed 10d as Warning.
    [75, { 'Backlog': 10, 'In Progress': 11, 'Review': 14 }, ['', 'Near', 'Stale']],
    // 0 turns the warning band off: below the threshold is uncolored, at it is Stale (#3304).
    [0, { 'Backlog': 1, 'In Progress': 13, 'Review': 14 }, ['', '', 'Stale']],
  ])('heatmap warning band follows stale_warning_pct=%i as percent of the threshold used (#1841)', async (pct, avgs, levels) => {
    mockGetBoardAnalytics.mockResolvedValue({
      days: 30,
      columns: ['Backlog', 'In Progress', 'Review'],
      swimlanes: [
        {
          id: 1, name: 'Acme Corp',
          avg_days_per_column: avgs, is_outlier: {},
          age_avg_days_per_column: avgs, age_is_outlier: {},
          deal_velocity_days: null, stalled_cards: [],
        },
      ],
      stalled_threshold_days: 14,
      staleness_threshold_days: 14,
      stale_warning_pct: pct,
    })
    renderTable(<AnalyticsView boardId={1} currentUserRole="member" />)
    await screen.findByText('Acme Corp')
    const cells = within(screen.getByRole('table', { name: 'Dwell time heatmap' })).getAllByRole('cell')
    const values = Object.values(avgs)
    values.forEach((v, i) => {
      const cell = cells.find(c => (c.textContent ?? '').match(/\d+d/)?.[0] === `${v}d`)!
      if (levels[i]) expect(cell).toHaveTextContent(levels[i])
      else expect(cell.textContent).not.toMatch(/Near|Stale|[▲◆●]/)
    })
  })

  it('carries threshold level by icon and text, not color alone (#1591)', async () => {
    mockGetBoardAnalytics.mockResolvedValue({
      days: 30,
      columns: ['Backlog', 'In Progress', 'Review', 'Blocked', 'Done'],
      swimlanes: [
        {
          id: 1, name: 'Acme Corp',
          avg_days_per_column: { 'Backlog': 1, 'In Progress': 8, 'Review': 15, 'Blocked': null, 'Done': null },
          is_outlier: {},
          age_avg_days_per_column: { 'Backlog': 1, 'In Progress': 8, 'Review': 15, 'Blocked': null, 'Done': null },
          age_is_outlier: {},
          deal_velocity_days: 10,
          stalled_cards: [],
        },
      ],
      stalled_threshold_days: 7,
      staleness_threshold_days: 14,
      stale_warning_pct: 50,
    })
    renderTable(<AnalyticsView boardId={1} currentUserRole="member" />)
    await screen.findByText('Acme Corp')

    const table = screen.getByRole('table', { name: 'Dwell time heatmap' })
    const cells = within(table).getAllByRole('cell')
    const byText = (t: string) => cells.find(c => c.textContent?.includes(t))!
    // Under 50% of the threshold: no tier, no glyph, no word (#3304).
    expect(byText('1d').textContent).toBe('1d')
    expect(byText('8d')).toHaveTextContent('8d Near')
    expect(byText('8d')).toHaveTextContent('◆')
    expect(byText('15d')).toHaveTextContent('15d Stale')
    expect(byText('15d')).toHaveTextContent('▲')

    // Null cell in an active (non-done) column: dash only, no marker or level text
    const nullCells = cells.filter(c => c.textContent === '—')
    expect(nullCells.length).toBeGreaterThanOrEqual(2)
    nullCells.forEach(c => expect(c.textContent).not.toMatch(/[▲◆●]|Stale|Near/))

    const legend = screen.getByRole('list', { name: 'Heatmap legend' })
    expect(within(legend).getByText("Near: at 50% of the column's threshold")).toBeInTheDocument()
    expect(within(legend).getByText("Stale: at the column's threshold")).toBeInTheDocument()
    expect(within(legend).getByText(/^Never stale: /)).toBeInTheDocument()
    expect(within(legend).queryByText(/OK|Within|Approaching/)).not.toBeInTheDocument()
  })

  it('shows export CSV button for admins', async () => {
    mockGetBoardAnalytics.mockResolvedValue({
      days: 30,
      columns: [],
      swimlanes: [],
      stalled_threshold_days: 7,
      staleness_threshold_days: 14,
      stale_warning_pct: 50,
    })
    renderTable(<AnalyticsView boardId={1} currentUserRole="admin" />)
    expect(await screen.findByText('Export CSV')).toBeInTheDocument()
  })

  it('hides export CSV button for non-admins', async () => {
    mockGetBoardAnalytics.mockResolvedValue({
      days: 30,
      columns: [],
      swimlanes: [],
      stalled_threshold_days: 7,
      staleness_threshold_days: 14,
      stale_warning_pct: 50,
    })
    renderTable(<AnalyticsView boardId={1} currentUserRole="member" />)
    await showTable()
    await screen.findByRole('button', { name: 'Current' })
    expect(screen.queryByText('Export CSV')).not.toBeInTheDocument()
  })

  it('renders heatmap table even when all cells are null (no movements in period)', async () => {
    mockGetBoardAnalytics.mockResolvedValue({
      days: 30,
      columns: ['To Do', 'Done'],
      swimlanes: [
        {
          id: 1, name: 'Customer A',
          avg_days_per_column: { 'To Do': null, 'Done': null },
          is_outlier: { 'To Do': false, 'Done': false },
          deal_velocity_days: null,
          stalled_cards: [],
        },
      ],
      stalled_threshold_days: 7,
      staleness_threshold_days: 14,
      stale_warning_pct: 50,
    })
    renderTable(<AnalyticsView boardId={1} currentUserRole="admin" />)
    // Heatmap table always renders — no empty-period message
    expect(await screen.findByText('Customer A')).toBeInTheDocument()
    expect(screen.queryByText(/No card movements/)).not.toBeInTheDocument()
  })

  it('keeps a cell out of red when only the rounded average reaches the threshold (#2297)', async () => {
    mockGetBoardAnalytics.mockResolvedValue({
      days: 30,
      columns: ['To Do'],
      swimlanes: [
        {
          id: 1, name: 'Customer A',
          avg_days_per_column: { 'To Do': 7 },
          is_outlier: { 'To Do': false },
          age_avg_days_per_column: { 'To Do': 7 },
          age_is_outlier: { 'To Do': false },
          deal_velocity_days: null,
          stalled_cards: [],
        },
      ],
      stalled_threshold_days: 7,
      staleness_threshold_days: 7,
      stale_warning_pct: 50,
    })
    renderTable(<AnalyticsView boardId={1} currentUserRole="admin" />)
    const cell = await screen.findByText('7d')
    expect(cell.className).not.toMatch(/danger/)
    expect(cell.className).toMatch(/warning/)
  })

  it('colors cells red when avg meets or exceeds threshold', async () => {
    mockGetBoardAnalytics.mockResolvedValue({
      days: 30,
      columns: ['To Do'],
      swimlanes: [
        {
          id: 1, name: 'Customer A',
          avg_days_per_column: { 'To Do': 14 },
          is_outlier: { 'To Do': false },
          age_avg_days_per_column: { 'To Do': 14 },
          age_is_outlier: { 'To Do': true },
          deal_velocity_days: null,
          stalled_cards: [],
        },
      ],
      stalled_threshold_days: 7,
      staleness_threshold_days: 14,
      stale_warning_pct: 50,
    })
    renderTable(<AnalyticsView boardId={1} currentUserRole="admin" />)
    const cell = await screen.findByText('14d')
    expect(cell.className).toMatch(/danger/)
  })

  it('colors cells yellow when avg is in warning range', async () => {
    mockGetBoardAnalytics.mockResolvedValue({
      days: 30,
      columns: ['To Do'],
      swimlanes: [
        {
          id: 1, name: 'Customer A',
          avg_days_per_column: { 'To Do': 8 },
          is_outlier: { 'To Do': false },
          age_avg_days_per_column: { 'To Do': 8 },
          age_is_outlier: { 'To Do': false },
          deal_velocity_days: null,
          stalled_cards: [],
        },
      ],
      stalled_threshold_days: 7,
      staleness_threshold_days: 14,
      stale_warning_pct: 50,
    })
    // 50% warning of 14d = 7d; avg=8 is >=7 but <14 → yellow
    renderTable(<AnalyticsView boardId={1} currentUserRole="admin" />)
    const cell = await screen.findByText('8d')
    expect(cell.className).toMatch(/warning/)
  })

  it('leaves cells uncolored when avg is well below threshold (#3304)', async () => {
    mockGetBoardAnalytics.mockResolvedValue({
      days: 30,
      columns: ['To Do'],
      swimlanes: [
        {
          id: 1, name: 'Customer A',
          avg_days_per_column: { 'To Do': 3 },
          is_outlier: { 'To Do': false },
          age_avg_days_per_column: { 'To Do': 3 },
          age_is_outlier: { 'To Do': false },
          deal_velocity_days: null,
          stalled_cards: [],
        },
      ],
      stalled_threshold_days: 7,
      staleness_threshold_days: 14,
      stale_warning_pct: 50,
    })
    // avg=3 is below 7d warning boundary → uncolored
    renderTable(<AnalyticsView boardId={1} currentUserRole="admin" />)
    const cell = await screen.findByText('3d')
    expect(cell.className).not.toMatch(/success|warning|danger/)
  })

  it('hides done columns from heatmap when done_columns is populated', async () => {
    mockGetBoardAnalytics.mockResolvedValue({
      days: 30,
      columns: ['To Do', 'Done'],
      done_columns: ['Done'],
      swimlanes: [
        {
          id: 1, name: 'Customer A',
          avg_days_per_column: { 'To Do': 5 },
          is_outlier: { 'To Do': false },
          deal_velocity_days: null,
          stalled_cards: [],
        },
      ],
      stalled_threshold_days: 7,
      staleness_threshold_days: 14,
      stale_warning_pct: 50,
    })
    renderTable(<AnalyticsView boardId={1} currentUserRole="member" />)
    await screen.findByText('To Do')
    expect(screen.queryByRole('columnheader', { name: 'Done' })).not.toBeInTheDocument()
  })

  it('shows done columns footer note when done_columns is non-empty', async () => {
    mockGetBoardAnalytics.mockResolvedValue({
      days: 30,
      columns: ['To Do', 'Done'],
      done_columns: ['Done'],
      swimlanes: [],
      stalled_threshold_days: 7,
      staleness_threshold_days: 14,
      stale_warning_pct: 50,
    })
    renderTable(<AnalyticsView boardId={1} currentUserRole="member" />)
    expect(await screen.findByText('1 done column not shown')).toBeInTheDocument()
  })

  it('shows plural footer note for multiple done columns', async () => {
    mockGetBoardAnalytics.mockResolvedValue({
      days: 30,
      columns: ['To Do', 'Won', 'Lost'],
      done_columns: ['Won', 'Lost'],
      swimlanes: [],
      stalled_threshold_days: 7,
      staleness_threshold_days: 14,
      stale_warning_pct: 50,
    })
    renderTable(<AnalyticsView boardId={1} currentUserRole="member" />)
    expect(await screen.findByText('2 done columns not shown')).toBeInTheDocument()
  })

  it('shows no footer note when done_columns is empty', async () => {
    mockGetBoardAnalytics.mockResolvedValue({
      days: 30,
      columns: ['To Do', 'Done'],
      done_columns: [],
      swimlanes: [],
      stalled_threshold_days: 7,
      staleness_threshold_days: 14,
      stale_warning_pct: 50,
    })
    renderTable(<AnalyticsView boardId={1} currentUserRole="member" />)
    await showTable()
    await screen.findByRole('button', { name: 'Current' })
    expect(screen.queryByText(/done column/i)).not.toBeInTheDocument()
  })

  it('shows no footer note when done_columns is absent (backward compat)', async () => {
    mockGetBoardAnalytics.mockResolvedValue({
      days: 30,
      columns: ['To Do', 'Done'],
      swimlanes: [],
      stalled_threshold_days: 7,
      staleness_threshold_days: 14,
      stale_warning_pct: 50,
    })
    renderTable(<AnalyticsView boardId={1} currentUserRole="member" />)
    await showTable()
    await screen.findByRole('button', { name: 'Current' })
    expect(screen.queryByText(/done column/i)).not.toBeInTheDocument()
  })

  it('shows actual dwell value without ≥ prefix (#575 regression guard)', async () => {
    // Regression guard: the ≥Nd cap introduced by #327 caused all heatmap cells to show
    // "≥30d" even when the actual dwell was shorter. After #575, actual timestamps are used.
    mockGetBoardAnalytics.mockResolvedValue({
      days: 30,
      columns: ['To Do'],
      swimlanes: [
        {
          id: 1, name: 'Customer A',
          avg_days_per_column: { 'To Do': 30 },
          is_outlier: { 'To Do': false },
          age_avg_days_per_column: { 'To Do': 30 },
          age_is_outlier: { 'To Do': false },
          deal_velocity_days: null,
          stalled_cards: [],
        },
      ],
      stalled_threshold_days: 7,
      staleness_threshold_days: 14,
      stale_warning_pct: 50,
    })
    renderTable(<AnalyticsView boardId={1} currentUserRole="admin" />)
    await screen.findByText('Customer A')
    expect(screen.getByText('30d')).toBeInTheDocument()
    expect(screen.queryByText('≥30d')).not.toBeInTheDocument()
  })

})

const attentionPayload = (items: { id: number; title: string; days: number }[]): FlowAttention => ({
  definition: 'd',
  stalled_threshold_days: 7,
  cycle_time_percentiles: { p50: null, p85: null, p95: null },
  items: items.map((c) => ({
    card_uid: `uid-${c.id}`, column_uid: 'col', swimlane_id: 1, age_days: c.days, unmoved_days: c.days, column_age_days: c.days, stale_threshold_days: 7, reasons: ['stalled'], block_reason: null,
  })),
  cards: items.map((c) => ({ uid: `uid-${c.id}`, id: c.id, title: c.title, archived: false, assignee: null, swimlane: { id: 1, name: 'Lane' } })),
})

describe('AnalyticsView passes column names to Needs attention (#2263)', () => {
  it('shows the column name on a row', async () => {
    vi.clearAllMocks()
    mockGetBoardAnalytics.mockResolvedValue({
      days: 90, columns: [], swimlanes: [], stalled_threshold_days: 7, staleness_threshold_days: 14, stale_warning_pct: 50,
    })
    vi.mocked(getFlowAttention).mockResolvedValue(attentionPayload([{ id: 7, title: 'Slow Card', days: 20 }]))
    render(<AnalyticsView boardId={1} currentUserRole="admin" swimlanes={[{ id: 1, name: 'Mobile' }]} columns={[{ uid: 'col', name: 'Doing', wip_limit: null }]} />)
    expect(await screen.findByText('Slow Card')).toBeInTheDocument()
    expect(screen.getByText(/Doing · Mobile/)).toBeInTheDocument()
  })
})

describe('AnalyticsView keeps the Overview mounted (#448, #2261)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getFlowAttention).mockResolvedValue(attentionPayload([]))
  })

  it('shows the heatmap loading and failure inside its own region', async () => {
    mockGetBoardAnalytics.mockReturnValue(new Promise(() => {}))
    const { unmount } = renderTable(<AnalyticsView boardId={1} currentUserRole="member" />)
    expect(screen.getByText(/Loading analytics/)).toBeInTheDocument()
    expect(screen.getByTestId('flow-metrics')).toBeInTheDocument()
    unmount()

    mockGetBoardAnalytics.mockRejectedValue(new Error('fail'))
    renderTable(<AnalyticsView boardId={1} currentUserRole="member" />)
    expect(await screen.findByText('Failed to load analytics.')).toBeInTheDocument()
    expect(screen.getByTestId('flow-wip-age')).toBeInTheDocument()
  })

  it('still shows the charts when the analytics payload has no swimlanes', async () => {
    mockGetBoardAnalytics.mockResolvedValue({} as never)
    renderTable(<AnalyticsView boardId={1} currentUserRole="member" />)
    expect(await screen.findByText('No analytics data')).toBeInTheDocument()
    expect(screen.getByTestId('flow-wip-age')).toBeInTheDocument()
  })

  it('has no Beta badge in the title row and links the known limits in the footnote (#2647)', async () => {
    mockGetBoardAnalytics.mockReturnValue(new Promise(() => {}))
    renderTable(<AnalyticsView boardId={1} currentUserRole="member" boardName="Roadmap" />)
    expect(screen.queryByText('Beta')).not.toBeInTheDocument()
    expect(screen.queryByText(/data may be incomplete/)).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: /^Known limits/ })).toBeInTheDocument()
  })
})

describe('AnalyticsView Export CSV in the filter bar (#2261)', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('exports the heatmap rows in the current mode, named for the mode and period', async () => {
    vi.clearAllMocks()
    mockGetBoardAnalytics.mockResolvedValue({
      days: 90, columns: ['To Do'], done_columns: [],
      swimlanes: [{
        id: 1, name: 'Customer A', avg_days_per_column: { 'To Do': 5 }, is_outlier: {},
        age_avg_days_per_column: { 'To Do': 8 }, throughput_avg_days_per_column: { 'To Do': 3 },
        deal_velocity_days: 12, stalled_cards: [],
      }],
      stalled_threshold_days: 7, staleness_threshold_days: 14, stale_warning_pct: 50,
    })
    const blobs: Blob[] = []
    URL.createObjectURL = vi.fn((blob: Blob) => { blobs.push(blob); return 'blob:x' }) as never
    URL.revokeObjectURL = vi.fn()
    const names: string[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download) })
    const user = userEvent.setup()
    renderTable(<AnalyticsView boardId={1} currentUserRole="admin" />)
    await user.click(await screen.findByRole('button', { name: 'Export CSV' }))
    await user.click(screen.getByRole('button', { name: 'In period' }))
    await user.click(screen.getByRole('button', { name: 'Export CSV' }))
    expect(names).toEqual(['analytics-age-90d.csv', 'analytics-throughput-90d.csv'])
    const read = (blob: Blob) => new Promise<string>((resolve) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result as string)
      reader.readAsText(blob)
    })
    expect(await read(blobs[0])).toBe('Swimlane,"Current (To Do, days)",Velocity (days),Stalled cards\nCustomer A,8,12,0')
    expect(await read(blobs[1])).toBe('Swimlane,"In period (last 90d) (To Do, days)",Velocity (days),Stalled cards\nCustomer A,3,12,0')
  })
})
