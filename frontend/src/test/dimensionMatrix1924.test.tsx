import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { EscapeLowerHandlers } from './escapeSelectionProbe'
import { render, renderHook, screen, within, fireEvent, waitFor, act } from '@testing-library/react'
import DimensionMatrixView, { type DimensionMatrixViewProps } from '../components/Board/DimensionMatrixView'
import type { DimensionMatrix } from '../types'
import {
  ageText, BOARD_ORDER, cellAgeDays, cellLabel, cycleDimSort, entryText, gridMove, groupHeader, isCellStale,
  matrixQueryParams, loadMatrixView, DEFAULT_MATRIX_VIEW, rowHealth, showingText, toggleSeg,
} from '../utils/dimensionMatrix'
import { useDimensionMatrix } from '../hooks/useDimensionMatrix'
import { loadShowMode, saveShowMode } from '../utils/childrenMode'

const getDimensionMatrix = vi.fn()
vi.mock('../api/boards', () => ({ getDimensionMatrix: (...a: unknown[]) => getDimensionMatrix(...a) }))

const NOW = Date.parse('2026-11-28T12:00:00Z')
const daysAgo = (n: number) => new Date(NOW - n * 86_400_000).toISOString()

const defs = [
  { id: 11, uid: 'f-sec', name: 'Security review', field_type: 'dropdown', choices: ['In review', 'Passed'], position: 0, is_dimension: true, choice_resolutions: { Passed: 'satisfied' } },
  { id: 12, uid: 'f-fit', name: 'Technical fit', field_type: 'dropdown', choices: ['Pending', 'Approved'], position: 1, is_dimension: true, choice_resolutions: { Approved: 'satisfied' } },
  { id: 13, uid: 'f-note', name: 'Notes', field_type: 'text', choices: [], position: 2, is_dimension: false, choice_resolutions: {} },
]
const priya = { id: 7, username: 'priya', display_name: 'Priya Raman', avatar_url: null }

function makeBoard(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    staleness_threshold_days: 14,
    columns: [
      { id: 1, name: 'Build', entry_requirements: [] },
      { id: 2, name: 'Demo', entry_enforcement: 'block', entry_requirements: [{ uid: 'r1', field_uid: 'f-sec', field_set_uid: null, operator: 'is_done', operand: null, position: 0 }] },
    ],
    swimlanes: [{ id: 5, name: 'EMEA', not_applicable_field_ids: [] }, { id: 6, name: 'APAC', not_applicable_field_ids: [12] }],
    members: [{ id: 1, user: priya, role: 'member' }],
    custom_field_definitions: defs,
    cards: [
      {
        id: 101, title: 'Fix login', description: 'Login fails on Safari\nmore', swimlane: 5,
        custom_field_values: [{ field_definition: 11, value: 'In review' }, { field_definition: 12, value: 'Approved' }],
        dimension_plans: [{ field_id: 11, owner: priya, next_action: 'Book the review', target_date: '2026-11-20', updated_at: daysAgo(5) }],
      },
      { id: 102, title: 'Add SSO', description: '', swimlane: 6, custom_field_values: [{ field_definition: 12, value: 'Pending' }], dimension_plans: [] },
    ],
    ...overrides,
  } as unknown as DimensionMatrixViewProps['board']
}

function page(overrides: Partial<DimensionMatrix> = {}): DimensionMatrix {
  return {
    dims: [11, 12],
    rows: [
      {
        id: 101, title: 'Fix login', column: 1, swimlane: 5, assignee: 7, priority: 'high', due_date: null, is_blocked: false,
        column_entered_at: daysAgo(30), needs_attention: 1, sitting_days: 2, child_count: null,
        dimensions: {
          '11': { value: 'In review', resolution: 'open', changed_at: daysAgo(20), owner_id: 7, target_date: '2026-11-20', needs_attention: true, lane_rule: false, blocks_column_id: 2 },
          '12': { value: 'Approved', resolution: 'done', changed_at: daysAgo(0), owner_id: null, target_date: null, needs_attention: false, lane_rule: false, blocks_column_id: null },
        },
      },
      {
        id: 102, title: 'Add SSO', column: 2, swimlane: 6, assignee: null, priority: 'low', due_date: null, is_blocked: false,
        column_entered_at: daysAgo(3), needs_attention: 0, sitting_days: 30, child_count: 4,
        dimensions: {
          '11': { value: null, resolution: 'not_set', changed_at: null, owner_id: null, target_date: null, needs_attention: false, lane_rule: false, blocks_column_id: null },
          '12': { value: 'Pending', resolution: 'not_applicable', changed_at: daysAgo(1), owner_id: null, target_date: null, needs_attention: false, lane_rule: true, blocks_column_id: null },
        },
      },
    ],
    counts: { '11': { open: 1, done: 0, na: 0, unset: 1 }, '12': { open: 0, done: 1, na: 1, unset: 0 } },
    groups: [{ key: 1, total: 1, not_ready: 1, next_column_id: 2 }, { key: 2, total: 1, not_ready: 0, next_column_id: null }],
    total: 60,
    next_cursor: 'c2',
    ...overrides,
  }
}

const filters = { search: '', assigneeIds: [], labelIds: [], priorities: [], dimension: {} }

/** Owns the shared dimension filter the way BoardView does (#2746): a header segment toggles it, a chip drops one part. */
function StatefulMatrix(props: Partial<DimensionMatrixViewProps> & { onFilters?: (f: Record<number, unknown>) => void }) {
  const [dimension, setDimension] = React.useState<DimensionMatrixViewProps['filters']['dimension']>(props.filters?.dimension ?? {})
  const { onFilters: _ignored, ...rest } = props
  void _ignored
  return (
    <DimensionMatrixView
      board={makeBoard()}
      isAdmin={false}
      now={NOW}
      todayStr="2026-03-10"
      onOpenCard={vi.fn()}
      onBackToCards={vi.fn()}
      onSetUpDimensions={vi.fn()}
      onClearFilters={() => setDimension({})}
      onToggleResolution={(fid, res) => setDimension((d) => {
        const cur = d[fid] ?? { resolutions: [], unassigned: false, stale: false }
        const resolutions = cur.resolutions.includes(res) ? cur.resolutions.filter((r) => r !== res) : [...cur.resolutions, res]
        return { ...d, [fid]: { ...cur, resolutions } }
      })}
      onSetDimensionFilter={(fid, next) => setDimension((d) => { const o = { ...d, [fid]: next }; if (!next.resolutions.length && !next.unassigned && !next.stale) delete o[fid]; return o })}
      {...rest}
      filters={{ ...filters, ...props.filters, dimension }}
    />
  )
}

function renderMatrix(props: Partial<DimensionMatrixViewProps> = {}) {
  const handlers = { onOpenCard: vi.fn(), onBackToCards: vi.fn(), onSetUpDimensions: vi.fn(), onClearFilters: vi.fn() }
  render(<StatefulMatrix {...handlers} {...props} />)
  return handlers
}

/** The query string of the nth call (default: the last). */
const qs = (n = getDimensionMatrix.mock.calls.length - 1) => (getDimensionMatrix.mock.calls[n][1] as URLSearchParams).toString()

beforeEach(() => {
  getDimensionMatrix.mockReset()
  getDimensionMatrix.mockResolvedValue(page())
  localStorage.clear()
  // The scope defaults on (#2746); the older assertions below read the whole board.
  localStorage.setItem('board:1:matrix-view', JSON.stringify({ outstanding: false }))
})

