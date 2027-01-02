import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'

vi.mock('../api/cards', () => ({ getCardTimeline: vi.fn() }))

import { getCardTimeline } from '../api/cards'
import FlowRow from '../components/Board/flowMetrics/FlowRow'
import FlowDrillDrawer from '../components/Board/flowMetrics/FlowDrillDrawer'
import { gateText, moveText, skippedText } from '../components/Board/flowMetrics/drillMoves'
import { buildColumnSelection } from '../components/Board/flowMetrics/columnDrill'
import { buildFlowRow, subColumnBreaks, subColumnLine, subColumnsOf, waitQueueNote } from '../components/Board/flowMetrics/flowRowData'
import type { FlowCard, FlowCumulativeFlow, FlowDwell, FlowDwellColumn, FlowDwellSubColumn } from '../types'

const p = (p50: number | null) => ({ p50, p85: null, p95: null })
const sub = (name: string, over: Partial<FlowDwellSubColumn> = {}): FlowDwellSubColumn => ({
  sub_column_uid: name.toLowerCase(), name, is_wait: false, current_count: 0, start_count: 0, end_count: 0,
  sample_size: 0, percentiles: p(null), blocked_days: 0, ...over,
})
const build: FlowDwellColumn = {
  column_uid: 'build', column_name: 'Build', sample_size: 9, percentiles: p(6.2),
  work_percentiles: p(3.6), wait_percentiles: p(2.6),
  sub_columns: [
    sub('Doing', { current_count: 3, start_count: 4, end_count: 3, percentiles: p(1.5) }),
    sub('Review', { current_count: 3, start_count: 3, end_count: 3, percentiles: p(1) }),
    sub('Ready', { is_wait: true, current_count: 5, start_count: 1, end_count: 5, percentiles: p(2.6) }),
  ],
}
const plain: FlowDwellColumn = { column_uid: 'todo', column_name: 'Up next', sample_size: 3, percentiles: p(1), work_percentiles: null, wait_percentiles: null }
const dwell: FlowDwell = { definition: '', sample_size: 12, excluded_incomplete_history: 0, columns: [plain, build] }
const cumulative = {
  definition: '', days: [{ date: '2026-11-01', counts: {} }], bottleneck_column_uid: null, completed_per_week: 2,
  columns: [
    { column_uid: 'todo', column_name: 'Up next', is_done: false, entered_per_week: 3, left_per_week: 3, start_count: 2, end_count: 2 },
    { column_uid: 'build', column_name: 'Build', is_done: false, entered_per_week: 3, left_per_week: 2, start_count: 8, end_count: 11 },
  ],
} as unknown as FlowCumulativeFlow
const wipAge = {
  columns: [{ column_uid: 'todo', column_name: 'Up next', wip_count: 2 }, { column_uid: 'build', column_name: 'Build', wip_count: 11 }],
  samples: [], cycle_time_percentiles: p(null), cards: [],
} as never

