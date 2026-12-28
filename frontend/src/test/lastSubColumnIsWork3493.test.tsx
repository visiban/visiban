// #3493: a column can count its last sub-column as work instead of waiting.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { SortableContext } from '@dnd-kit/sortable'

vi.mock('../api/boards', () => ({
  updateColumn: vi.fn(),
  getStageCardCounts: vi.fn(),
  saveColumnStage: vi.fn(),
  saveColumnConfiguration: vi.fn(),
  createCustomFieldDefinition: vi.fn(),
  updateCustomFieldDefinition: vi.fn(),
}))
import { getStageCardCounts, saveColumnConfiguration } from '../api/boards'
import ColumnHeader from '../components/Board/ColumnHeader'
import ColumnSettingsDialog from '../components/Board/ColumnSettingsDialog'
import StageSettingsPanel from '../components/Board/StageSettingsPanel'
import FlowDrillDrawer from '../components/Board/flowMetrics/FlowDrillDrawer'
import { buildColumnSelection } from '../components/Board/flowMetrics/columnDrill'
import { handoffSentence } from '../components/Board/flowMetrics/flowFormat'
import { buildFlowRow, waitQueueNote } from '../components/Board/flowMetrics/flowRowData'
import TimeBar from '../components/Board/flowMetrics/TimeBar'
import { changeCountOf, columnDraftReducer, dirtySectionsOf, initColumnDraft } from '../hooks/useColumnDraft'
import type { Card, Column, FlowCumulativeFlow, FlowDwell, FlowDwellColumn } from '../types'
import { subColumnCounts, waitSubColumnIndex } from '../utils/stages'

const NOTICE = "Changing this also changes past reports: all recorded time in this column's last sub-column counts the way you choose here."

const makeColumn = (over: Partial<Column> = {}): Column => ({
  id: 5, uid: 'c5', name: 'Release', position: 1, color: '#3b82f6', wip_limit: null, weight_limit: null,
  allow_card_creation: true, is_done: false, policy: null, tracks: [],
  sub_columns: [
    { id: 11, uid: 's11', position: 0, name: 'Draft' }, { id: 12, uid: 's12', position: 1, name: 'Review' },
    { id: 13, uid: 's13', position: 2, name: 'Publish' },
  ],
  ...over,
} as Column)

const save = vi.mocked(saveColumnConfiguration)

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getStageCardCounts).mockRejectedValue(new Error('offline'))
})

describe('waitSubColumnIndex', () => {
  it.each([[undefined, 2], [false, 2], [true, null]])('with the flag %s, the waiting sub-column is %s', (flag, index) => {
    expect(waitSubColumnIndex(makeColumn({ last_sub_column_is_work: flag }))).toBe(index)
  })

  it('is null on a column with no sub-columns, whatever is stored', () => {
    for (const flag of [undefined, false, true]) {
      expect(waitSubColumnIndex(makeColumn({ sub_columns: [], last_sub_column_is_work: flag }))).toBeNull()
    }
  })

  it('drives the counts of the column header', () => {
    const cards = [{ column: 5, gates_passed: 2 }] as Card[]
    const states = (flag?: boolean) => subColumnCounts(makeColumn({ last_sub_column_is_work: flag }), cards).map((c) => [c.name, c.count, c.state])
    expect(states()).toEqual([['Draft', 0, 'working'], ['Review', 0, 'working'], ['Publish', 1, 'waiting']])
    expect(states(true)).toEqual([['Draft', 0, 'working'], ['Review', 0, 'working'], ['Publish', 1, 'working']])
  })
})

describe('column header', () => {
  const cards = [1, 2, 3].map((id) => ({ id, column: 5, gates_passed: 2 }) as Card)
  const renderHeader = (column: Column) => render(
    <SortableContext items={[column.id]}>
      <ColumnHeader column={column} cards={cards} boardId={1} isAdmin onColumnUpdated={vi.fn()} onRequestDelete={vi.fn()} collapsed={false} onToggleCollapse={vi.fn()} />
    </SortableContext>,
  )

  it('says "waiting" nowhere when the last step is work', () => {
    renderHeader(makeColumn({ last_sub_column_is_work: true }))
    const counts = screen.getByTestId('column-sub-counts')
    expect(counts.textContent).not.toMatch(/waiting/)
    expect(within(counts).getByText('Publish: 3 working')).toBeInTheDocument()
  })

  it('still says it by default', () => {
    renderHeader(makeColumn())
    expect(screen.getByText('Publish: 3 waiting')).toBeInTheDocument()
    expect(screen.getByText('3 waiting')).toBeInTheDocument()
  })
})