describe('dimensionMatrix utils (#1924)', () => {
  it('maps sort, group, segments and shared filters to the query string', () => {
    const p = matrixQueryParams({
      dims: [12, 11], sort: { kind: 'dim', fieldId: 11, by: 'age' }, group: 'lane',
      seg: { 11: ['open', 'not_set'], 12: ['done'] }, search: ' login ', assignees: [7], labels: [3, 4], priorities: ['high'],
    }, 'abc')
    expect(p.get('dims')).toBe('12,11')
    expect(p.get('sort')).toBe('11:age')
    expect(p.get('group')).toBe('lane')
    expect(p.getAll('seg')).toEqual(['11:open,not_set', '12:done'])
    expect(p.get('search')).toBe('login')
    expect(p.get('assignee')).toBe('7')
    expect(p.get('label')).toBe('3,4')
    expect(p.get('priority')).toBe('high')
    expect(p.get('cursor')).toBe('abc')
    expect(p.get('page_size')).toBe('50')
    const plain = matrixQueryParams({ sort: BOARD_ORDER, group: 'none', seg: {} })
    expect(plain.toString()).toBe('group=none&page_size=50')
    expect(matrixQueryParams({ sort: { kind: 'attention' }, group: 'none', seg: {} }).get('sort')).toBe('attention')
    expect(matrixQueryParams({ sort: { kind: 'sitting' }, group: 'none', seg: {} }).get('sort')).toBe('sitting')
  })

  it('cycles a header sort Oldest in state, State, off, and toggles segments', () => {
    const a = cycleDimSort(BOARD_ORDER, 11)
    expect(a).toEqual({ kind: 'dim', fieldId: 11, by: 'age' })
    const b = cycleDimSort(a, 11)
    expect(b).toEqual({ kind: 'dim', fieldId: 11, by: 'state' })
    expect(cycleDimSort(b, 11)).toEqual(BOARD_ORDER)
    expect(cycleDimSort(b, 12)).toEqual({ kind: 'dim', fieldId: 12, by: 'age' })
    const s = toggleSeg({}, 11, 'open')
    expect(s).toEqual({ 11: ['open'] })
    expect(toggleSeg(s, 11, 'done')).toEqual({ 11: ['open', 'done'] })
    expect(toggleSeg(s, 11, 'open')).toEqual({})
  })

  it('derives age, stale, health, entry and group text', () => {
    const row = page().rows[1]
    expect(cellAgeDays(row.dimensions['11'], row, NOW)).toBe(3)
    expect(cellAgeDays({ ...row.dimensions['12'], changed_at: null }, row, NOW)).toBeNull()
    expect(cellAgeDays({ ...row.dimensions['12'], changed_at: 'nope' }, row, NOW)).toBeNull()
    expect(ageText(0)).toBe('Today')
    expect(ageText(4)).toBe('4 d')
    expect(ageText(null)).toBe('Age unknown')
    expect(isCellStale(row.dimensions['11'], 14, 14)).toBe(true)
    expect(isCellStale(row.dimensions['11'], 13, 14)).toBe(false)
    expect(isCellStale(row.dimensions['12'], 99, 14)).toBe(false)
    expect(rowHealth({ needs_attention: 2, sitting_days: 1 }, 14)).toEqual({ tone: 'warning', text: '2 need attention' })
    expect(rowHealth({ needs_attention: 1, sitting_days: 1 }, 14).text).toBe('1 needs attention')
    expect(rowHealth({ needs_attention: 0, sitting_days: 20 }, 14).text).toBe('Sitting 20 d')
    expect(rowHealth({ needs_attention: 0, sitting_days: null }, 14).text).toBe('Moving')
    expect(rowHealth({ needs_attention: 0, sitting_days: 400 }, null).text).toBe('Moving')
    expect(entryText({ uid: 'f-sec' }, makeBoard().columns)).toBe('Entry to Demo')
    expect(entryText({ uid: 'f-fit' }, makeBoard().columns)).toBe('No entry requirement')
    // #3519: a Warn rule still names its column; one that is off is saved but never checked.
    const withMode = (mode: 'warn' | 'hard' | null) => makeBoard().columns.map((c) => (c.id === 2 ? { ...c, entry_enforcement: mode } : c))
    expect(entryText({ uid: 'f-sec' }, withMode('warn'))).toBe('Entry to Demo')
    expect(entryText({ uid: 'f-sec' }, withMode('hard'))).toBe('Entry to Demo')
    expect(entryText({ uid: 'f-sec' }, withMode(null))).toBe('No entry requirement')
    const names = { column: (id: number) => (id === 2 ? 'Demo' : 'Build'), lane: () => 'APAC', field: () => 'Technical fit' }
    expect(groupHeader({ key: 1, total: 10, not_ready: 4, next_column_id: 2 }, 'column', names)).toEqual({ title: 'Build · 10 cards', note: 'Entry to Demo: 4 of 10 not ready', warning: true })
    expect(groupHeader({ key: 2, total: 1, not_ready: 0, next_column_id: null }, 'column', names)).toEqual({ title: 'Demo · 1 card', note: null, warning: false })
    expect(groupHeader({ key: 6, total: 2, not_ready: 0, not_applicable_field_ids: [12] }, 'lane', names).note).toBe('Not applicable here: Technical fit')
    expect(showingText(1, 1)).toBe('Showing 1 of 1 card')
  })

  it('names a cell in the spec order and never says "satisfied" or "No owner"', () => {
    const row = page().rows[0]
    const label = cellLabel({ dimension: 'Security review', cell: row.dimensions['11'], days: 20, stale: true, ownerInitials: null, owner: null, blocksColumn: 'Demo', card: 'Fix login' })
    expect(label).toBe('Security review, In review, 20 d, Unassigned, open, 20 days, stale, blocks entry to Demo, Fix login')
    const na = cellLabel({ dimension: 'Technical fit', cell: page().rows[1].dimensions['12'], days: 1, stale: false, ownerInitials: null, owner: null, blocksColumn: null, card: 'Add SSO' })
    expect(na).toBe('Technical fit, Not applicable, Lane rule, Add SSO')
    const done = cellLabel({ dimension: 'Technical fit', cell: row.dimensions['12'], days: 0, stale: false, ownerInitials: 'P', owner: 'Priya', blocksColumn: null, card: 'Fix login' })
    expect(done).toBe('Technical fit, Approved, Today, done, Fix login')
    expect(`${label}${na}${done}`).not.toMatch(/satisfied|No owner/)
  })

  it('moves the roving focus by arrows, Home/End, Ctrl+Home/End and pages', () => {
    const size = { rows: 30, cols: 4 }
    expect(gridMove('ArrowRight', false, { row: 0, col: 3 }, size)).toEqual({ row: 0, col: 3 })
    expect(gridMove('ArrowLeft', false, { row: 0, col: 2 }, size)).toEqual({ row: 0, col: 1 })
    expect(gridMove('ArrowUp', false, { row: 0, col: 2 }, size)).toEqual({ row: 0, col: 2 })
    expect(gridMove('Home', false, { row: 5, col: 2 }, size)).toEqual({ row: 5, col: 0 })
    expect(gridMove('End', true, { row: 5, col: 2 }, size)).toEqual({ row: 29, col: 3 })
    expect(gridMove('Home', true, { row: 5, col: 2 }, size)).toEqual({ row: 0, col: 0 })
    expect(gridMove('PageDown', false, { row: 25, col: 1 }, size)).toEqual({ row: 29, col: 1 })
    expect(gridMove('PageUp', false, { row: 5, col: 1 }, size)).toEqual({ row: 0, col: 1 })
    expect(gridMove('a', false, { row: 0, col: 0 }, size)).toBeNull()
  })

  it('remembers the Matrix layout per board', () => {
    saveShowMode(9, 'matrix')
    expect(loadShowMode(9)).toBe('matrix')
    saveShowMode(9, 'cards')
    expect(loadShowMode(9)).toBe('cards')
  })
})