describe('sub-column figures (#2752)', () => {
  it('reads a gated column and leaves a plain one without sub-columns', () => {
    expect(subColumnsOf(plain)).toBeUndefined()
    expect(subColumnsOf({ sub_columns: [] })).toBeUndefined()
    expect(subColumnsOf(build)).toEqual([
      { name: 'Doing', count: 3, isWait: false, median: 1.5, queueDelta: -1 },
      { name: 'Review', count: 3, isWait: false, median: 1, queueDelta: 0 },
      { name: 'Ready', count: 5, isWait: true, median: 2.6, queueDelta: 4 },
    ])
    expect(subColumnsOf({ sub_columns: [sub('A', { start_count: null })] })?.[0].queueDelta).toBeNull()
  })

  it('groups the squares, names the counts and adds the wait queue to the queue line', () => {
    const row = buildFlowRow(cumulative, dwell, wipAge, [])
    expect(row[0].subColumns).toBeUndefined()
    const gated = row[1]
    expect(subColumnLine(gated)).toBe('Doing 3 · Review 3 · Ready 5')
    expect([...subColumnBreaks(gated)]).toEqual([3, 6])
    expect(waitQueueNote(gated)).toBe('Ready +4')
    expect(subColumnLine(row[0])).toBeNull()
    expect(waitQueueNote(row[0])).toBeNull()
    expect(waitQueueNote({ subColumns: [{ name: 'R', count: 1, isWait: true, median: null, queueDelta: -2 }] })).toBe('R -2')
    expect(waitQueueNote({ subColumns: [{ name: 'R', count: 1, isWait: true, median: null, queueDelta: 0 }] })).toBeNull()
    // An empty sub-column starts no group of its own.
    expect([...subColumnBreaks({ subColumns: [{ name: 'A', count: 0, isWait: false, median: null, queueDelta: null }, { name: 'B', count: 2, isWait: true, median: null, queueDelta: null }] })]).toEqual([])

    render(<FlowRow columns={row} cumulative={cumulative} throughput={undefined} days={30} onOpenColumn={() => {}} />)
    const boxes = screen.getAllByTestId('flow-column-box')
    expect(within(boxes[1]).getByTestId('flow-sub-columns')).toHaveTextContent('Doing 3 · Review 3 · Ready 5')
    expect(within(boxes[1]).getAllByTestId('flow-sub-column-gap')).toHaveLength(2)
    expect(within(boxes[1]).getAllByTestId('flow-square')).toHaveLength(11)
    expect(boxes[1]).toHaveTextContent('Queue +3 since')
    expect(boxes[1]).toHaveTextContent(', Ready +4')
    expect(within(boxes[0]).queryByTestId('flow-sub-columns')).toBeNull()
  })

  it('opens the column drawer with the split and the Inside table, the last row tagged Wait', () => {
    const selection = buildColumnSelection('build', { cumulative, dwell, wipAge, columns: [] })
    expect(selection.split).toEqual({ work: 3.6, wait: 2.6 })
    expect(buildColumnSelection('todo', { cumulative, dwell, wipAge, columns: [] }).subColumns).toBeUndefined()
    expect(buildColumnSelection('todo', { cumulative, dwell, wipAge, columns: [] }).split).toBeUndefined()
    render(<FlowDrillDrawer boardId={1} selection={selection} cards={new Map()} onChange={() => {}} onClose={() => {}} />)
    expect(screen.getByTestId('column-split')).toHaveTextContent('Median work 3.6d, median wait 2.6d, over visits with a sub-column record.')
    const inside = screen.getByRole('region', { name: 'Inside Build' })
    const rows = within(inside).getAllByRole('row').slice(1)
    expect(rows.map((r) => r.textContent)).toEqual(['Doing31.5d-1', 'Review31.0d0', 'ReadyWait52.6d+4'])
    expect(inside).toHaveTextContent('need not add up')
    // No blocked time: no blocked line (#2757).
    expect(selection.blocked).toBeUndefined()
    expect(screen.queryByTestId('column-blocked-split')).toBeNull()
  })

  it('splits blocked time into work and wait by the sub-column it happened in (#2757)', () => {
    const blockedBuild: FlowDwellColumn = {
      ...build,
      sub_columns: [
        sub('Doing', { blocked_days: 0.5 }),
        sub('Review', { blocked_days: 0.3 }),
        sub('Ready', { is_wait: true, blocked_days: 0.5 }),
      ],
    }
    const blockedDwell: FlowDwell = { ...dwell, columns: [plain, blockedBuild] }
    const selection = buildColumnSelection('build', { cumulative, dwell: blockedDwell, wipAge, columns: [] })
    expect(selection.blocked).toEqual({ work: 0.8, wait: 0.5 })
    render(<FlowDrillDrawer boardId={1} selection={selection} cards={new Map()} onChange={() => {}} onClose={() => {}} />)
    expect(screen.getByTestId('column-blocked-split')).toHaveTextContent(
      'Blocked: 0.8d in work and 0.5d in wait, each counted in the sub-column where it happened.',
    )
    // A server without blocked_days reads as no blocked time.
    const old = { ...build, sub_columns: build.sub_columns!.map(({ blocked_days: _b, ...rest }) => rest) } as unknown as FlowDwellColumn
    expect(buildColumnSelection('build', { cumulative, dwell: { ...dwell, columns: [old] }, wipAge, columns: [] }).blocked).toBeUndefined()
  })
})