describe('the choice in the Sub-columns & checks section', () => {
  const renderPanel = (over: Partial<Parameters<typeof StageSettingsPanel>[0]> = {}) => {
    const onLastIsWorkChange = vi.fn()
    render(<StageSettingsPanel boardId={9} column={makeColumn()} swimlanes={[]} definitions={[]} onDraftChange={vi.fn()} onLastIsWorkChange={onLastIsWorkChange} {...over} />)
    return onLastIsWorkChange
  }

  it('offers Waiting and Work, says past reports change, and reports the pick', async () => {
    const onChange = renderPanel()
    const group = screen.getByRole('group', { name: 'Time in the last sub-column ("Publish") counts as' })
    expect(within(group).getByRole('radio', { name: 'Waiting' })).toBeChecked()
    expect(within(group).getByRole('radio', { name: 'Work' })).not.toBeChecked()
    expect(group).not.toHaveAttribute('aria-describedby')
    for (const radio of within(group).getAllByRole('radio')) expect(radio).toHaveAccessibleDescription(NOTICE)
    expect(group.textContent).not.toMatch(/stage/i)
    expect(group.className).toContain('min-w-0')
    await userEvent.click(within(group).getByRole('radio', { name: 'Work' }))
    expect(onChange).toHaveBeenCalledExactlyOnceWith(true)
  })

  it('names whichever sub-column is last in the draft', async () => {
    renderPanel({ lastIsWork: true })
    expect(screen.getByRole('radio', { name: 'Work' })).toBeChecked()
    await userEvent.click(screen.getByRole('button', { name: 'Move sub-column Publish up' }))
    expect(screen.getByRole('group', { name: 'Time in the last sub-column ("Review") counts as' })).toBeInTheDocument()
    const last = screen.getByRole('textbox', { name: 'Sub-column 3 name' })
    await userEvent.clear(last)
    expect(screen.getByRole('group', { name: 'Time in the last sub-column counts as' })).toBeInTheDocument()
    await userEvent.type(last, 'Ship')
    expect(screen.getByRole('group', { name: 'Time in the last sub-column ("Ship") counts as' })).toBeInTheDocument()
  })

  it('shows only for a split column, and only when the host saves it', async () => {
    renderPanel()
    await userEvent.click(screen.getByRole('button', { name: 'Remove all sub-columns' }))
    expect(screen.queryByTestId('last-sub-column-choice')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Split into sub-columns' }))
    expect(screen.getByTestId('last-sub-column-choice')).toBeInTheDocument()
  })

  it('is absent without a host callback', () => {
    renderPanel({ onLastIsWorkChange: undefined })
    expect(screen.queryByTestId('last-sub-column-choice')).toBeNull()
  })
})

describe('Column settings saves it as a column field', () => {
  const open = (over: Partial<React.ComponentProps<typeof ColumnSettingsDialog>> = {}) => render(
    <ColumnSettingsDialog boardId={9} column={makeColumn()} onUpdated={vi.fn()} onClose={vi.fn()} swimlanes={[]} customFieldDefinitions={[]} initialSection="stage" {...over} />,
  )
  const railStage = () => screen.getByRole('tab', { name: /^Sub-columns & checks/ })

  it('sends only the column field and its base, never the stage', async () => {
    save.mockResolvedValue({ column: makeColumn({ last_sub_column_is_work: true }), remapped: [] })
    open({ column: makeColumn({ last_sub_column_is_work: false }) })
    await userEvent.click(screen.getByRole('radio', { name: 'Work' }))
    expect(screen.getByText('1 unsaved change')).toBeInTheDocument()
    expect(railStage()).toHaveTextContent('Edited')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(save.mock.calls[0][2]).toEqual({
      column: { last_sub_column_is_work: true }, base: { column: { last_sub_column_is_work: false } },
    })
    expect(await screen.findByText(/^Saved$/)).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Work' })).toBeChecked()
    expect(railStage()).not.toHaveTextContent('Edited')
  })

  it('a 409 names both values and marks its section not saved', async () => {
    save.mockRejectedValue(Object.assign(new Error('409'), { response: { status: 409, data: {
      code: 'configuration_conflict', detail: 'x', conflicts: { column: { last_sub_column_is_work: { current: true } } },
    } } }))
    open({ column: makeColumn({ last_sub_column_is_work: true }) })
    await userEvent.click(screen.getByRole('radio', { name: 'Waiting' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText(/Time in the last sub-column: theirs Work, yours Waiting\./)).toBeInTheDocument()
    expect(railStage()).toHaveTextContent('Not saved')
  })

  it('merges another admin\'s change into the draft, and keeps this admin\'s own pick', () => {
    const work = makeColumn({ last_sub_column_is_work: true, name: 'Renamed' })
    const clean = columnDraftReducer(initColumnDraft(makeColumn()), { type: 'columnChanged', column: work })
    expect(clean.draft.stage.lastSubColumnIsWork).toBe(true)
    expect(clean.conflict).toBe(false)
    let mine = columnDraftReducer(initColumnDraft(makeColumn()), { type: 'edit', section: 'stage', patch: { lastSubColumnIsWork: true } })
    expect([dirtySectionsOf(mine), changeCountOf(mine)]).toEqual([['stage'], 1])
    mine = columnDraftReducer(mine, { type: 'columnChanged', column: makeColumn({ name: 'Renamed' }) })
    expect(mine.draft.stage.lastSubColumnIsWork).toBe(true)
    expect(mine.draft.general.name).toBe('Renamed')
    // A save's rebase keeps an edit made while it was in flight.
    const sent = initColumnDraft(makeColumn()).draft
    const rebased = columnDraftReducer(mine, { type: 'rebase', column: makeColumn(), sent })
    expect(rebased.draft.stage.lastSubColumnIsWork).toBe(true)
  })

  it.each([[undefined, 'Counts as waiting'], [true, 'Counts as work']])('a member reads it as text (%s)', (flag, text) => {
    open({ readOnly: true, column: makeColumn({ last_sub_column_is_work: flag }) })
    expect(screen.getByText('Time in the last sub-column')).toBeInTheDocument()
    expect(screen.getByText(text)).toBeInTheDocument()
    expect(screen.queryByRole('radio')).toBeNull()
  })

  it('a member sees no row on a column that is not split', () => {
    open({ readOnly: true, column: makeColumn({ sub_columns: [], tracks: [{ id: 1, field_id: 4, field_uid: 'f', name: 'Legal', position: 0 }] }) })
    expect(screen.queryByText('Time in the last sub-column')).toBeNull()
  })

  it.each([
    ['sub-columns only', {}, true, false],
    ['checks only', { sub_columns: [], tracks: [{ id: 1, field_id: 4, field_uid: 'f', name: 'Legal', position: 0 }] }, false, true],
    ['neither', { sub_columns: [] }, false, false],
  ])('a member reads what the terms mean, under the rows that have a value: %s (#3260)', (_label, over, subs, checks) => {
    open({ readOnly: true, column: makeColumn(over) })
    expect(!!screen.queryByText('Sub-columns are steps inside this column, from left to right.')).toBe(subs)
    expect(!!screen.queryByText('Checks are things every card here needs settled. Each one is open, done, or not applicable.')).toBe(checks)
    expect(screen.queryAllByRole('link', { name: 'Learn more about sub-columns, opens docs' })).toHaveLength(subs || checks ? 1 : 0)
  })
})

describe('Analytics with no waiting sub-column', () => {
  const p = (p50: number | null) => ({ p50, p85: null, p95: null })
  const sub = (name: string, count: number) => ({
    sub_column_uid: name, name, is_wait: false, current_count: count, start_count: 0, end_count: count,
    sample_size: 5, percentiles: p(1), blocked_days: 0,
  })
  const release: FlowDwellColumn = {
    column_uid: 'c5', column_name: 'Release', sample_size: 9, percentiles: p(6), work_percentiles: p(6), wait_percentiles: p(0),
    wait_share: 0, work_part_days: 6, wait_part_days: 0, split_sample_size: 9, sub_columns: [sub('Draft', 1), sub('Publish', 5)],
  }
  const dwell: FlowDwell = { definition: '', sample_size: 9, excluded_incomplete_history: 0, columns: [release] }
  const cumulative = {
    definition: '', days: [{ date: '2026-11-01', counts: {} }], bottleneck_column_uid: null, completed_per_week: 2,
    columns: [{ column_uid: 'c5', column_name: 'Release', is_done: false, entered_per_week: 3, left_per_week: 2, start_count: 1, end_count: 6 }],
  } as unknown as FlowCumulativeFlow
  const wipAge = { columns: [{ column_uid: 'c5', column_name: 'Release', wip_count: 6 }], samples: [], cycle_time_percentiles: p(null), cards: [] } as never

  it('has no handoff sentence, no wait queue, no Wait tag and no dotted part', async () => {
    expect(handoffSentence(release, 2)).toBeNull()
    const row = buildFlowRow(cumulative, dwell, wipAge, [])
    expect(waitQueueNote(row[0])).toBeNull()
    const { unmount } = render(<TimeBar columns={row} />)
    expect(screen.queryByTestId('time-segment-wait')).toBeNull()
    expect(screen.queryByTestId('time-legend-wait')).toBeNull()
    unmount()
    render(<FlowDrillDrawer boardId={1} selection={buildColumnSelection('c5', { cumulative, dwell, wipAge, columns: [] })} cards={new Map()} onChange={() => {}} onClose={() => {}} />)
    const inside = screen.getByRole('region', { name: 'Inside Release' })
    expect(within(inside).queryByText('Wait')).toBeNull()
  })
})