describe('DimensionMatrixView (#1924)', () => {
  // Both fixture rows are in view; row 102 (column 2) has no open attention, so its health is the sitting rule.
  it.each([
    ['a 30-day column at day 14 is not sitting', { effective_staleness_threshold_days: 30 }, 14, 'Moving'],
    ['a 30-day column at day 30 is sitting', { effective_staleness_threshold_days: 30 }, 30, 'Sitting 30 d'],
    ['a never-stale column is never sitting', { effective_staleness_threshold_days: null }, 400, 'Moving'],
    ['a done column is never sitting', { is_done: true, effective_staleness_threshold_days: null }, 400, 'Moving'],
    ['a done column from a pre-1.3 payload (no effective threshold) is never sitting (#3056)', { is_done: true }, 400, 'Moving'],
    ['an unknown column is never sitting', { id: 99 }, 400, 'Moving'],
  ])('judges "sitting" by the row\'s column: %s (#2918)', async (_name, over, days, text) => {
    const data = page()
    data.rows[1].sitting_days = days
    getDimensionMatrix.mockResolvedValue(data)
    const base = makeBoard()
    renderMatrix({ board: makeBoard({ columns: [base.columns[0], { ...base.columns[1], ...over }] }) })
    const title = await screen.findByText('Add SSO')
    expect(title.closest('[role="row"]')).toHaveTextContent(text)
  })

  it('re-reads in place when the set of dimensions changes (#2830)', async () => {
    const handlers = { onOpenCard: vi.fn(), onBackToCards: vi.fn(), onSetUpDimensions: vi.fn(), onClearFilters: vi.fn(), onToggleResolution: vi.fn(), onSetDimensionFilter: vi.fn() }
    const board = makeBoard()
    const view = render(<DimensionMatrixView board={board} isAdmin={false} filters={filters} now={NOW} todayStr="2026-03-10" {...handlers} />)
    expect(await screen.findByText('Fix login')).toBeInTheDocument()
    expect(getDimensionMatrix).toHaveBeenCalledTimes(1)
    const fewer = { ...board, custom_field_definitions: board.custom_field_definitions.map((d) => (d.id === 12 ? { ...d, is_dimension: false } : d)) }
    view.rerender(<DimensionMatrixView board={fewer} isAdmin={false} filters={filters} now={NOW} todayStr="2026-03-10" {...handlers} />)
    await waitFor(() => expect(getDimensionMatrix).toHaveBeenCalledTimes(2))
    // In place: the loaded rows stay on screen while it re-reads, and the page size is the loaded count.
    expect(screen.getByText('Fix login')).toBeInTheDocument()
    expect(qs()).toBe('group=column&page_size=2')
  })

  it('drops its sort, segment and shown columns for a dimension that goes away (#2830)', async () => {
    const handlers = { onOpenCard: vi.fn(), onBackToCards: vi.fn(), onSetUpDimensions: vi.fn(), onClearFilters: vi.fn(), onToggleResolution: vi.fn(), onSetDimensionFilter: vi.fn() }
    const board = makeBoard()
    const view = render(<DimensionMatrixView board={board} isAdmin={false} filters={filters} now={NOW} todayStr="2026-03-10" {...handlers} />)
    await screen.findByText('Fix login')
    // Show only the second dimension (11 hidden), then sort and segment by it.
    fireEvent.click(screen.getByRole('button', { name: 'Checks 2 of 2' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Security review' }))
    const header = await screen.findByTestId('matrix-header-12')
    const name = board.custom_field_definitions.find((d) => d.id === 12)!.name
    fireEvent.click(within(header).getByRole('button', { name: `Sort by ${name}: off` }))
    expect(qs()).toContain('dims=12')
    const off = { ...board, custom_field_definitions: board.custom_field_definitions.map((d) => (d.id === 12 ? { ...d, is_dimension: false } : d)) }
    view.rerender(<DimensionMatrixView board={off} isAdmin={false} filters={filters} now={NOW} todayStr="2026-03-10" {...handlers} />)
    await waitFor(() => expect(qs()).toBe('group=column&page_size=50'))
    expect(await screen.findByText('A check was removed; its sort was cleared')).toBeInTheDocument()
  })

  it('renders the table from the endpoint response', async () => {
    renderMatrix()
    expect(await screen.findByText('Fix login')).toBeInTheDocument()
    expect(qs(0)).toBe('group=column&page_size=50')
    expect(getDimensionMatrix.mock.calls[0][0]).toBe(1)
    const grid = screen.getByRole('grid', { name: 'Matrix of cards and checks' })
    expect(grid).toHaveAttribute('aria-readonly', 'true')
    expect(grid).toHaveAttribute('aria-rowcount', '61')
    // Only dimension fields become columns; Notes is not one.
    expect(screen.getByTestId('matrix-header-11')).toHaveTextContent('Security review')
    expect(screen.getByTestId('matrix-header-11')).toHaveTextContent('Entry to Demo')
    expect(screen.getByTestId('matrix-header-12')).toHaveTextContent('No entry requirement')
    expect(screen.queryByText('Notes')).toBeNull()
    expect(screen.getByTestId('matrix-showing')).toHaveTextContent('Showing 2 of 60 cards')
    const cell = screen.getByRole('gridcell', { name: /^Security review, In review, 20 d, PR, open, 20 days, stale, Priya Raman, blocks entry to Demo, Fix login$/ })
    expect(cell).toHaveTextContent('PR')
    expect(within(cell).getByTestId('matrix-lock')).toBeInTheDocument()
    expect(screen.getByText('1 needs attention')).toBeInTheDocument()
    expect(screen.getByText('1 needs attention').querySelector('[data-status-icon="warning"]')).not.toBeNull()
    expect(screen.getByText('Sitting 30 d')).toBeInTheDocument()
    expect(screen.getByText('4 children')).toBeInTheDocument()
    // Not set reads its age from column entry; done hides the owner.
    const unset = screen.getByRole('gridcell', { name: 'Security review, Not set, 3 d, Unassigned, 3 days, Add SSO' })
    expect(unset).toHaveTextContent('Unassigned')
    expect(screen.getByRole('gridcell', { name: 'Technical fit, Approved, Today, done, Fix login' })).not.toHaveTextContent('Unassigned')
    // Column grouping is the default: group header rows carry the not-ready note.
    const groups = screen.getAllByTestId('matrix-group-row')
    expect(groups[0]).toHaveTextContent('Build · 1 card')
    expect(groups[0]).toHaveTextContent('Entry to Demo: 1 of 1 not ready')
    expect(document.body.textContent).not.toMatch(/satisfied|No owner/)
  })

  it('names every cell with its visible text, in order (WCAG 2.5.3, #3313)', async () => {
    renderMatrix()
    await screen.findByRole('gridcell', { name: /^Security review, In review/ })
    // Punctuation and spacing do not count, as in axe's label-content-name-mismatch.
    const words = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
    const cells = screen.getAllByTestId('matrix-cell')
    expect(cells.length).toBeGreaterThan(1)
    for (const cell of cells) {
      // `textContent` joins text nodes with nothing between them, so this also pins the spaces in the markup.
      expect(words(cell.getAttribute('aria-label')!)).toContain(words(cell.textContent!))
    }
  })

  it('renders a lane-rule cell as not applicable with "Lane rule" in place of the age', async () => {
    renderMatrix()
    const cell = await screen.findByRole('gridcell', { name: 'Technical fit, Not applicable, Lane rule, Add SSO' })
    expect(cell).toHaveAttribute('data-resolution', 'not_applicable')
    expect(cell).toHaveTextContent('Not applicable')
    expect(cell).toHaveTextContent('Lane rule')
    expect(cell).not.toHaveTextContent('Unassigned')
  })

  it('the sort button name starts with its visible text in every state (label-in-name, #3308)', async () => {
    renderMatrix()
    await screen.findByText('Fix login')
    const header = screen.getByTestId('matrix-header-11')
    for (let i = 0; i < 3; i++) {
      const btn = within(header).getByRole('button', { name: /^(Sort|Age ↓|State ↓)/ })
      const visible = btn.textContent as string
      expect(btn.getAttribute('aria-label')?.startsWith(visible)).toBe(true)
      expect(btn.getAttribute('aria-label')).toContain('Security review')
      fireEvent.click(btn)
      await waitFor(() => expect(within(header).getByRole('button', { name: /^(Sort|Age ↓|State ↓)/ }).textContent).not.toBe(visible))
    }
  })

  it('maps the header sort and count buttons to sort and seg params', async () => {
    renderMatrix()
    await screen.findByText('Fix login')
    const header = screen.getByTestId('matrix-header-11')
    fireEvent.click(within(header).getByRole('button', { name: 'Sort by Security review: off' }))
    await waitFor(() => expect(qs()).toContain('sort=11%3Aage'))
    fireEvent.click(within(header).getByRole('button', { name: 'Age ↓, sort by Security review: Oldest in state' }))
    await waitFor(() => expect(qs()).toContain('sort=11%3Astate'))
    expect(within(header).getByRole('button', { name: 'State ↓, sort by Security review: State' })).toBeInTheDocument()
    const open = within(header).getByRole('button', { name: '1 open' })
    fireEvent.click(open)
    await waitFor(() => expect(new URLSearchParams(qs()).getAll('seg')).toEqual(['11:open']))
    expect(within(screen.getByTestId('matrix-header-11')).getByRole('button', { name: '1 open' })).toHaveAttribute('aria-pressed', 'true')
    // The segment is a chip that removes itself.
    fireEvent.click(await screen.findByRole('button', { name: 'Remove filter Security review: open' }))
    await waitFor(() => expect(new URLSearchParams(qs()).getAll('seg')).toEqual([]))
    // A zero count stays visible but is disabled and out of the Tab order.
    const zero = within(screen.getByTestId('matrix-header-11')).getByRole('button', { name: '0 done' })
    expect(zero).toHaveAttribute('aria-disabled', 'true')
    expect(zero).toHaveAttribute('tabindex', '-1')
    const before = getDimensionMatrix.mock.calls.length
    fireEvent.click(zero)
    expect(getDimensionMatrix.mock.calls.length).toBe(before)
  })

  it('passes the shared filters through', async () => {
    renderMatrix({ filters: { search: 'sso', assigneeIds: [7, -1], labelIds: [3], priorities: ['low'], dimension: {} } })
    await screen.findByText('Fix login')
    expect(qs(0)).toBe('group=column&search=sso&assignee=7%2Cnone&label=3&label_match=all&priority=low&page_size=50')
  })

  it('passes the rest of the Filter panel through (#3075)', async () => {
    renderMatrix({ filters: {
      search: '', assigneeIds: [], labelIds: [3, 4], priorities: [], dimension: {}, labelJoin: 'or', dueDate: 'this_week',
      dueRange: { from: '2026-03-01', to: '2026-03-31' }, blockedOnly: true, plannedFilter: 'hide', cardJoin: 'or', laneIds: [20],
    } })
    await screen.findByText('Fix login')
    expect(qs(0)).toBe('group=column&label=3%2C4&due_from=2026-03-10&due_to=2026-03-16&blocked=true&planned=hide&join=or&lane=20&page_size=50')
  })

  // The board reads today and this week in the user's time zone; the endpoint's presets read the instance's.
  it.each([
    ['today', { dueDate: 'today' as const }, 'due_from=2026-12-28&due_to=2026-12-28'],
    ['this week, to today + 6 across a year end', { dueDate: 'this_week' as const }, 'due_from=2026-12-28&due_to=2027-01-03'],
    ['this week narrowed by a stored range', { dueDate: 'this_week' as const, dueRange: { from: '2026-12-30', to: '2027-02-01' } }, 'due_from=2026-12-30&due_to=2027-01-03'],
    ['overdue stays a preset', { dueDate: 'overdue' as const }, 'due=overdue'],
    ['no due date stays a preset', { dueDate: 'none' as const }, 'due=none'],
    ['a Custom range alone', { dueRange: { to: '2027-01-31' } }, 'due_to=2027-01-31'],
  ])('sends the due filter from the board\'s today: %s (#3075)', async (_case, due, expected) => {
    renderMatrix({ todayStr: '2026-12-28', filters: { search: '', assigneeIds: [], labelIds: [], priorities: [], dimension: {}, ...due } })
    await screen.findByRole('grid')
    expect(qs(0)).toBe(`group=column&${expected}&page_size=50`)
  })

  it('a lane filter that keeps no lane matches nothing (#3075)', async () => {
    renderMatrix({ filters: { search: '', assigneeIds: [], labelIds: [], priorities: [], dimension: {}, laneIds: [] } })
    await screen.findByText('Fix login')
    expect(qs(0)).toBe('group=column&lane=0&page_size=50')
  })

  it('sends only Unassigned as assignee=none', async () => {
    renderMatrix({ filters: { search: '', assigneeIds: [-1], labelIds: [], priorities: [], dimension: {} } })
    await screen.findByText('Fix login')
    expect(qs(0)).toBe('group=column&assignee=none&page_size=50')
  })

  it('pages with next_cursor and moves focus to the first new row', async () => {
    renderMatrix()
    await screen.findByText('Fix login')
    const more = page({
      rows: [{ ...page().rows[0], id: 103, title: 'Rotate keys', column: 2 }],
      next_cursor: null,
    })
    getDimensionMatrix.mockResolvedValueOnce(more)
    fireEvent.click(screen.getByRole('button', { name: 'Show 50 more' }))
    expect(await screen.findByText('Rotate keys')).toBeInTheDocument()
    expect(new URLSearchParams(qs()).get('cursor')).toBe('c2')
    expect(screen.getByText('Fix login')).toBeInTheDocument()
    await waitFor(() => expect(document.activeElement).toHaveTextContent('Rotate keys'))
    expect(screen.queryByRole('button', { name: /more$/ })).toBeNull()
  })

  it('keeps loaded rows and offers Retry when a page fails', async () => {
    renderMatrix()
    await screen.findByText('Fix login')
    getDimensionMatrix.mockRejectedValueOnce(new Error('boom'))
    fireEvent.click(screen.getByRole('button', { name: 'Show 50 more' }))
    expect(await screen.findByText(/Couldn.t load more cards/)).toBeInTheDocument()
    expect(screen.getByText('Fix login')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(new URLSearchParams(qs()).get('cursor')).toBe('c2'))
  })

  it('opens the peek on the clicked dimension and returns focus on Esc', async () => {
    const h = renderMatrix()
    const cell = await screen.findByRole('gridcell', { name: /^Security review, In review/ })
    fireEvent.click(cell)
    const peek = screen.getByRole('complementary', { name: 'Card peek: Fix login' })
    expect(peek).toHaveTextContent('EMEA · Build')
    expect(peek).toHaveTextContent('Login fails on Safari')
    expect(peek).toHaveTextContent('1 check needs attention')
    expect(within(peek).getByText('1 check needs attention').querySelector('[data-status-icon="warning"]')).not.toBeNull()
    expect(peek).toHaveTextContent('1 of 2 done · 1 needs attention')
    const block = within(peek).getByTestId('peek-dimension-11')
    expect(block).toHaveTextContent('In this state')
    expect(block).toHaveTextContent('Priya Raman')
    expect(block).toHaveTextContent('Book the review')
    expect(block).toHaveTextContent('Nov 20, passed')
    expect(within(peek).getByTestId('peek-dimension-12')).not.toHaveTextContent('In this state')
    // Next moves to the next card, keeping the dimension.
    fireEvent.click(within(peek).getByRole('button', { name: 'Next card' }))
    const next = screen.getByRole('complementary', { name: 'Card peek: Add SSO' })
    expect(within(next).getByTestId('peek-dimension-12')).toHaveTextContent('Not applicable in APAC')
    fireEvent.click(within(next).getByRole('button', { name: 'Previous card' }))
    fireEvent.click(within(screen.getByRole('complementary')).getByRole('button', { name: 'Open card' }))
    expect(h.onOpenCard).toHaveBeenCalledWith(101)
    fireEvent.keyDown(screen.getByRole('complementary'), { key: 'Escape' })
    expect(screen.queryByRole('complementary')).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('gridcell', { name: /^Security review, In review/ })))
  })

  it('Escape in the peek closes only the peek; from outside it, Escape goes to the board (#2826)', async () => {
    const lower = vi.fn()
    render(<EscapeLowerHandlers onLower={lower} />)
    renderMatrix()
    const cell = await screen.findByRole('gridcell', { name: /^Security review, In review/ })
    fireEvent.click(cell)
    const peek = screen.getByRole('complementary')
    // Focus still outside the peek: it stays open and the board handlers get the key.
    cell.focus()
    fireEvent.keyDown(cell, { key: 'Escape' })
    expect(screen.getByRole('complementary')).toBeInTheDocument()
    expect(lower).toHaveBeenCalled()
    lower.mockClear()
    within(peek).getByRole('button', { name: 'Back to matrix' }).focus()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('complementary')).toBeNull()
    expect(lower).not.toHaveBeenCalled()
  })

  it('an open Dimensions menu outranks the peek and the board handlers (#2826)', async () => {
    const lower = vi.fn()
    render(<EscapeLowerHandlers onLower={lower} />)
    renderMatrix()
    fireEvent.click(await screen.findByRole('gridcell', { name: /^Security review, In review/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Checks 2 of 2' }))
    within(screen.getByRole('complementary')).getByRole('button', { name: 'Back to matrix' }).focus()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Checks' })).toBeNull()
    expect(screen.getByRole('complementary')).toBeInTheDocument()
    expect(lower).not.toHaveBeenCalled()
  })

  it('moves by keyboard with one Tab stop and opens the peek on Enter', async () => {
    renderMatrix()
    await screen.findByText('Fix login')
    const grid = screen.getByRole('grid')
    const focusable = grid.querySelectorAll('[role="gridcell"][tabindex="0"], [role="rowheader"][tabindex="0"]')
    expect(focusable).toHaveLength(1)
    const first = focusable[0] as HTMLElement
    first.focus()
    fireEvent.keyDown(first, { key: 'ArrowRight' })
    expect(document.activeElement).toHaveAttribute('data-c', '1')
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement).toHaveAccessibleName('Security review, Not set, 3 d, Unassigned, 3 days, Add SSO')
    fireEvent.keyDown(document.activeElement!, { key: 'End' })
    expect(document.activeElement).toHaveAttribute('data-c', '2')
    expect(document.activeElement).toHaveAttribute('tabindex', '0')
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' })
    expect(screen.getByRole('complementary', { name: 'Card peek: Add SSO' })).toBeInTheDocument()
  })

  it('loads the next page on Page Down at the last loaded row', async () => {
    renderMatrix()
    await screen.findByText('Fix login')
    const first = screen.getByRole('grid').querySelector<HTMLElement>('[data-r="1"][data-c="0"]')!
    fireEvent.click(first)
    fireEvent.keyDown(screen.getByRole('complementary'), { key: 'Escape' })
    getDimensionMatrix.mockResolvedValueOnce(page({ rows: [{ ...page().rows[0], id: 104, title: 'Audit logs' }], next_cursor: null }))
    fireEvent.keyDown(first, { key: 'PageDown' })
    expect(await screen.findByText('Audit logs')).toBeInTheDocument()
  })

  it('changes sort and group from the toolbar', async () => {
    renderMatrix()
    await screen.findByText('Fix login')
    fireEvent.click(screen.getByRole('button', { name: /, Group$/ }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Swimlane' }))
    await waitFor(() => expect(qs()).toContain('group=lane'))
    fireEvent.click(screen.getByRole('button', { name: /, Sort$/ }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Needs attention first' }))
    await waitFor(() => expect(qs()).toContain('sort=attention'))
  })

  it('hides a dimension, dropping its sort but keeping the shared filter, and hides the key', async () => {
    renderMatrix()
    await screen.findByText('Fix login')
    fireEvent.click(within(screen.getByTestId('matrix-header-11')).getByRole('button', { name: 'Sort by Security review: off' }))
    fireEvent.click(await within(screen.getByTestId('matrix-header-11')).findByRole('button', { name: '1 open' }))
    await waitFor(() => expect(qs()).toContain('seg=11'))
    fireEvent.click(screen.getByRole('button', { name: 'Checks 2 of 2' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Security review' }))
    await waitFor(() => expect(new URLSearchParams(qs()).get('dims')).toBe('12'))
    // The filter is the board-wide Filter panel's (#2746): hiding the column keeps it, and its chip stays.
    expect(new URLSearchParams(qs()).getAll('seg')).toEqual(['11:open'])
    expect(screen.getByRole('button', { name: 'Remove filter Security review: open' })).toBeInTheDocument()
    expect(qs()).not.toContain('sort=')
    expect(screen.getByTestId('matrix-showing')).toHaveTextContent('Security review hidden; its sort was removed')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Security review' }))
    await waitFor(() => expect(new URLSearchParams(qs()).get('dims')).toBe('11,12'))
    fireEvent.click(screen.getByRole('button', { name: 'Move Technical fit left' }))
    await waitFor(() => expect(new URLSearchParams(qs()).get('dims')).toBe('12,11'))
    expect(screen.getByTestId('matrix-key')).toHaveTextContent('Not applicable')
    expect(screen.getByTestId('matrix-key')).toHaveTextContent('Required to enter a later column')
    fireEvent.click(screen.getByRole('button', { name: 'Hide key' }))
    expect(screen.queryByTestId('matrix-key')).toBeNull()
    expect(screen.getByRole('button', { name: 'Show key' })).toBeInTheDocument()
  })

  it('shows the no-dimensions state, with Set up checks for admins only', () => {
    const board = makeBoard({ custom_field_definitions: [defs[2]] })
    const h = renderMatrix({ board, isAdmin: true })
    expect(screen.getByText('This board has no checks yet')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Set up checks' }))
    expect(h.onSetUpDimensions).toHaveBeenCalled()
    expect(getDimensionMatrix).not.toHaveBeenCalled()
  })

  it('tells a member to ask a board admin', () => {
    renderMatrix({ board: makeBoard({ custom_field_definitions: [] }) })
    expect(screen.getByText('Ask a board admin to add one.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Set up checks' })).toBeNull()
  })

  it('shows skeleton rows while loading, with headers drawn from the field list', () => {
    getDimensionMatrix.mockReturnValue(new Promise(() => {}))
    renderMatrix()
    expect(screen.getAllByTestId('matrix-skeleton-row')).toHaveLength(5)
    expect(screen.getByTestId('matrix-header-11')).toHaveTextContent('Security review')
    expect(within(screen.getByTestId('matrix-header-11')).getByRole('button', { name: '– open' })).toHaveAttribute('aria-disabled', 'true')
  })

  it('shows the no-results state with Clear filters and a one-click remove', async () => {
    getDimensionMatrix.mockResolvedValue(page({ rows: [], total: 0, groups: [], next_cursor: null }))
    const h = renderMatrix({ filters: { ...filters, search: 'zzz' } })
    expect(await screen.findByText('No cards match these filters')).toBeInTheDocument()
    expect(screen.getByTestId('matrix-header-11')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(h.onClearFilters).toHaveBeenCalled()
  })

  it('shows the load error with Try again and Back to Cards view', async () => {
    getDimensionMatrix.mockRejectedValueOnce(new Error('down'))
    const h = renderMatrix()
    expect(await screen.findByText(/Couldn.t load the matrix/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back to Cards view' }))
    expect(h.onBackToCards).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Fix login')).toBeInTheDocument()
    expect(getDimensionMatrix).toHaveBeenCalledTimes(2)
  })

  it('renders the phone list with a dimension in focus and text marks for the others', async () => {
    const h = renderMatrix({ phone: true })
    const list = await screen.findByTestId('matrix-phone')
    expect(screen.queryByRole('grid')).toBeNull()
    expect(within(list).getByText('Showing 60 cards · grouped by column · Security review in focus')).toBeInTheDocument()
    expect(list).toHaveTextContent('1 open · 0 done · 0 n/a · 1 not set')
    const card = within(list).getByRole('button', { name: /Fix login/ })
    expect(card).toHaveTextContent('Security review: In review · 20 d')
    expect(card).toHaveTextContent('stale')
    expect(card).toHaveTextContent('Technical fit')
    expect(card.querySelector('[data-status-icon="check"]')).not.toBeNull()
    // The done state must survive in text for screen readers, not only as an aria-hidden icon.
    expect(card).toHaveAccessibleName(/Done: Technical fit/)
    expect(within(list).getByText('Build')).toBeInTheDocument()
    fireEvent.click(within(list).getByRole('button', { name: 'Technical fit' }))
    expect(within(list).getByRole('button', { name: 'Technical fit' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(list).getByRole('button', { name: /Add SSO/ })).toHaveTextContent('Technical fit: Not applicable · Lane rule')
    expect(within(list).getByRole('button', { name: /Add SSO/ })).toHaveTextContent('◎ Security review')
    fireEvent.click(within(list).getByRole('button', { name: /Add SSO/ }))
    expect(h.onOpenCard).toHaveBeenCalledWith(102)
    getDimensionMatrix.mockResolvedValueOnce(page({ rows: [{ ...page().rows[0], id: 105, title: 'Phone page two' }], next_cursor: null }))
    fireEvent.click(within(list).getByRole('button', { name: 'Show 50 more' }))
    expect(await within(list).findByText('Phone page two')).toBeInTheDocument()
  })

  it('shows the phone load error with Try again', async () => {
    getDimensionMatrix.mockRejectedValueOnce(new Error('down'))
    renderMatrix({ phone: true })
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Fix login')).toBeInTheDocument()
  })

  it.each([['desktop', false], ['phone', true]])('offers no Try again past the time limit (%s)', async (_name, phone) => {
    getDimensionMatrix.mockRejectedValueOnce({ response: { status: 503, data: { code: 'analytics_timeout' }, headers: {} } })
    renderMatrix({ phone })
    expect(await screen.findByText(/This took longer than the server allows\. Ask your administrator\./)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })

  it.each([['desktop', false], ['phone', true]])('says the kept rows may be out of date when a live re-read fails (%s)', async (_name, phone) => {
    const view = (key: number) => <StatefulMatrix phone={phone} refreshKey={key} />
    const { rerender } = render(view(0))
    await screen.findByText('Fix login')
    expect(screen.getByTestId('matrix-stale')).toHaveTextContent('')
    getDimensionMatrix.mockRejectedValueOnce(new Error('down'))
    rerender(view(1))
    await waitFor(() => expect(screen.getByTestId('matrix-stale')).toHaveTextContent('These cards may be out of date.'))
    expect(screen.getByText('Fix login')).toBeInTheDocument()
    rerender(view(2))
    await waitFor(() => expect(screen.getByTestId('matrix-stale')).toHaveTextContent(''))
  })

  it.each([['desktop', false], ['phone', true]])('offers no Retry for a further page past the time limit (%s)', async (_name, phone) => {
    renderMatrix({ phone })
    await screen.findByText('Fix login')
    getDimensionMatrix.mockRejectedValueOnce({ response: { status: 503, data: { code: 'analytics_timeout' }, headers: {} } })
    fireEvent.click(screen.getByRole('button', { name: 'Show 50 more' }))
    expect(await screen.findByText(/This took longer than the server allows/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^(Retry|Show 50 more)$/ })).toBeNull()
  })

  const down = () => new Error('down')
  const deferred = () => {
    let resolve!: (v: unknown) => void
    let reject!: (e: unknown) => void
    const promise = new Promise((res, rej) => { resolve = res; reject = rej })
    return { promise, resolve, reject }
  }

  it.each([['desktop', false], ['phone', true]])('keeps Try again focused and busy until the retry lands (%s)', async (_name, phone) => {
    getDimensionMatrix.mockRejectedValueOnce(down())
    renderMatrix({ phone })
    const button = await screen.findByRole('button', { name: 'Try again' })
    if (phone) expect(screen.queryByText('Counts loading')).toBeNull()
    const first = deferred()
    getDimensionMatrix.mockReturnValueOnce(first.promise)
    button.focus()
    fireEvent.click(button)
    fireEvent.click(button)
    expect(screen.getByRole('button', { name: 'Try again' })).toBe(button)
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(document.activeElement).toBe(button)
    await act(async () => { first.reject(down()) })
    expect(screen.getByRole('button', { name: 'Try again' })).toBe(button)
    expect(button).not.toHaveAttribute('aria-disabled')
    expect(screen.getByText(/Couldn.t load the matrix/)).toBeInTheDocument()
    fireEvent.click(button)
    await screen.findByText('Fix login')
    expect(document.activeElement).not.toBe(document.body)
    expect(getDimensionMatrix).toHaveBeenCalledTimes(3)
  })

  it.each([['desktop', false], ['phone', true]])('keeps one button through a failed further page and its retry (%s)', async (_name, phone) => {
    renderMatrix({ phone })
    await screen.findByText('Fix login')
    const button = screen.getByRole('button', { name: 'Show 50 more' })
    getDimensionMatrix.mockRejectedValueOnce(down())
    button.focus()
    fireEvent.click(button)
    expect(await screen.findByText(/Couldn.t load more cards/)).toHaveAttribute('role', 'alert')
    expect(screen.getByRole('button', { name: 'Retry' })).toBe(button)
    const next = deferred()
    getDimensionMatrix.mockReturnValueOnce(next.promise)
    fireEvent.click(button)
    fireEvent.click(button)
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(document.activeElement).toBe(button)
    await act(async () => { next.resolve(page({ rows: [{ ...page().rows[0], id: 105, title: 'Page two' }], next_cursor: null })) })
    expect(await screen.findByText('Page two')).toBeInTheDocument()
    expect(document.activeElement).not.toBe(document.body)
  })

  it.each([['desktop', false], ['phone', true]])('moves focus to a row when a further page is past the time limit (%s)', async (_name, phone) => {
    renderMatrix({ phone })
    await screen.findByText('Fix login')
    getDimensionMatrix.mockRejectedValueOnce({ response: { status: 503, data: { code: 'analytics_timeout' }, headers: {} } })
    const button = screen.getByRole('button', { name: 'Show 50 more' })
    button.focus()
    fireEvent.click(button)
    await screen.findByText(/This took longer than the server allows/)
    await waitFor(() => expect(document.activeElement).not.toBe(document.body))
  })

  it.each([['desktop', false], ['phone', true]])('re-reads in place from Refresh on the out-of-date line (%s)', async (_name, phone) => {
    const view = (key: number) => <StatefulMatrix phone={phone} refreshKey={key} />
    const { rerender } = render(view(0))
    await screen.findByText('Fix login')
    getDimensionMatrix.mockRejectedValueOnce(down())
    rerender(view(1))
    const button = await screen.findByRole('button', { name: 'Refresh' })
    const next = deferred()
    getDimensionMatrix.mockReturnValueOnce(next.promise)
    button.focus()
    fireEvent.click(button)
    fireEvent.click(button)
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByText('Fix login')).toBeInTheDocument()
    await act(async () => { next.reject(down()) })
    expect(button).not.toHaveAttribute('aria-disabled')
    expect(document.activeElement).toBe(button)
    fireEvent.click(button)
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull())
    expect(document.activeElement).not.toBe(document.body)
    expect(getDimensionMatrix).toHaveBeenCalledTimes(4)
  })

  it.each([['desktop', false], ['phone', true]])('says analytics is busy while the first read and a further page wait (%s)', async (_name, phone) => {
    vi.useFakeTimers()
    const busy = { response: { status: 503, data: { code: 'analytics_busy' }, headers: { 'retry-after': '10' } } }
    const flush = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
    try {
      getDimensionMatrix.mockRejectedValueOnce(busy)
      renderMatrix({ phone })
      await flush(0)
      expect(screen.getAllByText('Analytics is busy. Trying again shortly.').length).toBeGreaterThan(0)
      await flush(20_000)
      expect(screen.queryByText('Analytics is busy. Trying again shortly.')).toBeNull()
      getDimensionMatrix.mockRejectedValueOnce(busy)
      fireEvent.click(screen.getByRole('button', { name: 'Show 50 more' }))
      await flush(0)
      expect(screen.getByText('Analytics is busy. Trying again shortly.')).toBeInTheDocument()
      await flush(20_000)
      expect(screen.queryByText('Analytics is busy. Trying again shortly.')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves Enter on a header count button to the button: it toggles its segment and opens no peek (#1924 ux-review)', async () => {
    renderMatrix()
    await screen.findByText('Fix login')
    const count = within(screen.getByTestId('matrix-header-11')).getByRole('button', { name: '1 open' })
    count.focus()
    fireEvent.keyDown(count, { key: 'Enter' })
    fireEvent.keyDown(count, { key: ' ' })
    fireEvent.keyDown(count, { key: 'ArrowRight' })
    expect(screen.queryByRole('complementary')).toBeNull()
    fireEvent.click(count)
    await waitFor(() => expect(new URLSearchParams(qs()).getAll('seg')).toEqual(['11:open']))
    expect(screen.queryByRole('complementary')).toBeNull()
    // The sort button is not swallowed either: its keydown is not default-prevented by the grid.
    const sort = within(screen.getByTestId('matrix-header-12')).getByRole('button', { name: 'Sort by Technical fit: off' })
    expect(fireEvent.keyDown(sort, { key: 'Enter' })).toBe(true)
    fireEvent.click(sort)
    await waitFor(() => expect(qs()).toContain('sort=12%3Aage'))
  })

  it('sizes the phone controls to 44px with max-sm:min-h-11', async () => {
    renderMatrix({ phone: true, board: makeBoard() })
    await screen.findByText('Fix login')
    for (const name of ['Hide key', 'Checks 2 of 2']) {
      expect(screen.getByRole('button', { name }).className).toContain('max-sm:min-h-11')
    }
  })

  it('sizes Try again and Back to Cards to 44px on a phone', async () => {
    getDimensionMatrix.mockRejectedValue(new Error('boom'))
    renderMatrix({ phone: true })
    expect((await screen.findByRole('button', { name: 'Try again' })).className).toContain('max-sm:min-h-11')
  })

  it('clears the hidden-dimension notice after about 3 seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      renderMatrix()
      await screen.findByText('Fix login')
      fireEvent.click(screen.getByRole('button', { name: 'Checks 2 of 2' }))
      fireEvent.click(screen.getByRole('checkbox', { name: 'Security review' }))
      expect(screen.getByTestId('matrix-showing')).toHaveTextContent('Security review hidden')
      // The advance runs inside act(): React's scheduler captured the real setImmediate at import, so the render that
      // the timer's setNotice("") schedules outside act() lands on a real macrotask the assertion would not wait for
      // (it raced, and lost every time under --coverage).
      await act(async () => { await vi.advanceTimersByTimeAsync(2900) })
      expect(screen.getByTestId('matrix-showing')).toHaveTextContent('Security review hidden')
      await act(async () => { await vi.advanceTimersByTimeAsync(200) })
      expect(screen.getByTestId('matrix-showing')).not.toHaveTextContent('Security review hidden')
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows "Couldn\'t load this card\'s plan." when the row is not in client state', async () => {
    renderMatrix({ board: makeBoard({ cards: [] }) })
    fireEvent.click(await screen.findByRole('gridcell', { name: /^Security review, In review/ }))
    const peek = screen.getByRole('complementary', { name: 'Card peek: Fix login' })
    expect(within(peek).getByTestId('peek-load-failed')).toHaveTextContent("Couldn't load this card's plan.")
    expect(within(peek).queryByTestId('peek-dimension-11')).toBeNull()
  })

  it('Dimensions menu: haspopup dialog, Escape returns focus, outside click closes, arrows match names', async () => {
    renderMatrix()
    await screen.findByText('Fix login')
    const trigger = screen.getByRole('button', { name: 'Checks 2 of 2' })
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog')
    fireEvent.click(trigger)
    const left = screen.getByRole('button', { name: 'Move Technical fit left' })
    expect(left).toHaveTextContent('\u2190')
    expect(screen.getByRole('button', { name: 'Move Security review right' })).toHaveTextContent('\u2192')
    fireEvent.keyDown(left, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Checks' })).toBeNull()
    expect(document.activeElement).toBe(trigger)
    fireEvent.click(trigger)
    expect(screen.getByRole('dialog', { name: 'Checks' })).toBeInTheDocument()
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('dialog', { name: 'Checks' })).toBeNull()
  })

  it('keeps the previous counts, disabled, while refetching, and says "Loading cards"', async () => {
    renderMatrix()
    await screen.findByText('Fix login')
    let resolve!: (v: DimensionMatrix) => void
    getDimensionMatrix.mockReturnValueOnce(new Promise<DimensionMatrix>((r) => { resolve = r }))
    fireEvent.click(within(screen.getByTestId('matrix-header-12')).getByRole('button', { name: 'Sort by Technical fit: off' }))
    await waitFor(() => expect(screen.getByTestId('matrix-showing')).toHaveTextContent('Loading cards'))
    const open = within(screen.getByTestId('matrix-header-11')).getByRole('button', { name: '1 open' })
    expect(open).toHaveAttribute('aria-disabled', 'true')
    resolve(page())
    await waitFor(() => expect(screen.getByTestId('matrix-showing')).not.toHaveTextContent('Loading cards'))
  })

  it('names the Filter-panel filters it ignores, and reserves the peek width on the scroller', async () => {
    renderMatrix({ ignoredFilters: ['due date', 'blocked only'] })
    expect(await screen.findByTestId('matrix-ignored-filters')).toHaveTextContent('Not applied in Matrix view: due date, blocked only')
    expect(screen.getByTestId('matrix-scroll').style.scrollPaddingRight).toBe('')
    fireEvent.click(await screen.findByRole('gridcell', { name: /^Security review, In review/ }))
    expect(screen.getByTestId('matrix-scroll').style.scrollPaddingRight).toBe('384px')
  })

  // #3075 — "may leave out" needs all of: Match any, an applied card filter, and only Or-joined filters left out.
  const PARENT = 'parent (depends on which boards you can open)'
  const LANE_CAP = 'lane filter (keeps more than 100 lanes)'
  const none = { search: '', assigneeIds: [], labelIds: [], priorities: [], dimension: {} }
  it.each([
    ['match all', { ...none, priorities: ['high'] }, [PARENT], 'include'],
    ['Or with an applied card filter', { ...none, priorities: ['high'], cardJoin: 'or' }, [PARENT], 'leave out'],
    ['Or with an applied dimension filter', { ...none, dimension: { 11: { resolutions: ['open'], unassigned: false, stale: false } }, cardJoin: 'or' }, [PARENT], 'leave out'],
    ['Or with only left-out filters', { ...none, search: 'x', cardJoin: 'or' }, [PARENT], 'include'],
    ['Or with a lane filter past the cap and a card filter left out', { ...none, priorities: ['high'], cardJoin: 'or' }, [PARENT, LANE_CAP], 'both'],
    ['Or with only the lane filter left out', { ...none, priorities: ['high'], cardJoin: 'or' }, [LANE_CAP], 'include'],
    ['Or with only a quick filter left out', { ...none, priorities: ['high'], cardJoin: 'or' }, ['quick filters (Stale)'], 'include'],
    ['Or with a card filter and a column stale filter left out', { ...none, priorities: ['high'], cardJoin: 'or' }, [PARENT, 'stale cards in Review'], 'both'],
  ])('says what a left-out filter does to the results: %s', async (_case, shared, ignoredFilters, effect) => {
    renderMatrix({ ignoredFilters, filters: shared as DimensionMatrixViewProps['filters'] })
    const note = await screen.findByTestId('matrix-ignored-filters')
    const include = 'Results may include cards these would hide.'
    const leaveOut = 'Results may leave out cards that match only these.'
    for (const [sentence, shown] of [[include, effect !== 'leave out'], [leaveOut, effect !== 'include']] as const) {
      expect(note.textContent?.includes(sentence)).toBe(shown)
    }
  })

  it('draws Not set with a different mark than Open', async () => {
    renderMatrix()
    await screen.findByText('Fix login')
    const key = screen.getByTestId('matrix-key')
    expect(key.querySelectorAll('svg circle').length).toBeGreaterThan(0)
  })
})

describe('live re-read keeps the grid (#1924)', () => {
  const settle = async () => { await screen.findAllByTestId('matrix-row') }

  async function bump(refreshKey: number) {
    const handlers = { onOpenCard: vi.fn(), onBackToCards: vi.fn(), onSetUpDimensions: vi.fn(), onClearFilters: vi.fn(), onToggleResolution: vi.fn(), onSetDimensionFilter: vi.fn() }
    return (
      <DimensionMatrixView board={makeBoard()} isAdmin={false} filters={filters} now={NOW} todayStr="2026-03-10" refreshKey={refreshKey} {...handlers} />
    )
  }

  it('a refreshKey bump swaps rows in silently: no skeleton, focus and row count kept, no "Loading cards"', async () => {
    const { rerender } = render(await bump(0))
    await settle()
    const cell = screen.getAllByTestId('matrix-cell')[0]
    cell.focus()
    expect(document.activeElement).toBe(cell)
    const changed = page()
    changed.rows[0] = { ...changed.rows[0], title: 'Fix login (renamed)' }
    getDimensionMatrix.mockResolvedValue(changed)
    rerender(await bump(1))
    await waitFor(() => expect(getDimensionMatrix).toHaveBeenCalledTimes(2))
    expect(new URLSearchParams(qs()).get('page_size')).toBe('2')
    expect(screen.queryAllByTestId('matrix-skeleton-row')).toHaveLength(0)
    expect(screen.getAllByTestId('matrix-row')).toHaveLength(2)
    expect(screen.getByTestId('matrix-showing').textContent).not.toMatch(/Loading cards/)
    await waitFor(() => expect(screen.getAllByText('Fix login (renamed)').length).toBeGreaterThan(0))
    expect(screen.queryAllByTestId('matrix-skeleton-row')).toHaveLength(0)
    expect(document.activeElement).toBe(cell)
  })

  it('a failed refresh keeps the readable rows and shows no error', async () => {
    const { rerender } = render(await bump(0))
    await settle()
    getDimensionMatrix.mockRejectedValue(new Error('offline'))
    rerender(await bump(1))
    await waitFor(() => expect(getDimensionMatrix).toHaveBeenCalledTimes(2))
    await new Promise((r) => setTimeout(r, 0))
    expect(screen.getAllByTestId('matrix-row')).toHaveLength(2)
    expect(screen.queryByTestId('matrix-error')).toBeNull()
    expect(screen.queryAllByTestId('matrix-skeleton-row')).toHaveLength(0)
  })
})

describe('live re-read past the 200-row window (#1924)', () => {
  it('keeps every loaded row and the old cursor when 250 rows are loaded and the first 200 are re-read', async () => {
    getDimensionMatrix.mockReset()
    const row = (id: number, title = `Card ${id}`) => ({ ...page().rows[0], id, title })
    const chunk = (from: number, n: number, cursor: string | null) =>
      page({ rows: Array.from({ length: n }, (_, i) => row(from + i)), next_cursor: cursor, total: 400 })
    getDimensionMatrix.mockResolvedValueOnce(chunk(1, 50, 'c1'))
    const query = { sort: BOARD_ORDER, group: 'column' as const, seg: {} }
    const { result, rerender } = renderHook(({ k }) => useDimensionMatrix(1, query, k), { initialProps: { k: 0 } })
    await waitFor(() => expect(result.current.rows).toHaveLength(50))
    for (let p = 1; p < 5; p++) {
      getDimensionMatrix.mockResolvedValueOnce(chunk(1 + p * 50, 50, `c${p + 1}`))
      act(() => result.current.loadMore())
      await waitFor(() => expect(result.current.rows).toHaveLength(50 * (p + 1)))
    }
    expect(result.current.data?.next_cursor).toBe('c5')
    // The live re-read asks for 200 rows; row 1 changed and the cursor it returns is for the 200-row window.
    const refreshed = page({ rows: Array.from({ length: 200 }, (_, i) => row(1 + i, i === 0 ? 'Renamed' : undefined)), next_cursor: 'c-window', total: 400 })
    getDimensionMatrix.mockResolvedValueOnce(refreshed)
    rerender({ k: 1 })
    await waitFor(() => expect(result.current.rows[0].title).toBe('Renamed'))
    expect(result.current.rows).toHaveLength(250)
    expect(result.current.rows[249].id).toBe(250)
    expect(result.current.data?.next_cursor).toBe('c5')
  })
})


describe('dimension matrix #2746', () => {
  it('maps the shared dimension filter keys and the scope to the query string', () => {
    const p = matrixQueryParams({ sort: BOARD_ORDER, group: 'column', seg: { 11: ['open'] }, unassigned: [11], stale: [12], outstanding: true })
    expect(p.getAll('seg')).toEqual(['11:open'])
    expect(p.get('unassigned')).toBe('11')
    expect(p.get('stale')).toBe('12')
    expect(p.get('outstanding')).toBe('true')
    expect(matrixQueryParams({ sort: BOARD_ORDER, group: 'none', seg: {} }).has('outstanding')).toBe(false)
  })

  it('names the dimensions behind a not-ready group, and shortens four or more', () => {
    const names = { column: (id: number) => `C${id}`, lane: (id: number) => `L${id}`, field: (id: number) => `F${id}` }
    expect(groupHeader({ key: 1, total: 3, not_ready: 2, next_column_id: 2, not_ready_field_ids: [11, 12] }, 'column', names).note).toBe('Entry to C2: 2 of 3 not ready · needs F11, F12')
    expect(groupHeader({ key: 1, total: 3, not_ready: 2, next_column_id: 2, not_ready_field_ids: [1, 2, 3, 4] }, 'column', names).note).toBe('Entry to C2: 2 of 3 not ready · needs F1, F2 +2 more')
    expect(groupHeader({ key: 1, total: 3, not_ready: 2, next_column_id: 2 }, 'column', names).note).toBe('Entry to C2: 2 of 3 not ready')
  })

  it('opens scoped to outstanding checks, and Show everything drops the scope', async () => {
    localStorage.clear()
    renderMatrix()
    await screen.findByText('Fix login')
    expect(new URLSearchParams(qs(0)).get('outstanding')).toBe('true')
    expect(screen.getByTestId('matrix-outstanding-toggle')).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Show everything' }))
    await waitFor(() => expect(new URLSearchParams(qs()).has('outstanding')).toBe(false))
    expect(JSON.parse(localStorage.getItem('board:1:matrix-view')!).outstanding).toBe(false)
  })

  it('says every card is ready only when the scope alone empties the matrix', async () => {
    localStorage.clear()
    getDimensionMatrix.mockResolvedValue(page({ rows: [], total: 0 }))
    renderMatrix()
    expect(await screen.findByText('Every card is ready')).toBeInTheDocument()
    fireEvent.click(within(screen.getByTestId('matrix-all-ready')).getByRole('button', { name: 'Show everything' }))
    await waitFor(() => expect(screen.queryByTestId('matrix-all-ready')).not.toBeInTheDocument())
  })

  it('shows the all-ready and no-results states on a phone, without "Showing 0 cards" (#2746)', async () => {
    localStorage.clear()
    getDimensionMatrix.mockResolvedValue(page({ rows: [], total: 0 }))
    renderMatrix({ phone: true })
    expect(await screen.findByTestId('matrix-all-ready')).toBeInTheDocument()
    expect(screen.queryByText(/Showing 0 cards/)).not.toBeInTheDocument()
  })

  it('shows the no-results state on a phone when a filter empties the list (#2746)', async () => {
    localStorage.clear()
    getDimensionMatrix.mockResolvedValue(page({ rows: [], total: 0 }))
    renderMatrix({ phone: true, filters: { search: 'zzz', assigneeIds: [], labelIds: [], priorities: [], dimension: {} } })
    expect(await screen.findByTestId('matrix-no-results')).toBeInTheDocument()
  })

  it('does not claim readiness when a filter is also active', async () => {
    localStorage.clear()
    getDimensionMatrix.mockResolvedValue(page({ rows: [], total: 0 }))
    renderMatrix({ filters: { search: 'zzz', assigneeIds: [], labelIds: [], priorities: [], dimension: {} } })
    expect(await screen.findByText('No cards match these filters')).toBeInTheDocument()
    expect(screen.queryByText('Every card is ready')).not.toBeInTheDocument()
  })

  it.each([
    ['blocked only', { blockedOnly: true }],
    ['the lane filter hiding every lane', { laneIds: [] as number[] }],
    ['a due date preset', { dueDate: 'overdue' as const }],
    ['a due range', { dueRange: { from: '2026-03-01', to: '' } }],
    ['planned', { plannedFilter: 'only' as const }],
  ])('counts %s as a filter: no readiness claim, Clear filters offered (#3075)', async (_name, extra) => {
    localStorage.clear()
    getDimensionMatrix.mockResolvedValue(page({ rows: [], total: 0 }))
    const h = renderMatrix({ filters: { ...filters, ...extra } as DimensionMatrixViewProps['filters'] })
    expect(await screen.findByText('No cards match these filters')).toBeInTheDocument()
    expect(screen.queryByText('Every card is ready')).not.toBeInTheDocument()
    expect(screen.getByTestId('matrix-showing')).toHaveTextContent('filters applied')
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(h.onClearFilters).toHaveBeenCalledWith(1)
  })

  it('does not count the join or the labels\' Any as filters of their own (#3075)', async () => {
    localStorage.clear()
    getDimensionMatrix.mockResolvedValue(page({ rows: [], total: 0 }))
    renderMatrix({ filters: { ...filters, cardJoin: 'or', labelJoin: 'or' } as DimensionMatrixViewProps['filters'] })
    expect(await screen.findByText('Every card is ready')).toBeInTheDocument()
  })

  it('toggles the shared dimension filter from a header segment and shows a shared chip that clears it', async () => {
    renderMatrix()
    const header = await screen.findByTestId('matrix-header-11')
    fireEvent.click(within(header).getByRole('button', { name: /open/i }))
    await waitFor(() => expect(new URLSearchParams(qs()).getAll('seg')).toEqual(['11:open']))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove filter Security review: open' }))
    await waitFor(() => expect(new URLSearchParams(qs()).getAll('seg')).toEqual([]))
  })

  it('builds one shared chip per part, and dismissing Stale keeps the resolutions (#2746, #2653)', async () => {
    renderMatrix({ filters: { ...filters, dimension: { 11: { resolutions: ['open', 'not_set'], unassigned: true, stale: true } } } })
    await screen.findByText('Fix login')
    expect(screen.getByRole('button', { name: 'Remove filter Security review: open, not set' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove filter Security review: unassigned' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Remove filter Security review: stale' }))
    await waitFor(() => expect(new URLSearchParams(qs()).get('stale')).toBeNull())
    const params = new URLSearchParams(qs())
    expect(params.getAll('seg')).toEqual(['11:open,not_set'])
    expect(params.get('unassigned')).toBe('11')
    expect(screen.queryByRole('button', { name: 'Remove filter Security review: stale' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove filter Security review: open, not set' })).toBeInTheDocument()
  })

  it('sends a chip dismissal as the field keys with only that part dropped', async () => {
    const onSetDimensionFilter = vi.fn()
    render(<DimensionMatrixView board={makeBoard()} isAdmin={false} now={NOW} todayStr="2026-03-10" onOpenCard={vi.fn()} onBackToCards={vi.fn()} onToggleResolution={vi.fn()} onSetDimensionFilter={onSetDimensionFilter}
      filters={{ ...filters, dimension: { 11: { resolutions: ['open'], unassigned: false, stale: true } } }} />)
    await screen.findByText('Fix login')
    fireEvent.click(screen.getByRole('button', { name: 'Remove filter Security review: open' }))
    expect(onSetDimensionFilter).toHaveBeenLastCalledWith(11, { resolutions: [], unassigned: false, stale: true }, "Security review: open removed")
  })

  it('does not touch the shared filter when a column is hidden', async () => {
    const onSetDimensionFilter = vi.fn()
    const onToggleResolution = vi.fn()
    render(<DimensionMatrixView board={makeBoard()} isAdmin={false} now={NOW} todayStr="2026-03-10" onOpenCard={vi.fn()} onBackToCards={vi.fn()} onToggleResolution={onToggleResolution} onSetDimensionFilter={onSetDimensionFilter}
      filters={{ ...filters, dimension: { 11: { resolutions: ['open'], unassigned: false, stale: false } } }} />)
    await screen.findByText('Fix login')
    fireEvent.click(screen.getByRole('button', { name: 'Checks 2 of 2' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Security review' }))
    await waitFor(() => expect(new URLSearchParams(qs()).get('dims')).toBe('12'))
    expect(onSetDimensionFilter).not.toHaveBeenCalled()
    expect(onToggleResolution).not.toHaveBeenCalled()
    expect(screen.getByTestId('matrix-showing')).toHaveTextContent('Security review hidden')
    expect(screen.getByTestId('matrix-showing')).not.toHaveTextContent('sort was removed')
  })

  it('disables a field\'s counts when its Filter-panel entry has other options, and says why', async () => {
    const onToggleResolution = vi.fn()
    render(<DimensionMatrixView board={makeBoard()} isAdmin={false} now={NOW} todayStr="2026-03-10" onOpenCard={vi.fn()} onBackToCards={vi.fn()} onToggleResolution={onToggleResolution} onSetDimensionFilter={vi.fn()}
      filters={filters} lockedDimensionIds={[11]} />)
    await screen.findByText('Fix login')
    const header = screen.getByTestId('matrix-header-11')
    const open = within(header).getByRole('button', { name: '1 open' })
    expect(open).toHaveAttribute('aria-disabled', 'true')
    expect(open).toHaveAccessibleDescription('Set in Filters with other options')
    fireEvent.click(open)
    expect(onToggleResolution).not.toHaveBeenCalled()
    // Only the locked field says so.
    expect(screen.getAllByText('Set in Filters with other options')).toHaveLength(1)
    expect(within(screen.getByTestId('matrix-header-12')).getAllByRole('button').some((b) => b.hasAttribute('aria-describedby'))).toBe(false)
  })

  it('marks the scope toggle with ActiveMark that follows aria-pressed', async () => {
    localStorage.clear()
    renderMatrix()
    const toggle = screen.getByTestId('matrix-outstanding-toggle')
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    expect(within(toggle).getByTestId('active-mark')).toBeInTheDocument()
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    expect(within(toggle).queryByTestId('active-mark')).toBeNull()
    await screen.findByText('Fix login')
  })

  it('remembers sort, group and hidden dimensions per board, and Reset view restores them', async () => {
    localStorage.setItem('board:1:matrix-view', JSON.stringify({ sort: { kind: 'attention' }, group: 'none', shownIds: [12], outstanding: false }))
    renderMatrix()
    await screen.findByText('Fix login')
    expect(qs(0)).toBe('dims=12&sort=attention&group=none&page_size=50')
    fireEvent.click(screen.getByRole('button', { name: 'Reset view to defaults (sort, group and checks)' }))
    await waitFor(() => expect(qs()).toBe('group=column&page_size=50'))
    expect(screen.queryByRole('button', { name: 'Reset view to defaults (sort, group and checks)' })).not.toBeInTheDocument()
  })

  it('falls back to defaults for an unreadable remembered view', async () => {
    localStorage.setItem('board:1:matrix-view', '{"sort":{"kind":"bogus"},"group":"x","shownIds":["a"]}')
    expect(loadMatrixView(1)).toEqual({ sort: BOARD_ORDER, group: 'column', shownIds: null, outstanding: true })
    localStorage.setItem('board:1:matrix-view', 'not json')
    expect(loadMatrixView(1)).toEqual(DEFAULT_MATRIX_VIEW)
  })
})

it('the matrix key, not the dense toolbar, links the dimensions help topic (#3494)', async () => {
  renderMatrix()
  const link = await screen.findByRole('link', { name: 'Learn more about how checks work, opens docs' })
  expect(screen.getByTestId('matrix-key')).toContainElement(link)
})