const columns = [
  { id: 1, sub_columns: [] },
  { id: 2, sub_columns: [{ id: 1, uid: 'd', position: 0, name: 'Doing' }, { id: 2, uid: 'r', position: 1, name: 'Review' }, { id: 3, uid: 'y', position: 2, name: 'Ready' }] },
]

describe('drawer moves (#2753)', () => {
  it('names a move into a split stage, and the sub-columns it skipped', () => {
    const move = { from_column: 1, from_column_name: 'Up next', to_column: 2, to_column_name: 'Build', movement_type: 'move', to_gates_passed: 0 }
    // No recorded name: the position, never today's name there (#3709).
    expect(moveText(move)).toBe('Up next → Build · sub-column 1')
    expect(skippedText(move)).toBeNull()
    expect(moveText({ ...move, to_gates_passed: 2 })).toBe('Up next → Build · sub-column 3')
    expect(skippedText({ ...move, to_gates_passed: 2 })).toBe('via sub-column 1, sub-column 2, no time spent there')
    // A move outside a split stage, or before 1.3, names columns only.
    expect(moveText({ ...move, to_gates_passed: null })).toBe('Up next → Build')
    expect(skippedText({ ...move, to_gates_passed: null })).toBeNull()
    expect(moveText({ ...move, from_column_name: '' })).toBe('Created in Build · sub-column 1')
    expect(moveText({ ...move, movement_type: 'archived' })).toBe('Archived in Build')
    expect(skippedText({ ...move, movement_type: 'unarchived', to_gates_passed: 2 })).toBeNull()
    // A swimlane change inside a split stage records its gate too, but skipped nothing.
    const lane = { ...move, from_column: 2, from_column_name: 'Build', to_gates_passed: 2 }
    expect(moveText(lane)).toBe('Changed swimlane in Build')
    expect(skippedText(lane)).toBeNull()
    expect(moveText({ ...move, to_column_name: '' })).toBe('Up next → a deleted column · sub-column 1')
  })

  it('names the sub-column the move recorded, and numbers the ones it skipped (#3709, #3713)', () => {
    const move = { from_column: 1, from_column_name: 'Up next', to_column: 2, to_column_name: 'Build', movement_type: 'move', to_gates_passed: 2, to_sub_column_name: 'Ready' }
    expect(moveText(move)).toBe('Up next → Build · Ready')
    expect(skippedText(move)).toBe('via sub-column 1, sub-column 2, no time spent there')
    // The recorded name stays after a rename, and the skipped line does not depend on it.
    const renamed = { ...move, to_sub_column_name: 'Sign-off' }
    expect(moveText(renamed)).toBe('Up next → Build · Sign-off')
    expect(skippedText(renamed)).toBe('via sub-column 1, sub-column 2, no time spent there')
  })

  it('names a gate move and a reopen as sent back, numbering the sub-column left (#3713)', () => {
    const gate = { column: 2, column_name: 'Build', sub_column_name: 'Review', kind: 'pass' as const, from_index: 0, to_index: 1 }
    expect(gateText(gate)).toBe('sub-column 1 › Review, within Build')
    expect(gateText({ ...gate, kind: 'reopen', from_index: 2 })).toBe('Sent back: sub-column 3 › Review, within Build')
    // No recorded name or column name: positions only.
    expect(gateText({ ...gate, sub_column_name: '', column_name: '' })).toBe('sub-column 1 › sub-column 2')
    expect(gateText({ kind: 'pass' })).toBe('a sub-column › a sub-column')
  })

  it('words a column-edit remap as card history does, forward or back (#3720)', () => {
    const remap = { column: 2, column_name: 'Build', sub_column_name: 'Review', cause: 'stage_edited' as const }
    for (const data of [
      { ...remap, kind: 'pass' as const, from_index: 0, to_index: 1 },
      { ...remap, kind: 'reopen' as const, from_index: 2, to_index: 1 },
    ]) {
      expect(gateText(data)).toBe('Now in Review in Build (column edited)')
    }
    expect(gateText({ ...remap, sub_column_name: '', kind: 'reopen', from_index: 2, to_index: 0 }))
      .toBe('Now in sub-column 1 in Build (column edited)')
  })

  // The drawer gets today's columns, which may have changed since the moves were written (#3713).
  const [doing, review, ready] = columns[1].sub_columns
  it.each([
    ['reordered', [ready, review, doing]],
    ['renamed', [{ ...doing, name: 'Drafting' }, { ...review, name: 'Checking' }, ready]],
    ['removed', [ready]],
    ['all removed', []],
  ])('takes no name from today’s columns once sub-columns are %s (#3713)', async (_, subs) => {
    vi.mocked(getCardTimeline).mockResolvedValue({
      count: 2, next: null, previous: null,
      results: [
        { id: 2, kind: 'gate', ts: '2026-11-03T00:00:00Z', actor: null, event_type: 'gate_passed', imported_from_username: null,
          data: { column: 2, column_name: 'Build', sub_column_name: 'Ready', kind: 'pass', from_index: 0, to_index: 2 } },
        { id: 1, kind: 'move', ts: '2026-11-02T00:00:00Z', actor: null, event_type: 'move', imported_from_username: null,
          data: { from_column: 1, from_column_name: 'Up next', to_column: 2, to_column_name: 'Build', movement_type: 'move', to_gates_passed: 2, to_sub_column_name: 'Ready' } },
      ],
    } as never)
    const card = { id: 5, uid: 'c5', title: 'Card', assignee: null, archived: false } as unknown as FlowCard
    render(<FlowDrillDrawer boardId={3} selection={{ kind: 'card', uid: 'c5', facts: [] }} cards={new Map([['c5', card]])} columns={[columns[0], { id: 2, sub_columns: subs }]} onChange={() => {}} onClose={() => {}} />)
    const items = within(await screen.findByRole('list', { name: 'Transitions' })).getAllByRole('listitem')
    expect(items[0]).toHaveTextContent('Up next → Build · Ready')
    expect(items[0]).toHaveTextContent('via sub-column 1, sub-column 2, no time spent there')
    expect(items[1]).toHaveTextContent('sub-column 1 › Ready, within Build')
  })

  beforeEach(() => vi.clearAllMocks())

  it('lists column and sub-column moves together, oldest first, gates indented, with the actor', async () => {
    const actor = { id: 1, username: 'priya', display_name: 'Priya', avatar_url: '' }
    vi.mocked(getCardTimeline).mockResolvedValue({
      count: 4, next: null, previous: null,
      results: [
        { id: 7, kind: 'gate', ts: '2026-11-04T00:00:00Z', actor, event_type: 'gate_passed', imported_from_username: null,
          data: { column: 2, column_name: 'Build', sub_column_name: 'Review', kind: 'pass', from_index: 0, to_index: 1 } },
        { id: 9, kind: 'activity', ts: '2026-11-03T00:00:00Z', actor, event_type: 'x', imported_from_username: null, data: {} },
        { id: 2, kind: 'move', ts: '2026-11-02T00:00:00Z', actor: null, event_type: 'move', imported_from_username: null,
          data: { from_column: 1, from_column_name: 'Up next', to_column: 2, to_column_name: 'Build', movement_type: 'move', to_gates_passed: 0 } },
      ],
    } as never)
    const card = { id: 5, uid: 'c5', title: 'Card', assignee: null, archived: false } as unknown as FlowCard
    render(
      <FlowDrillDrawer boardId={3} selection={{ kind: 'card', uid: 'c5', facts: [] }} cards={new Map([['c5', card]])}
        onChange={() => {}} onClose={() => {}} columns={columns} />,
    )
    const list = await screen.findByRole('list', { name: 'Transitions' })
    const items = within(list).getAllByRole('listitem')
    expect(items).toHaveLength(2)
    expect(items[0]).toHaveTextContent('Up next → Build · sub-column 1')
    expect(items[0]).toHaveAttribute('data-kind', 'move')
    expect(items[1]).toHaveTextContent('sub-column 1 › Review, within Build')
    expect(items[1]).toHaveTextContent('Priya')
    expect(items[1].className).toContain('pl-4')
    expect(getCardTimeline).toHaveBeenCalledWith(3, 5, { event_types: 'move,gate', limit: 100 })
    // One entry of the four was not on this page: older moves are named, not silently dropped.
    expect(screen.getByText('1 older move not shown.')).toBeInTheDocument()
  })
})
